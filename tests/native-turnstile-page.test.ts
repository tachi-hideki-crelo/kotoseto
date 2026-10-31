import { existsSync } from "node:fs";
import { expect, it, vi } from "vitest";

vi.mock("../apps/native/src/lib/auth", () => ({
  API_ORIGIN: "https://kotoseto.com",
}));
const { fromTurnstilePage, onTurnstilePage, TURNSTILE_PAGE } = await import(
  "../apps/native/src/lib/turnstile-page"
);

it("loads the page the web app ships", () => {
  expect(TURNSTILE_PAGE).toBe("https://kotoseto.com/turnstile.html");
  expect(
    existsSync(new URL("../apps/web/public/turnstile.html", import.meta.url)),
  ).toBe(true);
});

it("accepts the page and the URL Workers Assets redirects it to", () => {
  for (const url of [
    "https://kotoseto.com/turnstile.html",
    "https://kotoseto.com/turnstile",
    "https://kotoseto.com/turnstile?x=1",
    "https://kotoseto.com/turnstile.html?x=1",
  ])
    expect(onTurnstilePage(url), url).toBe(true);
});

it("refuses other pages, origins and look-alike paths", () => {
  for (const url of [
    undefined,
    "",
    "https://kotoseto.com/",
    "https://kotoseto.com/turnstile.html.evil",
    "https://kotoseto.com/turnstile-other",
    "https://kotoseto.com/turnstile/",
    "https://kotoseto.com/turnstile#x",
    "https://kotoseto.com/turnstile/x",
    "https://kotoseto.com.evil.example/turnstile",
    "http://kotoseto.com/turnstile",
    "https://evil.example/turnstile.html",
  ])
    expect(onTurnstilePage(url), String(url)).toBe(false);
});

it("takes messages from the page, including Android's origin-only source", () => {
  for (const url of [
    "https://kotoseto.com",
    "https://kotoseto.com/",
    "https://kotoseto.com/turnstile",
    "https://kotoseto.com/turnstile.html?x=1",
  ])
    expect(fromTurnstilePage(url), url).toBe(true);
  for (const url of [
    undefined,
    "",
    "https://challenges.cloudflare.com",
    "https://kotoseto.com.evil.example",
    "http://kotoseto.com",
    "https://kotoseto.com/other",
  ])
    expect(fromTurnstilePage(url), String(url)).toBe(false);
});
