import { useEffect, useRef } from "react";

interface TurnstileApi {
  render(
    element: HTMLElement,
    options: {
      sitekey: string;
      action: string;
      language: string;
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": () => void;
    },
  ): string;
  remove(id: string): void;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}
const SCRIPT_URL =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<TurnstileApi> | null = null;
function loadTurnstile() {
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_URL;
    script.async = true;
    // On failure, forget the attempt so the next widget loads the script again.
    const fail = () => {
      loading = null;
      script.remove();
      reject(new Error("TurnstileUnavailable"));
    };
    script.onload = () =>
      window.turnstile ? resolve(window.turnstile) : fail();
    script.onerror = fail;
    document.head.appendChild(script);
  });
  return loading;
}

// Sign-up challenge. Tokens are single use, so the form remounts this (new
// key) after each attempt to get a fresh one.
export function Turnstile({
  siteKey,
  onToken,
  onError,
}: {
  siteKey: string;
  onToken: (token: string | null) => void;
  onError: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const callback = useRef(onToken);
  callback.current = onToken;
  const failed = useRef(onError);
  failed.current = onError;
  useEffect(() => {
    let id: string | null = null;
    let active = true;
    callback.current(null);
    void loadTurnstile()
      .then((api) => {
        if (!active || !box.current) return;
        id = api.render(box.current, {
          sitekey: siteKey,
          action: "signup",
          language: "ja",
          callback: (token) => callback.current(token),
          "expired-callback": () => callback.current(null),
          "error-callback": () => {
            callback.current(null);
            failed.current();
          },
        });
      })
      .catch(() => {
        callback.current(null);
        failed.current();
      });
    return () => {
      active = false;
      callback.current(null);
      if (id) window.turnstile?.remove(id);
    };
  }, [siteKey]);
  return <div ref={box} className="turnstile-box" />;
}
