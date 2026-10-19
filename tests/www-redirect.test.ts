import { describe, expect, it } from "vitest";
import { wwwRedirect } from "../apps/server/src/security";

describe("www redirect", () => {
  const app = "https://kotoseto.com";
  it("moves www to the app origin and keeps the path and query", () => {
    expect(wwwRedirect("https://www.kotoseto.com/", app)).toBe(
      "https://kotoseto.com/",
    );
    expect(
      wwwRedirect("https://www.kotoseto.com/reset-password?x=1", app),
    ).toBe("https://kotoseto.com/reset-password?x=1");
  });
  it("leaves the app origin and other hosts alone", () => {
    expect(wwwRedirect("https://kotoseto.com/api/health", app)).toBeNull();
    expect(
      wwwRedirect("https://taskroom.crelo1119.workers.dev/", app),
    ).toBeNull();
    expect(wwwRedirect("https://www.evil.test/", app)).toBeNull();
    expect(wwwRedirect("https://www.kotoseto.com/", "not a url")).toBeNull();
  });
});
