import { type ReactNode, useEffect, useRef } from "react";
import {
  Animated,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { type AppColors, useThemedStyles } from "../lib/theme";

export function ChatOptionsSheet({
  visible,
  title,
  onClose,
  children,
}: {
  visible: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const { styles } = useThemedStyles(createStyles);
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!visible) progress.setValue(0);
    return () => progress.stopAnimation();
  }, [visible, progress]);
  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      animationType="none"
      onRequestClose={onClose}
      onShow={() => {
        Animated.timing(progress, {
          toValue: 1,
          duration: 180,
          useNativeDriver: true,
        }).start();
      }}
    >
      <View style={styles.overlay}>
        <Pressable
          style={StyleSheet.absoluteFill}
          accessibilityRole="button"
          accessibilityLabel={`${title}のメニューを閉じる`}
          onPress={onClose}
        />
        <SafeAreaView edges={["top", "left", "right"]} pointerEvents="box-none">
          <Animated.View
            accessibilityViewIsModal
            style={[
              styles.panel,
              {
                opacity: progress,
                transform: [
                  {
                    translateY: progress.interpolate({
                      inputRange: [0, 1],
                      outputRange: [-240, 0],
                    }),
                  },
                ],
              },
            ]}
          >
            <View style={styles.header}>
              <Text accessibilityRole="header" style={styles.title}>
                {title}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="チャットのメニューを閉じる"
                onPress={onClose}
                style={styles.close}
              >
                <Text style={styles.closeText}>×</Text>
              </Pressable>
            </View>
            <View style={styles.content}>{children}</View>
          </Animated.View>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

const createStyles = (c: AppColors) =>
  StyleSheet.create({
    overlay: { flex: 1, backgroundColor: "rgba(10,12,20,0.5)" },
    panel: {
      backgroundColor: c.card,
      borderBottomLeftRadius: 22,
      borderBottomRightRadius: 22,
      borderBottomWidth: 1,
      borderColor: c.border,
      overflow: "hidden",
    },
    header: {
      flexDirection: "row",
      alignItems: "center",
      paddingLeft: 20,
      paddingRight: 12,
      minHeight: 64,
      gap: 12,
    },
    title: { flex: 1, color: c.foreground, fontSize: 19, fontWeight: "700" },
    close: {
      width: 44,
      height: 44,
      alignItems: "center",
      justifyContent: "center",
    },
    closeText: { color: c.mutedForeground, fontSize: 28 },
    content: { paddingHorizontal: 20, paddingBottom: 20, gap: 12 },
  });
