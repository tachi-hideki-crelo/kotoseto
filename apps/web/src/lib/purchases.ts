import type {
  Package,
  PricingPhase,
  Purchases,
} from "@revenuecat/purchases-js";
import { PLUS_PRICE, type PlusCheckout, TRIAL_DAYS } from "@taskroom/shared";

// The one place that uses RevenueCat's SDK. It is large, so it is loaded only
// by the purchase page.
const loadSdk = () => import("@revenuecat/purchases-js");

export type PlusOffer = { month: PlusChoice; year: PlusChoice };
export type PlusChoice = { yen: number; trial: boolean; pkg: Package };
export type PurchaseOutcome = "done" | "cancelled" | "already";

/** RevenueCat would sell on other terms than the page promises. */
export class OfferMismatchError extends Error {}

let purchases: Purchases | null = null;

/** Ends the SDK's use for this user. A form on the page is not removed. */
export function closePurchases() {
  purchases?.close();
  purchases = null;
}

function trialDays({ period }: PricingPhase): number | null {
  if (period?.unit === "day") return period.number;
  return period?.unit === "week" ? period.number * 7 : null;
}

function readChoice(
  pkg: Package | null | undefined,
  yen: number,
): PlusChoice | null {
  if (!pkg) return null;
  const { price, freeTrialPhase } = pkg.product;
  if (price.currency !== "JPY" || price.amountMicros / 1_000_000 !== yen)
    return null;
  // null too for a person who has used the trial.
  const trial = freeTrialPhase !== null;
  if (trial && trialDays(freeTrialPhase) !== TRIAL_DAYS) return null;
  return { yen, trial, pkg };
}

/** Reads the prices in yen. Throws when they are not those of PLUS_PRICE. */
export async function loadOffer(checkout: PlusCheckout): Promise<PlusOffer> {
  const { Purchases } = await loadSdk();
  // A second configure() replaces the instance without stopping the old one.
  closePurchases();
  purchases = Purchases.configure({
    apiKey: checkout.key,
    appUserId: checkout.userId,
    // Would send what the person does on the page to RevenueCat.
    flags: { collectAnalyticsEvents: false },
  });
  const { current } = await purchases.getOfferings({ currency: "JPY" });
  const month = readChoice(current?.monthly, PLUS_PRICE.month);
  const year = readChoice(current?.annual, PLUS_PRICE.year);
  if (!month || !year) {
    console.error("plus_offer_mismatch");
    throw new OfferMismatchError();
  }
  return { month, year };
}

// The SDK empties the form once the payment went through, and only then asks
// for the customer's data; if that fails, purchase() never answers. A cancel or
// an error answers in the same moment as it empties the form, so it is first.
function formEmptied(target: HTMLElement): Promise<void> {
  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      if (target.hasChildNodes()) return;
      observer.disconnect();
      setTimeout(resolve);
    });
    observer.observe(target, { childList: true });
  });
}

/** Shows the payment form in `target` until the purchase ends. */
export async function buy(
  choice: PlusChoice,
  email: string,
  target: HTMLElement,
): Promise<PurchaseOutcome> {
  const { ErrorCode, PurchasesError } = await loadSdk();
  if (!purchases) throw new Error("loadOffer has to come first");
  try {
    await Promise.race([
      purchases.purchase({
        rcPackage: choice.pkg,
        htmlTarget: target,
        customerEmail: email,
        selectedLocale: "ja",
        defaultLocale: "ja",
        skipSuccessPage: true,
      }),
      formEmptied(target),
    ]);
    return "done";
  } catch (error) {
    if (error instanceof PurchasesError) {
      if (error.errorCode === ErrorCode.UserCancelledError) return "cancelled";
      if (error.errorCode === ErrorCode.ProductAlreadyPurchasedError)
        return "already";
    }
    throw error;
  }
}

/** The SDK's number for an error, the only part of it that may be logged. */
export function purchaseErrorCode(error: unknown): number | null {
  const code = (error as { errorCode?: unknown } | null)?.errorCode;
  return typeof code === "number" ? code : null;
}
