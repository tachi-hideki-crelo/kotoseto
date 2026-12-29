import { expect, type Locator, type Page, test } from "@playwright/test";
import type { PlanStatus, PlusCheckout } from "../packages/shared/src/plans";
import { openSettings } from "./settings-helper";

// Needs a server with the plan limits switched on:
// E2E_PLAN_LIMITS=1 bunx playwright test e2e/plus-page.spec.ts
test.skip(
  process.env.E2E_PLAN_LIMITS !== "1",
  "プランの上限を入れたサーバーでだけ動かす",
);
// A service worker's requests would not pass through page.route.
test.use({ serviceWorkers: "block" });

const BUY = "お支払いの入力へ進む";
const PAID = "お申し込みは完了しています。反映まで数分かかることがあります";
const UNKNOWN =
  "お支払いが完了したか、確認できませんでした。数分待ってから「もう一度確かめる」を押してください。プラスにならないときは、ページを読み込み直すと、もう一度申し込めます。";
const UNPAID =
  "前の契約のお支払いを確認できていません。「お支払いと解約」で、カードの変更か解約をしてください。";
const CONFIRMING = "お支払いを確認しています…";
const CANCEL_BY =
  "更新日の前日の 22 時（日本時間）までに解約すれば、次の料金はかかりません";
const CHARGED_EARLY =
  "お支払いは、お試しや契約の期間が終わる時刻の、最大 1 時間前に行われることがあります（日付が前日になることもあります）。";
const DONE = /^プラスになりました/;
const PHONE = { width: 375, height: 812 };
const SIGN_IN = "このページを使うには、ログインしてください。";
const unauthorized = {
  status: 401,
  json: {
    json: {
      defined: false,
      code: "UNAUTHORIZED",
      status: 401,
      message: "ログインしてください",
    },
  },
};
const shots = process.env.E2E_SHOTS;
async function shot(page: Page, name: string, fullPage = true) {
  if (shots)
    await page.screenshot({
      path: `${shots}/${name}.png`,
      animations: "disabled",
      fullPage,
    });
}
/** For a page opened at 375: a phone's screen first, just as it was drawn. */
async function shotBothWidths(page: Page, name: string) {
  if (!shots) return;
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 812 });
    // Right after a resize a picture may still show the card twice.
    await page.waitForTimeout(1000);
    await shot(page, `${name}-${width}-light`, false);
  }
}
const rpc = (json: unknown) => ({ json: { json } });
const buyButton = (page: Page) =>
  page.getByRole("button", { name: BUY, exact: true });
const manageButton = (page: Page) =>
  page.getByRole("button", { name: "お支払いと解約", exact: true });
const row = (page: Page, label: string) =>
  page
    .locator(".plus-terms > div")
    .filter({ has: page.getByText(label, { exact: true }) })
    .locator("dd");

const phase = (yen: number, period: string) => ({
  period_duration: period,
  price: { amount_micros: yen * 1_000_000, currency: "JPY" },
  cycle_count: 1,
});
const product = (
  id: string,
  yen: number,
  period: string,
  trial: boolean,
  firstYen = 0,
) => ({
  identifier: id,
  product_type: "subscription",
  title: "コトセト プラス",
  description: null,
  default_purchase_option_id: "base",
  purchase_options: {
    base: {
      id: "base",
      price_id: `price-${id}`,
      base: phase(yen, period),
      trial: trial
        ? { period_duration: "P2W", price: null, cycle_count: 1 }
        : null,
      intro_price: firstYen ? phase(firstYen, period) : null,
      discount: null,
    },
  },
});

/**
 * Answers as RevenueCat, and lets nothing else leave this computer. The start
 * of a checkout says that the person has the subscription already, the only end
 * of a purchase that needs no card form; see mockCheckouts for the others.
 */
async function mockRevenueCat(
  page: Page,
  { trial = true, monthYen = 480, yearPeriod = "P1Y", firstYen = 0 } = {},
) {
  const calls: string[] = [];
  await page.route(
    ({ hostname }) => hostname !== "127.0.0.1",
    (route) => route.abort(),
  );
  await page.route("https://api.revenuecat.com/**", (route) => {
    const { pathname } = new URL(route.request().url());
    calls.push(pathname);
    const headers = { "access-control-allow-origin": "*" };
    if (pathname.endsWith("/offerings"))
      return route.fulfill({
        headers,
        json: {
          current_offering_id: "default",
          offerings: [
            {
              identifier: "default",
              description: "Plus",
              metadata: null,
              packages: [
                {
                  identifier: "$rc_monthly",
                  platform_product_identifier: "plus_month",
                },
                {
                  identifier: "$rc_annual",
                  platform_product_identifier: "plus_year",
                },
              ],
            },
          ],
        },
      });
    if (pathname.endsWith("/products"))
      return route.fulfill({
        headers,
        json: {
          product_details: [
            product("plus_month", monthYen, "P1M", trial, firstYen),
            product("plus_year", 4800, yearPeriod, trial),
          ],
        },
      });
    if (pathname.endsWith("/branding"))
      return route.fulfill({
        headers,
        json: { app_name: "コトセト", support_email: null, appearance: null },
      });
    return route.fulfill({
      status: 409,
      headers,
      json: { code: 7772, message: "Already subscribed" },
    });
  });
  return calls;
}
type Reply = { status?: number; json?: unknown };
type Checkouts = {
  start: (session: string) => Promise<Reply | undefined>;
  complete: (session: string) => Promise<Reply | undefined>;
  status: (session: string) => string | Reply;
};
/**
 * Lets the real SDK go through its whole purchase: a stand-in for Stripe's
 * script, whose card is always complete, and a session of its own for every
 * checkout. Returns what was asked, in order, as "complete session-1".
 */
