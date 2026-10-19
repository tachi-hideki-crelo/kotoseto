import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 検索エンジンが最初のHTMLだけで「空のページ（ソフト404）」と判断しないよう、本文を入れておく。
describe("web entry HTML", () => {
  const html = readFileSync("apps/web/index.html", "utf8");
  it("ships readable content inside the app root before JavaScript runs", () => {
    const root = html.match(
      /<div id="root">([\s\S]*?)<\/div><script|<div id="root">([\s\S]*)<\/main><\/div>/,
    );
    expect(root).not.toBeNull();
    expect(html).toMatch(/<div id="root"><main[\s\S]*<h1>コトセト<\/h1>/);
    expect(html).toContain("チームの仕事を、ひとつの場所に。");
  });
  it("declares its canonical URL", () => {
    expect(html).toContain(
      '<link rel="canonical" href="https://kotoseto.com/"/>',
    );
  });
});
