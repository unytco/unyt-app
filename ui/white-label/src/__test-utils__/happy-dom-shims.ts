/**
 * happy-dom ships no Web Animations API. Shoelace's `sl-alert.toast()` cancels running
 * animations and then animates, so a component that raises a toast rejects asynchronously:
 * every assertion still passes and the run exits non-zero with an unhandled rejection.
 *
 * Loaded by `setupFiles`, so no test has to know this. Guarded, so a real implementation
 * or a test's own richer stub wins.
 */

const animationStub = {
  cancel: () => {},
  finish: () => {},
  addEventListener: (_type: string, listener: () => void) => listener(),
  removeEventListener: () => {},
  finished: Promise.resolve(),
};

if (typeof (Element.prototype as any).getAnimations !== "function") {
  (Element.prototype as any).getAnimations = () => [];
}

if (typeof (Element.prototype as any).animate !== "function") {
  (Element.prototype as any).animate = () => animationStub;
}
