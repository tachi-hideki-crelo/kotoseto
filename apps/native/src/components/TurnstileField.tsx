import { TURNSTILE_TOKEN_MAX_LENGTH } from "@taskroom/shared";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { API_ORIGIN } from "../lib/auth";
import {
  fromTurnstilePage,
  onTurnstilePage,
  TURNSTILE_PAGE,
} from "../lib/turnstile-page";

// turnstile.html shows the 150x140 compact widget when its page is narrower
// than the 300px normal one.
const COMPACT_BELOW = 300;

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
  const [width, setWidth] = useState(0);
  callbacks.current = { onToken, onError };
  useEffect(() => {
    callbacks.current.onToken(null);
    return () => callbacks.current.onToken(null);
  }, []);
  function receive(event: WebViewMessageEvent) {
    if (!fromTurnstilePage(event.nativeEvent.url)) return;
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
  const compact = width < COMPACT_BELOW;
  return (
    <View
      style={[styles.box, width > 0 && compact && styles.compact]}
      onLayout={(event) => {
        const next = event.nativeEvent.layout.width;
        // A remount below shows a fresh challenge, so drop the old token.
        // The first layout (width 0) has no widget or token yet.
        if (width > 0 && next < COMPACT_BELOW !== compact)
          callbacks.current.onToken(null);
        setWidth(next);
      }}
    >
      {width > 0 && (
        <WebView
          // The page picks the widget size once, from its width: load it after
          // layout and again if a rotation crosses the compact threshold.
          key={compact ? "compact" : "normal"}
          source={{ uri: TURNSTILE_PAGE }}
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
            onTurnstilePage(request.url) ||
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
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  box: { height: 72, overflow: "hidden" },
  compact: { height: 148 },
  web: { backgroundColor: "transparent" },
});