async function mockCheckouts(page: Page, answers: Partial<Checkouts> = {}) {
  const asked: string[] = [];
  let sessions = 0;
  await page.route("https://js.stripe.com/**", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `
        const create = (type) => {
          const listeners = {};
          if (type === "expressCheckout")
            window.payByWallet = () => listeners.confirm({
              expressPaymentType: "apple_pay",
              billingDetails: { email: "buyer@example.com" },
            });
          let frame;
          return {
            // As Stripe does it: found in the whole page, and whatever was
            // there is replaced.
            mount(selector) {
              const box = document.querySelector(selector);
              if (!box) throw new Error("applies to no DOM elements");
              frame = document.createElement("iframe");
              box.replaceChildren(frame);
              setTimeout(() => {
                listeners.ready?.({});
                if (type === "payment") listeners.change?.({
                  complete: true,
                  value: { type: "card", billingDetails: { address: { country: "JP" } } },
                });
              });
            },
            on(name, listener) { listeners[name] = listener; },
            update() {},
            destroy() { frame?.remove(); },
          };
        };
        window.Stripe = () => ({
          elements: () => ({ create, update() {}, submit: async () => ({}) }),
          createConfirmationToken: async () => ({ confirmationToken: { id: "token" } }),
          confirmSetup: async () => window.refuseCard
            ? { error: { type: "card_error", code: "card_declined", message: "declined" } }
            : {},
          confirmPayment: async () => ({}),
        });`,
    }),
  );
  await page.route(
    "https://api.revenuecat.com/rcbilling/v1/checkout/**",
    async (route) => {
      const path = new URL(route.request().url()).pathname.split("/").slice(4);
      const headers = { "access-control-allow-origin": "*" };
      if (path[0] === "start") {
        const session = `session-${++sessions}`;
        const { product_id } = route.request().postDataJSON();
        asked.push(`start ${session} ${product_id}`);
        const reply = await answers.start?.(session);
        return route.fulfill({
          headers,
          json: {
            operation_session_id: session,
            management_url: "https://manage.example/contract",
            gateway_params: {
              stripe_account_id: "acct_fake",
              publishable_api_key: "pk_test_fake",
              elements_configuration: {
                mode: "setup",
                payment_method_types: ["card"],
                setup_future_usage: "off_session",
                currency: "jpy",
              },
            },
          },
          ...reply,
        });
      }
      const [session, action = "status"] = path;
      asked.push(`${action} ${session}`);
      if (action === "complete") {
        const reply = await answers.complete?.(session);
        return route.fulfill({
          headers,
          json: {
            operation_session_id: session,
            gateway_params: { client_secret: "seti_fake" },
          },
          ...reply,
        });
      }
      const status = answers.status?.(session) ?? "succeeded";
      return route.fulfill({
        headers,
        ...(typeof status === "string"
          ? {
              json: {
                operation: {
                  status,
                  is_expired: false,
                  error: null,
                  store_transaction_identifier: "transaction",
                  product_identifier: "plus_month",
                  purchase_date: "2027-01-01T00:00:00Z",
                },
              },
            }
          : status),
      });
    },
  );
  return asked;
}
// The button to pay in the SDK's own form.
const payButton = (page: Page) => page.getByTestId("PayButton");
function gate() {
  let open = () => {};
  const passed = new Promise<undefined>((resolve) => {
    open = () => resolve(undefined);
  });
  return { open, passed };
}
// What a test does in place of RevenueCat's payment form, by its number.
type FakeForm = {
  enterCard: () => void;
  leaveCard: () => void;
  submit: () => void;
  pay: () => void;
  finish: () => void;
  fail: (code: number) => void;
};
/** Serves a small stand-in for the SDK, whose forms the test itself ends. */
async function fakeSdk(page: Page) {
  await page.route(
    ({ hostname }) => hostname !== "127.0.0.1",
    (route) => route.abort(),
  );
  await page.route("**/assets/Purchases*.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `
        export const ErrorCode = { UserCancelledError: 1, ProductAlreadyPurchasedError: 6 };
        export class PurchasesError extends Error {
          constructor(errorCode) { super("fake"); this.errorCode = errorCode; }
        }
        const pkg = (yen, unit) => ({ product: {
          period: { number: 1, unit },
          price: { amountMicros: yen * 1000000, currency: "JPY" }, freeTrialPhase: null } });
        window.forms = [];
        const purchase = ({ htmlTarget }) => new Promise((resolve, reject) => {
          const form = document.createElement("form");
          form.onsubmit = (event) => event.preventDefault();
          htmlTarget.append(form);
          const empty = () => { htmlTarget.innerHTML = ""; };
          window.forms.push({
            enterCard: () => {
              form.innerHTML = '<div id="payment-element"><iframe></iframe></div>';
            },
            submit: () => form.requestSubmit(),
            pay: () => {
              form.insertAdjacentHTML("beforeend", '<div class="rcb-modal-loader"></div>');
            },
            leaveCard: () => form.querySelector("iframe").remove(),
            finish: () => { empty(); resolve({}); },
            // As the real one: its own page first, and the promise is
            // rejected only when that page's button is pressed.
            fail: (code) => {
              htmlTarget.innerHTML = "<p>エラー</p><button>エラーを閉じる</button>";
              htmlTarget.querySelector("button").onclick = () => {
                empty();
                reject(new PurchasesError(code));
              };
            },
          });
        });
        export const Purchases = { configure: () => ({
          close() {}, purchase,
          getOfferings: async () => ({ current: { monthly: pkg(480, "month"), annual: pkg(4800, "year") } }),
        }) };`,
    }),
  );
}
const inForm = (page: Page, number: number, act: (form: FakeForm) => void) =>
  page.evaluate(`(${act.toString()})(window.forms[${number}])`);
/** Opens the form once more and waits for it. */
async function openForm(page: Page, number: number) {
  await buyButton(page).click();
  await page.waitForFunction(`window.forms.length === ${number + 1}`);
}
const closeForm = (page: Page) =>
  page.getByRole("button", { name: "購入をやめる", exact: true }).click();
const closeError = (page: Page) =>
  page.getByRole("button", { name: "エラーを閉じる", exact: true }).click();
/** The page comes back as it was left, by the Back button of the browser. */
const restorePage = (page: Page) =>
  page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    ),
  );
const loadingForm = (page: Page) =>
  page.locator(".plus-checkout").getByText("読み込み中…", { exact: true });
const formOpened = (calls: string[]) =>
  calls.some((path) => path.endsWith("/checkout/start"));

/** Answers plan.refresh in turn, the last answer for good. */
async function mockRefresh(
  page: Page,
  answers: ("free" | "plus" | "unpaid" | "fail" | "limit")[],
) {
  const count = { refreshes: 0 };
  await page.route("**/api/rpc/plan/refresh", (route) => {
    const answer = answers[Math.min(count.refreshes++, answers.length - 1)];
    if (answer === "limit")
      return route.fulfill({
        status: 429,
        json: {
          json: {
            defined: false,
            code: "TOO_MANY_REQUESTS",
            status: 429,
            message: "購入の状態の確認が続いています。",
          },
        },
      });
    return answer === "fail"
      ? route.fulfill({
          status: 503,
          json: {
            json: {
              defined: false,
              code: "SERVICE_UNAVAILABLE",
              status: 503,
              message: "購入の状態を確認できませんでした。",
            },
          },
        })
      : route.fulfill(
          rpc({
            plan: answer === "plus" ? "plus" : "free",
            unpaid: answer === "unpaid",
          }),
        );
  });
  return count;
}
async function mockCheckout(page: Page, checkout: Partial<PlusCheckout>) {
  await page.route("**/api/rpc/plan/checkout", async (route) => {
    const body = (await (await route.fetch()).json()) as { json: PlusCheckout };
    await route.fulfill(rpc({ ...body.json, ...checkout }));
  });
}
async function mockStatus(page: Page, status: () => Partial<PlanStatus>) {
  await page.route("**/api/rpc/plan/status", async (route) => {
    const body = (await (await route.fetch()).json()) as { json: PlanStatus };
    await route.fulfill(rpc({ ...body.json, ...status() }));
  });
}
async function signIn(page: Page, user = "demo-owner") {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: user,
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}
/** As when the person comes back from another app or tab. */
const comeBack = (page: Page) =>
  page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
  );
async function openPlan(page: Page) {
  await page.goto("/");
  const dialog = await openSettings(page);
  await dialog.getByRole("button", { name: "プラン", exact: true }).click();
  await expect(dialog.locator(".plan-current")).toBeVisible();
  return dialog;
}

test.beforeEach(({ page }) => signIn(page));
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

test("the terms follow the period, with the dates in Japan", async ({
  page,
}) => {
  // Already the 18th in Japan. The trial ends on 1 February there.
  await page.clock.setFixedTime("2027-01-17T15:30:00.000Z");
  await mockRevenueCat(page);
  await page.goto("/plus");
  await expect(row(page, "内容")).toHaveText("コトセト プラス（月払い）");
  await expect(row(page, "値段")).toHaveText("月 ¥480（税込）");
  await expect(row(page, "お試し")).toHaveText(
    "14 日間無料。2027年1月31日の 22 時（日本時間）までに解約すれば、料金はかかりません",
  );
  await expect(row(page, "支払いの時期")).toHaveText(
    `お試しが終わる 2027年2月1日 に最初のお支払い。その後は、解約するまで、毎月、自動で更新されます。${CHARGED_EARLY}`,
  );
  await expect(row(page, "提供の時期")).toContainText("すぐに使えます");
  await expect(row(page, "解約")).toContainText("手数料はかかりません");
  await expect(row(page, "解約")).toContainText(CANCEL_BY);
  await expect(row(page, "返金")).toHaveText(
    "途中で解約しても、日割りの返金はありません",
  );
  await expect(
    page.getByRole("navigation", { name: "規約とポリシー" }).getByRole("link"),
  ).toHaveText([
    "利用規約",
    "プライバシーポリシー",
    "特定商取引法に基づく表記",
  ]);
  await page.getByRole("radio", { name: /年払い/ }).check();
  await expect(row(page, "内容")).toHaveText("コトセト プラス（年払い）");
  await expect(row(page, "値段")).toHaveText("年 ¥4,800（税込）");
  await expect(row(page, "支払いの時期")).toHaveText(
    `お試しが終わる 2027年2月1日 に最初のお支払い。その後は、解約するまで、毎年、自動で更新されます。${CHARGED_EARLY}`,
  );
});

test("a person who has used the trial pays today", async ({ page }) => {
  await mockRevenueCat(page, { trial: false });
  await page.goto("/plus");
  await expect(row(page, "支払いの時期")).toHaveText(
    `今日が最初のお支払いです。その後は、解約するまで、毎月、自動で更新されます。${CHARGED_EARLY}`,
  );
  await expect(row(page, "お試し")).toHaveCount(0);
  await expect(row(page, "提供の時期")).toContainText("すぐに使えます");
  await expect(row(page, "解約")).toContainText("手数料はかかりません");
  await expect(row(page, "解約")).toContainText(CANCEL_BY);
  await page.getByRole("radio", { name: /年払い/ }).check();
  await expect(row(page, "支払いの時期")).toHaveText(
    `今日が最初のお支払いです。その後は、解約するまで、毎年、自動で更新されます。${CHARGED_EARLY}`,
  );
});

for (const [name, offer] of [
  ["price", { monthYen: 500 }],
  ["billing period", { yearPeriod: "P1M" }],
  ["price at first", { firstYen: 100 }],
] as const)
  test(`another ${name} at RevenueCat is not sold`, async ({ page }) => {
    await mockRevenueCat(page, offer);
    await page.goto("/plus");
    await expect(page.getByRole("alert")).toContainText("準備中");
    await expect(buyButton(page)).toHaveCount(0);
  });

test("bought in another tab, the form does not open", async ({ page }) => {
  const calls = await mockRevenueCat(page);
  const count = await mockRefresh(page, ["plus"]);
  await page.goto("/plus");
  // Two clicks before the page can draw anything.
  await buyButton(page).evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(
    page.getByText("すでにプラスです", { exact: true }),
  ).toBeVisible();
  await expect(buyButton(page)).toHaveCount(0);
  expect(formOpened(calls)).toBe(false);
  expect(count.refreshes).toBe(1);
});

test("on Plus by the second look, the form does not open", async ({ page }) => {
  const calls = await mockRevenueCat(page);
  await mockRefresh(page, ["free"]);
  await page.goto("/plus");
  await expect(buyButton(page)).toBeVisible();
  await mockCheckout(page, { plan: "plus" });
  await buyButton(page).click();
  await expect(
    page.getByText("すでにプラスです", { exact: true }),
  ).toBeVisible();
  expect(formOpened(calls)).toBe(false);
});

test("a trial that was used meanwhile is not promised any more", async ({
  page,
}) => {
  await mockRevenueCat(page);
  await mockRefresh(page, ["free"]);
  await page.goto("/plus");
  await expect(row(page, "お試し")).toBeVisible();
  const calls = await mockRevenueCat(page, { trial: false });
  await buyButton(page).click();
  await expect(page.getByRole("alert")).toHaveText(
    "お申し込みの内容が変わりました。確かめてから、もう一度押してください。",
  );
  await expect(row(page, "お試し")).toHaveCount(0);
  await expect(row(page, "支払いの時期")).toContainText(
    "今日が最初のお支払いです",
  );
  await expect(page.locator(".plus-checkout")).toHaveCount(0);
  expect(formOpened(calls)).toBe(false);
  await buyButton(page).click();
  await expect(page.locator(".plus-checkout")).toBeVisible();
});

for (const [name, answer, shown] of [
  ["session", unauthorized, SIGN_IN],
  ["sale", rpc(null), "今は購入できません"],
] as const)
  test(`the form does not open once the ${name} has ended`, async ({
    page,
  }) => {
    const calls = await mockRevenueCat(page);
    await mockRefresh(page, ["free"]);
    await page.goto("/plus");
    await expect(buyButton(page)).toBeVisible();
    const products = gate();
    let asked = false;
    await page.route(
      "https://api.revenuecat.com/**/products*",
      async (route) => {
        asked = true;
        await products.passed;
        await route.fallback();
      },
    );
    await buyButton(page).click();
    await expect.poll(() => asked).toBe(true);
    // It ends at the last moment, and coming back to the page finds it out.
    await page.route("**/api/rpc/plan/checkout", (route) =>
      route.fulfill(answer),
    );
    await comeBack(page);
    await page.waitForTimeout(500);
    products.open();
    await expect(page.getByText(shown, { exact: true })).toBeVisible();
    await page.waitForTimeout(1000);
    await expect(page.locator(".plus-checkout")).toHaveCount(0);
    expect(formOpened(calls)).toBe(false);
  });

test("a failed check does not open the form, and can be tried again", async ({
  page,
}) => {
  const calls = await mockRevenueCat(page);
  await mockRefresh(page, ["fail", "free"]);
  await page.goto("/plus");
  await buyButton(page).click();
  await expect(page.getByRole("alert")).toHaveText(
    "購入の状態を確認できませんでした。",
  );
  expect(formOpened(calls)).toBe(false);
  await buyButton(page).click();
  await expect(page.locator(".plus-checkout")).toBeVisible();
  await expect.poll(() => formOpened(calls)).toBe(true);
});

test("another person signed in by now does not buy for the first", async ({
  page,
}) => {
  const calls = await mockRevenueCat(page);
  await mockRefresh(page, ["free"]);
  await page.goto("/plus");
  await expect(buyButton(page)).toBeVisible();
  await mockCheckout(page, { userId: "somebody-else" });
  await buyButton(page).click();
  await expect
    .poll(() => calls.some((path) => path.includes("somebody-else")))
    .toBe(true);
  await expect(buyButton(page)).toBeEnabled();
  await expect(page.locator(".plus-checkout")).toHaveCount(0);
  expect(formOpened(calls)).toBe(false);
});

test("the form can be left before paying", async ({ page }) => {
  await mockRevenueCat(page);
  // The form stays in its loading state.
  await page.route("**/checkout/start", () => {});
  await mockRefresh(page, ["free"]);
  await page.goto("/plus");
  await buyButton(page).click();
  const form = page.locator(".plus-checkout");
  await expect(form.locator(".rcb-ui-container")).toBeVisible();
  // The form's own layout takes its height from the page.
  expect((await form.boundingBox())?.height).toBeGreaterThan(600);
  await expect(page.getByRole("radio", { name: /年払い/ })).toBeDisabled();
  await expect(form).toBeInViewport({ ratio: 0.5 });
  await closeForm(page);
  await expect(form).toHaveCount(0);
  await expect(buyButton(page)).toBeEnabled();
});

test("after a purchase no button to buy comes back", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await fakeSdk(page);
  const count = await mockRefresh(page, [
    "free",
    "free",
    "fail",
    "free",
    "free",
    "free",
    "fail",
    "plus",
  ]);
  await page.goto("/plus");
  await openForm(page, 0);
  await inForm(page, 0, (form) => form.enterCard());
  await inForm(page, 0, (form) => form.finish());
  await expect(page.getByText(CONFIRMING, { exact: true })).toBeVisible();
  await expect(page.locator(".plus-checkout")).toHaveCount(0);
  await expect(buyButton(page)).toHaveCount(0);
  await expect(page.getByText(PAID, { exact: true })).toBeVisible({
    timeout: 15000,
  });
  // The check before buying and five after it: within the server's limit.
  expect(count.refreshes).toBe(6);
  await expect(buyButton(page)).toHaveCount(0);
  await shotBothWidths(page, "waiting");
  const again = page.getByRole("button", {
    name: "もう一度確かめる",
    exact: true,
  });
  await again.click();
  await expect.poll(() => count.refreshes).toBe(7);
  await expect(page.getByText(PAID, { exact: true })).toBeVisible();
  await expect(buyButton(page)).toHaveCount(0);
  await again.click();
  await expect(page.getByText(/^プラスになりました/)).toBeVisible();
  await expect(buyButton(page)).toHaveCount(0);
});

test("a payment that went through makes the person Plus", async ({ page }) => {
  await fakeSdk(page);
  const count = await mockRefresh(page, ["free", "free", "plus"]);
  await page.goto("/plus");
  await openForm(page, 0);
  await inForm(page, 0, (form) => form.enterCard());
  await inForm(page, 0, (form) => form.finish());
  await expect(page.getByText(CONFIRMING, { exact: true })).toBeVisible();
  await expect(page.getByText(DONE)).toBeVisible();
  await expect(buyButton(page)).toHaveCount(0);
  expect(count.refreshes).toBe(3);
});

test("a payment still counts after its form was closed", async ({ page }) => {
  await fakeSdk(page);
  await mockRefresh(page, ["free", "free", "plus"]);
  await page.goto("/plus");
  await openForm(page, 0);
  await inForm(page, 0, (form) => form.enterCard());
  await closeForm(page);
  await expect(buyButton(page)).toBeEnabled();
  await inForm(page, 0, (form) => form.finish());
  await expect(page.getByText(CONFIRMING, { exact: true })).toBeVisible();
  await expect(buyButton(page)).toHaveCount(0);
  await expect(page.getByText(DONE)).toBeVisible();
});

test("an error before the card could be entered is a failure", async ({
  page,
}) => {
  await fakeSdk(page);
  const count = await mockRefresh(page, ["free"]);
  await page.goto("/plus");
  await openForm(page, 0);
  await inForm(page, 0, (form) => form.fail(10));
  await closeError(page);
  await expect(page.getByRole("alert")).toHaveText(
    "購入の手続きを完了できませんでした。時間をおいてページを読み込み直し、もう一度お試しください。",
  );
  await expect(buyButton(page)).toBeEnabled();
  expect(count.refreshes).toBe(1);
});

test("after the card was entered an error may still be a payment", async ({
  page,
}) => {
  await fakeSdk(page);
  await mockRefresh(page, ["free", "free", "plus"]);
  await page.goto("/plus");
  await openForm(page, 0);
  await inForm(page, 0, (form) => form.enterCard());
  await inForm(page, 0, (form) => form.fail(10));
  await expect(page.getByText(CONFIRMING, { exact: true })).toBeVisible();
  await expect(buyButton(page)).toHaveCount(0);
  await expect(page.getByText(DONE)).toBeVisible();
});

test("the button above the SDK's error page does not sell again", async ({
  page,
}) => {
  await fakeSdk(page);
  await mockRefresh(page, ["free", "free", "plus"]);
  await page.goto("/plus");
  await openForm(page, 0);
  await inForm(page, 0, (form) => form.enterCard());
  // At once, before the page can be sure that it is the error page.
  await page.evaluate(`
    window.forms[0].fail(10);
    [...document.querySelectorAll("button")]
      .find((button) => button.textContent === "購入をやめる").click();`);
  await expect(page.getByText(CONFIRMING, { exact: true })).toBeVisible();
  await expect(buyButton(page)).toHaveCount(0);
  await expect(page.getByText(DONE)).toBeVisible();
});

test("a card form that is drawn again is not an error", async ({ page }) => {
  await fakeSdk(page);
  const count = await mockRefresh(page, ["free"]);
  await page.goto("/plus");
  await openForm(page, 0);
  await inForm(page, 0, (form) => form.enterCard());
  await inForm(page, 0, (form) => form.leaveCard());
  await page.waitForTimeout(300);
  await inForm(page, 0, (form) => form.enterCard());
  await page.waitForTimeout(2000);
  await expect(page.locator(".plus-checkout")).toBeVisible();
  await closeForm(page);
  await expect(buyButton(page)).toBeEnabled();
  expect(count.refreshes).toBe(1);
});

for (const [answer, name, text] of [
  ["plus", "Plus", DONE],
  ["unpaid", "a renewal that is not paid", UNPAID],
  ["fail", "no answer", UNKNOWN],
] as const)
  test(`a form left after the card was sent finds ${name}`, async ({
    page,
  }) => {
    await fakeSdk(page);
    const count = await mockRefresh(page, ["free", "free", answer]);
    await page.goto("/plus");
    await openForm(page, 0);
    await inForm(page, 0, (form) => form.enterCard());
    await inForm(page, 0, (form) => form.submit());
    await closeForm(page);
    await expect(page.getByText(CONFIRMING, { exact: true })).toBeVisible();
    await expect(buyButton(page)).toHaveCount(0);
    await expect(page.getByText(text)).toBeVisible();
    await expect(buyButton(page)).toHaveCount(0);
    expect(count.refreshes).toBe(3);
  });

test("a purchase that ends during that check is not lost", async ({ page }) => {
  await fakeSdk(page);
  await mockRefresh(page, ["free"]);
  await page.goto("/plus");
  await openForm(page, 0);
  await inForm(page, 0, (form) => form.enterCard());
  await inForm(page, 0, (form) => form.submit());
  await closeForm(page);
  await expect(page.getByText(CONFIRMING, { exact: true })).toBeVisible();
  await inForm(page, 0, (form) => form.finish());
  await expect(page.getByText(PAID, { exact: true })).toBeVisible({
    timeout: 15000,
  });
  await expect(buyButton(page)).toHaveCount(0);
});

for (const [name, pay] of [
  ["by card", (page: Page) => payButton(page).click()],
  [
    "by a wallet",
    async (page: Page) => {
      await expect(payButton(page)).toBeEnabled();
      await page.evaluate("void window.payByWallet()");
    },
  ],
] as const)
  test(`a form left during a payment ${name} does not sell again`, async ({
    page,
  }) => {
    await mockRevenueCat(page);
    // The connection is lost during the confirmation, in the real SDK's form.
    const lost = gate();
    const asked = await mockCheckouts(page, { complete: () => lost.passed });
    const count = await mockRefresh(page, ["free"]);
    await page.goto("/plus");
    await buyButton(page).click();
    await pay(page);
    await expect.poll(() => asked).toContain("complete session-1");
    await closeForm(page);
    await expect(page.getByText(CONFIRMING, { exact: true })).toBeVisible();
    await expect(page.getByText(UNKNOWN, { exact: true })).toBeVisible({
      timeout: 15000,
    });
    await expect(buyButton(page)).toHaveCount(0);
    expect(count.refreshes).toBe(4);
    // It went through after all.
    lost.open();
    await expect(page.getByText(PAID, { exact: true })).toBeVisible();
    await expect(buyButton(page)).toHaveCount(0);
  });

test("an error at the end of that check does not sell again", async ({
  page,
}) => {
  await fakeSdk(page);
  let refreshes = 0;
  const last = gate();
  await page.route("**/api/rpc/plan/refresh", async (route) => {
    if (++refreshes === 4) await last.passed;
    await route.fulfill(rpc({ plan: "free", unpaid: false }));
  });
  await page.goto("/plus");
  await openForm(page, 0);
  await inForm(page, 0, (form) => form.enterCard());
  await inForm(page, 0, (form) => form.pay());
  await closeForm(page);
  await expect(page.getByText(CONFIRMING, { exact: true })).toBeVisible();
  // Even for a moment.
  await page.evaluate((text) => {
    new MutationObserver(() => {
      for (const { textContent } of document.querySelectorAll("button"))
        if (textContent === text) document.title = "sold again";
    }).observe(document.body, { childList: true, subtree: true });
  }, BUY);
  await expect.poll(() => refreshes).toBe(4);
  await inForm(page, 0, (form) => form.fail(10));
  last.open();
  await expect(page.getByText(UNKNOWN, { exact: true })).toBeVisible();
  // Until the page is sure that it is the SDK's page for an error.
  await page.waitForTimeout(1500);
  await expect(page.getByText(UNKNOWN, { exact: true })).toBeVisible();
  await expect(page).not.toHaveTitle("sold again");
});

test("the button comes back after a card that was refused", async ({
  page,
}) => {
  await mockRevenueCat(page);
  const asked = await mockCheckouts(page);
  const count = await mockRefresh(page, ["free"]);
  await page.goto("/plus");
  await page.evaluate("window.refuseCard = true");
  await buyButton(page).click();
  await payButton(page).click();
  await expect.poll(() => asked).toContain("complete session-1");
  await expect(payButton(page)).toBeEnabled();
  await closeForm(page);
  await expect(page.getByText(CONFIRMING, { exact: true })).toBeVisible();
  await expect(buyButton(page)).toBeEnabled({ timeout: 15000 });
  expect(count.refreshes).toBe(4);
});

// Two refused cards take 8 of the 10 checks a minute that the server allows.
test("the limit of the checks is waited for, not taken for an unknown payment", async ({
  page,
}) => {
  await fakeSdk(page);
  const count = await mockRefresh(page, ["free", "free", "limit", "free"]);
  await page.goto("/plus");
  await openForm(page, 0);
  await inForm(page, 0, (form) => form.enterCard());
  await inForm(page, 0, (form) => form.submit());
  await closeForm(page);
  await expect.poll(() => count.refreshes).toBe(3);
  await page.waitForTimeout(1000);
  await expect(page.getByText(CONFIRMING, { exact: true })).toBeVisible();
  await expect(buyButton(page)).toBeEnabled({ timeout: 25000 });
  expect(count.refreshes).toBe(5);
});

test("the page says that the form is loading until it has something", async ({
  page,
}) => {
  await mockRevenueCat(page);
  const branding = gate();
  await page.route("https://api.revenuecat.com/**/branding", async (route) => {
    await branding.passed;
    await route.fallback();
  });
  await page.route("**/checkout/start", () => {});
  await mockRefresh(page, ["free"]);
  await page.goto("/plus");
  await buyButton(page).click();
  await expect(loadingForm(page)).toBeVisible();
  await shot(page, "form-loading-1440-light", false);
  branding.open();
  await expect(page.locator(".plus-checkout .rcb-ui-container")).toBeVisible();
  await expect(loadingForm(page)).toHaveCount(0);
});

test("an unknown payment that stays unknown leaves no button to buy", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await fakeSdk(page);
  const count = await mockRefresh(page, ["free"]);
  await page.goto("/plus");
  await openForm(page, 0);
  await inForm(page, 0, (form) => form.enterCard());
  await inForm(page, 0, (form) => form.fail(10));
  const unknown = page.getByText(UNKNOWN, { exact: true });
  await expect(unknown).toBeVisible({ timeout: 15000 });
  expect(count.refreshes).toBe(6);
  await shotBothWidths(page, "unknown");
  await page
    .getByRole("button", { name: "もう一度確かめる", exact: true })
    .click();
  await expect.poll(() => count.refreshes).toBe(7);
  await expect(unknown).toBeVisible();
  await expect(page.getByText(PAID, { exact: true })).toHaveCount(0);
  await expect(buyButton(page)).toHaveCount(0);
  await page.reload();
  await expect(buyButton(page)).toBeEnabled();
});

test("an unknown end of a closed form also closes the next one", async ({
  page,
}) => {
  await fakeSdk(page);
  await mockRefresh(page, ["free", "free", "free", "plus"]);
  await page.goto("/plus");
  await openForm(page, 0);
  await inForm(page, 0, (form) => form.enterCard());
  await closeForm(page);
  await openForm(page, 1);
  await inForm(page, 0, (form) => form.fail(10));
  await expect(page.getByText(CONFIRMING, { exact: true })).toBeVisible();
  await expect(page.locator(".plus-checkout")).toHaveCount(0);
  await expect(buyButton(page)).toHaveCount(0);
  await expect(page.getByText(DONE)).toBeVisible();
});

test("a sure payment replaces an unknown one", async ({ page }) => {
  await fakeSdk(page);
  await mockRefresh(page, ["free"]);
  await page.goto("/plus");
  await openForm(page, 0);
  await inForm(page, 0, (form) => form.enterCard());
  await closeForm(page);
  await openForm(page, 1);
  await inForm(page, 0, (form) => form.fail(10));
  await expect(page.getByText(UNKNOWN, { exact: true })).toBeVisible({
    timeout: 15000,
  });
  await inForm(page, 1, (form) => form.finish());
  await expect(page.getByText(PAID, { exact: true })).toBeVisible();
  await expect(page.getByText(UNKNOWN, { exact: true })).toHaveCount(0);
});

test("the end of the sale does not hide a purchase", async ({ page }) => {
  await fakeSdk(page);
  let answer: "free" | "plus" = "free";
  await page.route("**/api/rpc/plan/refresh", (route) =>
    route.fulfill(rpc({ plan: answer, unpaid: false })),
  );
  await page.goto("/plus");
  await openForm(page, 0);
  await inForm(page, 0, (form) => form.enterCard());
  let reads = 0;
  await page.route("**/api/rpc/plan/checkout", (route) => {
    reads++;
    return route.fulfill(rpc(null));
  });
  await comeBack(page);
  await expect.poll(() => reads).toBe(1);
  await expect(page.locator(".plus-checkout")).toBeVisible();
  await inForm(page, 0, (form) => form.finish());
  await comeBack(page);
  await expect.poll(() => reads).toBe(2);
  await expect(page.getByText(CONFIRMING, { exact: true })).toBeVisible();
  answer = "plus";
  await expect(page.getByText(DONE)).toBeVisible();
  await expect(page.getByText("今は購入できません")).toHaveCount(0);
});

test("the end of the sale takes the button away", async ({ page }) => {
  await fakeSdk(page);
  await mockRefresh(page, ["free"]);
  await page.goto("/plus");
  await expect(buyButton(page)).toBeVisible();
  await page.route("**/api/rpc/plan/checkout", (route) =>
    route.fulfill(rpc(null)),
  );
  await buyButton(page).click();
  await expect(
    page.getByText("今は購入できません", { exact: true }),
  ).toBeVisible();
  await expect(buyButton(page)).toHaveCount(0);
});

test("a renewal that is not paid has to be settled first", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const calls = await mockRevenueCat(page);
  const count = await mockRefresh(page, ["unpaid"]);
  await page.route("**/api/rpc/plan/manage", (route) =>
    route.fulfill(rpc({ url: "https://manage.example/contract" })),
  );
  await page.goto("/plus");
  await buyButton(page).click();
  await expect(page.getByText(UNPAID, { exact: true })).toBeVisible();
  await expect(buyButton(page)).toHaveCount(0);
  await shotBothWidths(page, "unpaid");
  // It may have been settled on the page for the contract.
  await restorePage(page);
  await buyButton(page).click();
  await expect(page.getByText(UNPAID, { exact: true })).toBeVisible();
  expect(count.refreshes).toBe(2);
  expect(formOpened(calls)).toBe(false);
  await page.route("https://manage.example/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "contract" }),
  );
  await manageButton(page).click();
  await expect(page).toHaveURL("https://manage.example/contract");
});

test("subscribed already, but not paid", async ({ page }) => {
  await mockRevenueCat(page);
  await mockRefresh(page, ["free", "unpaid", "free"]);
  await page.goto("/plus");
  await buyButton(page).click();
  await page.locator(".plus-checkout").getByRole("button").click();
  await expect(page.getByText(UNPAID, { exact: true })).toBeVisible();
  await expect(manageButton(page)).toBeVisible();
  await expect(buyButton(page)).toHaveCount(0);
  await restorePage(page);
  await buyButton(page).click();
  await expect(page.locator(".plus-checkout")).toBeVisible();
});

test("subscribed already, but still free, is no payment to confirm", async ({
  page,
}) => {
  await mockRevenueCat(page);
  await mockRefresh(page, ["free"]);
  await page.goto("/plus");
  await buyButton(page).click();
  await page.locator(".plus-checkout").getByRole("button").click();
  await expect(page.getByText(UNKNOWN, { exact: true })).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByText(PAID, { exact: true })).toHaveCount(0);
  await expect(buyButton(page)).toHaveCount(0);
});

test("a session that ended does not hide a purchase", async ({ page }) => {
  await fakeSdk(page);
  await mockRefresh(page, ["free", "fail", "fail", "fail", "plus"]);
  await page.goto("/plus");
  await openForm(page, 0);
  await inForm(page, 0, (form) => form.enterCard());
  let reads = 0;
  await page.route("**/api/rpc/plan/checkout", (route) => {
    reads++;
    return route.fulfill(unauthorized);
  });
  await comeBack(page);
  await expect.poll(() => reads).toBe(1);
  await page.waitForTimeout(300);
  await expect(page.locator(".plus-checkout")).toBeVisible();
  await inForm(page, 0, (form) => form.finish());
  await expect(page.getByText(CONFIRMING, { exact: true })).toBeVisible();
  await comeBack(page);
  await expect.poll(() => reads).toBe(2);
  await expect(page.getByText(DONE)).toBeVisible();
  await expect(page.getByText(SIGN_IN, { exact: true })).toHaveCount(0);
});

test("before the form a session that ended asks to sign in", async ({
  page,
}) => {
  await fakeSdk(page);
  await page.goto("/plus");
  await expect(buyButton(page)).toBeVisible();
  await page.route("**/api/rpc/plan/checkout", (route) =>
    route.fulfill(unauthorized),
  );
  await comeBack(page);
  await expect(page.getByText(SIGN_IN, { exact: true })).toBeVisible();
  await expect(buyButton(page)).toHaveCount(0);
});

test("a form closed while it loads leaves the next one its own session", async ({
  page,
}) => {
  await mockRevenueCat(page);
  const first = gate();
  const asked = await mockCheckouts(page, {
    start: async (session) =>
      session === "session-1" ? first.passed : undefined,
  });
  await mockRefresh(page, ["free", "free", "plus"]);
  await page.goto("/plus");
  await buyButton(page).click();
  await expect.poll(() => asked.length).toBe(1);
  await closeForm(page);
  await page.getByRole("radio", { name: /年払い/ }).check();
  await buyButton(page).click();
  await expect(page.locator(".plus-checkout")).toBeVisible();
  await page.waitForTimeout(500);
  // The first one, once loaded, would put its card in the place of the second.
  expect(asked).toHaveLength(1);
  await expect(loadingForm(page)).toBeVisible();
  first.open();
  await expect(payButton(page)).toBeEnabled();
  await payButton(page).click();
  await expect(page.getByText(DONE)).toBeVisible();
  expect(asked).toEqual([
    "start session-1 plus_month",
    "start session-2 plus_year",
    "complete session-2",
    "status session-2",
  ]);
});

test("a payment under way is followed after its form was left", async ({
  page,
}) => {
  await mockRevenueCat(page);
  let status = "in_progress";
  const asked = await mockCheckouts(page, { status: () => status });
  await mockRefresh(page, [
    // Before the form and three times after it.
    ...Array<"free">(4).fill("free"),
    "plus",
  ]);
  await page.goto("/plus");
  await buyButton(page).click();
  await payButton(page).click();
  await expect.poll(() => asked).toContain("status session-1");
  await closeForm(page);
  await expect(page.getByText(UNKNOWN, { exact: true })).toBeVisible({
    timeout: 15000,
  });
  status = "succeeded";
  await expect(page.getByText(PAID, { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "もう一度確かめる", exact: true })
    .click();
  await expect(page.getByText(DONE)).toBeVisible();
});

test("the SDK's own error page after a payment is noticed", async ({
  page,
}) => {
  await mockRevenueCat(page);
  await mockCheckouts(page, { status: () => ({ status: 500, json: {} }) });
  await mockRefresh(page, ["free", "free", "plus"]);
  await page.goto("/plus");
  await buyButton(page).click();
  await payButton(page).click();
  await expect(page.getByText(CONFIRMING, { exact: true })).toBeVisible();
  await expect(buyButton(page)).toHaveCount(0);
  await expect(page.getByText(DONE)).toBeVisible();
});

test("on Plus, signed out or while not on sale there is nothing to buy", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  const calls = await mockRevenueCat(page);
  await mockCheckout(page, { plan: "plus" });
  await page.goto("/plus");
  await expect(
    page.getByText("すでにプラスです", { exact: true }),
  ).toBeVisible();
  await expect(buyButton(page)).toHaveCount(0);
  await expect(
    page.getByText("今のプランは、「設定」→「プラン」で確かめられます。", {
      exact: true,
    }),
  ).toBeVisible();
  await shotBothWidths(page, "already");
  await page.unroute("**/api/rpc/plan/checkout");
  await page.route("**/api/rpc/plan/checkout", (route) =>
    route.fulfill(rpc(null)),
  );
  await page.reload();
  await expect(
    page.getByText("今は購入できません", { exact: true }),
  ).toBeVisible();
  await expect(buyButton(page)).toHaveCount(0);
  await page.setViewportSize(PHONE);
  await shot(page, "not-on-sale-375-light", false);
  // For a renewal that failed there may be no other way to the contract.
  await page.route("**/api/rpc/plan/manage", (route) =>
    route.fulfill({
      status: 404,
      json: {
        json: {
          defined: false,
          code: "NOT_FOUND",
          status: 404,
          message:
            "Web で購入した契約が見つかりません。すでに終了している可能性があります。",
        },
      },
    }),
  );
  await manageButton(page).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Web で購入した契約が見つかりません。すでに終了している可能性があります。",
  );
  await page.unroute("**/api/rpc/plan/checkout");
  await signIn(page, "logged-out");
  await page.reload();
  await expect(page.getByText(SIGN_IN, { exact: true })).toBeVisible();
  await expect(manageButton(page)).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "ログインの画面へ", exact: true }),
  ).toHaveAttribute("href", "/");
  await expect(buyButton(page)).toHaveCount(0);
  expect(calls).toEqual([]);
});

test("the plan screen leads to the purchase page", async ({ page }) => {
  await mockRevenueCat(page);
  const dialog = await openPlan(page);
  await dialog.getByRole("link", { name: "プラスにする", exact: true }).click();
  await expect(page).toHaveURL(/\/plus$/);
  await expect(buyButton(page)).toBeVisible();
});

test("Plus bought on the Web is managed in the same tab", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await mockStatus(page, () => ({
    plan: "plus",
    canBuy: false,
    store: "web",
    manageOnWeb: true,
  }));
  let fail = true;
  await page.route("**/api/rpc/plan/manage", (route) =>
    fail
      ? route.fulfill({ status: 503, json: { message: "Local test failure" } })
      : route.fulfill(rpc({ url: "https://manage.example/contract" })),
  );
  await page.route("https://manage.example/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "contract" }),
  );
  const dialog = await openPlan(page);
  await expect(
    dialog.getByRole("link", { name: "プラスにする", exact: true }),
  ).toHaveCount(0);
  const manage = dialog.getByRole("button", {
    name: "お支払いと解約",
    exact: true,
  });
  await shotBothWidths(page, "plan-web");
  await manage.click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(manage).toBeEnabled();
  fail = false;
  // While the contract's page loads the button stays off, or a second click
  // would ask for another link. The first answer has no page to go to, as
  // Playwright cannot look at a page that is about to leave.
  await page.route(
    "https://manage.example/**",
    (route) => route.fulfill({ status: 204 }),
    { times: 1 },
  );
  const left = page.waitForRequest("https://manage.example/contract");
  await manage.click();
  await left;
  await expect(manage).toBeDisabled();
  // The Back button may bring this very page back.
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
  await expect(manage).toBeEnabled();
  await manage.click();
  await expect(page).toHaveURL("https://manage.example/contract");
  expect(page.context().pages()).toHaveLength(1);
});

for (const [name, status, buy, manage] of [
  ["Free with a failed renewal", { canBuy: true, manageOnWeb: true }, 1, 1],
  ["the same while not on sale", { canBuy: false, manageOnWeb: true }, 0, 1],
  ["Free without a contract", { canBuy: true, manageOnWeb: false }, 1, 0],
  ["nothing to buy or manage", { canBuy: false, manageOnWeb: false }, 0, 0],
  [
    "Plus added by hand beside a contract",
    { plan: "plus", canBuy: false, store: null, manageOnWeb: true },
    0,
    1,
  ],
] as const)
  test(`the plan screen offers what applies: ${name}`, async ({ page }) => {
    await page.setViewportSize(PHONE);
    await mockStatus(page, () => status);
    const dialog = await openPlan(page);
    await expect(
      dialog.getByRole("link", { name: "プラスにする", exact: true }),
    ).toHaveCount(buy);
    await expect(
      dialog.getByRole("button", { name: "お支払いと解約", exact: true }),
    ).toHaveCount(manage);
    if (buy && manage) await shotBothWidths(page, "plan-free-manage");
  });

test("a store's hint may stand beside the contract on the Web", async ({
  page,
}) => {
  await mockStatus(page, () => ({
    plan: "plus",
    canBuy: false,
    store: "app_store",
    manageOnWeb: true,
  }));
  const dialog = await openPlan(page);
  await expect(dialog.getByText(/^App Store で購入しています/)).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "お支払いと解約", exact: true }),
  ).toBeVisible();
});

for (const [store, name] of [
  ["app_store", "App Store"],
  ["play_store", "Google Play"],
] as const)
  test(`Plus bought at ${name} is cancelled there`, async ({ page }) => {
    await mockStatus(page, () => ({ plan: "plus", canBuy: false, store }));
    const dialog = await openPlan(page);
    await expect(
      dialog.getByText(
        `${name} で購入しています。解約は、ストアの設定から行ってください`,
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      dialog.getByRole("link", { name: "プラスにする", exact: true }),
    ).toHaveCount(0);
    await expect(
      dialog.getByRole("button", { name: "お支払いと解約", exact: true }),
    ).toHaveCount(0);
  });

test("an open plan screen follows a renewal and a late payment", async ({
  page,
}) => {
  let sync = () => {};
  await page.routeWebSocket(/\/api\/sync/, (socket) => {
    socket.connectToServer();
    sync = () => socket.send(JSON.stringify({ type: "changed" }));
  });
  let expiresAt = "2099-01-31T15:00:00.000Z";
  let willRenew = true;
  await mockStatus(page, () => ({
    plan: "plus",
    canBuy: false,
    store: "web",
    expiresAt,
    willRenew,
  }));
  const dialog = await openPlan(page);
  const current = dialog.locator(".plan-current");
  await expect(current).toContainText("次の更新日：2099年2月1日");
  expiresAt = "2099-02-28T15:00:00.000Z";
  sync();
  await expect(current).toContainText("次の更新日：2099年3月1日");
  expiresAt = "2020-01-01T00:00:00.000Z";
  sync();
  await expect(current).toHaveText(
    "今のプランプラスお支払いを確認しています。カードの期限切れなどがないか、お確かめください",
  );
  // Nothing is charged any more, so the card is not the reason.
  willRenew = false;
  sync();
  await expect(current).toHaveText("今のプランプラス期限：2020年1月1日");
});

test("the plan screen tells of a failed payment and of two contracts", async ({
  page,
}) => {
  let notice: PlanStatus["notice"] = "payment";
  let expiresAt: string | null = "2099-01-31T15:00:00.000Z";
  await mockStatus(page, () => ({
    plan: "plus",
    canBuy: false,
    store: "web",
    manageOnWeb: true,
    expiresAt,
    willRenew: true,
    notice,
  }));
  let dialog = await openPlan(page);
  const current = dialog.locator(".plan-current");
  await expect(current).toHaveText(
    "今のプランプラスお支払いを確認しています。カードの期限切れなどがないか、お確かめください",
  );
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await shot(page, "plan-payment-failed");
  // Beside a Plus without an end, added by hand.
  expiresAt = null;
  dialog = await openPlan(page);
  await expect(dialog.locator(".plan-current")).toContainText(
    "お支払いを確認しています",
  );
  notice = "contracts";
  dialog = await openPlan(page);
  await expect(dialog.getByRole("alert")).toContainText(
    "Webで購入した契約が2つ以上あり、このままだと料金が重なることがあります。",
  );
  await expect(
    dialog.getByRole("button", { name: "お支払いと解約", exact: true }),
  ).toBeVisible();
  await shot(page, "plan-two-contracts");
});

test("the plan screen catches up once the sync connects", async ({ page }) => {
  const connected = gate();
  await page.routeWebSocket(/\/api\/sync/, async (socket) => {
    await connected.passed;
    socket.connectToServer();
  });
  let expiresAt = "2099-01-31T15:00:00.000Z";
  await mockStatus(page, () => ({
    plan: "plus",
    canBuy: false,
    store: "web",
    expiresAt,
    willRenew: true,
  }));
  const dialog = await openPlan(page);
  const current = dialog.locator(".plan-current");
  await expect(current).toContainText("次の更新日：2099年2月1日");
  // The notice of this renewal came before anyone listened.
  expiresAt = "2099-02-28T15:00:00.000Z";
  connected.open();
  await expect(current).toContainText("次の更新日：2099年3月1日");
});

test("the purchase page and the plan screen open the three legal pages", async ({
  page,
}) => {
  await mockRevenueCat(page);
  const opensAll = async (area: Locator) => {
    const links = area
      .getByRole("navigation", { name: "規約とポリシー" })
      .getByRole("link");
    await expect(links).toHaveCount(3);
    for (const name of [
      "利用規約",
      "プライバシーポリシー",
      "特定商取引法に基づく表記",
    ]) {
      // A new tab, so that neither page is lost.
      const [tab] = await Promise.all([
        page.waitForEvent("popup"),
        links.filter({ hasText: name }).click(),
      ]);
      await expect(tab.getByRole("heading", { level: 1, name })).toBeVisible();
      await tab.close();
    }
  };
  await page.goto("/plus");
  await expect(buyButton(page)).toBeVisible();
  await opensAll(page.locator("main"));
  await opensAll(await openPlan(page));
});

for (const [width, theme] of [
  [1280, "light"],
  [375, "light"],
  [375, "dark"],
] as const)
  test(`the page and the entry fit at ${width} in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 812 });
    await page.emulateMedia({ colorScheme: theme });
    await mockRevenueCat(page);
    await mockRefresh(page, ["free"]);
    await page.route("**/checkout/start", () => {});
    const overflow = () =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
    await page.goto("/plus");
    await expect(buyButton(page)).toBeVisible();
    await shot(page, `month-trial-${width}-${theme}`);
    expect(await overflow()).toBe(0);
    await buyButton(page).click();
    await expect(
      page.locator(".plus-checkout .rcb-ui-container"),
    ).toBeVisible();
    await shot(page, `form-${width}-${theme}`);
    expect(await overflow()).toBe(0);
    await page.unroute("https://api.revenuecat.com/**");
    await mockRevenueCat(page, { trial: false });
    await page.reload();
    await page.getByRole("radio", { name: /年払い/ }).check();
    await shot(page, `year-${width}-${theme}`);
    expect(await overflow()).toBe(0);
    const dialog = await openPlan(page);
    await expect(
      dialog.getByRole("link", { name: "プラスにする", exact: true }),
    ).toBeVisible();
    await shot(page, `plan-entry-${width}-${theme}`, false);
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
      0,
    );
  });
