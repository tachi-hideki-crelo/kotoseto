import type {
  Package,
  PricingPhase,
  Purchases,
} from "@revenuecat/purchases-js";
import { PLUS_PRICE, type PlusCheckout, TRIAL_DAYS } from "@taskroom/shared";

// The one place that uses RevenueCat's SDK. It is large, so it is loaded only
// by the purchase page.
const loadSdk = () => import("@revenuecat/purchases-js");
type Sdk = Awaited<ReturnType<typeof loadSdk>>;

// How long a form may be without Stripe's frame before that means an error.
const REDRAW_MS = 1000;
// How long a new form waits for one that was closed while it was loading.
const LOADING_MS = 10_000;

export type PlusOffer = { month: PlusChoice; year: PlusChoice };
export type PlusChoice = { yen: number; trial: boolean; pkg: Package };
// unknown: it ended in an error, but the money may have been taken.
export type PurchaseOutcome = "done" | "cancelled" | "already" | "unknown";

/** RevenueCat would sell on other terms than the page promises. */
export class OfferMismatchError extends Error {}

let purchases: Purchases | null = null;

/** Ends the SDK's use. A payment under way in a form is still followed. */
export function closePurchases() {
  purchases?.close();
  purchases = null;
}

function configure({ Purchases }: Sdk, checkout: PlusCheckout): Purchases {
  // A second configure() replaces the instance without stopping the old one.
  closePurchases();
  purchases = Purchases.configure({
    apiKey: checkout.key,
    appUserId: checkout.userId,
    // Would send what the person does on the page to RevenueCat.
    flags: { collectAnalyticsEvents: false },
  });
  return purchases;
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
  const purchases = configure(await loadSdk(), checkout);
  const { current } = await purchases.getOfferings({ currency: "JPY" });
  const month = readChoice(current?.monthly, PLUS_PRICE.month);
  const year = readChoice(current?.annual, PLUS_PRICE.year);
  if (!month || !year) {
    console.error("plus_offer_mismatch");
    throw new OfferMismatchError();
  }
  return { month, year };
}

/**
 * Follows the form that the SDK draws in `target`, for what it does not tell.
 *
 * Nothing can be paid before Stripe has put a frame of its own, for the card or
 * a wallet, in the form. The frame then stays until the end, also while the SDK
 * waits for the payment. So content without it is the SDK's page for an error,
 * and purchase() answers only when the button on that page is pressed.
 */
function watchForm(target: HTMLElement) {
  let cardShown = false;
  let submitted = false;
  // Pressing the button to pay. A wallet, like Apple Pay, sends no such event,
  // so a payment by one shows only in how the form ends.
  target.addEventListener("submit", () => {
    submitted = true;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const errorShown = () =>
    cardShown &&
    target.hasChildNodes() &&
    target.querySelector("iframe") === null;
  let drawn = () => {};
  const drawing = new Promise<void>((resolve) => {
    drawn = resolve;
  });
  let loaded = () => {};
  const loading = new Promise<void>((resolve) => {
    loaded = resolve;
  });
  const ended = new Promise<"done" | "unknown">((resolve) => {
    const observer = new MutationObserver(() => {
      if (target.hasChildNodes()) drawn();
      cardShown ||= target.querySelector("iframe") !== null;
      // Its place for the card, or the button of the page for an error.
      if (target.querySelector("#payment-element, button:not(form button)"))
        loaded();
      clearTimeout(timer);
      if (!target.hasChildNodes()) {
        // The SDK empties the form once the payment went through, and only
        // then asks for the customer's data; if that fails, purchase() never
        // answers. A cancel or an error answers in the same moment, so it is
        // first.
        observer.disconnect();
        setTimeout(() => resolve("done"));
      } else if (errorShown())
        // Not at once, as Stripe might only be drawing its frame again.
        timer = setTimeout(() => resolve("unknown"), REDRAW_MS);
    });
    observer.observe(target, { childList: true, subtree: true });
  });
  return {
    ended,
    drawing,
    loading,
    errorShown,
    cardShown: () => cardShown,
    submitted: () => submitted,
  };
}

export type PaymentForm = {
  /** Rejects only when nothing can have been paid. */
  outcome: Promise<PurchaseOutcome>;
  /**
   * To call when the form is taken off the page. The SDK cannot be told to
   * stop, so a payment that was on its way still ends in an outcome.
   */
  leave: () => void;
  /** Until the SDK has drawn anything. */
  drawing: Promise<void>;
  /** Whether the button to pay was pressed, whatever came of it. */
  submitted: () => boolean;
  /** Whether it shows an error after which the money may have been taken. */
  errorShown: () => boolean;
};

// Until no earlier form is loading any more.
let earlierForms: Promise<unknown> = Promise.resolve();

/** Shows the payment form in `target`. */
export function openForm(
  checkout: PlusCheckout,
  choice: PlusChoice,
  target: HTMLElement,
): PaymentForm {
  const form = watchForm(target);
  const earlier = earlierForms;
  let left = false;
  async function run(): Promise<PurchaseOutcome> {
    const sdk = await loadSdk();
    // The SDK looks for the place of the card in the whole page. A form that
    // was closed while loading would put its card, for its own checkout, in
    // this one.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      earlier,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("an earlier form is still loading")),
          LOADING_MS,
        );
      }),
    ]).finally(() => clearTimeout(timer));
    if (left) return "cancelled";
    try {
      return await Promise.race([
        // An instance knows one checkout only, the last one started, so every
        // form needs its own. The package may come from another instance.
        configure(sdk, checkout)
          .purchase({
            rcPackage: choice.pkg,
            htmlTarget: target,
            customerEmail: checkout.email,
            selectedLocale: "ja",
            defaultLocale: "ja",
            skipSuccessPage: true,
          })
          .then(() => "done" as const),
        form.ended.then((end) => {
          if (end === "unknown") console.error("plus_purchase_unknown", null);
          return end;
        }),
      ]);
    } catch (error) {
      const { ErrorCode, PurchasesError } = sdk;
      if (error instanceof PurchasesError) {
        if (error.errorCode === ErrorCode.UserCancelledError)
          return "cancelled";
        if (error.errorCode === ErrorCode.ProductAlreadyPurchasedError)
          return "already";
      }
      if (!form.cardShown()) throw error;
      // The SDK also gives up when it cannot read how a payment ended.
      console.error("plus_purchase_unknown", purchaseErrorCode(error));
      return "unknown";
    }
  }
  const outcome = run();
  earlierForms = Promise.all([
    earlier,
    Promise.race([form.loading, outcome.catch(() => {})]),
  ]);
  return {
    outcome,
    leave: () => {
      left = true;
    },
    drawing: form.drawing,
    submitted: form.submitted,
    errorShown: form.errorShown,
  };
}

/** The SDK's number for an error, the only part of it that may be logged. */
export function purchaseErrorCode(error: unknown): number | null {
  const code = (error as { errorCode?: unknown } | null)?.errorCode;
  return typeof code === "number" ? code : null;
}
