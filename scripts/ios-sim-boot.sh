#!/usr/bin/env bash
# Usage: scripts/ios-sim-boot.sh <out dir>
# Installs the open mode app `UNYT_JOINING_SERVICE_URL= make build-ios-sim` built on an iPhone
# Simulator, launches it with the keystore unlocked, and passes once its log shows a zero arc
# conductor and the first screen painted. It fails when the app exits first, or after
# IOS_SIM_BOOT_TIMEOUT seconds. <out dir> gets a screenshot, the app's log, its stdout and stderr,
# and any crash report. Runs under macOS's bash 3.2.
set -eu

out=$1
timeout=${IOS_SIM_BOOT_TIMEOUT:-600}
markers='network_config: zero arc mode
Lair unlocked and conductor started
-> NetworkSetupRequired
UI ready: webview mounted the root element'

bundle_id=$(node -p "require('./src-tauri/tauri.conf.json').identifier")
app=$(ls -d src-tauri/gen/apple/build/arm64-sim/*.app)
mkdir -p "$out"
out=$(cd "$out" && pwd)

udid=$(xcrun simctl list --json devices available | node -e '
  const byRuntime = JSON.parse(require("fs").readFileSync(0, "utf8")).devices;
  const version = (runtime) => runtime.split("iOS-")[1].split("-").map(Number);
  const newestFirst = Object.keys(byRuntime)
    .filter((runtime) => runtime.includes("SimRuntime.iOS-"))
    .sort((a, b) => version(b)[0] - version(a)[0] || version(b)[1] - version(a)[1]);
  for (const runtime of newestFirst) {
    const phone = byRuntime[runtime].find((device) => device.name.startsWith("iPhone"));
    if (phone) {
      console.log(phone.udid);
      process.exit(0);
    }
  }
  process.exit(1);
') || { echo "ios-sim-boot.sh: no iPhone Simulator is available" >&2; exit 1; }

log=
keep_logs() {
  if [ -n "$log" ]; then cp "$log" "$out/"; fi
  find "$HOME/Library/Logs/DiagnosticReports" -name '*.ips' -newer "$out/stdout.log" \
    -exec cp {} "$out/" \; 2>/dev/null || true
}
fail() {
  echo "ios-sim-boot.sh: $1" >&2
  exit 1
}

xcrun simctl bootstatus "$udid" -b
xcrun simctl install "$udid" "$app"
trap keep_logs EXIT
launched=$(SIMCTL_CHILD_UNYT_BYPASS_PASSWORD=1 xcrun simctl launch --terminate-running-process \
  --stdout="$out/stdout.log" --stderr="$out/stderr.log" "$udid" "$bundle_id")
pid=${launched##* }
data=$(xcrun simctl get_app_container "$udid" "$bundle_id" data)
echo "Launched $bundle_id as pid $pid, with its data in $data"

deadline=$(($(date +%s) + timeout))
while :; do
  log=$(find "$data" -name 'unyt.v*.log*' 2>/dev/null | head -n 1)
  missing=
  while IFS= read -r marker; do
    if [ -z "$log" ] || ! grep -qF -- "$marker" "$log"; then
      missing=$marker
      break
    fi
  done <<EOF
$markers
EOF
  [ -z "$missing" ] && break
  kill -0 "$pid" 2>/dev/null || fail "the app exited before its log showed '$missing'"
  [ "$(date +%s)" -lt "$deadline" ] || fail "the app's log showed no '$missing' in ${timeout}s"
  sleep 5
done

# The first paint reports ready while the splash is still handing over to the main window.
sleep 5
xcrun simctl io "$udid" screenshot "$out/first-screen.png"
kill -0 "$pid" 2>/dev/null || fail "the app exited after its first screen"
echo "The app shows its first screen with a zero arc conductor running"
