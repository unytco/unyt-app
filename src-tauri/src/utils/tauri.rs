use crate::app_config::AppConfig;
use crate::runtime::status::{EnvRuntimeStatus, EnvStatusManager};
use anyhow::anyhow;
use holochain::prelude::AppStatus;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_holochain::{HolochainExt, WindowOptions};
use tracing::info;

/// Set once the env-injected persistent main window has been built, so a
/// pre-existing `main` that is NOT env-injected (the WebDriver test config opens
/// one at startup; some shells show a splash) is replaced exactly once.
static MAIN_BUILT: AtomicBool = AtomicBool::new(false);

/// True only during the one-time boot-time replace of a pre-existing `main`.
/// Destroying that window leaves zero windows for a moment; the run-loop's
/// `ExitRequested` handler checks this and suppresses the auto-exit-on-last-window
/// while it holds. (There is no per-navigation recreate — switches are rebinds.)
static REPLACING_MAIN: AtomicBool = AtomicBool::new(false);

/// Read by `lib.rs`'s `RunEvent::ExitRequested` handler.
pub fn is_replacing_main() -> bool {
    REPLACING_MAIN.load(Ordering::SeqCst)
}

/// The single, persistent main window. The webview is rebound to a different app
/// **in place** (`HolochainPlugin::rebind_window`), so the same `main` window
/// serves both the app-less dashboard (unbound) and a network (bound) — no
/// flicker, no lost window state, no dropped automation/WebDriver session.
const MAIN_LABEL: &str = "main";

/// The startup window from `tauri.conf.json`.
const SPLASH_LABEL: &str = "splashscreen";

/// How long the hidden main window waits for its webview to report the first screen before
/// it is shown regardless. The real bundle reaches its first render in ~300 ms of WebKitGTK
/// on this hardware, hidden or shown; past thirty times that, a window with nothing in it
/// beats no window.
#[cfg(not(mobile))]
const UI_READY_BUDGET: Duration = Duration::from_secs(10);

#[cfg(not(mobile))]
const HANDOVER_RETRY_GAP: Duration = Duration::from_millis(500);

#[cfg(not(mobile))]
const HANDOVER_ATTEMPTS: u32 = 3;

#[derive(PartialEq)]
enum Handover {
    Open,
    InFlight,
    Done,
}

/// The splash hands the screen over to the main window once, to whichever comes first: the
/// webview reporting its first screen (`ui_ready`), or the budget expiring. `ui_ready` comes
/// from a Lit lifecycle callback that runs again on every reload and rebind.
struct HandoverGate(AtomicU8);

impl HandoverGate {
    const fn new() -> Self {
        Self(AtomicU8::new(Handover::Open as u8))
    }

    fn state(&self) -> Handover {
        match self.0.load(Ordering::SeqCst) {
            x if x == Handover::Done as u8 => Handover::Done,
            x if x == Handover::InFlight as u8 => Handover::InFlight,
            _ => Handover::Open,
        }
    }

    fn reopen(&self) {
        self.0.store(Handover::Open as u8, Ordering::SeqCst);
    }

    /// Reports whether this call is the one that showed the window. An attempt that fails
    /// reopens the gate: latching on a `show` that failed would leave the user with a hidden
    /// main window and no way back to it. The claim is taken before the call rather than held
    /// across it, because `ui_ready` arrives on the thread window messages dispatch on, where
    /// a held lock could deadlock the app.
    fn once(&self, hand_over: impl FnOnce() -> bool) -> bool {
        if self
            .0
            .compare_exchange(
                Handover::Open as u8,
                Handover::InFlight as u8,
                Ordering::SeqCst,
                Ordering::SeqCst,
            )
            .is_err()
        {
            return false;
        }
        let done = hand_over();
        self.0.store(
            if done {
                Handover::Done as u8
            } else {
                Handover::Open as u8
            },
            Ordering::SeqCst,
        );
        done
    }
}

static HANDOVER: HandoverGate = HandoverGate::new();

fn close_splash(handle: &AppHandle) {
    if let Some(splash) = handle.get_webview_window(SPLASH_LABEL) {
        if let Err(err) = splash.close() {
            tracing::warn!("handover: closing the splash failed: {err:?}");
        }
    }
}

