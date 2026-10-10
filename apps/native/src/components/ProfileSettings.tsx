import {
  AVATAR_MIMES,
  avatarPath,
  avatarUploadResultSchema,
  MAX_AVATAR_SIZE,
  profileNameSchema,
  type Snapshot,
} from "@taskroom/shared";
import { fetch as expoFetch } from "expo/fetch";
import * as Crypto from "expo-crypto";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { useEffect, useRef, useState } from "react";
import {
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { api, errorMessage } from "../lib/api";
import { API_ORIGIN, authClient } from "../lib/auth";
import { operationFor, type PendingOperation } from "../lib/operation";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { Avatar } from "./Avatar";

export function ProfileSettings({
  snapshot,
  editable,
  onRefresh,
  onLogout,
}: {
  snapshot: Snapshot;
  editable: boolean;
  onRefresh: () => Promise<boolean>;
  onLogout: () => Promise<void>;
}) {
  const { styles } = useThemedStyles(createStyles);
  const initial = snapshot.profile ?? {
    name: null,
    avatarId: null,
    version: 0,
    googleName: snapshot.user.name,
    googleImage: snapshot.user.image,
  };
  const [name, setName] = useState(snapshot.user.name),
    [avatarId, setAvatarId] = useState(initial.avatarId),
    [version, setVersion] = useState(initial.version);
  const [preview, setPreview] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [status, setStatus] = useState<string | null>(null);
  const mounted = useRef(true),
    pending = useRef<PendingOperation | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(
    () => () => {
      if (preview) {
        try {
          const file = new File(preview);
          if (file.exists) file.delete();
        } catch {
          /* The OS can already have removed the cache file. */
        }
      }
    },
    [preview],
  );
  async function choose() {
    if (!editable || busy) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    let selected: File | null = null;
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: [...AVATAR_MIMES],
        multiple: false,
        copyToCacheDirectory: true,
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      selected = new File(asset.uri);
      if (
        !selected.exists ||
        selected.size === 0 ||
        selected.size > MAX_AVATAR_SIZE ||
        !AVATAR_MIMES.some((m) => m === asset.mimeType)
      )
        throw new Error("JPEG・PNG・WebPの画像（2MBまで）を選択してください");
      const cookie = await authClient.getCookie();
      if (!cookie) throw new Error("ログインし直してください");
      const response = await expoFetch(`${API_ORIGIN}/api/profile/avatar`, {
        method: "POST",
        headers: {
          Cookie: cookie,
          "Content-Type": asset.mimeType ?? "",
          "X-Upload-Id": Crypto.randomUUID(),
        },
        body: selected,
      });
      const body: unknown = await response.json();
      if (!response.ok)
        throw new Error(
          body &&
            typeof body === "object" &&
            "message" in body &&
            typeof body.message === "string"
            ? body.message
            : "画像を保存できませんでした",
        );
      const parsed = avatarUploadResultSchema.safeParse(body);
      if (!parsed.success)
        throw new Error("画像の保存結果を確認できませんでした");
      if (mounted.current) {
        setAvatarId(parsed.data.id);
        setPreview(asset.uri);
        selected = null;
      }
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      try {
        if (selected?.exists) selected.delete();
      } catch {
        /* The OS may already have removed this cache file. */
      }
      if (mounted.current) setBusy(false);
    }
  }
  async function save() {
    if (!editable || busy) return;
    const parsed = profileNameSchema.safeParse(name);
    if (!parsed.success) {
      setError("名前は1〜60文字で入力してください");
      return;
    }
    setBusy(true);
    setError(null);
    setStatus(null);
    const fields = {
      name: parsed.data === initial.googleName ? null : parsed.data,
      avatarId,
      version,
    };
    const operation = operationFor(pending.current, fields, Crypto.randomUUID);
    pending.current = operation;
    try {
      const result = await api.profile.save({
        ...fields,
        operationId: operation.id,
      });
      pending.current = null;
      const refreshed = await onRefresh();
      if (mounted.current) {
        setVersion(result.version);
        setStatus(
          refreshed
            ? "プロフィールを保存しました。"
            : "保存は完了しました。画面の更新を再試行してください。",
        );
      }
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function reload() {
    if (!editable || busy) return;
    setBusy(true);
    try {
      const fresh = await api.profile.get();
      if (mounted.current) {
        setName(fresh.name ?? fresh.googleName);
        setAvatarId(fresh.avatarId);
        setVersion(fresh.version);
        setPreview(null);
        setError(null);
        setStatus(null);
        pending.current = null;
      }
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <ScrollView
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.row}>
        {preview ? (
          <Image source={{ uri: preview }} style={styles.preview} />
        ) : (
          <Avatar
            person={{
              ...snapshot.user,
              image: avatarId ? avatarPath(avatarId) : initial.googleImage,
            }}
            size={64}
          />
        )}
        <View style={{ flex: 1 }}>
          <Text style={styles.name}>{name || snapshot.user.name}</Text>
          <Text style={styles.hint}>{snapshot.user.email}</Text>
        </View>
      </View>
      <Text style={styles.hint}>
        初期設定はGoogleアカウントの名前とアイコンです。ここでの変更はPC・スマホの両方に反映されます。
      </Text>
      <Text style={styles.label}>表示する名前</Text>
      <TextInput
        accessibilityLabel="表示する名前"
        value={name}
        onChangeText={(value) => {
          setName(value);
          setStatus(null);
        }}
        editable={editable && !busy}
        maxLength={60}
        style={styles.input}
        autoComplete="nickname"
      />
      <Pressable
        accessibilityRole="button"
        disabled={!editable || busy}
        onPress={() => {
          setName(initial.googleName);
          setStatus(null);
        }}
        style={styles.button}
      >
        <Text style={styles.link}>Googleの名前に戻す</Text>
      </Pressable>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          disabled={!editable || busy}
          onPress={() => void choose()}
          style={styles.button}
        >
          <Text style={styles.link}>アイコンを変更</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={!editable || busy}
          onPress={() => {
            setAvatarId(null);
            setPreview(null);
            setStatus(null);
          }}
          style={styles.button}
        >
          <Text style={styles.link}>Googleのアイコンに戻す</Text>
        </Pressable>
      </View>
      <Text style={styles.hint}>JPEG・PNG・WebP、2MBまで。</Text>
      {error && (
        <>
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={!editable || busy}
            onPress={() => void reload()}
            style={styles.button}
          >
            <Text style={styles.link}>最新のプロフィールを読み込む</Text>
          </Pressable>
        </>
      )}
      {status && (
        <Text accessibilityLiveRegion="polite" style={styles.hint}>
          {status}
        </Text>
      )}
      <Pressable
        accessibilityRole="button"
        disabled={!editable || busy}
        onPress={() => void save()}
        style={[styles.save, (!editable || busy) && styles.disabled]}
      >
        <Text style={styles.saveText}>
          {busy ? "保存中…" : "プロフィールを保存"}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={() => void onLogout()}
        style={styles.button}
      >
        <Text style={styles.link}>ログアウト</Text>
      </Pressable>
    </ScrollView>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    content: { padding: 20, gap: 14 },
    row: { flexDirection: "row", alignItems: "center", gap: 14 },
    preview: { width: 64, height: 64, borderRadius: 32 },
    name: { color: colors.foreground, fontSize: 17, fontWeight: "700" },
    hint: { color: colors.mutedForeground, fontSize: 12, lineHeight: 19 },
    label: { color: colors.foreground, fontSize: 14, fontWeight: "600" },
    input: {
      color: colors.foreground,
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      padding: 14,
      minHeight: 48,
    },
    actions: { flexDirection: "row", gap: 10, flexWrap: "wrap" },
    button: {
      backgroundColor: colors.secondary,
      padding: 12,
      borderRadius: 12,
      minHeight: 44,
      alignItems: "center",
    },
    link: { color: colors.primary, fontSize: 13, fontWeight: "600" },
    save: {
      backgroundColor: colors.primary,
      padding: 14,
      borderRadius: 14,
      minHeight: 48,
      alignItems: "center",
    },
    saveText: { color: colors.primaryForeground, fontWeight: "700" },
    error: { color: colors.destructive, fontSize: 13 },
    disabled: { opacity: 0.45 },
  });
