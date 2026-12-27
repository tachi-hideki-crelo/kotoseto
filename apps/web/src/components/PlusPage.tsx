import { useQuery } from "@tanstack/react-query";
import type { PlusCheckout } from "@taskroom/shared";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { api, errorMessage, tooManyRequests, unauthorized } from "../lib/api";
import {
  closePurchases,
  loadOffer,
  OfferMismatchError,
  openForm,
  type PaymentForm,
  type PlusChoice,
  type PurchaseOutcome,
  purchaseErrorCode,
} from "../lib/purchases";
import { reloadNewest } from "../lib/reload";
import { Button } from "./common";
import ManageButton from "./ManageButton";
import { type Period, PeriodChoice, Terms } from "./PlusTerms";

const TITLE = "プラスの購入";
// With the check before buying this makes 6 of the 10 calls a minute the
// server allows.
const CONFIRM_TRIES = 5;
const CONFIRM_WAIT_MS = 2000;
// The same for a form that was left after a payment was tried in it.
const LEFT_TRIES = 3;
const LEFT_WAIT_MS = 3000;
// Several refused cards in a row do reach that limit. It ends with the minute.
const LIMIT_TRIES = 7;
const LIMIT_WAIT_MS = 10_000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The plan as RevenueCat has it now; null when that could not be found out, or
 * once `over`. Being asked to wait says nothing about a payment, so it waits.
 */
async function check(over: () => boolean) {
  for (let i = 1; ; i++) {
    try {
      return await api.plan.refresh();
    } catch (error) {
      if (!tooManyRequests(error) || i === LIMIT_TRIES || over()) return null;
    }
    await wait(LIMIT_WAIT_MS);
    if (over()) return null;
  }
}

// checking: asking whether the person has Plus already, before the form opens.
// Of the rest, only two lead back to the button to buy: confirming, when nothing
// was found of a form that was left, and unpaid, when the page is shown again.
// unconfirmed: bought, but Plus has not shown up yet. unknown: the same, but it
// is not known whether it was bought. unpaid: the renewal of an earlier
// contract failed and is being tried again, so another one could be paid twice.
type Step =
  | "choose"
  | "checking"
  | "form"
  | "confirming"
  | "unconfirmed"
  | "unknown"
  | "unpaid"
  | "done"
  | "already";

// How a form ended that may have been a purchase.
type Ending = Exclude<PurchaseOutcome, "cancelled">;

const NotOnSale = () => (
  <>
    <p>今は購入できません</p>
    {/* Someone whose renewal failed may come here to put it right. */}
    <ManageButton />
  </>
);
const SignIn = () => (
  <>
    <p>このページを使うには、ログインしてください。</p>
    <p>
      <a href="/">ログインの画面へ</a>
    </p>
  </>
);

function ReloadButton() {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="outline"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void reloadNewest().finally(() => setBusy(false));
      }}
    >
      再読み込み
    </Button>
  );
}

function LoadFailure() {
  return (
    <>
      <p className="form-error" role="alert">
        読み込めませんでした。接続を確かめて、もう一度お試しください。
      </p>
      <ReloadButton />
    </>
  );
}

function PaymentArea({
  checkout,
  choice,
  onEnd,
  onLeave,
  onClose,
}: {
  checkout: PlusCheckout;
  choice: PlusChoice;
  onEnd: (ending: Ending) => void;
  // Left by the person after a payment was tried. `open` tells whether it may
  // still arrive.
  onLeave: (open: () => boolean) => void;
  onClose: (failed: boolean) => void;
}) {
  const target = useRef<HTMLDivElement>(null);
  const form = useRef<PaymentForm | null>(null);
  const [empty, setEmpty] = useState(true);
  useEffect(() => {
    if (!target.current) return;
    let shown = true;
    const opened = openForm(checkout, choice, target.current);
    form.current = opened;
    void opened.drawing.then(() => setEmpty(false));
    opened.outcome.then(
      (outcome) => {
        // Also after the person closed the form.
        if (outcome !== "cancelled") onEnd(outcome);
        else if (shown) onClose(false);
      },
      (error) => {
        console.error("plus_purchase_failed", purchaseErrorCode(error));
        if (shown) onClose(true);
      },
    );
    return () => {
      shown = false;
      opened.leave();
    };
  }, []);
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          const left = form.current;
          if (left?.errorShown()) onEnd("unknown");
          else if (left && left.payment() !== "none")
            onLeave(() => left.payment() === "running" || left.errorShown());
          else onClose(false);
        }}
      >
        購入をやめる
      </Button>
      <div className="plus-checkout">
        {empty && <p role="status">読み込み中…</p>}
        {/* The SDK's own: anything else in it would pass for its content. */}
        <div ref={target} className="h-full" />
      </div>
    </>
  );
}

