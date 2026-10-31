import { TURNSTILE_TOKEN_MAX_LENGTH } from "@taskroom/shared";
import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { API_ORIGIN } from "../lib/auth";

// apps/web/public/turnstile.html. Workers Assets redirects it to
// "/turnstile" (html_handling auto-trailing-slash), so both URLs are the
// page; loading the file name keeps it working if that setting changes.
const PAGE = `${API_ORIGIN}/turnstile.html`;
const PAGE_URLS = [PAGE, `${API_ORIGIN}/turnstile`];

function onPage(url: string | undefined) {
  return (
    !!url &&
    PAGE_URLS.some((page) => url === page || url.startsWith(`${page}?`))
  );
}

// Turnstile does not run natively, so sign-up shows the challenge page served
// from APP_ORIGIN (the server checks that hostname) and takes its token back.
// Tokens are single use: the form remounts this (new key) after each attempt.
export function TurnstileField({
  onToken,
  onError,
}: {
  onToken: (token: string | null) => void;
  onError: () => void;
}) {
  const callbacks = useRef({ onToken, onError });
  callbacks.current = { onToken, onError };
  useEffect(() => {
    callbacks.current.onToken(null);
    return () => callbacks.current.onToken(null);
  }, []);
  function receive(event: WebViewMessageEvent) {
    if (!onPage(event.nativeEvent.url)) return;
    let data: { type?: unknown; token?: unknown } | null = null;
    try {
      data = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    if (
      data?.type === "token" &&
      typeof data.token === "string" &&
      data.token.length > 0 &&
      data.token.length <= TURNSTILE_TOKEN_MAX_LENGTH
    )
      callbacks.current.onToken(data.token);
    else if (data?.type === "expired") callbacks.current.onToken(null);
    else if (data?.type === "error") {
      callbacks.current.onToken(null);
      callbacks.current.onError();
    }
  }
  return (
    <View style={styles.box}>
      <WebView
        source={{ uri: PAGE }}
        originWhitelist={[
          API_ORIGIN,
          "https://challenges.cloudflare.com",
          "about:blank",
          "about:srcdoc",
        ]}
        // Keep the WebView on the challenge page. iOS also asks about
        // Turnstile's iframes (isTopFrame false); Android may not say which
        // frame it is, so Cloudflare's challenge URLs are allowed by name.
        onShouldStartLoadWithRequest={(request) =>
          request.isTopFrame === false ||
          onPage(request.url) ||
          request.url.startsWith("https://challenges.cloudflare.com/") ||
          request.url === "about:blank" ||
          request.url === "about:srcdoc"
        }
        onMessage={receive}
        onError={() => callbacks.current.onError()}
        javaScriptEnabled
        domStorageEnabled
        sharedCookiesEnabled
        thirdPartyCookiesEnabled
        scrollEnabled={false}
        style={styles.web}
        accessibilityLabel="ロボットではないことの確認"
      />
    </View>
  );
}
const styles = StyleSheet.create({
  box: { height: 72, overflow: "hidden" },
  web: { backgroundColor: "transparent" },
});
