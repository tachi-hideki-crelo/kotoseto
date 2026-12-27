import { useQuery } from "@tanstack/react-query";
import type { PlusCheckout } from "@taskroom/shared";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { api, errorMessage, unauthorized } from "../lib/api";
import {
  buy,
  closePurchases,
  loadOffer,
  OfferMismatchError,
  type PlusChoice,
  purchaseErrorCode,
} from "../lib/purchases";
import { Button } from "./common";
import { type Period, PeriodChoice, Terms } from "./PlusTerms";

const TITLE = "プラスの購入";
// With the check before buying this makes 6 of the 10 calls a minute the
// server allows.
const CONFIRM_TRIES = 5;
const CONFIRM_WAIT_MS = 2000;

// checking: asking whether the person has Plus already, before the form opens.
// The rest come after a purchase and never lead back to the button to buy.
// unconfirmed: paid, but Plus has not shown up yet. unknown: the same, but it
// is not known whether it was paid.
type Step =
  | "choose"
  | "checking"
  | "form"
  | "confirming"
  | "unconfirmed"
  | "unknown"
  | "done"
  | "already";

// How sure it is that a purchase was paid.
type Paid = "sure" | "unknown";

const NotOnSale = () => <p>今は購入できません</p>;

function LoadFailure() {
  return (
    <>
      <p className="form-error" role="alert">
        読み込めませんでした。接続を確かめて、もう一度お試しください。
      </p>
      {/* A whole reload also gets the new files after an update of the app. */}
      <Button variant="outline" onClick={() => location.reload()}>
        再読み込み
      </Button>
    </>
  );
}

function PaymentForm({
  choice,
  email,
  onEnd,
  onClose,
}: {
  choice: PlusChoice;
  email: string;
  onEnd: (paid: Paid) => void;
  onClose: (failed: boolean) => void;
}) {
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!target.current) return;
    let shown = true;
    buy(choice, email, target.current).then(
      (outcome) => {
        // The SDK cannot be told to stop, so a payment that was on its way when
        // the person closed the form still counts.
        if (outcome !== "cancelled")
          onEnd(outcome === "unknown" ? "unknown" : "sure");
        else if (shown) onClose(false);
      },
      (error) => {
        console.error("plus_purchase_failed", purchaseErrorCode(error));
        if (shown) onClose(true);
      },
    );
    return () => {
      shown = false;
    };
  }, []);
  return (
    <>
      <Button variant="outline" onClick={() => onClose(false)}>
        購入をやめる
      </Button>
      <div ref={target} className="plus-checkout" />
    </>
  );
}

function Purchase({
  checkout,
  onSale,
  reload,
}: {
  checkout: PlusCheckout;
  // false once the sale has ended while the page was open.
  onSale: boolean;
  // Reads the checkout again and returns it.
  reload: () => Promise<PlusCheckout | null | undefined>;
}) {
  const [saved, setStep] = useState<Step>("choose");
  const [period, setPeriod] = useState<Period>("month");
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now);
  const left = useRef(false);
  const starting = useRef(false);
  const paid = useRef<Paid | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const focusedStep = useRef<Step | null>(null);

  // The plan may also turn to Plus in another tab, or by RevenueCat's notice.
  const plus = checkout.plan === "plus";
  const beforePaying = (step: Step) =>
    step === "choose" || step === "checking" || step === "form";
  const step = !plus
    ? saved
    : beforePaying(saved) || saved === "already"
      ? "already"
      : "done";
  const selling = beforePaying(step);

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
    // Reading it again would replace the SDK under an open form.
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
      const { plan } = await api.plan.refresh();
      // The session may belong to another person by now, while the SDK would
      // still buy for this one.
      const current = await reload();
      // A form closed before this may have ended in a purchase meanwhile.
      if (paid.current) return;
      if (plan === "plus") setStep("already");
      else setStep(current?.userId === checkout.userId ? "form" : "choose");
    } catch (error) {
      if (paid.current) return;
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
      if (i)
        await new Promise((resolve) => setTimeout(resolve, CONFIRM_WAIT_MS));
      if (left.current) return;
      // A failed check only means that it is not known yet.
      const answer = await api.plan.refresh().catch(() => null);
      if (answer?.plan === "plus") return setStep("done");
    }
    setStep(paid.current === "sure" ? "unconfirmed" : "unknown");
  }
  function onEnd(result: Paid) {
    if (left.current) return;
    const first = !paid.current;
    // Of two forms, one that was surely paid decides what the page says.
    if (paid.current !== "sure") paid.current = result;
    if (first) void confirm(CONFIRM_TRIES);
    else if (result === "sure")
      setStep((step) => (step === "unknown" ? "unconfirmed" : step));
  }
  function onClose(failed: boolean) {
    // Not after another form has already ended in a purchase.
    if (paid.current) return;
    if (failed)
      setError(
        "購入の手続きを完了できませんでした。時間をおいて、もう一度お試しください。",
      );
    setStep("choose");
  }

  // A form that is open stays: the person may be paying.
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
          <PaymentForm
            choice={choice}
            email={checkout.email}
            onEnd={onEnd}
            onClose={onClose}
          />
        )}
        <div role="status">
          {step === "confirming" && <p>お支払いを確認しています…</p>}
          {step === "unconfirmed" && (
            <p>お支払いは完了しています。反映まで数分かかることがあります</p>
          )}
          {step === "unknown" && (
            <p>
              お支払いが完了したか、確認できませんでした。数分待ってから「もう一度確かめる」を押してください。プラスにならないときは、ページを読み込み直すと、もう一度申し込めます。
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
        {(step === "done" || step === "already") && (
          <p className="form-hint">
            お支払いの変更と解約は、「設定」→「プラン」からできます。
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
  if (unauthorized(query.error))
    content = (
      <>
        <p>プラスを購入するには、ログインしてください。</p>
        <p>
          <a href="/">ログインの画面へ</a>
        </p>
      </>
    );
  else if (checkout)
    content = (
      <Purchase
        key={checkout.userId}
        checkout={checkout}
        onSale={query.data !== null}
        reload={async () => (await query.refetch({ throwOnError: true })).data}
      />
    );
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
