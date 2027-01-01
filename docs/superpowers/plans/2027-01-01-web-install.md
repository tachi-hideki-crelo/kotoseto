# パソコンにアプリとして入れるボタン 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 設定画面のボタンから、コトセトをパソコンのアプリとして入れられるようにする。

**Architecture:** ブラウザの判定と呼び出しは `apps/web/src/lib/app-install.ts` にまとめ、設定画面はその結果だけを使う。サーバーは変えない。

**Tech Stack:** React、vite-plugin-pwa、Vitest、Playwright（依存は足さない）

**Spec:** `docs/superpowers/specs/2027-01-01-web-install-design.md`

## Global Constraints

- 行の名前は「パソコンにアプリとして入れる」、説明は「専用の窓で、タブを探さずに開けます」。
- マニフェストの `id` は `/`。

## Review Focus

- 確認画面が出ている間にもう一度押す → 2 回目は呼ばない（E2E）。
- 確認画面を取り消す → 何も表示せず、もう一度押せる（E2E）。
- 失敗したあとで押し直して成功する → 前の失敗の案内が消える（E2E）。
- すでにアプリの窓で開いている・Android・非対応のブラウザ → 行を出さない（単体）。
- 同期で投げるエラー（`NotAllowedError` など） → 画面を壊さず、失敗として扱う（単体）。

## Task 1: 判定と呼び出し、マニフェスト

**Files:** Create `apps/web/src/lib/app-install.ts`、Modify `apps/web/vite.config.ts`、Test `tests/web-install.test.ts`

**Interfaces:** Produces `canInstallApp(): boolean`、`installApp(): Promise<boolean>`（入れたら true、取り消したら false、ほかのエラーは投げる）

- [ ] 失敗するテストを書く（対応ブラウザ、非対応、アプリの窓、Android、成功、`AbortError`、`DataError`、同期のエラー）→ `bunx vitest run tests/web-install.test.ts` が失敗する
- [ ] 実装し、マニフェストに `id: "/"` を足す → 同じコマンドが通る → コミット

## Task 2: 設定画面と使い方ページ

**Files:** Modify `SettingsDialog.tsx`・`HelpPage.tsx`（`apps/web/src/components/`）、`tests/help-page.test.ts`、`e2e/settings-profile-navigation.spec.ts`、`docs/STATUS.md`、Create `e2e/web-install.spec.ts`

**Interfaces:** Consumes Task 1 の 2 つの関数

- [ ] `navigator.install` を差し替えた E2E と、使い方ページの単体テストを書き、失敗を確かめる。配信されるマニフェストの `id` も E2E で確かめる
- [ ] 設定の行と、使い方ページの「はじめかた」に「パソコンにアプリとして入れる」を足す。既存の設定の E2E は、ブラウザの版に左右されないようにする
- [ ] `AGENTS.md` の検証を全部通し、`docs/STATUS.md` に結果を書いてコミットする
