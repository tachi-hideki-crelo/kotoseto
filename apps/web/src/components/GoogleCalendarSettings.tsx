import {
  type CalendarSettings,
  GOOGLE_CALENDAR_SCOPES,
  type GoogleCalendarStatus,
  type Snapshot,
} from "@taskroom/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { useRevealPlanLimit } from "../lib/plan-limit";
import { Button, Field } from "./common";
export default function GoogleCalendarSettings({
  snapshot,
  disabled,
}: {
  snapshot: Snapshot;
  disabled: boolean;
}) {
  const [status, setStatus] = useState<GoogleCalendarStatus | null>(null),
    [form, setForm] = useState<CalendarSettings | null>(null),
    [error, setError] = useState<string | null>(null),
    [readError, setReadError] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState<string | null>(null);
  const [resetReady, setResetReady] = useState(false);
  const [errorRef, reveal] = useRevealPlanLimit<HTMLParagraphElement>();
  const mounted = useRef(true),
    lock = useRef(false);
  const projectsRef = useRef(snapshot.projects);
  projectsRef.current = snapshot.projects;
  const reads = useRef(0);
  const load = useCallback(async (reset = false) => {
    if (reset) setError(null);
    const read = ++reads.current;
    try {
      const next = await api.googleCalendar.status({});
      if (!mounted.current || read !== reads.current) return;
      setStatus(next);
      setForm((current) =>
        reset || !current
          ? {
              enabled: next.enabled,
              taskScope: next.taskScope,
              version: next.version,
              projectIds: next.projectIds.filter((id) =>
                projectsRef.current.some((p) => p.id === id),
              ),
            }
          : current,
      );
      setReadError(null);
    } catch (cause) {
      if (mounted.current && read === reads.current)
        setReadError(errorMessage(cause));
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    void load(true);
    const timer = setInterval(() => {
      if (!lock.current) void load();
    }, 10000);
    return () => {
      mounted.current = false;
      clearInterval(timer);
    };
  }, [load]);
  async function run(action: () => Promise<void>) {
    if (disabled || lock.current) return;
    lock.current = true;
    reads.current += 1;
    setBusy(true);
    setError(null);
    setReadError(null);
    setNotice(null);
    try {
      await action();
    } catch (cause) {
      if (mounted.current) {
        setError(errorMessage(cause));
        reveal(cause);
      }
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function connect() {
    await run(async () => {
      const response = await fetch("/api/auth/link-social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "google",
          scopes: GOOGLE_CALENDAR_SCOPES,
          callbackURL: location.origin + "/?settings=google-calendar",
          errorCallbackURL: location.origin + "/?settings=google-calendar",
          disableRedirect: true,
          additionalParams: {
            access_type: "offline",
            prompt: "consent select_account",
          },
        }),
      });
      if (!response.ok)
        throw new Error(
          "Googleアカウントとの連携を開始できませんでした。ログイン状態を確認してください。",
        );
      const result: unknown = await response.json();
      const url =
        result &&
        typeof result === "object" &&
        "url" in result &&
        typeof result.url === "string"
          ? new URL(result.url)
          : null;
      if (
        url?.protocol !== "https:" ||
        url.hostname !== "accounts.google.com" ||
        url.port ||
        url.username ||
        url.password
      )
        throw new Error("Googleの連携先を確認できませんでした。");
      if (mounted.current) location.assign(url.href);
    });
  }
  const message = error ?? readError;
  if (!status || !form)
    return (
      <div>
        {message ? (
          <>
            <p className="form-error" role="alert">
              {message}
            </p>
            <Button onClick={() => void load(true)}>再読み込み</Button>
          </>
        ) : (
          <p role="status">連携設定を読み込んでいます…</p>
        )}
      </div>
    );
  const locked = disabled || busy || !status.available;
  // An older server does not send planAllowed.
  const planBlocked = status.planAllowed === false;
  return (
    <div className="stack-form calendar-settings">
      <h3>Googleカレンダー連携</h3>
      <p className="form-hint">
        コトセト専用カレンダーに、選んだ期限付きタスクを予定として自動反映します。Google側での編集はコトセトには反映されません。
      </p>
      {planBlocked && <p>Googleカレンダー連携は、プラスで使えます</p>}
      {!status.available && (
        <p className="form-error" role="alert">
          Googleカレンダー連携の接続設定が必要です。
        </p>
      )}
      <p>Googleアカウント：{status.authorized ? "連携済み" : "未連携"}</p>
      <Button disabled={locked} onClick={() => void connect()}>
        {status.authorized
          ? "Googleアカウントを再連携"
          : "Googleアカウントを連携"}
      </Button>
      <p className="form-hint">
        Googleで専用カレンダーの作成・予定管理と、連携先確認のためのカレンダー一覧の読み取りを許可します。許可後、この画面で自動同期をONにして保存してください。
      </p>
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={form.enabled}
          disabled={
            locked || (!form.enabled && (!status.authorized || planBlocked))
          }
          onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
        />
        自動同期をONにする
      </label>
      <Field label="同期するタスク">
        <select
          value={form.taskScope}
          disabled={locked}
          onChange={(e) =>
            setForm({
              ...form,
              taskScope: e.target.value as CalendarSettings["taskScope"],
            })
          }
        >
          <option value="assigned">自分が担当するタスク</option>
          <option value="projects">選択したプロジェクトの全タスク</option>
        </select>
      </Field>
      {form.taskScope === "projects" && (
        <fieldset disabled={locked}>
          <legend>同期するプロジェクト</legend>
          {snapshot.projects.length ? (
            snapshot.projects.map((p) => (
              <label className="checkbox-label" key={p.id}>
                <input
                  type="checkbox"
                  checked={form.projectIds.includes(p.id)}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      projectIds: e.target.checked
                        ? [...form.projectIds, p.id]
                        : form.projectIds.filter((id) => id !== p.id),
                    })
                  }
                />
                {p.emoji ?? ""} {p.name}
              </label>
            ))
          ) : (
            <p className="form-hint">参加しているプロジェクトがありません。</p>
          )}
        </fieldset>
      )}
      <p className="form-hint">
        日付だけの期限は終日、開始〜終了のあるタスクはその期間で登録します。日時だけの期限は30分前からの予定になります。通常は数分以内、初回や件数が多い場合は順次反映します。
      </p>
      <p className="form-hint">
        完了したタスクは「✓」付きで残します。タスクの削除、期限の解除、担当・対象の変更時は対応する予定を削除します。同期をOFFにしても、登録済みの予定は残ります。
      </p>
      <Button
        className="primary-button"
        disabled={
          locked ||
          (form.enabled && (!status.authorized || planBlocked)) ||
          (form.enabled &&
            form.taskScope === "projects" &&
            !form.projectIds.length)
        }
        onClick={() =>
          void run(async () => {
            const next = await api.googleCalendar.save(form);
            if (mounted.current) {
              setStatus(next);
              setForm({ ...form, version: next.version });
              setNotice("同期設定を保存しました。");
            }
          })
        }
      >
        設定を保存
      </Button>
      <Button
        disabled={locked || planBlocked || !status.enabled || status.syncing}
        onClick={() =>
          void run(async () => {
            await api.googleCalendar.sync({});
            if (mounted.current)
              setNotice("同期を受け付けました。順次反映します。");
            await load();
          })
        }
      >
        {status.syncing ? "同期中…" : "今すぐ同期"}
      </Button>
      {(status.creationUncertain || status.calendarMissing) &&
        !status.syncing && (
          <div className="stack-form">
            {resetReady ? (
              <>
                <p className="form-hint">
                  既存の専用カレンダーが確認できないと、新しいカレンダーが追加される場合があります。作成をやり直しますか？
                </p>
                <Button
                  disabled={locked || planBlocked}
                  onClick={() =>
                    void run(async () => {
                      const next = await api.googleCalendar.restartCreation({
                        version: status.version,
                      });
                      if (mounted.current) {
                        setStatus(next);
                        setForm({ ...form, version: next.version });
                        setResetReady(false);
                      }
                    })
                  }
                >
                  確認して作成をやり直す
                </Button>
                <Button disabled={busy} onClick={() => setResetReady(false)}>
                  キャンセル
                </Button>
              </>
            ) : (
              <Button
                disabled={locked || planBlocked}
                onClick={() => setResetReady(true)}
              >
                専用カレンダーの作成をやり直す
              </Button>
            )}
          </div>
        )}
      {status.lastSyncAt && (
        <p className="form-hint">
          最終同期：
          {new Date(status.lastSyncAt).toLocaleString("ja-JP", {
            timeZone: "Asia/Tokyo",
          })}
        </p>
      )}
      {status.error && (
        <p className="form-error" role="alert">
          {status.error}
        </p>
      )}
      {message && (
        <>
          <p ref={errorRef} className="form-error" role="alert">
            {message}
          </p>
          <Button disabled={busy} onClick={() => void load(true)}>
            再読み込み
          </Button>
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}
