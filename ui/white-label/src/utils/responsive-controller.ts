import { ReactiveController, ReactiveControllerHost } from "lit";

/**
 * Standard breakpoint thresholds used across the app.
 * Components should reference these instead of hard-coding pixel values.
 */
export const BREAKPOINTS = {
  MOBILE_NARROW: 425,
  MOBILE: 600,
  TABLET: 768,
  COMPACT: 900,
  DESKTOP: 1100,
} as const;

/**
 * Lit reactive controller that tracks window width against standard breakpoints.
 * Automatically adds/removes the resize listener and triggers host updates on change.
 *
 * Usage:
 *   private _responsive = new ResponsiveController(this);
 *   // In render(): this._responsive.isMobileNarrow
 */
export class ResponsiveController implements ReactiveController {
  /** <= 425px */
  isMobileNarrow = window.innerWidth <= BREAKPOINTS.MOBILE_NARROW;
  /** <= 600px */
  isMobile = window.innerWidth <= BREAKPOINTS.MOBILE;
  /** <= 768px */
  isTablet = window.innerWidth <= BREAKPOINTS.TABLET;
  /** 425 < width < 900 */
  isCompact =
    window.innerWidth > BREAKPOINTS.MOBILE_NARROW && window.innerWidth < BREAKPOINTS.COMPACT;
  /** <= 1100px */
  isDesktopNarrow = window.innerWidth <= BREAKPOINTS.DESKTOP;

  private _host: ReactiveControllerHost;
  private _onResize = () => this._update();

  constructor(host: ReactiveControllerHost) {
    this._host = host;
    host.addController(this);
  }

  hostConnected(): void {
    window.addEventListener("resize", this._onResize);
    this._update();
  }

  hostDisconnected(): void {
    window.removeEventListener("resize", this._onResize);
  }

  private _update(): void {
    const w = window.innerWidth;
    const next = {
      isMobileNarrow: w <= BREAKPOINTS.MOBILE_NARROW,
      isMobile: w <= BREAKPOINTS.MOBILE,
      isTablet: w <= BREAKPOINTS.TABLET,
      isCompact: w > BREAKPOINTS.MOBILE_NARROW && w < BREAKPOINTS.COMPACT,
      isDesktopNarrow: w <= BREAKPOINTS.DESKTOP,
    };

    let changed = false;
    for (const [k, v] of Object.entries(next)) {
      if ((this as any)[k] !== v) {
        (this as any)[k] = v;
        changed = true;
      }
    }
    if (changed) {
      this._host.requestUpdate();
    }
  }
}
