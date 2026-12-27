import type { Package } from "@revenuecat/purchases-js";
import type { PlusCheckout } from "@taskroom/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  configure: vi.fn(),
  close: vi.fn(),
  getOfferings: vi.fn(),
  purchase: vi.fn(),
}));
vi.mock("@revenuecat/purchases-js", () => ({
  Purchases: { configure: sdk.configure },
  PurchasesError: class extends Error {
    constructor(readonly errorCode: number) {
      super("from the SDK");
    }
  },
  ErrorCode: {
    UserCancelledError: 1,
    ProductAlreadyPurchasedError: 6,
    NetworkError: 10,
  },
}));

import { ErrorCode, PurchasesError } from "@revenuecat/purchases-js";
import {
  closePurchases,
  loadOffer,
  OfferMismatchError,
  openForm,
} from "../apps/web/src/lib/purchases";

const checkout: PlusCheckout = {
  userId: "user-1",
  email: "buyer@example.com",
  key: "rcb_fake",
  plan: "free",
};
const TWO_WEEKS = { period: { number: 2, unit: "week" }, cycleCount: 1 };
const pkg = (
  yen: number,
  {
    currency = "JPY",
    trial = null as unknown,
    period = { number: 1, unit: yen === 4800 ? "year" : "month" } as unknown,
    more = {},
  } = {},
) =>
  ({
    product: {
      period,
      price: { amountMicros: yen * 1_000_000, currency },
      freeTrialPhase: trial,
      ...more,
    },
  }) as unknown as Package;
const offer = (monthly: Package | null, annual: Package | null) =>
  sdk.getOfferings.mockResolvedValue({ current: { monthly, annual } });

// Stands in for the element the SDK draws its form in.
type Content = "" | "loading" | "card" | "paying" | "error";
const FOUND: Record<Content, string[]> = {
  "": [],
  loading: [".rcb-modal-loader"],
  card: ["iframe", "#payment-element"],
  paying: ["iframe", "#payment-element", ".rcb-modal-loader"],
  error: ["button:not(form button)"],
};
function element() {
  let content: Content = "";
  const events = new EventTarget();
  const target = {
    addEventListener: events.addEventListener.bind(events),
    hasChildNodes: () => content !== "",
    querySelector: (selector: string) =>
      selector.split(", ").some((part) => FOUND[content].includes(part))
        ? {}
        : null,
  } as unknown as HTMLElement;
  return {
    target,
    submit: () => events.dispatchEvent(new Event("submit")),
    async draw(next: Content) {
      await Promise.resolve();
      content = next;
      observers.get(target)?.();
    },
  };
}
let observers = new Map<unknown, () => void>();

