import { expect, test } from "@playwright/test";
import { ACCOUNT_SUSPENDED_CODE, SUSPENDED_MESSAGE } from "@taskroom/shared";

const SWITCHING =
  "月払いから年払いへは、すぐに切り替わります。年払いの料金をその時にお支払いいただき、月払いの残りの期間に当たる分を返金します。年払いから月払いへは、今の期間が終わったときに切り替わり、返金はありません。お試しの間に月払いから年払いへ変えたときは、お試しが終わる日に年払いの料金がかかります。";
const CHARGED_AFTER_LEAVING =
  "この場合も、返金はありません。退会のあとに料金がかかったときは、その分を返金します。";
const DEFECT_REFUND =
  "本サービスの不具合で、プラスの機能を使えない状態が続いたときは、info@crelo.dev にご連絡ください。状況を確かめ、使えなかった期間に当たる分を返金します。";
const CANCELLED_UNPAID =
  "更新の支払いができていない間に解約したときは、その時点でプラスが終わり、フリーに戻ります。";

test.beforeEach(async ({ page, baseURL }) => {
  // Without the dev cookie the local server signs in as demo-owner.
  await page
    .context()
    .addCookies([
      { name: "taskroom_dev", value: "logged-out", url: baseURL as string },
    ]);
});

test("privacy policy, terms and commerce disclosure open without signing in", async ({
  page,
}) => {
  for (const [path, heading] of [
    ["/privacy", "プライバシーポリシー"],
    ["/terms", "利用規約"],
    ["/legal/commerce", "特定商取引法に基づく表記"],
  ] as const) {
    await page.goto(path);
    await expect(
      page.getByRole("heading", { level: 1, name: heading }),
    ).toBeVisible();
    await expect(page).toHaveTitle(`${heading} — コトセト`);
    await expect(
      page.getByRole("link", { name: "コトセトに戻る" }),
    ).toHaveAttribute("href", "/");
  }
  await page
    .getByRole("navigation", { name: "規約とポリシー" })
    .getByRole("link", { name: "プライバシーポリシー" })
    .click();
  await expect(page).toHaveURL(/\/privacy$/);
});

test("the terms link to the contact desk in the privacy policy", async ({
  page,
}) => {
  await page.goto("/terms");
  await page
    .getByRole("link", { name: "プライバシーポリシーのお問い合わせ窓口" })
    .click();
  await expect(page).toHaveURL(/\/privacy#contact$/);
  await expect(
    page.getByRole("heading", { name: "10. お問い合わせ窓口" }),
  ).toBeInViewport();
});

test("the deletion clauses point to the deletion page and the retention section", async ({
  page,
}) => {
  await page.goto("/terms");
  await page
    .getByRole("link", { name: "プライバシーポリシーの「8. 保存期間と削除」" })
    .click();
  await expect(page).toHaveURL(/\/privacy#retention$/);
  await expect(
    page.getByRole("heading", { name: "8. 保存期間と削除" }),
  ).toBeInViewport();
  await page
    .getByRole("link", { name: "アカウントの削除（退会）", exact: true })
    .click();
  await expect(page).toHaveURL(/\/account-deletion$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "アカウントの削除（退会）" }),
  ).toBeVisible();
});

test("the login screen opens the terms and the privacy policy in a new tab", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: /Googleで/ })).toBeVisible();
  for (const name of ["利用規約", "プライバシーポリシー"]) {
    // A new tab keeps what the visitor has typed on the login screen.
    const [tab] = await Promise.all([
      page.waitForEvent("popup"),
      page.getByRole("link", { name, exact: true }).click(),
    ]);
    await expect(tab.getByRole("heading", { level: 1, name })).toBeVisible();
    await tab.close();
  }
  await expect(page.getByRole("button", { name: /Googleで/ })).toBeVisible();
});

