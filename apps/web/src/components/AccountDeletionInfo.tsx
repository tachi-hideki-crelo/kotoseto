import {
  ACCOUNT_DELETION_BACKUP_NOTE,
  ACCOUNT_DELETION_ERASED,
  ACCOUNT_DELETION_GOOGLE_NOTE,
  ACCOUNT_DELETION_KEPT,
  accountDeletionBillingNote,
} from "@taskroom/shared";
import { useEffect } from "react";
import LegalLinks from "./LegalLinks";

// Public page (no login) registered as the data deletion URL for the stores.
export default function AccountDeletionInfo() {
  useEffect(() => {
    const previous = document.title;
    const canonical = document.querySelector<HTMLLinkElement>(
      'link[rel="canonical"]',
    );
    const previousHref = canonical?.href;
    document.title = "アカウントの削除（退会） — コトセト";
    if (canonical) canonical.href = `${location.origin}/account-deletion`;
    return () => {
      document.title = previous;
      if (canonical && previousHref) canonical.href = previousHref;
    };
  }, []);
  return (
    <main className="info-page">
      <article className="info-card">
        <h1>アカウントの削除（退会）</h1>
        <p>
          コトセトのアカウントは、ウェブ版とアプリのどちらからでも、ご自身で削除できます。
        </p>
        <h2>退会の手順</h2>
        <ol>
          <li>コトセトにログインします。</li>
          <li>「設定」→「アカウント」→「退会」を開きます。</li>
          <li>
            ご自身がホストで、ほかのメンバーもいるプロジェクトは、ホストを譲る相手を選ぶか、削除するかを選びます。
          </li>
          <li>
            消えるものと残るものを確認し、「退会する」と入力して確定します。
          </li>
        </ol>
        <p>
          <a className="info-link" href="/?settings=account-deletion">
            ログインして退会する
          </a>
        </p>
        <h2>消えるもの</h2>
        <ul>
          {ACCOUNT_DELETION_ERASED.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <h2>残るもの</h2>
        <p>{ACCOUNT_DELETION_KEPT}</p>
        <p>
          プラスの購入のページを開いたことがある場合は、購入を管理する外部のサービス
          RevenueCat に、利用者 ID
          と、支払いの入力へ進んだ場合のメールアドレス、購入の記録が、通常は約1日残ります。プラスの売上の記録（メールアドレスを含みます）は、法令で保存が必要なため、Stripe
          に残ります。
        </p>
        <h2>プラスを契約している場合</h2>
        <ul>
          {/* The dialog knows where Plus was bought; here the text has to say. */}
          <li>
            ウェブ版で購入したプラスは、{accountDeletionBillingNote("web")}
          </li>
          <li>{accountDeletionBillingNote("app_store")}</li>
          <li>{accountDeletionBillingNote("play_store")}</li>
        </ul>
        <h2>Google カレンダー</h2>
        <p>{ACCOUNT_DELETION_GOOGLE_NOTE}</p>
        <h2>バックアップ</h2>
        <p>{ACCOUNT_DELETION_BACKUP_NOTE}</p>
        <LegalLinks />
      </article>
    </main>
  );
}
