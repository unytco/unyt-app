import { assertMockBuild, bootToAppShell, deepHasTestid, deepTestids } from "./helpers";

/**
 * Full in-shell journey on the REAL Tauri app + WebKitGTK, with the **conductor
 * mocked** (build with `VITE_MOCK_CONDUCTOR=1`). The app still boots its conductor
 * and installs the network via the real Tauri commands (both fast), but every zome
 * call is served instantly from the in-memory mock backend — so the progenitor's
 * RAVE-library commit and global-def init no longer wait on DHT, and the wizard
 * drives straight through to `data-testid="unyt-app-shell"`.
 *
 * The create→wizard→shell journey now lives in `helpers.bootToAppShell()` so every
 * in-shell spec reuses it; this spec is the canonical proof that the helper lands
 * a fresh progenitor in the shell.
 */

describe("Mocked full journey: create network → wizard → app shell (real app, mocked conductor)", () => {
  it("a fresh progenitor creates a network, completes the global-init wizard, and lands in the app shell", async () => {
    await assertMockBuild();
    await bootToAppShell();

    expect(await deepHasTestid("unyt-app-shell")).toBe(true);
    console.log(
      "[mocked-journey] testids in shell:",
      JSON.stringify(await deepTestids()),
    );
  });
});