test("terms forbid abuse and aim to review reports within a day", async ({
  page,
}) => {
  await page.goto("/terms");
  await expect(
    page.getByRole("heading", { name: "第4条（通報とブロック）" }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "通報をできるだけ早く（目安として24時間以内に）確認し、必要に応じて",
    ),
  ).toBeVisible();
  for (const abuse of [
    "嫌がらせ・いじめ",
    "差別",
    "性的・暴力的な内容",
    "なりすまし",
  ]) {
    await expect(
      page.getByRole("listitem").filter({ hasText: abuse }).first(),
    ).toBeVisible();
  }
  await expect(page.getByText("2027年1月20日改定")).toBeVisible();
});

test("the privacy policy covers reports and blocks and their retention", async ({
  page,
}) => {
  await page.goto("/privacy");
  await expect(
    page.getByRole("heading", { name: "通報とブロック" }),
  ).toBeVisible();
  await expect(
    page.getByText("通報は、対応を終えてから1年で削除します。"),
  ).toBeVisible();
  await expect(
    page.getByText("ブロックの記録は、解除か退会で削除します。"),
  ).toBeVisible();
});

test("the privacy policy covers Sign in with Apple and its revision date", async ({
  page,
}) => {
  await page.goto("/privacy");
  await expect(
    page.getByText("Apple でサインインした場合は、Apple"),
  ).toBeVisible();
  await expect(
    page.getByText("Apple Inc.（米国）：Sign in with Apple"),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Google と Apple から受け取るアクセス用と更新用のトークンは暗号化して保存します",
    ),
  ).toBeVisible();
  await expect(
    page.getByText("ウィジェットを更新するための鍵は、発行から90日で"),
  ).toBeVisible();
  await expect(page.getByText("2027年1月20日改定")).toBeVisible();
});

test("every public page leads to the commerce disclosure", async ({ page }) => {
  for (const path of [
    "/privacy",
    "/terms",
    "/support",
    "/help",
    "/account-deletion",
    "/legal/commerce",
  ]) {
    const canonical = page.locator('link[rel="canonical"]');
    // As in the sitemap, also when opened with a slash at the end.
    for (const address of [`${path}/`, path]) {
      await page.goto(address);
      await expect(canonical).toHaveAttribute(
        "href",
        `https://kotoseto.com${path}`,
      );
    }
    await page
      .getByRole("navigation", { name: "規約とポリシー" })
      .getByRole("link", { name: "特定商取引法に基づく表記", exact: true })
      .click();
    await expect(page).toHaveURL(/\/legal\/commerce$/);
    await expect(canonical).toHaveAttribute(
      "href",
      "https://kotoseto.com/legal/commerce",
    );
  }
  const sitemap = await page.request.get("/sitemap.xml");
  expect(await sitemap.text()).toContain(
    "<loc>https://kotoseto.com/legal/commerce</loc>",
  );
});

