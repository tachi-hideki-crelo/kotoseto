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
  buy,
  closePurchases,
  loadOffer,
  OfferMismatchError,
} from "../apps/web/src/lib/purchases";

const checkout: PlusCheckout = {
  userId: "user-1",
  email: "buyer@example.com",
  key: "rcb_fake",
  plan: "free",
};
const TWO_WEEKS = { period: { number: 2, unit: "week" } };
const pkg = (yen: number, { currency = "JPY", trial = null as unknown } = {}) =>
  ({
    product: {
      price: { amountMicros: yen * 1_000_000, currency },
      freeTrialPhase: trial,
    },
  }) as unknown as Package;
const offer = (monthly: Package | null, annual: Package | null) =>
  sdk.getOfferings.mockResolvedValue({ current: { monthly, annual } });

// Stands in for the element the SDK draws its form in.
let content: "" | "form" | "card" = "";
let changed = () => {};
const target = {
  hasChildNodes: () => content !== "",
  querySelector: (selector: string) =>
    selector === "iframe" && content === "card" ? {} : null,
} as unknown as HTMLElement;
async function draw(next: typeof content) {
  await Promise.resolve();
  content = next;
  changed();
}

beforeEach(() => {
  vi.resetAllMocks();
  sdk.configure.mockReturnValue(sdk);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal(
    "MutationObserver",
    class {
      constructor(callback: () => void) {
        changed = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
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
  ["another yearly price", pkg(480), pkg(480)],
  ["another currency", pkg(480, { currency: "USD" }), pkg(4800)],
  ["no yearly plan", pkg(480), null],
  [
    "another length of the trial",
    pkg(480, { trial: { period: { number: 7, unit: "day" } } }),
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

async function buyMonth() {
  const month = pkg(480);
  offer(month, pkg(4800));
  const choice = (await loadOffer(checkout)).month;
  return buy(choice, checkout.email, target);
}

it("opens the form in Japanese, in the page, with the email", async () => {
  sdk.purchase.mockResolvedValue({});
  await expect(buyMonth()).resolves.toBe("done");
  expect(sdk.purchase).toHaveBeenCalledExactlyOnceWith({
    rcPackage: expect.objectContaining({ product: expect.anything() }),
    htmlTarget: target,
    customerEmail: "buyer@example.com",
    selectedLocale: "ja",
    defaultLocale: "ja",
    skipSuccessPage: true,
  });
});

it.each([
  ["cancelled", "UserCancelledError"],
  ["already", "ProductAlreadyPurchasedError"],
] as const)(
  "answers %s, though the form is emptied first",
  async (outcome, code) => {
    sdk.purchase.mockImplementation(async () => {
      await draw("form");
      await draw("");
      throw new PurchasesError(ErrorCode[code]);
    });
    await expect(buyMonth()).resolves.toBe(outcome);
  },
);

it("passes an error on that came before the card could be entered", async () => {
  const error = new PurchasesError(ErrorCode.NetworkError);
  sdk.purchase.mockImplementation(async () => {
    await draw("form");
    await draw("");
    throw error;
  });
  await expect(buyMonth()).rejects.toBe(error);
});

it("does not know what an error after that means", async () => {
  sdk.purchase.mockImplementation(async () => {
    await draw("form");
    await draw("card");
    // The SDK's own error page, then nothing.
    await draw("form");
    await draw("");
    throw new PurchasesError(ErrorCode.NetworkError);
  });
  await expect(buyMonth()).resolves.toBe("unknown");
  expect(console.error).toHaveBeenCalledExactlyOnceWith(
    "plus_purchase_unknown",
    ErrorCode.NetworkError,
  );
});

it("counts as bought when the SDK never answers after the payment", async () => {
  sdk.purchase.mockImplementation(async () => {
    await draw("form");
    await draw("");
    await new Promise(() => {});
  });
  await expect(buyMonth()).resolves.toBe("done");
});
