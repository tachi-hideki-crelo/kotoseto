import { EMOJI_GROUPS, STARTER_EMOJIS, searchEmojis } from "@taskroom/shared";
import { useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { recentEmojis, rememberEmoji } from "../lib/recent-emojis";
import { type AppColors, useThemedStyles } from "../lib/theme";

const STARTER = "starter";

/** Picks one emoji by group, by words, or from the ones picked last. Goes in a ModalSheet. */
export function EmojiPicker({
  userId,
  value,
  allowNone = false,
  disabled,
  onChoose,
}: {
  userId: string;
  value: string | null;
  // Offers "no emoji", given to onChoose as null.
  allowNone?: boolean;
  disabled: boolean;
  onChoose: (emoji: string | null) => void;
}) {
  const { colors, styles } = useThemedStyles(createStyles);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState(STARTER);
  const [recent] = useState(() => recentEmojis(userId));
  const searching = Boolean(query.trim());
  const found = searching ? searchEmojis(query) : [];

  const options = (emojis: readonly string[], none = false) => (
    <View style={styles.options}>
      {none && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="絵文字なし"
          accessibilityState={{ selected: !value, disabled }}
          disabled={disabled}
          onPress={() => onChoose(null)}
          style={[styles.emoji, !value && styles.selected]}
        >
          <Text style={styles.emojiText}>−</Text>
        </Pressable>
      )}
      {emojis.map((emoji) => (
        <Pressable
          key={emoji}
          accessibilityRole="button"
          accessibilityLabel={`絵文字 ${emoji}`}
          accessibilityState={{ selected: value === emoji, disabled }}
          disabled={disabled}
          onPress={() => {
            rememberEmoji(userId, emoji);
            onChoose(emoji);
          }}
          style={[styles.emoji, value === emoji && styles.selected]}
        >
          <Text style={styles.emojiText}>{emoji}</Text>
        </Pressable>
      ))}
    </View>
  );
  return (
    <View style={styles.picker}>
      <TextInput
        accessibilityLabel="絵文字を検索"
        style={styles.search}
        value={query}
        onChangeText={setQuery}
        editable={!disabled}
        placeholder="絵文字を検索（例：かいもの）"
        placeholderTextColor={colors.faded}
        maxLength={40}
        autoCorrect={false}
        returnKeyType="search"
      />
      {/* Stays during a search, so that the sheet keeps its height. The View
          around it does not grow: a ScrollView takes all the height it can. */}
      <View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.groups}
        >
          {[{ id: STARTER, label: "よく使う" }, ...EMOJI_GROUPS].map((item) => (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityState={{
                selected: !searching && group === item.id,
                disabled,
              }}
              disabled={disabled}
              onPress={() => {
                setQuery("");
                setGroup(item.id);
              }}
              style={[
                styles.group,
                !searching && group === item.id && styles.selected,
              ]}
            >
              <Text style={styles.groupText}>{item.label}</Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
      <ScrollView
        // A new list starts at its top.
        key={searching ? `found ${query}` : group}
        style={styles.list}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
      >
        {searching ? (
          <>
            <Text accessibilityLiveRegion="polite" style={styles.hint}>
              {found.length
                ? `${found.length}件`
                : "見つかりませんでした。別の言葉で探してください。"}
            </Text>
            {options(found)}
          </>
        ) : group === STARTER ? (
          <>
            {recent.length > 0 && (
              <>
                <Text style={styles.hint}>最近使ったもの</Text>
                {options(recent, allowNone)}
                <Text style={styles.hint}>おすすめ</Text>
              </>
            )}
            {options(
              STARTER_EMOJIS.filter((emoji) => !recent.includes(emoji)),
              allowNone && !recent.length,
            )}
          </>
        ) : (
          options(
            EMOJI_GROUPS.find((item) => item.id === group)?.emojis ?? [],
            allowNone,
          )
        )}
      </ScrollView>
    </View>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    picker: { paddingTop: 16, gap: 12, flexShrink: 1 },
    search: {
      marginHorizontal: 20,
      // The placeholder's Japanese font is taller than Latin letters.
      minHeight: 50,
      borderWidth: 1,
      borderColor: colors.input,
      backgroundColor: colors.card,
      color: colors.foreground,
      borderRadius: 12,
      paddingHorizontal: 14,
      paddingVertical: 11,
      fontSize: 16,
    },
    groups: { paddingHorizontal: 20, gap: 8 },
    group: {
      minHeight: 44,
      paddingHorizontal: 14,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 11,
      backgroundColor: colors.card,
      justifyContent: "center",
    },
    groupText: { color: colors.foreground, fontSize: 13 },
    // The same height for every group and result; less when the keyboard is up.
    list: { height: 320, flexGrow: 0, flexShrink: 1 },
    listContent: { paddingHorizontal: 20, paddingBottom: 20, gap: 8 },
    hint: { color: colors.mutedForeground, fontSize: 12 },
    options: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    emoji: {
      minWidth: 44,
      height: 44,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 11,
      backgroundColor: colors.card,
      alignItems: "center",
      justifyContent: "center",
    },
    emojiText: { color: colors.foreground, fontSize: 24 },
    selected: { borderColor: colors.primary, backgroundColor: colors.accent },
  });