test("the commerce disclosure says what the law asks of a renewing contract", async ({
  page,
}) => {
  await page.goto("/legal/commerce");
  // It stood here until the sale began.
  await expect(page.getByText("販売は、まだ始めていません")).toHaveCount(0);
  const row = (label: string) =>
    page
      .locator(".legal-document dl > div")
      .filter({ has: page.getByText(label, { exact: true }) })
      .locator("dd");
  const onRequest = "請求があった場合に、遅滞なく開示します。";
  await expect(row("販売事業者")).toContainText("Crelo（個人事業主）");
  await expect(row("販売事業者")).toContainText("氏名：舘 秀樹");
  await expect(row("運営責任者")).toHaveText("舘 秀樹");
  for (const label of ["所在地", "電話番号"])
    await expect(row(label)).toHaveText(onRequest);
  await expect(row("メールアドレス").getByRole("link")).toHaveAttribute(
    "href",
    /^mailto:/,
  );
  await expect(row("価格")).toContainText("月 ¥480（税込）");
  await expect(row("価格")).toContainText("年 ¥4,800（税込）");
  await expect(row("無料のお試し")).toContainText("14 日間");
  await expect(row("無料のお試し")).toContainText(
    "前日の 22 時（日本時間）までに解約すれば、料金はかかりません",
  );
  await expect(row("支払いの時期")).toContainText("お試しが終わる日");
  await expect(row("支払いの時期")).toContainText(
    "終わる時刻の、最大 1 時間前に行われることがあります（日付が前日になることもあります）",
  );
  await expect(row("契約の更新")).toContainText("解約するまで");
  await expect(row("解約")).toContainText(
    "次の更新日の前日の 22 時（日本時間）まで",
  );
  await expect(row("解約")).toContainText("解約の手数料はかかりません");
  await expect(row("解約")).toContainText(CANCELLED_UNPAID);
  await expect(row("月払いと年払いの切り替え")).toHaveText(SWITCHING);
  await expect(row("返金")).toContainText("日割りの返金はありません");
  await expect(row("返金")).toContainText("残りの月数に当たる分を返金します");
  await expect(row("返金")).toContainText(DEFECT_REFUND);
  await expect(row("返金")).toContainText(CHARGED_AFTER_LEAVING);
  await expect(row("返金").getByRole("link")).toHaveAttribute(
    "href",
    "mailto:info@crelo.dev",
  );
  for (const label of [
    "価格のほかにかかるもの",
    "支払い方法",
    "提供の時期",
    "動作環境",
  ])
    await expect(row(label)).not.toBeEmpty();
  await expect(
    page
      .getByRole("table")
      .getByRole("row")
      .filter({ hasText: "ホストのプロジェクト" }),
  ).toContainText("3つ無制限");
});

test("the terms cover the paid plan and what follows it", async ({ page }) => {
  await page.goto("/terms#fees");
  await expect(
    page.getByRole("heading", { name: "第6条（料金）" }),
  ).toBeInViewport();
  const article = page.locator("#fees + ol");
  for (const text of [
    "月 ¥480",
    "年 ¥4,800",
    "未成年の方は、親権者などの法定代理人の同意を得てから、プラスを申し込むものとします。",
    "解約するまで",
    "14 日間無料",
    "お試しが終わる日の前日の 22 時（日本時間）までに",
    "次の更新日の前日の 22 時（日本時間）までに",
    "お試しは、1 人 1 回です",
    SWITCHING,
    "日割りの返金はありません",
    CHARGED_AFTER_LEAVING,
    "残りの月数に当たる分を返金します",
    DEFECT_REFUND,
    CANCELLED_UNPAID,
    "30 日の猶予",
    "完了から半年",
    "料金を変えるときは、事前に",
  ])
    await expect(article).toContainText(text);
  await expect(page.getByText("現在は無料で利用できます")).toHaveCount(0);
  await expect(article).toHaveCSS("list-style-type", "decimal");
  // What Plus contains can be read without signing in.
  await article.getByRole("link", { name: /「プランの比較」/ }).click();
  await expect(page).toHaveURL(/\/legal\/commerce#plans$/);
  await expect(
    page.getByRole("heading", { name: "プランの比較" }),
  ).toBeInViewport();
  const limits = page.getByRole("table").getByRole("row");
  await expect(
    limits.filter({ hasText: "ホストのプロジェクト" }),
  ).toContainText("3つ無制限");
  await expect(
    limits.filter({ hasText: "完了したタスクの保存期間" }),
  ).toContainText("半年3年");
  await expect(
    page.getByText("1つのプロジェクトに作れるのは100件までです"),
  ).toBeVisible();
});

test("the privacy policy covers purchases and the retention of each plan", async ({
  page,
}) => {
  await page.goto("/privacy");
  const policy = page.locator(".legal-document");
  await expect(
    page.getByRole("heading", { name: "有料プランの購入の情報" }),
  ).toBeVisible();
  await expect(policy).toContainText("RevenueCat, Inc.（米国）");
  await expect(policy).toContainText("支払いの入力欄で選んだ国");
  await expect(policy).toContainText("Stripe（Stripe Japan, Inc.、日本）");
  await expect(policy).toContainText(
    "米国の Stripe, LLC、アイルランドの Stripe Payments Europe, Limited など",
  );
  await expect(policy).toContainText(
    "これらの事業者は、Stripe Japan, Inc. を除き、いずれも米国にあります。Stripe のグループ会社があるアイルランドは、個人情報保護委員会が、日本と同等の水準の制度があると認めている国です。",
  );
  await expect(policy).toContainText(
    "退会から約1日後に、契約が残っていないことをもう一度確かめてから、RevenueCat に削除を依頼します。実際に消えるまで、さらに時間がかかることがあります。",
  );
  await expect(policy).toContainText("完了から半年または3年で削除します");
  await expect(policy).not.toContainText("完了から1年で削除");
  await expect(policy).toContainText(
    "契約についてのメール（申し込み、更新、支払いの失敗など）",
  );
  await expect(policy).toContainText("端末の登録・購入の状態・Google");
  await expect(policy).toContainText("売上の記録（メールアドレスを含みます）");
});

test("the login screen states the consent with both links", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("登録すると、")).toContainText(
    "登録すると、利用規約とプライバシーポリシーに同意したことになります。",
  );
});

