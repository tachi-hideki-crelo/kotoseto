import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useRef } from "react";
import { StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  type WelcomeCloseReason,
  WelcomeGuideScreen,
} from "../components/WelcomeGuideScreen";
import { api } from "../lib/api";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { finishWelcome } from "../lib/welcome-guide";
import { useWorkspace } from "../lib/workspace";

// The welcome guide as a screen of its own. The home screen opens it once for
// a new account; the settings reopen it with replay=1. Leaving it any way
// (its buttons, Android back, the iOS back swipe) counts as closing it.
// iOS 26 would also go back on a right swipe anywhere on the screen, which
// is the guide's own swipe to the previous card: only the edge swipe stays.
export default function WelcomeRoute() {
  const { styles } = useThemedStyles(createStyles);
  const { data, userId, refresh } = useWorkspace();
  const { replay } = useLocalSearchParams<{ replay?: string }>();
  const latest = useRef({ userId, replay: replay === "1", refresh });
  latest.current = { userId, replay: replay === "1", refresh };
  const finished = useRef(false);
  const finish = () => {
    const current = latest.current;
    if (finished.current || !current.userId) return;
    finished.current = true;
    void finishWelcome({
      userId: current.userId,
      replay: current.replay,
      dismiss: (input) => api.guide.dismiss(input),
      refresh: () => current.refresh(),
    });
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => () => finishRef.current(), []);
  function close(reason: WelcomeCloseReason) {
    finish();
    if (reason === "create")
      router.replace({ pathname: "/project/[id]", params: { id: "new" } });
    else if (router.canGoBack()) router.back();
    else router.replace("/");
  }
  return (
    <SafeAreaView style={styles.page}>
      <Stack.Screen options={{ fullScreenGestureEnabled: false }} />
      <WelcomeGuideScreen
        hasProjects={(data?.projects.length ?? 0) > 0}
        onClose={close}
      />
    </SafeAreaView>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.background },
  });
