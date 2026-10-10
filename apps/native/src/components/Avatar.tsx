import { type Person, safeAvatarSource } from "@taskroom/shared";
import { useEffect, useState } from "react";
import { Image, Platform, StyleSheet, Text, View } from "react-native";
import { API_ORIGIN, authClient } from "../lib/auth";
import { type AppColors, useThemedStyles } from "../lib/theme";
export function Avatar({
  person,
  size = 32,
}: {
  person?: Pick<Person, "id" | "name" | "image">;
  size?: number;
}) {
  const { styles } = useThemedStyles(createStyles);
  const image = safeAvatarSource(person?.image);
  const [cookie, setCookie] = useState<{ image: string; value: string } | null>(
    null,
  );
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!image?.startsWith("/")) return;
    let current = true;
    void Promise.resolve(authClient.getCookie())
      .then((value) => {
        if (current && value) setCookie({ image, value });
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [image]);
  const protectedImage = image?.startsWith("/");
  const canShow =
    image &&
    image !== failed &&
    (!protectedImage || Platform.OS === "web" || cookie?.image === image);
  return (
    <View
      style={[
        styles.avatar,
        { width: size, height: size, borderRadius: size / 2 },
      ]}
      accessibilityLabel={person?.name ?? "未割り当て"}
    >
      {canShow ? (
        <Image
          source={{
            uri: protectedImage ? `${API_ORIGIN}${image}` : image,
            ...(protectedImage && Platform.OS !== "web" && cookie
              ? { headers: { Cookie: cookie.value } }
              : {}),
          }}
          style={{ width: size, height: size }}
          onError={() => setFailed(image)}
          accessibilityLabel={person?.name ?? "アイコン"}
        />
      ) : (
        <Text style={[styles.initial, { fontSize: size * 0.42 }]}>
          {person?.name.slice(0, 1) ?? "−"}
        </Text>
      )}
    </View>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    avatar: {
      backgroundColor: colors.secondary,
      overflow: "hidden",
      alignItems: "center",
      justifyContent: "center",
    },
    initial: { color: colors.foreground, fontWeight: "700" },
  });