function Purchase({
  checkout,
  onSale,
  signedIn,
  reload,
}: {
  checkout: PlusCheckout;
  // false once the sale has ended while the page was open.
  onSale: boolean;
  // false once the session has ended while the page was open.
  signedIn: boolean;
  // Reads the checkout again and returns it.
  reload: () => Promise<PlusCheckout | null | undefined>;
}) {
  const [saved, setStep] = useState<Step>("choose");
  const [period, setPeriod] = useState<Period>("month");
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now);
  const left = useRef(false);
  const starting = useRef(false);
  const ended = useRef<Ending | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const focusedStep = useRef<Step | null>(null);
  const shownStep = useRef<Step>("choose");

  // The plan may also turn to Plus in another tab, or by RevenueCat's notice.
  const plus = checkout.plan === "plus";
  const beforePaying = (step: Step) =>
    step === "choose" || step === "checking" || step === "form";
  const step = !plus
    ? saved
    : beforePaying(saved) || saved === "already" || saved === "unpaid"
      ? "already"
      : "done";
  const selling = beforePaying(step);
  shownStep.current = step;

  const offer = useQuery({
    queryKey: ["plus-offer", checkout.userId],
    queryFn: () =>
      loadOffer(checkout).catch((error) => {
        if (!(error instanceof OfferMismatchError))
          console.error("plus_offer_failed", purchaseErrorCode(error));
        throw error;
      }),
    enabled: selling,
    retry: false,
    networkMode: "always",
    // The terms must not change under an open form. start() reads them again.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });

  useEffect(() => {
    left.current = false;
    // The dates on the page must be right on the next day too.
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      left.current = true;
      window.clearInterval(timer);
      closePurchases();
    };
  }, []);
  // The Back button may show the page again just as it was left for the
  // contract. It may be settled by now, which the check before buying finds out.
  useEffect(() => {
    const shown = ({ persisted }: PageTransitionEvent) => {
      if (!persisted || shownStep.current !== "unpaid") return;
      ended.current = null;
      setStep("choose");
    };
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);
  // What was focused is gone when the step changes.
  useEffect(() => {
    if (step === "checking") return;
    if (focusedStep.current) area.current?.focus();
    // On a phone the form would open below the edge of the screen.
    if (step === "form") area.current?.scrollIntoView();
    focusedStep.current = step;
  }, [step]);

  async function start() {
    if (starting.current) return;
    starting.current = true;
    setError("");
    setNow(Date.now());
    setStep("checking");
    try {
      const { plan, unpaid } = await api.plan.refresh();
      // The trial may have been used on another device since the page was
      // opened, and the terms above the button are what the person agreed to.
      const latest = await offer.refetch();
      // Last, as nothing stops a form that is open: the sale may have ended, or
      // the session may be over or belong to another person by now, while the
      // SDK would still buy for this one.
      const current = await reload();
      // A form closed before this may have ended in a purchase meanwhile.
      if (ended.current) return;
      if (plan === "plus" || current?.plan === "plus")
        return setStep("already");
      if (unpaid) return setStep("unpaid");
      if (current?.userId !== checkout.userId) return setStep("choose");
      const changed =
        latest.data?.[period].trial !== offer.data?.[period].trial;
      if (changed && latest.isSuccess)
        setError(
          "お申し込みの内容が変わりました。確かめてから、もう一度押してください。",
        );
      setStep(changed || latest.isError ? "choose" : "form");
    } catch (error) {
      if (ended.current) return;
      setError(errorMessage(error));
      setStep("choose");
      if (unauthorized(error)) void reload().catch(() => {});
    } finally {
      starting.current = false;
    }
  }
  async function confirm(tries: number) {
    setStep("confirming");
    for (let i = 0; i < tries; i++) {
      if (i) await wait(CONFIRM_WAIT_MS);
      if (left.current) return;
      // A failed check only means that it is not known yet.
      const answer = await check(() => left.current);
      if (left.current) return;
      if (answer?.plan === "plus") return setStep("done");
      // The contract RevenueCat speaks of is the one that is not paid.
      if (answer?.unpaid && ended.current === "already")
        return setStep("unpaid");
    }
    setStep(ended.current === "done" ? "unconfirmed" : "unknown");
  }
  async function checkLeft(open: () => boolean) {
    // The form may still end in a purchase, which has its own check.
    const over = () => left.current || ended.current !== null;
    setStep("confirming");
    for (let i = 0; i < LEFT_TRIES; i++) {
      if (i) await wait(LEFT_WAIT_MS);
      if (over()) return;
      const answer = await check(over);
      if (over()) return;
      if (!answer) {
        ended.current = "unknown";
        return setStep("unknown");
      }
      if (answer.plan === "plus") {
        ended.current = "done";
        return setStep("done");
      }
      if (answer.unpaid) return setStep("unpaid");
    }
    // Not found yet is not the same as not paid, while the SDK is still at it
    // or shows an error that says nothing about the money.
    if (open()) {
      ended.current = "unknown";
      return setStep("unknown");
    }
    setStep("choose");
  }
  function onEnd(ending: Ending) {
    if (left.current) return;
    const before = ended.current;
    // Of two forms, the one that says more decides what the page says.
    if (!before || ending === "done" || before === "unknown")
      ended.current = ending;
    if (!before) void confirm(CONFIRM_TRIES);
    else if (ending === "done")
      setStep((step) =>
        step === "unknown" || step === "unpaid" ? "unconfirmed" : step,
      );
  }
  function onClose(failed: boolean) {
    // Not after another form has already ended in a purchase.
    if (ended.current) return;
    if (failed)
      setError(
        "購入の手続きを完了できませんでした。時間をおいてページを読み込み直し、もう一度お試しください。",
      );
    setStep("choose");
  }

  // A form that is open and what follows it stay: the person may have paid.
  if (
    !signedIn &&
    (step === "choose" ||
      step === "checking" ||
      step === "already" ||
      step === "unpaid")
  )
    return <SignIn />;
  if (!onSale && (step === "choose" || step === "checking"))
    return <NotOnSale />;
  if (selling && offer.isError)
    return offer.error instanceof OfferMismatchError ? (
      <p role="alert">
        プラスの購入は準備中です。時間をおいて、もう一度お試しください。
      </p>
    ) : (
      <LoadFailure />
    );
  if (selling && !offer.data) return <p role="status">読み込み中…</p>;
  const choice = offer.data?.[period];
  return (
    <>
      {selling && offer.data && choice && (
        <>
          <PeriodChoice
            offer={offer.data}
            period={period}
            disabled={step !== "choose"}
            onChange={setPeriod}
          />
          <section>
            <h2>お申し込みの内容</h2>
            <Terms period={period} choice={choice} now={now} />
          </section>
          <nav className="legal-links" aria-label="規約とポリシー">
            {[
              ["/terms", "利用規約"],
              ["/privacy", "プライバシーポリシー"],
              ["/legal/commerce", "特定商取引法に基づく表記"],
            ].map(([href, text]) => (
              <a key={href} href={href} target="_blank" rel="noreferrer">
                {text}
              </a>
            ))}
          </nav>
        </>
      )}
      <div ref={area} tabIndex={-1} className="plus-action">
        {(step === "choose" || step === "checking") && (
          <>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <Button
              size="lg"
              disabled={step === "checking"}
              onClick={() => void start()}
            >
              {step === "checking" ? "確認しています…" : "お支払いの入力へ進む"}
            </Button>
          </>
        )}
        {step === "form" && choice && (
          <PaymentArea
            checkout={checkout}
            choice={choice}
            onEnd={onEnd}
            onLeave={(open) => void checkLeft(open)}
            onClose={onClose}
          />
        )}
        <div role="status">
          {step === "confirming" && <p>お支払いを確認しています…</p>}
          {step === "unconfirmed" && (
            <p>お申し込みは完了しています。反映まで数分かかることがあります</p>
          )}
          {step === "unknown" && (
            <p>
              お支払いが完了したか、確認できませんでした。数分待ってから「もう一度確かめる」を押してください。プラスにならないときは、ページを読み込み直すと、もう一度申し込めます。
            </p>
          )}
          {step === "unpaid" && (
            <p>
              前の契約のお支払いを確認できていません。「お支払いと解約」で、カードの変更か解約をしてください。
            </p>
          )}
          {step === "done" && <p>プラスになりました。ありがとうございます。</p>}
          {step === "already" && <p>すでにプラスです</p>}
        </div>
        {(step === "unconfirmed" || step === "unknown") && (
          <Button variant="outline" onClick={() => void confirm(1)}>
            もう一度確かめる
          </Button>
        )}
        {step === "unpaid" && <ManageButton />}
        {step === "done" && (
          <p className="form-hint">
            お支払いの変更と解約は、「設定」→「プラン」からできます。
          </p>
        )}
        {step === "already" && (
          <p className="form-hint">
            今のプランは、「設定」→「プラン」で確かめられます。
          </p>
        )}
      </div>
    </>
  );
}

export default function PlusPage() {
  const query = useQuery({
    queryKey: ["plus-checkout"],
    queryFn: () => api.plan.checkout(),
    retry: false,
    networkMode: "always",
  });
  useEffect(() => {
    const previous = document.title;
    document.title = `${TITLE} — コトセト`;
    return () => {
      document.title = previous;
    };
  }, []);
  // The sale may end while someone is paying, and they still need the page.
  const last = useRef<PlusCheckout | null>(null);
  if (query.data) last.current = query.data;
  const checkout = query.data === null ? last.current : query.data;
  let content: ReactNode;
  if (checkout)
    content = (
      <Purchase
        key={checkout.userId}
        checkout={checkout}
        onSale={query.data !== null}
        signedIn={!unauthorized(query.error)}
        reload={async () => (await query.refetch({ throwOnError: true })).data}
      />
    );
  else if (unauthorized(query.error)) content = <SignIn />;
  else if (query.data === null) content = <NotOnSale />;
  else if (query.isPending) content = <p role="status">読み込み中…</p>;
  else content = <LoadFailure />;
  return (
    <main className="legal-page">
      <article className="legal-document plus-page">
        <a className="legal-back" href="/">
          コトセトに戻る
        </a>
        <h1>{TITLE}</h1>
        {content}
      </article>
    </main>
  );
}
