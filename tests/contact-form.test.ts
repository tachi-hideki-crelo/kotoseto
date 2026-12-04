import { describe, expect, it } from "vitest";
import {
  CONTACT_EMAIL,
  CONTACT_ENVIRONMENT_MAX,
  CONTACT_FORM,
  contactFormUrl,
} from "../packages/shared/src/index";

const environmentOf = (url: string) =>
  new URL(url).searchParams.get(CONTACT_FORM.environmentEntry);

describe("contactFormUrl", () => {
  it("opens the pre-filled form with the environment", () => {
    const url = contactFormUrl("iOS 18.2 / アプリ 0.1.52");
    expect(url).toMatch(
      new RegExp(
        `^https://docs\\.google\\.com/forms/d/e/${CONTACT_FORM.formId}/viewform\\?usp=pp_url&`,
      ),
    );
    expect(environmentOf(url)).toBe("iOS 18.2 / アプリ 0.1.52");
  });

  it("keeps reserved characters inside the value", () => {
    const url = contactFormUrl("a&b#c=d");
    expect(environmentOf(url)).toBe("a&b#c=d");
    expect(url).not.toContain("#");
  });

  it("cuts a long environment to the limit", () => {
    expect(CONTACT_ENVIRONMENT_MAX).toBe(200);
    expect(environmentOf(contactFormUrl("x".repeat(500)))).toHaveLength(200);
  });

  it("survives a lone surrogate in the value", () => {
    expect(environmentOf(contactFormUrl("a\uD800b"))).toBe("a\uFFFDb");
  });

  it("does not split a character at the limit", () => {
    const value = environmentOf(contactFormUrl(`${"x".repeat(199)}😀😀`));
    expect(value).toBe(`${"x".repeat(199)}😀`);
  });

  // Blocks a release with the placeholder ids, which open an error page.
  it("points at the owner's real form", () => {
    expect(CONTACT_FORM.formId).toMatch(/^1FAIpQL[\w-]{20,}$/);
    expect(CONTACT_FORM.environmentEntry).toMatch(/^entry\.\d{5,}$/);
  });

  it("names the fallback address", () => {
    expect(CONTACT_EMAIL).toBe("info@crelo.dev");
  });
});
