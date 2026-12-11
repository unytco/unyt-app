/**
 * Android back presses in a test, without Tauri. A suite mocks `utils/platform` with this
 * `onBackPress`; `pressBack()` then offers a press as the platform does, newest handler first.
 */
import type { BackHandler } from "../utils/platform";

/** Every handler registered and not yet released, oldest first. */
export const backHandlers: BackHandler[] = [];

export function onBackPress(handle: BackHandler): () => void {
  backHandlers.push(handle);
  return () => {
    const index = backHandlers.indexOf(handle);
    if (index !== -1) backHandlers.splice(index, 1);
  };
}

/** Returns whether a handler used the press. */
export function pressBack(): boolean {
  return [...backHandlers].reverse().some(handle => handle({ canGoBack: false }));
}