/// Show the main window, then close the splash, in that order so the screen is never empty.
/// Reports whether the main window is up: if it is missing or refuses to show, the splash
/// stays, leaving the user the boot view rather than a bare desktop.
fn hand_over_to_main_window(handle: &AppHandle) -> bool {
    let Some(main) = handle.get_webview_window(MAIN_LABEL) else {
        tracing::warn!("handover: no '{MAIN_LABEL}' window to show");
        return false;
    };
    if let Err(err) = main.show() {
        tracing::error!("handover: showing '{MAIN_LABEL}' failed: {err:?}");
        return false;
    }
    close_splash(handle);
    true
}

/// Bring the app forward, for a second launch or a deep link. The main window exists but is
/// hidden until the handover, so during boot the window to raise is the splash.
pub fn focus_front_window<R: Runtime>(handle: &AppHandle<R>) {
    let front = handle
        .get_webview_window(MAIN_LABEL)
        .filter(|main| main.is_visible().unwrap_or(true))
        .or_else(|| handle.get_webview_window(SPLASH_LABEL));
    if let Some(window) = front {
        let _ = window.set_focus();
    }
}

/// The webview painted its first screen: show the main window and close the splash.
pub fn ui_painted(handle: &AppHandle) {
    if HANDOVER.once(|| hand_over_to_main_window(handle)) {
        info!("handover: the webview reported its first screen");
    }
}

/// The guarantee behind a hidden main window: whatever the webview does, the window is
/// shown. Waits `budget` for `ui_ready` to take the handover, then takes it here.
#[cfg(not(mobile))]
async fn hand_over_after(
    gate: &HandoverGate,
    budget: Duration,
    retry_gap: Duration,
    mut hand_over: impl FnMut() -> bool,
) -> bool {
    tokio::time::sleep(budget).await;
    for attempt in 1..=HANDOVER_ATTEMPTS {
        match gate.state() {
            Handover::Done => return false,
            // `ui_ready` is mid-handover: let it finish rather than racing it, and take
            // over on the next attempt if it turns out to have failed.
            Handover::InFlight => {}
            Handover::Open => {
                if gate.once(&mut hand_over) {
                    return true;
                }
                tracing::error!("handover: attempt {attempt} to show '{MAIN_LABEL}' failed");
            }
        }
        if attempt < HANDOVER_ATTEMPTS {
            tokio::time::sleep(retry_gap).await;
        }
    }
    false
}

/// Start the handover for a main window that has just been created.
fn begin_handover(handle: AppHandle) {
    // Mobile is single-webview and its two-window handover is unverified, so it keeps the
    // old behaviour exactly: the window was never hidden, and the splash closes as soon as
    // the window exists, whatever the window itself reports.
    #[cfg(mobile)]
    HANDOVER.once(|| {
        close_splash(&handle);
        true
    });

    // Desktop built it hidden, so arm the budget that shows it if `ui_ready` never arrives.
    #[cfg(not(mobile))]
    tauri::async_runtime::spawn(async move {
        if hand_over_after(&HANDOVER, UI_READY_BUDGET, HANDOVER_RETRY_GAP, || {
            hand_over_to_main_window(&handle)
        })
        .await
        {
            tracing::warn!(
                "handover: no ui_ready within {}s, showing '{MAIN_LABEL}' anyway",
                UI_READY_BUDGET.as_secs()
            );
        }
    });
}

/// Open the persistent main window once, app-less (unbound = dashboard). The
/// plugin injects `__HC_TAURI_HOLOCHAIN__` (with an empty `INSTALLED_APP_ID`) plus
/// the `holochain://rebound` listener, so the window can later be bound to a
/// network via `rebind_window` without being recreated. Idempotent.
async fn ensure_main_window(handle: &AppHandle) -> anyhow::Result<()> {
    if MAIN_BUILT.load(Ordering::SeqCst) {
        return Ok(());
    }
    // Mock runtime: reuse the startup `main` window (the built config opens one)
    // rather than destroying + rebuilding it with the plugin's env injection. The
    // frontend fakes the client under VITE_MOCK_CONDUCTOR, so it needs no plugin
    // binding — and skipping the destroy+rebuild avoids a window-replace race that,
    // on the mock's instant boot, drops the WebDriver session ("no such window")
    // before a spec can attach. The frontend sets its own INSTALLED_APP_ID (index.ts).
    if crate::runtime::mock::is_mock_runtime() && handle.get_webview_window(MAIN_LABEL).is_some() {
        MAIN_BUILT.store(true, Ordering::SeqCst);
        info!("UNYT_MOCK_RUNTIME=1 — reusing existing '{MAIN_LABEL}' window (no rebuild)");
    } else {
        // Guard the one-time boot replace so the transient zero-window moment (after
        // destroying a pre-existing `main`) can't auto-exit the app.
        REPLACING_MAIN.store(true, Ordering::SeqCst);
        let result = build_main_window(handle).await;
        REPLACING_MAIN.store(false, Ordering::SeqCst);
        result?;
    }
    // Armed where the window is created, not where the conductor reports ready, so no
    // caller of `ensure_main_window` can leave a hidden window with nothing to show it.
    begin_handover(handle.clone());
    Ok(())
}

