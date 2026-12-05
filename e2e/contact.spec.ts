import { expect, type Page, test } from "@playwright/test";
import { CONTACT_FORM } from "@taskroom/shared";
import { openSettings } from "./settings-helper";

const FORM = `https://docs.google.com/forms/d/e/${CONTACT_FORM.formId}/viewform?usp=pp_url&${CONTACT_FORM.environmentEntry}=`;

async function setUser(page: Page, value: string) {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value,
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}

// The environment travels in the URL; it must say Web and carry nothing else.
async function expectFormLink(link: ReturnType<Page["getByRole"]>) {
  await expect(link).toHaveAttribute("target", "_blank");
  const href = await link.getAttribute("href");
  expect(href?.startsWith(FORM)).toBe(true);
  const environment = new URL(href as string).searchParams.get(
    CONTACT_FORM.environmentEntry,
  );
  expect(environment).toMatch(/^Web \/ Mozilla\//);
}

test.describe("signed out", () => {
  test.beforeEach(async ({ page }) => {
    await setUser(page, "logged-out");
  });

  test("the support page opens without signing in", async ({ page }) => {
    await page.goto("/support");
    await expect(
      page.getByRole("heading", { level: 1, name: "サポート" }),
    ).toBeVisible();
    await expect(page).toHaveTitle("サポート — コトセト");
    await expectFormLink(
      page.getByRole("link", { name: "お問い合わせフォームを開く" }),
    );
    await expect(
      page.getByRole("link", { name: "info@crelo.dev" }),
    ).toHaveAttribute("href", "mailto:info@crelo.dev");
    await page
      .getByRole("navigation", { name: "規約とポリシー" })
      .getByRole("link", { name: "サポート" })
      .click();
    await expect(page).toHaveURL(/\/support$/);
  });

  test("the login screen links to the contact form", async ({ page }) => {
    await page.goto("/");
    await expectFormLink(
      page.getByRole("link", { name: "お問い合わせ", exact: true }),
    );
  });

  test("the privacy policy names Google Forms for contact", async ({
    page,
  }) => {
    await page.goto("/privacy");
    await expect(
      page.getByText("Google フォームでお問い合わせを受け付けます", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(page.getByText("2026年12月5日改定")).toBeVisible();
  });
});

test("settings link to the contact form", async ({ page }) => {
  await setUser(page, "demo-owner");
  await page.goto("/?project=project-web");
  await expect(page.locator(".content-tabs")).toBeVisible();
  const dialog = await openSettings(page);
  await expectFormLink(
    dialog.getByRole("link", { name: "お問い合わせ", exact: true }),
  );
});
