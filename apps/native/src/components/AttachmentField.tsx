import { ALLOWED_MIMES } from "@taskroom/shared";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { errorMessage } from "../lib/api";
import {
  shareAttachment,
  type UploadedFile,
  uploadAttachment,
} from "../lib/attachments";
import { type AppColors, useThemedStyles } from "../lib/theme";

export function AttachmentField({
  projectId,
  files,
  onChange,
  disabled,
  lockedIds = [],
  onBusy,
}: {
  projectId: string;
  files: UploadedFile[];
  onChange: (files: UploadedFile[]) => void;
  disabled: boolean;
  lockedIds?: string[];
  onBusy?: (busy: boolean) => void;
}) {
  const { styles } = useThemedStyles(createStyles);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pickFiles() {
    if (disabled || busy || files.length >= 5) return;
    setError(null);
    setBusy(true);
    onBusy?.(true);
    let pickedAssets: DocumentPicker.DocumentPickerAsset[] = [];
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        multiple: true,
        copyToCacheDirectory: true,
        type: Object.keys(ALLOWED_MIMES),
      });
      if (picked.canceled) return;
      pickedAssets = picked.assets;
      if (files.length + picked.assets.length > 5)
        throw new Error("添付は5件までです");
      let next = files;
      for (const asset of picked.assets) {
        const uploaded = await uploadAttachment(projectId, asset);
        next = [...next, uploaded];
        onChange(next);
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      for (const asset of pickedAssets) {
        try {
          // DocumentPicker made a private cache copy for this upload.
          const local = new File(asset.uri);
          if (local.exists) local.delete();
        } catch {
          // The OS can clear its cache while the picker is open.
        }
      }
      setBusy(false);
      onBusy?.(false);
    }
  }

  async function open(file: UploadedFile) {
    try {
      await shareAttachment(file);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  return (
    <View style={styles.field}>
      {files.map((file) => (
        <View key={file.id} style={styles.file}>
          <Pressable
            accessibilityRole="button"
            onPress={() => void open(file)}
            style={styles.fileNameButton}
          >
            <Text style={styles.fileName} numberOfLines={1}>
              📎 {file.name}
            </Text>
          </Pressable>
          {!lockedIds.includes(file.id) && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${file.name}を添付から外す`}
              disabled={disabled || busy}
              onPress={() =>
                onChange(files.filter((item) => item.id !== file.id))
              }
            >
              <Text style={styles.remove}>外す</Text>
            </Pressable>
          )}
        </View>
      ))}
      <Pressable
        accessibilityRole="button"
        disabled={disabled || busy || files.length >= 5}
        onPress={() => void pickFiles()}
        style={[
          styles.pick,
          (disabled || busy || files.length >= 5) && styles.disabled,
        ]}
      >
        <Text style={styles.pickText}>
          {busy ? "アップロード中…" : "＋ ファイルを添付（各20MBまで）"}
        </Text>
      </Pressable>
      {error && <Text style={styles.error}>{error}</Text>}
    </View>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    field: { gap: 8, marginTop: 10 },
    file: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      padding: 8,
      borderRadius: 8,
      backgroundColor: colors.muted,
    },
    fileNameButton: { flex: 1 },
    fileName: { color: colors.foreground, fontSize: 12 },
    remove: { color: colors.destructive, fontSize: 12, fontWeight: "700" },
    pick: { alignSelf: "flex-start", paddingVertical: 8 },
    pickText: { color: colors.primary, fontSize: 12, fontWeight: "700" },
    error: { color: colors.destructive, fontSize: 12 },
    disabled: { opacity: 0.45 },
  });
