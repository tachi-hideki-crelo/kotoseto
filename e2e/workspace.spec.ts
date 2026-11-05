import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { tokyoDate } from "../packages/shared/src/index";
import { openChatComposer } from "./chat-helper";

const prefix = () =>
  `E2E ${Date.now()} ${Math.random().toString(36).slice(2, 6)}`;
async function login(page: Page, user = "demo-owner") {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: user,
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "ワークスペース", exact: true }),
  ).toBeVisible();
}
async function create(page: Page, title: string) {
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  await page.getByLabel("タスク名", { exact: true }).fill(title);
  await page.getByLabel("優先度", { exact: true }).selectOption("high");
  await page.getByLabel("期限", { exact: true }).selectOption("date");
  await page.getByLabel("期限の日付", { exact: true }).click();
  await page.getByRole("button", { name: "今日を選ぶ", exact: true }).click();
  await page.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByLabel("タスクを検索", { exact: true }).fill(title);
  await expect(
    page.locator(".task-row").filter({ hasText: title }),
  ).toHaveCount(1);
}
test("opening an invitation in the current tab shows its confirmation", async ({
  page,
}) => {
  await login(page, "demo-member");
  await page.evaluate(() => {
    location.hash = "invite=fixture-token";
  });
  await expect(
    page.getByRole("dialog", { name: "プロジェクトへの招待" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(page).not.toHaveURL(/#invite=/);
});
test("two browsers receive changes, detect conflicts and retain input", async ({
  page,
  browser,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await login(page);
  const other = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const second = await other.newPage();
  await login(second, "demo-member");
  const title = prefix();
  await create(page, title);
  await second.getByLabel("タスクを検索", { exact: true }).fill(title);
  await expect(
    second.locator(".task-row").filter({ hasText: title }),
  ).toHaveCount(1);
  await page.locator(".task-name").filter({ hasText: title }).click();
  await second.locator(".task-name").filter({ hasText: title }).click();
  await page.getByLabel("説明", { exact: true }).fill("先に保存した内容");
  await second
    .getByLabel("説明", { exact: true })
    .fill("保持される別端末の入力");
  await page.getByRole("button", { name: "変更を保存", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await second.getByRole("button", { name: "変更を保存", exact: true }).click();
  await expect(
    second.getByRole("alert").filter({ hasText: "別の端末" }),
  ).toBeVisible();
  await expect(second.getByLabel("説明", { exact: true })).toHaveValue(
    "保持される別端末の入力",
  );
  await second
    .getByRole("button", { name: "最新の内容を読み込む", exact: false })
    .click();
  await expect(second.getByLabel("説明", { exact: true })).toHaveValue(
    "先に保存した内容",
  );
  await second.getByRole("button", { name: "閉じる", exact: true }).click();
  await second
    .getByRole("button", { name: `${title}を完了にする`, exact: true })
    .first()
    .click();
  await expect(
    page.locator(".task-row").filter({ hasText: title }),
  ).toHaveClass(/task-done/);
  await expect(
    page.locator(".board-done .task-card").filter({ hasText: title }),
  ).toHaveCount(1);
  expect(errors).toEqual([]);
  await other.close();
});
test("chat attachment becomes one task and source remains accessible", async ({
  page,
}) => {
  await login(page);
  await page
    .getByRole("navigation", { name: "プロジェクト", exact: true })
    .getByRole("button", { name: /Webサイト制作/ })
    .click();
  await page.getByRole("button", { name: /^チャット/ }).click();
  await openChatComposer(page);
  await expect(page.locator(".composer .file-limit")).toHaveText("各20MBまで");
  await expect(
    page.getByText(
      "添付は投稿から7日間保存します。タスクに登録した添付はタスク側でも保存します。",
    ),
  ).toBeVisible();
  const title = prefix();
  await page.getByLabel("メッセージ", { exact: true }).fill(title);
  await page.locator('.composer input[type="file"]').setInputFiles({
    name: "notes.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7\nTest file"),
  });
  await expect(page.locator(".composer .file-chip")).toHaveText(/notes.pdf/);
  await page.getByRole("button", { name: "送信", exact: true }).click();
  const message = page.locator(".chat-message").filter({ hasText: title });
  await expect(message).toHaveCount(1);
  await page
    .getByRole("button", { name: "チャットを検索", exact: true })
    .click();
  await page.getByLabel("チャットの本文を検索").fill(title);
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(page.locator(".chat-search-summary")).toContainText("結果 1件");
  await expect(message).toHaveCount(1);
  await message
    .getByRole("button", { name: "タスクにする", exact: true })
    .click();
  // The post becomes the description; the title is left for the user to write.
  await expect(page.getByLabel("タスク名", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("説明", { exact: true })).toHaveValue(title);
  await page.getByLabel("タスク名", { exact: true }).fill(title);
  await expect(
    page
      .getByRole("dialog")
      .getByText("タスクの添付は、タスクの完了後7日間保存します。"),
  ).toBeVisible();
  await expect(page.getByRole("dialog").locator(".file-chip")).toHaveText(
    /notes.pdf/,
  );
  await expect(
    page.getByRole("button", { name: "notes.pdfを添付から外す", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await message
    .getByRole("button", { name: "タスクを開く", exact: true })
    .click();
  await expect(
    page.getByRole("dialog").getByRole("link", { name: /notes.pdf/ }),
  ).toHaveCount(1);
  await page
    .getByRole("button", { name: "元のチャットを開く", exact: true })
    .click();
  await expect(
    page
      .getByRole("dialog", { name: "元のチャット", exact: true })
      .locator(".message-body"),
  ).toHaveText(title);
  await page
    .getByRole("dialog", { name: "元のチャット", exact: true })
    .getByRole("button", { name: "閉じる", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "閉じる", exact: true })
    .click();
  await expect(
    message.getByRole("button", { name: "タスクにする", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "会話に戻る" }).click();
});
test("views can coexist and settings follow the same account", async ({
  page,
  browser,
}) => {
  await login(page);
  await page.getByRole("button", { name: "ビューを追加", exact: true }).click();
  await page
    .locator(".view-add-menu")
    .getByRole("button", { name: "ボード", exact: true })
    .click();
  const view = prefix();
  await page.getByLabel("ビューの名前", { exact: true }).fill(view);
  await page.getByLabel("横幅（PC）", { exact: true }).selectOption("3");
  await page.getByRole("button", { name: "設定を保存", exact: true }).click();
  await expect(
    page.getByRole("region", { name: view, exact: true }),
  ).toBeVisible();
  const context = await browser.newContext();
  const second = await context.newPage();
  await login(second);
  await expect(
    second.getByRole("region", { name: view, exact: true }),
  ).toBeAttached();
  await page
    .getByRole("button", { name: `${view}の表示設定`, exact: true })
    .click();
  await page.getByRole("button", { name: "ビューを削除", exact: true }).click();
  await expect(
    second.getByRole("region", { name: view, exact: true }),
  ).toHaveCount(0);
  await context.close();
});
test("offline mode is read-only and logout clears user caches", async ({
  page,
  context,
}) => {
  await login(page);
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem("taskroom-active-user")),
    )
    .toBe("demo-owner");
  await context.setOffline(true);
  await expect(page.locator(".offline-banner")).toContainText("編集は再接続後");
  await expect(
    page.getByRole("button", { name: "タスクを追加", exact: true }).first(),
  ).toBeDisabled();
  await page.locator(".task-name").first().click();
  await expect(page.getByLabel("タスク名", { exact: true })).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "変更を保存", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "閉じる", exact: true }).click();
  await context.setOffline(false);
  await expect(page.locator(".offline-banner")).toHaveCount(0);
  await page
    .getByRole("button", { name: "プロフィールを開く", exact: true })
    .click();
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  await expect(
    page.getByRole("button", { name: /Googleでログイン/ }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem("taskroom-active-user")),
  ).toBeNull();
  const remaining = await page.evaluate(async () => {
    const request = indexedDB.open("keyval-store");
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!database.objectStoreNames.contains("keyval")) {
      database.close();
      return [];
    }
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const r = database
        .transaction("keyval")
        .objectStore("keyval")
        .getAllKeys();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    database.close();
    return keys.filter(
      (k) => typeof k === "string" && k.startsWith("taskroom:"),
    );
  });
  expect(remaining).toEqual([]);
});

test("logout clears private caches and the other tab when the generation write exceeds quota", async ({
  page,
  context,
}) => {
  await login(page);
  const second = await context.newPage();
  await second.goto("/");
  await expect(second.locator(".sidebar")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem("taskroom-active-user")),
    )
    .toBe("demo-owner");
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "taskroom-cache-generation")
        throw new DOMException("Storage is full", "QuotaExceededError");
      return original.call(this, key, value);
    };
  });
  await page
    .getByRole("button", { name: "プロフィールを開く", exact: true })
    .click();
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  for (const tab of [page, second]) {
    await expect(tab.locator(".sidebar")).toHaveCount(0);
    await expect(
      tab.getByRole("button", { name: /Googleでログイン/ }),
    ).toBeVisible();
  }
  expect(
    await page.evaluate(() => localStorage.getItem("taskroom-active-user")),
  ).toBeNull();
  expect(
    await page.evaluate(
      () =>
        new Promise<IDBValidKey[]>((resolve, reject) => {
          const open = indexedDB.open("keyval-store");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const keys = db
              .transaction("keyval")
              .objectStore("keyval")
              .getAllKeys();
            keys.onerror = () => {
              db.close();
              reject(keys.error);
            };
            keys.onsuccess = () => {
              db.close();
              resolve(
                keys.result.filter((key) =>
                  String(key).startsWith("taskroom:"),
                ),
              );
            };
          };
        }),
    ),
  ).toEqual([]);
});