test("the commerce disclosure opens from the login screen", async ({
  page,
}) => {
  await page.goto("/");
  const opened = page.waitForEvent("popup");
  await page.getByRole("link", { name: "特定商取引法に基づく表記" }).click();
  await expect(await opened).toHaveURL(/\/legal\/commerce$/);
});

test("a suspended Google sign-in comes back with the suspension text", async ({
  page,
}) => {
  await page.goto("/?error=ACCOUNT_SUSPENDED&error_description=偽の文");
  await expect(page.getByRole("alert")).toHaveText(SUSPENDED_MESSAGE);
  await expect(page.getByText("偽の文")).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
});

test("a failed Google or Apple sign-in comes back with a provider-neutral text", async ({
  page,
}) => {
  await page.goto("/?error=user_cancelled_authorize&error_description=偽の文");
  await expect(page.getByRole("alert")).toHaveText(
    "ログインできませんでした。もう一度お試しください。",
  );
  await expect(page.getByText("偽の文")).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
});

test("the Google button asks to come back to the login screen when it fails", async ({
  page,
}) => {
  // The E2E server has no Google credentials; pretend they exist and stop the
  // sign-in request so nothing leaves the machine.
  await page.route("**/api/config", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), googleReady: true },
    });
  });
  await page.goto("/");
  const request = page.waitForRequest("**/api/auth/sign-in/social");
  await page.route("**/api/auth/sign-in/social", (route) => route.abort());
  await page.getByRole("button", { name: /Google/ }).click();
  const body = (await request).postDataJSON();
  const origin = new URL(page.url()).origin;
  // Better Auth sends a refused sign-in to errorCallbackURL with ?error=<code>.
  expect(body.errorCallbackURL).toBe(`${origin}/`);
  expect(body.callbackURL).toBe(`${origin}/`);
});

test("a suspended password sign-in shows the server's text", async ({
  page,
}) => {
  await page.route("**/api/config", (route) =>
    route.fulfill({
      json: {
        local: true,
        googleReady: false,
        emailReady: true,
        turnstileSiteKey: null,
      },
    }),
  );
  await page.route("**/api/auth/sign-in/email", (route) =>
    route.fulfill({
      status: 403,
      json: { code: ACCOUNT_SUSPENDED_CODE, message: SUSPENDED_MESSAGE },
    }),
  );
  await page.goto("/");
  await page.getByLabel("メールアドレス").fill("suspended@example.test");
  await page.locator("#auth-password").fill("test-only-password-42");
  await page.getByRole("button", { name: "メールアドレスでログイン" }).click();
  await expect(page.getByRole("alert")).toHaveText(SUSPENDED_MESSAGE);
});