/// Replace any pre-existing `main` with the env-injected persistent window.
async fn build_main_window(handle: &AppHandle) -> anyhow::Result<()> {
    // A `main` window may already exist that is NOT env-injected (the WebDriver
    // test config opens one at startup; a shell may show a splash). Destroy it so
    // the env-injected persistent window is built in its place. This boot replace
    // is one-off; afterward the window persists and switching apps rebinds it in
    // place rather than recreating it.
    if let Some(w) = handle.get_webview_window(MAIN_LABEL) {
        let _ = w.destroy();
        for _ in 0..60 {
            if handle.get_webview_window(MAIN_LABEL).is_none() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        // That window runs the same frontend, so it may have handed over already: a promise
        // about a window that no longer exists. The replacement gets its own.
        HANDOVER.reopen();
    }
    let app_config = AppConfig::new(handle);
    let mut window_builder = handle
        .holochain()
        .map_err(|e| anyhow!("{e:?}"))?
        .main_window_builder(
            String::from(MAIN_LABEL),
            None, // unbound: starts on the dashboard, bound later via rebind
            WindowOptions {
                title: Some(app_config.product_name.clone()),
                ..Default::default()
            },
        )
        .await
        .map_err(|e| anyhow!("{e:?}"))?
        // Replaces both handlers `main_window_builder` installs: its origin lock would refuse an
        // outside page before the app sends it to the browser, and `may_load` keeps the window on
        // the app's own pages.
        .on_navigation(crate::navigation::on_navigation(handle.clone()))
        .on_new_window(crate::navigation::on_new_window(handle.clone()));

    // Built hidden: a window is mapped above the splash the moment it is created, so a
    // visible one would put an empty rectangle over the boot view for as long as the
    // webview takes to fetch and evaluate the entry's module graph.
    #[cfg(not(mobile))]
    {
        window_builder = window_builder.inner_size(1400.0, 1000.0).visible(false);
    }
    // Windows does not fit a new window to the screen, so shrink it to the primary monitor's
    // work area and center it there.
    #[cfg(windows)]
    {
        window_builder = window_builder.prevent_overflow().center();
    }
    window_builder.build()?;
    MAIN_BUILT.store(true, Ordering::SeqCst);
    info!("ensure_main_window: persistent main window opened (app-less dashboard)");
    Ok(())
}

/// Enter a network: rebind the persistent main window to `app_id` over direct
/// Tauri IPC — **no window recreate**. The plugin emits `holochain://rebound`; the
/// injected env updates `INSTALLED_APP_ID` and the SPA reconnects to the app.
#[tauri::command]
pub async fn open_network(app_handle: AppHandle, app_id: String) -> Result<(), String> {
    info!("open_network command invoked: app_id={}", app_id);
    ensure_main_window(&app_handle)
        .await
        .map_err(|e| format!("{e:?}"))?;
    // Mock runtime: no real conductor to rebind the window to. The frontend fakes
    // the client, so entering a network is a UI-only concern — report success.
    if crate::runtime::mock::is_mock_runtime() {
        info!("UNYT_MOCK_RUNTIME=1 — open_network: skipping conductor rebind for {app_id}");
        return Ok(());
    }
    let holochain = app_handle.holochain().map_err(|e| format!("{e:?}"))?;
    let apps = holochain
        .try_runtime()
        .map_err(|e| format!("{e:?}"))?
        .list_apps()
        .await
        .map_err(|e| e.to_string())?;
    let status = apps.into_iter().find(|app| app.installed_app_id == app_id);
    let status = status.map(|app| app.status);
    let restoring = crate::account_restore::in_progress();
    if let Some(refusal) = open_refusal(crate::account_check::passed(), restoring, status.as_ref())
    {
        return Err(refusal.to_string());
    }
    holochain
        .rebind_window(MAIN_LABEL, Some(app_id))
        .await
        .map_err(|e| format!("{e:?}"))
}

/// An app request on an app in `AwaitingRestore` runs genesis and forks its chain.
fn open_refusal(passed: bool, restoring: bool, status: Option<&AppStatus>) -> Option<&'static str> {
    if !passed {
        Some("The account check has not passed")
    } else if restoring {
        Some("An account restore is in progress")
    } else if status != Some(&AppStatus::Enabled) {
        Some("The network is not enabled")
    } else {
        None
    }
}

