import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const root = "apps/native/src";
const sources = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
  (file) => /\.(ts|tsx|js|jsx|json)$/.test(file),
);

// The app stores forbid pointing to a purchase made outside the app.
it.each(["¥", "プランを見る", "プラスにすると", "アップグレード"])(
  "アプリに購入の案内（%s）を入れない",
  (copy) => {
    expect(sources).toContain(join("app", "index.tsx"));
    expect(
      sources.filter((file) =>
        readFileSync(join(root, file), "utf8").includes(copy),
      ),
    ).toEqual([]);
  },
);

it("保存期間の文は、プランに合わせる shared の関数から出す", () => {
  expect(
    sources.filter((file) =>
      /COMPLETED_TASK_RETENTION_DESCRIPTION|1年間|1年を過ぎた/.test(
        readFileSync(join(root, file), "utf8"),
      ),
    ),
  ).toEqual([]);
});
