// 読み取り専用ツールが、PR のチェックアウトと差分ファイルの外を読めないことを確かめる。
// 実行: node --test .github/claude-review/tools.test.mjs（npm ci --prefix .github/claude-review の後）
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createRepoReaders } from "./tools.mjs";

function fixture() {
  const base = mkdtempSync(path.join(tmpdir(), "repo-tools-"));
  const root = path.join(base, "repo");
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(
    path.join(root, "src", "a.js"),
    "const token = 1;\nconsole.log(token);\n",
  );
  writeFileSync(path.join(base, "outside.txt"), "SECRET-OUTSIDE");
  symlinkSync(path.join(base, "outside.txt"), path.join(root, "link-out"));
  symlinkSync("/proc/self/environ", path.join(root, "link-environ"));
  const diffPath = path.join(base, "pr.diff");
  writeFileSync(diffPath, "diff --git a/src/a.js b/src/a.js\n");
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "-A"], { cwd: root });
  return {
    base,
    root,
    diffPath,
    readers: createRepoReaders({ root, diffPath }),
  };
}

test("チェックアウト内のファイルと差分ファイルは読める", () => {
  const { readers, diffPath } = fixture();
  assert.match(readers.readFile({ path: "src/a.js" }), /^1\tconst token = 1;/);
  assert.match(readers.readFile({ path: diffPath }), /diff --git/);
  assert.match(
    readers.readFile({ path: "src/a.js", offset: 2, limit: 1 }),
    /^2\tconsole\.log/,
  );
});

test("外側のパス・../・シンボリックリンク・/proc は読めない", () => {
  const { readers, base } = fixture();
  for (const requested of [
    "/proc/self/environ",
    "/etc/hostname",
    "../outside.txt",
    path.join(base, "outside.txt"),
    "link-out",
    "link-environ",
    "/",
  ]) {
    assert.throws(
      () => readers.readFile({ path: requested }),
      /読めるのは|見つかりません|ファイルではありません/,
      requested,
    );
  }
});

test("search はシンボリックリンクをたどらず、外側の内容を返さない", () => {
  const { readers } = fixture();
  assert.equal(readers.search({ text: "SECRET-OUTSIDE" }), "一致なし");
  assert.match(
    readers.search({ text: "TOKEN", ignore_case: true }),
    /src\/a\.js:1:/,
  );
  // 正規表現としては解釈しない
  assert.equal(readers.search({ text: "(a+)+$" }), "一致なし");
});

test("search は親ディレクトリがリンクに差し替えられても外側を読まない", () => {
  const { readers, root, base } = fixture();
  // Git 管理のパス src/a.js のうち、親の src を外側のディレクトリへのリンクに差し替える
  const outsideDir = path.join(base, "outside-dir");
  mkdirSync(outsideDir);
  writeFileSync(path.join(outsideDir, "a.js"), "SECRET-IN-PARENT-LINK\n");
  rmSync(path.join(root, "src"), { recursive: true });
  symlinkSync(outsideDir, path.join(root, "src"));
  assert.equal(readers.search({ text: "SECRET-IN-PARENT-LINK" }), "一致なし");
  assert.throws(() => readers.readFile({ path: "src/a.js" }), /読めるのは/);
});

test("長い行は黙って切らず、col_offset で続きを読める。search は一致箇所の前後を返す", () => {
  const { readers, root } = fixture();
  const long = `${"a".repeat(2500)}NEEDLE${"b".repeat(10)}`;
  writeFileSync(path.join(root, "src", "long.js"), `${long}\n`);
  execFileSync("git", ["add", "-A"], { cwd: root });
  assert.match(readers.readFile({ path: "src/long.js" }), /全 2516 文字/);
  assert.match(
    readers.readFile({ path: "src/long.js", col_offset: 2400 }),
    /NEEDLE/,
  );
  assert.match(
    readers.search({ text: "NEEDLE" }),
    /src\/long\.js:1: \[2400 文字目から\] a+NEEDLE/,
  );
  // 途中から行末まで読んだときは「続きを読む」と書かない
  const tailPart = readers.readFile({ path: "src/long.js", col_offset: 2500 });
  assert.match(tailPart, /2500 文字目から行末まで表示/);
  assert.doesNotMatch(tailPart, /続きを読む/);
  // 一致箇所が先頭近くなら「0 文字目から」とは書かない
  writeFileSync(
    path.join(root, "src", "head.js"),
    `HEADNEEDLE${"c".repeat(500)}\n`,
  );
  execFileSync("git", ["add", "-A"], { cwd: root });
  const headHit = readers.search({ text: "HEADNEEDLE" });
  assert.doesNotMatch(headHit, /0 文字目から/);
  assert.match(headHit, /src\/head\.js:1: HEADNEEDLEc+ …$/);
  // 小文字化で文字数が変わる文字（İ）が前にあっても、一致箇所を含む抜粋を返す
  writeFileSync(
    path.join(root, "src", "turkish.js"),
    `${"İ".repeat(150)}NEEDLE\n`,
  );
  execFileSync("git", ["add", "-A"], { cwd: root });
  assert.match(
    readers.search({
      text: "needle",
      ignore_case: true,
      glob: "src/turkish.js",
    }),
    /NEEDLE/,
  );
  // 正規表現の記号は、ただの文字として探す
  assert.equal(readers.search({ text: "a.b" }), "一致なし");
  // col_offset より短い行は、空にせず全文を注記なしで表示する
  const shortLines = readers.readFile({ path: "src/a.js", col_offset: 100 });
  assert.match(shortLines, /^1\tconst token = 1;$/m);
  assert.doesNotMatch(shortLines, /全 \d+ 文字/);
  // 区切りが絵文字（サロゲートペア）の途中に来ても、文字を壊さない
  writeFileSync(
    path.join(root, "src", "emoji.js"),
    `${"a".repeat(1999)}😀${"b".repeat(10)}\n`,
  );
  execFileSync("git", ["add", "-A"], { cwd: root });
  const firstChunk = readers.readFile({ path: "src/emoji.js" });
  assert.doesNotMatch(firstChunk, /[\ud800-\udbff](?![\udc00-\udfff])/);
  assert.match(
    readers.readFile({ path: "src/emoji.js", col_offset: 1999 }),
    /^1\t😀b+/,
  );
  // 出力全体の上限を超える分は省略し、その旨を示す
  writeFileSync(
    path.join(root, "src", "big.js"),
    `${"x".repeat(19000)}\n`.repeat(20),
  );
  const big = readers.readFile({ path: "src/big.js", col_limit: 20000 });
  assert.ok(big.length < 210_000);
  assert.match(big, /出力が長すぎるため/);
});

test("list_files は Git 管理のファイルだけを返し、glob で絞れる", () => {
  const { readers } = fixture();
  assert.equal(readers.listFiles({ glob: "src/**/*.js" }), "src/a.js");
  assert.doesNotMatch(readers.listFiles(), /outside\.txt/);
});
