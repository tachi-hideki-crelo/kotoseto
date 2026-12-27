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
// What the SDK shows in its form while something is loading or being paid.
const LOADER = ".rcb-modal-loader";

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

function trialDays({ period, cycleCount }: PricingPhase): number | null {
  // The SDK's 0 means that nothing is repeated.
  const cycles = Math.max(1, cycleCount);
  if (period?.unit === "day") return period.number * cycles;
  return period?.unit === "week" ? period.number * 7 * cycles : null;
}

function readChoice(
  pkg: Package | null | undefined,
  unit: keyof typeof PLUS_PRICE,
): PlusChoice | null {
  if (!pkg) return null;
  const yen = PLUS_PRICE[unit];
  const { price, period, freeTrialPhase } = pkg.product;
  if (period?.number !== 1 || period.unit !== unit) return null;
  // The first payment would be lower than the page says. The SDK's types leave
  // discountPhase out.
  const { introPricePhase, discountPhase } =
    pkg.product as Package["product"] & {
      discountPhase?: unknown;
    };
  if (introPricePhase || discountPhase) return null;
  if (price.currency !== "JPY" || price.amountMicros / 1_000_000 !== yen)
    return null;
  // null too for a person who has used the trial.
  const trial = freeTrialPhase !== null;
  if (trial && trialDays(freeTrialPhase) !== TRIAL_DAYS) return null;
  return { yen, trial, pkg };
}

/** Reads what is sold, in yen. Throws when it is not what PLUS_PRICE says. */
export async function loadOffer(checkout: PlusCheckout): Promise<PlusOffer> {
  const purchases = configure(await loadSdk(), checkout);
  const { current } = await purchases.getOfferings({ currency: "JPY" });
  const month = readChoice(current?.monthly, "month");
  const year = readChoice(current?.annual, "year");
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
  // The card has been ready to use, and a payment was tried after that.
  let ready = false;
  let tried = false;
  target.addEventListener("submit", () => {
    tried = true;
  });
  // From the moment a payment starts, by card or by a wallet like Apple Pay,
  // the SDK covers the card with the same loader as before it was ready.
  const paying = () => ready && target.querySelector(LOADER) !== null;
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
  let stop = () => {};
  const ended = new Promise<"done" | "unknown">((resolve) => {
    const observer = new MutationObserver(() => {
      if (target.hasChildNodes()) drawn();
      cardShown ||= target.querySelector("iframe") !== null;
      tried ||= paying();
      ready ||= cardShown && target.querySelector(LOADER) === null;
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
        timer = setTimeout(() => resolve("done"));
      } else if (errorShown())
        // Not at once, as Stripe might only be drawing its frame again.
        timer = setTimeout(() => resolve("unknown"), REDRAW_MS);
    });
    observer.observe(target, { childList: true, subtree: true });
    stop = () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  });
  return {
    ended,
    drawing,
    loading,
    errorShown,
    cardShown: () => cardShown,
    payment: () => (paying() ? "running" : tried ? "tried" : "none"),
    stop,
  } as const;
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
  /**
   * running: started, and not ended yet. tried: ended in an error inside the
   * form, though the payment may have arrived.
   */
  payment: () => "none" | "running" | "tried";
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
  const outcome = run().finally(form.stop);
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
    payment: form.payment,
    errorShown: form.errorShown,
  };
}

/** The SDK's number for an error, the only part of it that may be logged. */
export function purchaseErrorCode(error: unknown): number | null {
  const code = (error as { errorCode?: unknown } | null)?.errorCode;
  return typeof code === "number" ? code : null;
}