/// Go home: rebind the persistent main window to app-less (dashboard) — no
/// recreate. The SPA shows the network picker on the `holochain://rebound` (null).
#[tauri::command]
pub async fn open_dashboard(app_handle: AppHandle) -> Result<(), String> {
    info!("open_dashboard command invoked");
    ensure_main_window(&app_handle)
        .await
        .map_err(|e| format!("{e:?}"))?;
    if crate::runtime::mock::is_mock_runtime() {
        info!("UNYT_MOCK_RUNTIME=1 — open_dashboard: skipping conductor rebind");
        return Ok(());
    }
    app_handle
        .holochain()
        .map_err(|e| format!("{e:?}"))?
        .rebind_window(MAIN_LABEL, None)
        .await
        .map_err(|e| format!("{e:?}"))
}

/// Called once the conductor is up: open the persistent (app-less) main window and start
/// the health heartbeat. Opening the window also starts the handover that closes the splash
/// (see `begin_handover`); when it fails there is no window to hand over to, so the splash
/// stays up carrying the error status. Networks are entered on demand from the dashboard
/// via `open_network` (a rebind, not a new window).
pub async fn post_conductor_ready(handle: AppHandle, _port: Option<u16>) {
    if let Err(err) = ensure_main_window(&handle).await {
        let error_msg = format!("Failed to open main window: {err:?}");
        tracing::error!("{error_msg}");
        if let Some(sm) = handle.try_state::<Arc<EnvStatusManager>>() {
            sm.update_status(EnvRuntimeStatus::Error(error_msg));
        }
        return;
    }

    crate::utils::holochain::spawn_heartbeat(handle);
}

/// Open-mode setup: the in-process conductor is up. Pick the first screen from
/// what's installed — the dashboard (`Ready`) when the user already has at least
/// one unyt network, or the first-run join page (`NetworkSetupRequired`) on a
/// fresh install so they can enter a joining code directly. Networks are
/// entered/created on demand from the dashboard, so there is no auto-install here.
pub async fn setup(handle: AppHandle) -> anyhow::Result<Option<u16>> {
    let state_manager = handle.state::<Arc<EnvStatusManager>>();

    // Mock runtime skips the real conductor, so `runtime()` would panic. The
    // frontend (VITE_MOCK_CONDUCTOR) fakes the client and drives onboarding from
    // its own scenarios, so just report ready and let it choose the first screen.
    if crate::runtime::mock::is_mock_runtime() {
        state_manager.update_status(EnvRuntimeStatus::Ready);
        info!("UNYT_MOCK_RUNTIME=1 — setup: emitting Ready (frontend-driven mock onboarding)");
        return Ok(None);
    }

    let status = crate::account_check::first_screen(&handle)
        .await
        .map_err(|e| anyhow!("{e}"))?;
    state_manager.update_status(status);
    Ok(None)
}

