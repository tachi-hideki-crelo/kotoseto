import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { HelpPage } from "../apps/web/src/components/HelpPage";

it("lays out the help page with a table of contents and the FAQ", () => {
  const html = renderToStaticMarkup(createElement(HelpPage));
  expect(html).toContain("<h1>コトセトの使い方</h1>");
  expect(html).toContain('aria-label="目次"');
  for (const id of [
    "start",
    "projects",
    "tasks",
    "chat",
    "notifications",
    "faq",
    "support",
  ]) {
    expect(html, id).toContain(`id="${id}"`);
    expect(html, id).toContain(`href="#${id}"`);
  }
  expect(html.match(/<summary>/g)).toHaveLength(8);
  // Linked from the settings when the install button fails.
  expect(html).toContain('<h3 id="install">パソコンにアプリとして入れる</h3>');
  expect(html).toContain("パソコンの検索欄で「コトセト」と検索すると開けます");
  expect(html).toContain("その中の「Chrome Apps」");
  expect(html).toContain('href="/support"');
  expect(html).toContain('href="/?guide=welcome"');
  expect(html).toContain('href="/account-deletion"');
});

it("lists the help page in the sitemap", async () => {
  expect(await readFile("apps/web/public/sitemap.xml", "utf8")).toContain(
    "<loc>https://kotoseto.com/help</loc>",
  );
});
