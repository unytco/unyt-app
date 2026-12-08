import { getCopy } from "../../../copy/copy";
import { isWebUrl, openExternal } from "../../../utils/open-external";
import { showToast } from "../../../utils/toast";

/** Open a coupon's claim page in the browser. It records nothing: the coupon settles only once
 * the HOT bridge reports it redeemed, or the user dismisses it. */
export async function claimCoupon(couponUrl: string): Promise<void> {
  if (!isWebUrl(couponUrl)) {
    showToast({
      variant: "warning",
      icon: "exclamation-triangle",
      message: getCopy("link-not-openable"),
    });
    return;
  }
  try {
    await openExternal(couponUrl);
  } catch (error) {
    console.error("Failed to open the claim URL:", error);
  }
}
