import {
  type CompletedTaskVisibility,
  type Layout,
  retentionNotice,
  type Snapshot,
} from "@taskroom/shared";
import {
  BookOpen,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CreditCard,
  MonitorDown,
  Palette,
  Repeat2,
  Sparkles,
  UserMinus,
  UserRound,
  UsersRound,
  UserX,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { errorMessage } from "../lib/api";
import { canInstallApp, installApp } from "../lib/app-install";
import { webContactUrl } from "../lib/contact";
import { useRevealPlanLimit } from "../lib/plan-limit";
import BlockedUsersSettings from "./BlockedUsersSettings";
import { Button, Field, Modal } from "./common";
import GoogleCalendarSettings from "./GoogleCalendarSettings";
import PlanSettings from "./PlanSettings";
import StorageUsageRow from "./StorageUsageRow";

type Section = "theme" | "completed" | "calendar" | "blocked" | "plan";

export default function SettingsDialog({
  snapshot,
  disabled,
  initialSection,
  onClose,
  onProfile,
  onRecurring,
  onFriends,
  onAccountDeletion,
  onWelcomeGuide,
  onTheme,
  onCompletedVisibility,
}: {
  snapshot: Snapshot;
  disabled: boolean;
  initialSection?: "plan";
  onClose: () => void;
  onProfile: () => void;
  onRecurring: () => void;
  onFriends: () => void;
  onAccountDeletion: () => void;
  onWelcomeGuide: () => void;
  onTheme: (theme: Layout["theme"]) => Promise<void>;
  onCompletedVisibility: (value: CompletedTaskVisibility) => Promise<void>;
}) {
  const [section, setSection] = useState<"index" | Section>(
    () =>
      initialSection ??
      (new URLSearchParams(location.search).get("settings") ===
      "google-calendar"
        ? "calendar"
        : "index"),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorRef, reveal] = useRevealPlanLimit<HTMLParagraphElement>();
  const locked = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const url = new URL(location.href);
    if (url.searchParams.get("settings") === "google-calendar") {
      url.searchParams.delete("settings");
      history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    return () => {
      mounted.current = false;
    };
  }, []);
  async function save(action: () => Promise<void>) {
    if (disabled || locked.current) return;
    locked.current = true;
    setSaving(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      if (mounted.current) {
        setError(errorMessage(cause));
        reveal(cause);
      }
    } finally {
      locked.current = false;
      if (mounted.current) setSaving(false);
    }
  }
  function open(next: Section) {
    setSection(next);
    setError(null);
  }
  return (
    <Modal title="設定" closeOnBackdrop onClose={onClose}>
      <div className="modal-body settings-body">
        {section === "index" ? (
          <div className="settings-menu">
            <h3>アカウント</h3>
            <SettingsRow
              icon={UserRound}
              title="プロフィール"
              description="名前・アイコンの変更とログアウト"
              onClick={onProfile}
            />
            {snapshot.plan && (
              <SettingsRow
                icon={CreditCard}
                title="プラン"
                description="今のプランと、使っている量の確認"
                onClick={() => open("plan")}
              />
            )}
            <StorageUsageRow />
            <SettingsRow
              icon={UserX}
              title="ブロック中のユーザー"
              description="ブロックした人の確認と解除"
              onClick={() => open("blocked")}
            />
            <SettingsRow
              icon={UserMinus}
              title="退会"
              description="アカウントとデータを削除します"
              onClick={onAccountDeletion}
            />
            <h3>表示とタスク</h3>
            <SettingsRow
              icon={UsersRound}
              title="ともだちリスト"
              description="ともだちの管理と、届いたプロジェクト招待の確認"
              onClick={onFriends}
            />
            <SettingsRow
              icon={Palette}
              title="表示テーマ"
              description="ライト・ダーク・端末に合わせた表示を選びます"
              onClick={() => open("theme")}
            />
            <SettingsRow
              icon={CircleCheck}
              title="完了したタスクの表示"
              description="完了したタスクを非表示にするタイミングを選びます"
              onClick={() => open("completed")}
            />
            <SettingsRow
              icon={Repeat2}
              title="定期タスクの管理"
              description="繰り返し設定の確認・停止・削除を行います"
              onClick={onRecurring}
            />
            <InstallAppRow />
            <h3>ヘルプ</h3>
            <SettingsRow
              icon={BookOpen}
              title="使い方ガイド"
              description="機能の使い方とよくある質問"
              href="/help"
            />
            <SettingsRow
              icon={Sparkles}
              title="はじめの説明をもう一度見る"
              description="最初に出る説明を、もう一度表示します"
              onClick={onWelcomeGuide}
            />
            <h3>外部サービスとの連携</h3>
            <SettingsRow
              icon={CalendarDays}
              title="Googleカレンダー連携"
              description="期限付きタスクをGoogleカレンダーへ自動反映します"
              onClick={() => open("calendar")}
            />
            <p className="legal-links">
              <a href="/terms" target="_blank" rel="noreferrer">
                利用規約
              </a>
              <a href="/privacy" target="_blank" rel="noreferrer">
                プライバシーポリシー
              </a>
              <a href={webContactUrl()} target="_blank" rel="noreferrer">
                お問い合わせ
              </a>
            </p>
          </div>
        ) : (
          <div className="stack-form settings-detail">
            <Button
              variant="ghost"
              className="settings-back"
              disabled={saving}
              onClick={() => {
                setSection("index");
                setError(null);
              }}
            >
              <ChevronLeft size={17} />
              設定に戻る
            </Button>
            {section === "blocked" ? (
              <BlockedUsersSettings
                key={snapshot.user.id}
                snapshot={snapshot}
                disabled={disabled}
              />
            ) : section === "plan" ? (
              <PlanSettings key={snapshot.user.id} snapshot={snapshot} />
            ) : section === "calendar" ? (
              <GoogleCalendarSettings
                key={snapshot.user.id}
                snapshot={snapshot}
                disabled={disabled}
              />
            ) : section === "theme" ? (
              <>
                <Field label="表示テーマ">
                  <select
                    value={snapshot.layout.theme}
                    disabled={disabled || saving || !snapshot.workspace}
                    onChange={(e) => {
                      const theme = e.target.value as Layout["theme"];
                      void save(() => onTheme(theme));
                    }}
                  >
                    <option value="system">端末の設定に合わせる</option>
                    <option value="light">ライト</option>
                    <option value="dark">ダーク</option>
                  </select>
                </Field>
                <p className="form-hint">
                  表示の設定はPC用に保存されます。スマホとは別に設定できます。
                </p>
              </>
            ) : (
              <>
                <Field label="完了したタスクの表示">
                  <select
                    value={snapshot.layout.completedTaskVisibility ?? "keep"}
                    disabled={disabled || saving || !snapshot.workspace}
                    aria-describedby="completed-task-visibility-hint"
                    onChange={(e) => {
                      const value = e.target.value as CompletedTaskVisibility;
                      void save(() => onCompletedVisibility(value));
                    }}
                  >
                    <option value="keep">そのまま表示する</option>
                    <option value="immediate">完了したら非表示</option>
                    <option value="7_days">完了から7日後に非表示</option>
                    <option value="1_month">完了から1か月後に非表示</option>
                    <option value="3_months">完了から3か月後に非表示</option>
                  </select>
                </Field>
                <p id="completed-task-visibility-hint" className="form-hint">
                  自分の一覧・ボード・タイムライン・カードだけに適用され、カレンダーには適用されません。非表示のタスクは「過去のタスク」で確認できます。通常の一覧には直近50件の完了タスクを表示します。
                  <br />
                  完了日時からの経過で判定します。TOPは履歴内のタスクも含めて集計します。
                  {snapshot.plan
                    ? retentionNotice(snapshot.plan)
                    : "完了から1年を過ぎたタスクは、チーム全員の共有データから自動削除されます。"}
                </p>
              </>
            )}
            {error && (
              <p ref={errorRef} className="form-error" role="alert">
                保存できませんでした。{error}
              </p>
            )}
            {saving && (
              <p className="form-hint" role="status">
                設定を保存しています…
              </p>
            )}
          </div>
        )}
        <p className="form-hint">コトセト Web バージョン {__APP_VERSION__}</p>
      </div>
    </Modal>
  );
}
// Shown only where the browser can install the site as an app.
function InstallAppRow() {
  const [result, setResult] = useState<"installed" | "failed" | null>(null);
  // The browser's dialog is open; a second call would only fail.
  const installing = useRef(false);
  const resultRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (result) resultRef.current?.scrollIntoView({ block: "nearest" });
  }, [result]);
  if (!canInstallApp()) return null;
  async function install() {
    if (installing.current) return;
    installing.current = true;
    setResult(null);
    try {
      if (await installApp()) setResult("installed");
    } catch (cause) {
      console.error("App install failed", cause);
      setResult("failed");
    } finally {
      installing.current = false;
    }
  }
  return (
    <>
      <SettingsRow
        icon={MonitorDown}
        title="パソコンにアプリとして入れる"
        description="専用の窓で、タブを探さずに開けます"
        onClick={() => void install()}
      />
      {result === "installed" && (
        <p ref={resultRef} className="form-hint" role="status">
          アプリとして使えるようになりました。次からは、パソコンの検索欄で「コトセト」と検索すると開けます（Mac
          は ⌘ + スペース、Windows はスタートメニュー）。
        </p>
      )}
      {result === "failed" && (
        <p ref={resultRef} className="form-error" role="alert">
          アプリとして入れられませんでした。ブラウザのメニューから入れてください。
          <a href="/help#install" target="_blank" rel="noreferrer">
            入れ方を見る
          </a>
        </p>
      )}
    </>
  );
}
// A row opens a settings section (onClick) or another page in a new tab
// (href).
function SettingsRow({
  icon: Icon,
  title,
  description,
  ...target
}: {
  icon: typeof UserRound;
  title: string;
  description: string;
} & ({ onClick: () => void } | { href: string })) {
  const descriptionId = useId();
  const content = (
    <>
      <span className="settings-menu-icon">
        <Icon size={22} aria-hidden />
      </span>
      <span className="settings-menu-copy">
        <strong>{title}</strong>
        <small id={descriptionId}>{description}</small>
      </span>
      <ChevronRight size={17} aria-hidden className="settings-menu-chevron" />
    </>
  );
  return "href" in target ? (
    <a
      className="settings-menu-row"
      href={target.href}
      target="_blank"
      rel="noreferrer"
      aria-label={title}
      aria-describedby={descriptionId}
    >
      {content}
    </a>
  ) : (
    <button
      type="button"
      className="settings-menu-row"
      aria-label={title}
      aria-describedby={descriptionId}
      onClick={target.onClick}
    >
      {content}
    </button>
  );
}
