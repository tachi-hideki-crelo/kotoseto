import { type WelcomeCard, welcomeCards } from "@taskroom/shared";
import { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { swipeStep } from "../lib/welcome-guide";

export type WelcomeCloseReason = "skip" | "done" | "create";

const ICONS: Record<WelcomeCard["id"], string> = {
  welcome: "👋",
  projects: "📁",
  tasks: "🗂️",
  chat: "💬",
};

/**
 * The first-run guide's four cards, paged with 次へ / 戻る or a swipe. The
 * route decides what closing means; every button that leaves calls onClose.
 */
export function WelcomeGuideScreen({
  hasProjects,
  onClose,
  initialIndex = 0,
}: {
  // Read on every render so the last card follows projects that arrive while
  // the guide is open.
  hasProjects: boolean;
  onClose: (reason: WelcomeCloseReason) => void;
  initialIndex?: number;
}) {
  const { styles } = useThemedStyles(createStyles);
  const cards = welcomeCards("mobile");
  const [index, setIndex] = useState(initialIndex);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const card = cards[index];
  const last = index === cards.length - 1;
  const go = (next: number) =>
    setIndex(Math.max(0, Math.min(cards.length - 1, next)));
  return (
    <View style={styles.page}>
      <View style={styles.top}>
        <Text accessibilityRole="header" style={styles.heading}>
          はじめての方へ
        </Text>
        {!last && (
          <Button
            label="スキップ"
            kind="ghost"
            onPress={() => onClose("skip")}
          />
        )}
      </View>
      <View
        style={styles.card}
        onTouchStart={(event) => {
          touchStart.current = {
            x: event.nativeEvent.pageX,
            y: event.nativeEvent.pageY,
          };
        }}
        onTouchEnd={(event) => {
          const start = touchStart.current;
          if (!start) return;
          touchStart.current = null;
          const step = swipeStep(
            event.nativeEvent.pageX - start.x,
            event.nativeEvent.pageY - start.y,
          );
          if (step) go(index + step);
        }}
      >
        <View style={styles.icon}>
          <Text style={styles.iconText} accessible={false}>
            {ICONS[card.id]}
          </Text>
        </View>
        <Text style={styles.title}>{card.title}</Text>
        {card.body.map((line) => (
          <Text key={line} style={styles.text}>
            {line}
          </Text>
        ))}
      </View>
      <View style={styles.progress}>
        <View style={styles.dots} accessible={false}>
          {cards.map((item, i) => (
            <View
              key={item.id}
              style={[styles.dot, i === index && styles.dotActive]}
            />
          ))}
        </View>
        <Text style={styles.count}>
          {index + 1} / {cards.length}
        </Text>
      </View>
      <View style={styles.actions}>
        {index > 0 && (
          <Button label="戻る" kind="outline" onPress={() => go(index - 1)} />
        )}
        <View style={styles.spacer} />
        {last && !hasProjects && (
          <Button label="あとで" kind="ghost" onPress={() => onClose("done")} />
        )}
        {!last ? (
          <Button label="次へ" onPress={() => go(index + 1)} />
        ) : hasProjects ? (
          <Button label="はじめる" onPress={() => onClose("done")} />
        ) : (
          <Button
            label="プロジェクトを作成"
            onPress={() => onClose("create")}
          />
        )}
      </View>
    </View>
  );
}

function Button({
  label,
  onPress,
  kind = "primary",
}: {
  label: string;
  onPress: () => void;
  kind?: "primary" | "outline" | "ghost";
}) {
  const { styles } = useThemedStyles(createStyles);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        kind === "primary" && styles.primary,
        kind === "outline" && styles.outline,
        pressed && styles.pressed,
      ]}
    >
      <Text
        style={[styles.buttonText, kind === "primary" && styles.primaryText]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    page: {
      flex: 1,
      width: "100%",
      maxWidth: 560,
      alignSelf: "center",
      paddingHorizontal: 20,
      paddingVertical: 16,
      gap: 20,
    },
    top: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      minHeight: 44,
    },
    heading: { color: colors.foreground, fontSize: 17, fontWeight: "700" },
    card: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      gap: 12,
      paddingHorizontal: 8,
    },
    icon: {
      width: 76,
      height: 76,
      alignItems: "center",
      justifyContent: "center",
      marginBottom: 8,
      borderRadius: 24,
      backgroundColor: colors.accent,
    },
    iconText: { fontSize: 36 },
    title: {
      color: colors.foreground,
      fontSize: 22,
      fontWeight: "700",
      textAlign: "center",
    },
    text: {
      color: colors.mutedForeground,
      fontSize: 15,
      lineHeight: 23,
      textAlign: "center",
    },
    progress: { alignItems: "center", gap: 8 },
    dots: { flexDirection: "row", gap: 6 },
    dot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: colors.border,
    },
    dotActive: { backgroundColor: colors.primary },
    count: { color: colors.mutedForeground, fontSize: 12 },
    actions: {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      gap: 8,
    },
    spacer: { flex: 1 },
    button: {
      minHeight: 44,
      justifyContent: "center",
      paddingHorizontal: 16,
      borderRadius: 12,
    },
    primary: { backgroundColor: colors.primary },
    outline: { borderWidth: 1, borderColor: colors.border },
    pressed: { opacity: 0.75 },
    buttonText: { color: colors.foreground, fontSize: 15, fontWeight: "600" },
    primaryText: { color: colors.primaryForeground },
  });