beforeEach(() => {
  vi.resetAllMocks();
  observers = new Map();
  sdk.configure.mockReturnValue(sdk);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal(
    "MutationObserver",
    class {
      constructor(readonly callback: () => void) {}
      observe(target: unknown) {
        observers.set(target, this.callback);
      }
      disconnect() {
        for (const [target, callback] of observers)
          if (callback === this.callback) observers.delete(target);
      }
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  closePurchases();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("reads the prices in yen and who still has a trial", async () => {
  const month = pkg(480, { trial: TWO_WEEKS });
  const year = pkg(4800);
  offer(month, year);
  await expect(loadOffer(checkout)).resolves.toEqual({
    month: { yen: 480, trial: true, pkg: month },
    year: { yen: 4800, trial: false, pkg: year },
  });
  expect(sdk.configure).toHaveBeenCalledWith({
    apiKey: "rcb_fake",
    appUserId: "user-1",
    flags: { collectAnalyticsEvents: false },
  });
  expect(sdk.getOfferings).toHaveBeenCalledWith({ currency: "JPY" });
});

it.each([
  ["another price", pkg(500), pkg(4800)],
  [
    "another yearly price",
    pkg(480),
    pkg(480, { period: { number: 1, unit: "year" } }),
  ],
  [
    "a year's price every month",
    pkg(480),
    pkg(4800, { period: { number: 1, unit: "month" } }),
  ],
  [
    "a month's price every three months",
    pkg(480, { period: { number: 3, unit: "month" } }),
    pkg(4800),
  ],
  [
    "another price at first",
    pkg(480, { more: { introPricePhase: {} } }),
    pkg(4800),
  ],
  ["a discount", pkg(480), pkg(4800, { more: { discountPhase: {} } })],
  ["no billing period", pkg(480, { period: null }), pkg(4800)],
  ["another currency", pkg(480, { currency: "USD" }), pkg(4800)],
  ["no yearly plan", pkg(480), null],
  [
    "another length of the trial",
    pkg(480, {
      trial: { period: { number: 7, unit: "day" }, cycleCount: 1 },
    }),
    pkg(4800),
  ],
  [
    "a trial that is given twice in a row",
    pkg(480, { trial: { ...TWO_WEEKS, cycleCount: 2 } }),
    pkg(4800),
  ],
])("does not sell with %s", async (_, monthly, annual) => {
  offer(monthly, annual);
  await expect(loadOffer(checkout)).rejects.toBeInstanceOf(OfferMismatchError);
  expect(console.error).toHaveBeenCalledExactlyOnceWith("plus_offer_mismatch");
});

it("does not sell without a current offering", async () => {
  sdk.getOfferings.mockResolvedValue({ current: null });
  await expect(loadOffer(checkout)).rejects.toBeInstanceOf(OfferMismatchError);
});

it("closes the SDK before it is set up for another user", async () => {
  offer(pkg(480), pkg(4800));
  await loadOffer(checkout);
  expect(sdk.close).not.toHaveBeenCalled();
  await loadOffer({ ...checkout, userId: "user-2" });
  expect(sdk.close).toHaveBeenCalledOnce();
  expect(sdk.close.mock.invocationCallOrder[0]).toBeLessThan(
    sdk.configure.mock.invocationCallOrder[1],
  );
  closePurchases();
  closePurchases();
  expect(sdk.close).toHaveBeenCalledTimes(2);
});

type Drawn = ReturnType<typeof element>;
/** Opens a form in which the SDK does what `purchase` says. */
async function open(purchase: (form: Drawn) => Promise<unknown>) {
  offer(pkg(480), pkg(4800));
  const { month } = await loadOffer(checkout);
  const form = element();
  sdk.purchase.mockImplementationOnce(() => purchase(form));
  return { ...form, ...openForm(checkout, month, form.target) };
}
const never = () => new Promise(() => {});
const failed = (code: number) => Promise.reject(new PurchasesError(code));

it("opens the form in Japanese, in the page, with the email", async () => {
  const { outcome, target } = await open(async () => ({}));
  await expect(outcome).resolves.toBe("done");
  expect(sdk.purchase).toHaveBeenCalledExactlyOnceWith({
    rcPackage: expect.objectContaining({ product: expect.anything() }),
    htmlTarget: target,
    customerEmail: "buyer@example.com",
    selectedLocale: "ja",
    defaultLocale: "ja",
    skipSuccessPage: true,
  });
});

it("gives every form an instance of its own", async () => {
  await (await open(async () => ({}))).outcome;
  await (await open(async () => ({}))).outcome;
  // One for each of the two offers and the two forms.
  expect(sdk.configure).toHaveBeenCalledTimes(4);
  expect(sdk.close).toHaveBeenCalledTimes(3);
});

it.each([
  ["cancelled", "UserCancelledError"],
  ["already", "ProductAlreadyPurchasedError"],
] as const)(
  "answers %s, though the form is emptied first",
  async (outcome, code) => {
    const form = await open(async ({ draw }) => {
      await draw("loading");
      await draw("");
      return failed(ErrorCode[code]);
    });
    await expect(form.outcome).resolves.toBe(outcome);
  },
);

it("passes an error on that came before the card could be entered", async () => {
  const form = await open(async ({ draw }) => {
    await draw("loading");
    await draw("error");
    await draw("");
    return failed(ErrorCode.NetworkError);
  });
  await expect(form.outcome).rejects.toMatchObject({
    errorCode: ErrorCode.NetworkError,
  });
  expect(form.errorShown()).toBe(false);
});

it("does not know what an error after that means", async () => {
  const form = await open(async ({ draw }) => {
    await draw("card");
    await draw("error");
    await draw("");
    return failed(ErrorCode.NetworkError);
  });
  await expect(form.outcome).resolves.toBe("unknown");
  expect(console.error).toHaveBeenCalledExactlyOnceWith(
    "plus_purchase_unknown",
    ErrorCode.NetworkError,
  );
});

it("does not wait for the button on the SDK's page for an error", async () => {
  const form = await open(async ({ draw }) => {
    await draw("card");
    await draw("error");
    return never();
  });
  await vi.waitFor(() => expect(form.errorShown()).toBe(true));
  await expect(form.outcome).resolves.toBe("unknown");
});

it("does not take a card that is drawn again for an error", async () => {
  vi.useFakeTimers();
  const form = await open(never);
  const ended = vi.fn();
  void form.outcome.then(ended);
  await form.draw("card");
  expect(form.errorShown()).toBe(false);
  await form.draw("loading");
  await vi.advanceTimersByTimeAsync(500);
  await form.draw("card");
  await vi.advanceTimersByTimeAsync(5000);
  expect(ended).not.toHaveBeenCalled();
});

it("knows whether a payment is under way or was tried", async () => {
  const form = await open(never);
  // The card is loading, which looks the same as a payment.
  await form.draw("paying");
  expect(form.payment()).toBe("none");
  await form.draw("card");
  expect(form.payment()).toBe("none");
  // A wallet sends no "submit".
  await form.draw("paying");
  expect(form.payment()).toBe("running");
  await form.draw("card");
  expect(form.payment()).toBe("tried");
});

it("counts the button to pay as a try, whatever comes of it", async () => {
  const form = await open(never);
  await form.draw("card");
  form.submit();
  expect(form.payment()).toBe("tried");
});

it("says nothing more once the form has ended", async () => {
  vi.useFakeTimers();
  const form = await open(async ({ draw }) => {
    await draw("card");
    await draw("error");
    return {};
  });
  await expect(form.outcome).resolves.toBe("done");
  await vi.advanceTimersByTimeAsync(5000);
  expect(console.error).not.toHaveBeenCalled();
});

it("counts as bought when the SDK never answers after the payment", async () => {
  const form = await open(async ({ draw }) => {
    await draw("card");
    await draw("");
    return never();
  });
  await expect(form.outcome).resolves.toBe("done");
});

it("opens no form while one that was closed is still loading", async () => {
  const first = await open(async ({ draw }) => {
    await draw("loading");
    return never();
  });
  await vi.waitFor(() => expect(sdk.purchase).toHaveBeenCalledOnce());
  first.leave();
  const second = await open(async () => ({}));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sdk.purchase).toHaveBeenCalledOnce();
  await first.draw("error");
  await expect(second.outcome).resolves.toBe("done");
});

it("does not open a form that was closed before the SDK was ready", async () => {
  const form = await open(never);
  form.leave();
  await expect(form.outcome).resolves.toBe("cancelled");
  expect(observers.size).toBe(0);
  expect(sdk.purchase).not.toHaveBeenCalled();
});

it("gives up on a new form when an earlier one never loads", async () => {
  vi.useFakeTimers();
  await open(never);
  await vi.advanceTimersByTimeAsync(0);
  const second = await open(async () => ({}));
  const refused = expect(second.outcome).rejects.toThrow("still loading");
  await vi.advanceTimersByTimeAsync(10_000);
  await refused;
  expect(sdk.purchase).toHaveBeenCalledOnce();
});
