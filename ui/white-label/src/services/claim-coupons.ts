import type { WatchStatus } from "../types/transactions";
import { hotBridgeOrigin } from "./bridge-values";

/** The HOT bridge takes at most 20 coupons in one coupon status request. */
const COUPON_STATUS_BATCH = 20;
/** A request that has not answered by then is a failed check, so the next poll can ask again.
 * Built from AbortController and a timer, not AbortSignal.timeout: release Linux builds run on
 * the system WebKitGTK, and older ones do not have it. */
const COUPON_STATUS_TIMEOUT_MS = 15_000;

/**
 * What became of a coupon, as recorded on its watch entry. A new fact replaces the recorded one
 * only when it ranks higher: redeemed, then dismissed, then expired. An expiry reported after a
 * Dismiss leaves the coupon dismissed and off the Action List; a redemption replaces either.
 * The watch list's poll asks the bridge only about coupons with nothing recorded. Opening a
 * dismissed coupon in Interaction Details asks once more, so a coupon dismissed before the
 * bridge saw its redemption then shows as redeemed. A recorded redemption or expiry is final
 * and never asked about again.
 */
export type CouponSettlement = "redeemed" | "dismissed" | "expired";

const SETTLEMENT_RANK: Record<CouponSettlement, number> = {
  expired: 1,
  dismissed: 2,
  redeemed: 3,
};

/** The stronger of what is recorded and what has just been learned. */
export function strongerSettlement(
  held: CouponSettlement | undefined,
  next: CouponSettlement
): CouponSettlement {
  return held && SETTLEMENT_RANK[held] >= SETTLEMENT_RANK[next] ? held : next;
}

/** Only a redemption or a dismissal takes a coupon off the Action List. An expired one stays,
 * so the user can dismiss it. */
export function isCouponSettled(settlement: CouponSettlement | undefined): boolean {
  return settlement === "redeemed" || settlement === "dismissed";
}

export type CouponState =
  | { kind: "unredeemed" }
  | { kind: "expired"; expiresAt: number }
  | { kind: "redeemed" }
  | { kind: "dismissed" };

/**
 * What a screen shows for a coupon. Its own expiry decides when nothing is recorded, so an
 * expired coupon reads as expired while the bridge cannot be reached; a recorded redemption
 * wins over it.
 */
export function couponState(
  coupon: string | null,
  settlement: CouponSettlement | undefined,
  nowMs = Date.now()
): CouponState {
  if (settlement === "redeemed" || settlement === "dismissed") return { kind: settlement };
  const expiresAt = coupon ? couponExpiry(coupon) : null;
  if (expiresAt !== null && (settlement === "expired" || nowMs >= expiresAt * 1000)) {
    return { kind: "expired", expiresAt };
  }
  return { kind: "unredeemed" };
}

export function couponClaimUrl(coupon: string): string {
  return `${hotBridgeOrigin()}/claim?c=${encodeURIComponent(coupon)}`;
}

export function couponFromClaimUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.origin !== hotBridgeOrigin() || parsed.pathname !== "/claim") return null;
  return parsed.searchParams.get("c") || null;
}

/**
 * When the coupon stops being redeemable, in unix seconds. A coupon is the signer, the signature,
 * then the context the bridge signs: recipient, amount, expiry, and on. Null when the coupon does
 * not read that way.
 */
export function couponExpiry(coupon: string): number | null {
  const field = coupon.split(",")[4];
  if (!field || !/^\d+$/.test(field)) return null;
  const seconds = Number(field);
  return Number.isSafeInteger(seconds) ? seconds : null;
}

/** The coupon a bridge withdrawal's run computed for the watched transaction, if it has run. */
export function couponFromStatus(status: WatchStatus | undefined, txId: string): string | null {
  if (typeof status !== "object" || status === null || !("RAVEExecuted" in status)) return null;
  const coupons = (status.RAVEExecuted?.details as any)?.RAVE?.output?.computed_values?.coupons;
  const coupon = coupons && typeof coupons === "object" ? coupons[txId] : undefined;
  return typeof coupon === "string" && coupon ? coupon : null;
}

export type CouponRouteStatus = "redeemed" | "unredeemed" | "expired" | "invalid";

const ROUTE_STATUSES: readonly string[] = ["redeemed", "unredeemed", "expired", "invalid"];

/** What the bridge's answer settles. An expiry is recorded only for a coupon whose date the app
 * can read, since the screen that shows it names that date. */
export function settlementFromRoute(
  status: CouponRouteStatus | undefined,
  coupon: string
): CouponSettlement | undefined {
  if (status === "redeemed") return "redeemed";
  if (status === "expired" && couponExpiry(coupon) !== null) return "expired";
  return undefined;
}

/**
 * Ask the HOT bridge whether each coupon has been redeemed on Ethereum. Rejects, recording
 * nothing, when the route cannot be reached, does not answer in time, or answers anything but
 * one known status per coupon.
 */
export async function fetchCouponStatuses(
  coupons: readonly string[]
): Promise<Map<string, CouponRouteStatus>> {
  const unique = [...new Set(coupons)];
  const answers = new Map<string, CouponRouteStatus>();
  for (let i = 0; i < unique.length; i += COUPON_STATUS_BATCH) {
    const batch = unique.slice(i, i + COUPON_STATUS_BATCH);
    const statuses = await postCouponStatus(batch);
    batch.forEach((coupon, j) => answers.set(coupon, statuses[j]!));
  }
  return answers;
}

async function postCouponStatus(coupons: string[]): Promise<CouponRouteStatus[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), COUPON_STATUS_TIMEOUT_MS);
  try {
    const response = await fetch(`${hotBridgeOrigin()}/api/coupon-status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ coupons }),
      signal: controller.signal,
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(`coupon status ${response.status}: ${body?.error ?? "no error given"}`);
    }
    const results = body?.results;
    if (!Array.isArray(results) || results.length !== coupons.length) {
      throw new Error("coupon status answered a different number of results");
    }
    return results.map(result => {
      if (!ROUTE_STATUSES.includes(result?.status)) {
        throw new Error(`coupon status answered an unknown status: ${String(result?.status)}`);
      }
      return result.status as CouponRouteStatus;
    });
  } finally {
    clearTimeout(timer);
  }
}