/// Retry after a [`EnvRuntimeStatus::NetworkUnreachable`] stall — the Retry affordance on
/// the "couldn't reach the network" boot view. Re-resolves and publishes the first-run
/// screen through the SAME shared resolver `setup` uses (the picker, or the dashboard if a
/// network did come up), so the user lands somewhere they can re-attempt rather than staying
/// stuck on the error. The conductor is still up here (only the install await stalled), so
/// `list_apps` succeeds.
#[tauri::command]
pub async fn retry_network_setup(app_handle: AppHandle) -> Result<(), String> {
    let state_manager = app_handle.state::<Arc<EnvStatusManager>>();
    // Mock runtime has no conductor to re-resolve against; the frontend drives mock
    // onboarding, so just clear the error back to Ready.
    if crate::runtime::mock::is_mock_runtime() {
        state_manager.update_status(EnvRuntimeStatus::Ready);
        return Ok(());
    }
    let status = crate::account_check::first_screen(&app_handle).await?;
    state_manager.update_status(status);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{hand_over_after, open_refusal, Handover, HandoverGate, HANDOVER_ATTEMPTS};
    use holochain::prelude::{AppStatus, DisabledAppReason};

    #[test]
    fn a_window_binds_only_to_an_enabled_network_after_the_check_and_outside_a_restore() {
        let enabled = Some(&AppStatus::Enabled);
        assert_eq!(open_refusal(true, false, enabled), None);
        assert!(open_refusal(false, false, enabled).is_some());
        assert!(open_refusal(true, true, enabled).is_some());
        for status in [
            AppStatus::AwaitingRestore,
            AppStatus::AwaitingMemproofs,
            AppStatus::Disabled(DisabledAppReason::NeverStarted),
        ] {
            assert!(open_refusal(true, false, Some(&status)).is_some());
        }
        assert!(open_refusal(true, false, None).is_some());
    }
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    /// Long enough that no scheduling delay makes the "not yet" assertion race the budget.
    const BUDGET: Duration = Duration::from_millis(300);
    const RETRY_GAP: Duration = Duration::from_millis(10);

    fn counter() -> (Arc<AtomicUsize>, impl FnMut() -> bool + Clone) {
        let calls = Arc::new(AtomicUsize::new(0));
        let counted = calls.clone();
        (calls, move || {
            counted.fetch_add(1, Ordering::SeqCst);
            true
        })
    }

    #[test]
    fn the_handover_runs_once_however_often_ui_ready_fires() {
        let gate = HandoverGate::new();
        let (calls, mut hand_over) = counter();

        assert!(gate.once(&mut hand_over), "the first call hands over");
        assert!(
            !gate.once(&mut hand_over),
            "a re-render must not hand over again"
        );
        assert!(!gate.once(&mut hand_over), "nor a reload after that");

        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert!(gate.state() == Handover::Done);
    }

    #[test]
    fn a_failed_handover_leaves_the_gate_open_for_the_next_attempt() {
        let gate = HandoverGate::new();
        let (calls, mut succeed) = counter();

        assert!(
            !gate.once(|| false),
            "a window that would not show has not handed over"
        );
        assert!(gate.state() == Handover::Open);
        assert!(
            gate.once(&mut succeed),
            "the next attempt still gets to try"
        );

        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn the_budget_hands_over_when_ui_ready_never_arrives() {
        let gate = Arc::new(HandoverGate::new());
        let (calls, hand_over) = counter();

        // Spawned, not just constructed: an unpolled future would make the assertion below
        // pass whether or not the budget is ever waited out.
        let waiting = tokio::spawn({
            let gate = gate.clone();
            async move { hand_over_after(&gate, BUDGET, RETRY_GAP, hand_over).await }
        });

        tokio::time::sleep(BUDGET / 4).await;
        assert_eq!(
            calls.load(Ordering::SeqCst),
            0,
            "nothing may be shown before the budget expires"
        );

        assert!(
            waiting.await.expect("the budget task panicked"),
            "the budget must hand over on its own"
        );
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert!(gate.state() == Handover::Done);
    }

    #[tokio::test]
    async fn the_budget_retries_a_window_that_will_not_show() {
        let gate = HandoverGate::new();
        let calls = Arc::new(AtomicUsize::new(0));
        let counted = calls.clone();

        let handed_over = hand_over_after(&gate, BUDGET, RETRY_GAP, move || {
            counted.fetch_add(1, Ordering::SeqCst);
            false
        })
        .await;

        assert!(!handed_over);
        assert_eq!(calls.load(Ordering::SeqCst), HANDOVER_ATTEMPTS as usize);
        assert!(
            gate.state() == Handover::Open,
            "a window that never showed is not handed over"
        );
    }

    #[tokio::test]
    async fn a_ui_ready_inside_the_budget_leaves_the_budget_nothing_to_do() {
        let gate = HandoverGate::new();
        let (calls, mut hand_over) = counter();

        assert!(gate.once(&mut hand_over), "ui_ready arrives first");

        assert!(
            !hand_over_after(&gate, BUDGET, RETRY_GAP, hand_over).await,
            "the budget must not show the window a second time"
        );
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_rebuilt_window_gets_its_own_handover() {
        let gate = HandoverGate::new();
        let (calls, mut hand_over) = counter();
        assert!(
            gate.once(&mut hand_over),
            "the window that exists hands over"
        );

        gate.reopen();

        assert!(
            gate.once(&mut hand_over),
            "the window built in its place has not handed over yet"
        );
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn a_claim_in_flight_turns_a_second_claim_away_rather_than_waiting_on_it() {
        let gate = HandoverGate::new();

        let handed_over = gate.once(|| {
            assert!(gate.state() == Handover::InFlight);
            assert!(
                !gate.once(|| panic!("a second claim ran while one was in flight")),
                "the second claim must be turned away, not blocked: this call can arrive on \
                 the same thread"
            );
            true
        });

        assert!(handed_over);
        assert!(gate.state() == Handover::Done);
    }
}