test("cached tasks remain readable when the browser is online but the API is unreachable", async ({
  page,
}) => {
  await login(page);
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem("taskroom-active-user")),
    )
    .toBe("demo-owner");
  await page.route("**/api/rpc/snapshot", (route) =>
    route.abort("connectionfailed"),
  );
  await page.reload();
  expect(await page.evaluate(() => navigator.onLine)).toBe(true);
  await expect(
    page.getByRole("heading", { name: "ワークスペース", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".offline-banner")).toContainText("接続が不安定");
  await expect(
    page.getByRole("button", { name: "タスクを追加", exact: true }).first(),
  ).toBeDisabled();
  await page.unroute("**/api/rpc/snapshot");
  await page.reload();
  await expect(page.locator(".offline-banner")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "タスクを追加", exact: true }).first(),
  ).toBeEnabled();
});
test("revoked private data stays hidden while cache deletion is blocked and the API fails", async ({
  page,
}) => {
  let notify: ((message: string) => void) | undefined;
  const revoke = () => notify?.(JSON.stringify({ type: "access-revoked" }));
  await page.routeWebSocket(/\/api\/sync(?:\?|$)/, (socket) => {
    notify = (message) => socket.send(message);
    socket.onMessage((message) => {
      if (message === "ping") socket.send("pong");
    });
  });
  await login(page);
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem("taskroom-active-user")),
    )
    .toBe("demo-owner");
  let reachable = false;
  await page.route("**/api/rpc/snapshot", (route) =>
    reachable ? route.continue() : route.abort("connectionfailed"),
  );
  await page.reload();
  await expect(page.locator(".offline-banner")).toBeVisible();
  await expect(page.locator(".task-row").first()).toBeVisible();
  notify = undefined;
  reachable = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator(".offline-banner")).toHaveCount(0);
  await expect.poll(() => Boolean(notify)).toBe(true);
  await page.evaluate(() => {
    const state = window as unknown as {
      releaseCacheLock?: () => void;
      cacheLockHeld?: boolean;
    };
    void navigator.locks.request(
      "taskroom-cache",
      () =>
        new Promise<void>((resolve) => {
          state.releaseCacheLock = resolve;
          state.cacheLockHeld = true;
        }),
    );
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { cacheLockHeld?: boolean }).cacheLockHeld,
      ),
    )
    .toBe(true);
  try {
    reachable = false;
    const failed = page.waitForEvent("requestfailed", {
      predicate: (request) => request.url().endsWith("/api/rpc/snapshot"),
    });
    revoke();
    await failed;
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(page.locator(".sidebar")).toHaveCount(0);
    await expect(page.locator(".task-row")).toHaveCount(0);
  } finally {
    await page.evaluate(() =>
      (
        window as unknown as { releaseCacheLock?: () => void }
      ).releaseCacheLock?.(),
    );
  }
});
for (const width of [360, 390, 768, 1440])
  test(`responsive layout and task editor at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await login(page);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page
      .getByRole("button", { name: "タスクを追加", exact: true })
      .first()
      .click();
    await expect(page.getByLabel("タスク名", { exact: true })).toBeVisible();
    expect(
      await page
        .getByRole("dialog")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await page.getByRole("button", { name: "閉じる", exact: true }).click();
    await page.screenshot({
      path: `test-results/viewport-${width}.png`,
      fullPage: true,
    });
    expect(errors).toEqual([]);
  });

test("board and calendar drag update one shared task", async ({ page }) => {
  await login(page);
  const title = prefix();
  await create(page, title);
  const handle = page.getByRole("button", {
    name: `${title}を移動`,
    exact: true,
  });
  await handle.scrollIntoViewIfNeeded();
  const start = await handle.boundingBox();
  const target = await page.locator(".board-in_progress").boundingBox();
  if (!start || !target) throw new Error("Board drag coordinates unavailable");
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + 12, start.y + 12, { steps: 3 });
  await page.mouse.move(
    target.x + target.width / 2,
    target.y + target.height / 2,
    { steps: 12 },
  );
  await page.mouse.up();
  await expect(
    page.locator(".board-in_progress .task-card").filter({ hasText: title }),
  ).toHaveCount(1);
  await expect(page.locator(".task-drag-preview")).toHaveCount(0);
  const taskName = page.locator(".task-name").filter({ hasText: title });
  await taskName.scrollIntoViewIfNeeded();
  const taskNameBox = await taskName.boundingBox();
  if (!taskNameBox) throw new Error("Task detail coordinates unavailable");
  // Move between controls before clicking; the drag sensor briefly suppresses
  // clicks on release to avoid opening a card at the end of a drag.
  await page.mouse.move(
    taskNameBox.x + taskNameBox.width / 2,
    taskNameBox.y + taskNameBox.height / 2,
    { steps: 12 },
  );
  await taskName.click();
  await expect(page.getByLabel("ステータス", { exact: true })).toHaveValue(
    "in_progress",
  );
  await page.getByRole("button", { name: "閉じる", exact: true }).click();
  await page.locator(".calendar-container").scrollIntoViewIfNeeded();
  const event = page.locator(".fc-event").filter({ hasText: title });
  await event.scrollIntoViewIfNeeded();
  const date = new Date(`${tokyoDate()}T12:00:00+09:00`);
  date.setUTCDate(
    date.getUTCDate() + (Number(tokyoDate().slice(8)) > 26 ? -1 : 1),
  );
  const moved = tokyoDate(date);
  const box = await event.boundingBox();
  const day = await page
    .locator(`.fc-daygrid-day[data-date="${moved}"]`)
    .boundingBox();
  if (!box || !day) throw new Error("Calendar drag coordinates unavailable");
  await page.mouse.move(
    box.x + Math.min(10, box.width / 2),
    box.y + box.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(box.x + 35, box.y + 30, { steps: 8 });
  await expect(
    page.locator(".fc-event-dragging").filter({ hasText: title }),
  ).toBeVisible();
  await page.mouse.move(day.x + day.width / 2, day.y + day.height / 2, {
    steps: 15,
  });
  await expect(
    page.locator(`.fc-daygrid-day[data-date="${moved}"] .fc-highlight`),
  ).toBeVisible();
  await page.mouse.up();
  await expect(
    page
      .locator(
        `.fc-daygrid-day[data-date="${moved}"] .fc-event:not(.fc-event-dragging)`,
      )
      .filter({ hasText: title }),
  ).toHaveCount(1);
  await page.locator(".task-name").filter({ hasText: title }).click();
  await expect(page.getByLabel("期限の日付", { exact: true })).toHaveValue(
    moved,
  );
});
test("production shell reloads offline and expires task cache after 24 hours", async ({
  page,
  context,
}) => {
  await login(page);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
    .toBe(true);
  await expect(page.locator(".task-row").first()).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem("taskroom-active-user")),
    )
    .toBe("demo-owner");
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(".task-row").first()).toBeVisible();
  await expect(page.locator(".offline-banner")).toBeVisible();
  await page.evaluate(async () => {
    const req = indexedDB.open("keyval-store");
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("keyval", "readwrite"),
        store = transaction.objectStore("keyval"),
        r = store.get("taskroom:demo-owner");
      r.onsuccess = () => {
        const record = r.result;
        record.at = Date.now() - 25 * 3600000;
        record.snapshot.serverTime = new Date(record.at).toISOString();
        store.put(record, "taskroom:demo-owner");
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "オフラインです", exact: true }),
  ).toBeVisible();
  expect(await page.locator(".task-row").count()).toBe(0);
  await context.setOffline(false);
});

test("the task saves once even when Safari delivers the release before the press", async ({
  page,
}) => {
  // MacのSafariは日本語入力中にトラックパッドのタップで押すと、
  // pointerup が pointerdown より先に届き click が起きない（WebKit bug 219670）。
  await login(page);
  const title = prefix();
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  const name = page.getByLabel("タスク名", { exact: true });
  await name.fill(title);
  const create = page.getByRole("button", {
    name: "タスクを作成",
    exact: true,
  });
  await create.scrollIntoViewIfNeeded();
  // 入力中のまま押す（フォーカスで画面が戻らないようにする）。
  await name.evaluate((input: HTMLInputElement) =>
    input.focus({ preventScroll: true }),
  );
  const box = await create.boundingBox();
  if (!box) throw new Error("Create button is missing");
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  const cdp = await page.context().newCDPSession(page);
  const send = (type: "mousePressed" | "mouseReleased") =>
    cdp.send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: "left",
      clickCount: 1,
    });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await send("mouseReleased");
  await send("mousePressed");
  // 同じ操作の離す動作で遅れて届く click では、二重に作成しない。
  await send("mouseReleased");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByLabel("タスクを検索", { exact: true }).fill(title);
  await expect(
    page.locator(".task-row").filter({ hasText: title }),
  ).toHaveCount(1);
});
test("on a touch phone, the task saves with one tap while the name is focused", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  await login(page);
  const title = prefix();
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .tap();
  const name = page.getByLabel("タスク名", { exact: true });
  await name.fill(title);
  const create = page.getByRole("button", {
    name: "タスクを作成",
    exact: true,
  });
  await create.scrollIntoViewIfNeeded();
  await name.evaluate((input: HTMLInputElement) =>
    input.focus({ preventScroll: true }),
  );
  // 押下で preventDefault しても、タップ1回で click が届いて作成される。
  await create.tap();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByLabel("タスクを検索", { exact: true }).fill(title);
  await expect(
    page.locator(".task-row").filter({ hasText: title }),
  ).toHaveCount(1);
  await context.close();
});
test.afterAll(async () => {
  if (!process.env.E2E_BASE_URL) {
    const logs = await readFile("test-results/server-errors.log", "utf8");
    expect(logs).not.toMatch(/\[ERROR\]|Uncaught/);
  }
});
