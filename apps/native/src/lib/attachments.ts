import {
  type Attachment,
  idSchema,
  MAX_FILE_SIZE,
  safeFileName,
} from "@taskroom/shared";
import { fetch as expoFetch } from "expo/fetch";
import * as Crypto from "expo-crypto";
import type { DocumentPickerAsset } from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { API_ORIGIN, authClient } from "./auth";
import { uploadMetadata } from "./file-policy";

export interface UploadedFile {
  id: string;
  name: string;
  size: number;
  mime: string;
}

async function authenticatedHeaders(): Promise<Headers> {
  const cookie = await authClient.getCookie();
  if (!cookie) throw new Error("ログインし直してください");
  return new Headers({ Cookie: cookie });
}

async function serverError(
  response: { json(): Promise<unknown> },
  fallback: string,
): Promise<Error> {
  try {
    const body: unknown = await response.json();
    if (
      body &&
      typeof body === "object" &&
      "message" in body &&
      typeof body.message === "string"
    )
      return new Error(body.message);
  } catch {
    // An upstream failure can return HTML or an empty body.
  }
  return new Error(fallback);
}

export async function uploadAttachment(
  projectId: string,
  asset: DocumentPickerAsset,
  uploadId = Crypto.randomUUID(),
): Promise<UploadedFile> {
  const file = new File(asset.uri);
  if (!file.exists) throw new Error("選択したファイルを読み込めませんでした");
  const meta = uploadMetadata(asset.name, file.size);
  const headers = await authenticatedHeaders();
  headers.set("Content-Type", meta.mime);
  headers.set("X-File-Name", encodeURIComponent(meta.name));
  headers.set("X-Upload-Id", uploadId);
  const response = await expoFetch(
    `${API_ORIGIN}/api/files/${encodeURIComponent(projectId)}`,
    { method: "POST", headers, body: file },
  );
  if (!response.ok)
    throw await serverError(response, "アップロードできませんでした");
  const value: unknown = await response.json();
  if (
    !value ||
    typeof value !== "object" ||
    !("id" in value) ||
    !idSchema.safeParse(value.id).success ||
    !("name" in value) ||
    typeof value.name !== "string" ||
    !("size" in value) ||
    typeof value.size !== "number" ||
    !("mime" in value) ||
    typeof value.mime !== "string" ||
    value.name !== meta.name ||
    value.size !== meta.size ||
    value.mime !== meta.mime
  )
    throw new Error("アップロード結果を確認できませんでした");
  return value as UploadedFile;
}

export async function shareAttachment(
  attachment: Pick<Attachment, "id" | "name" | "mime">,
): Promise<void> {
  if (!(await Sharing.isAvailableAsync()))
    throw new Error("この端末ではファイルを開けません");
  const headers = await authenticatedHeaders();
  const response = await expoFetch(
    `${API_ORIGIN}/api/files/${encodeURIComponent(attachment.id)}`,
    { headers },
  );
  if (!response.ok)
    throw await serverError(response, "ファイルを取得できませんでした");
  const advertisedSize = Number(response.headers.get("Content-Length"));
  if (advertisedSize > MAX_FILE_SIZE)
    throw new Error("ファイルが20MBを超えています");
  const bytes = await response.bytes();
  if (!bytes.length || bytes.length > MAX_FILE_SIZE)
    throw new Error("ファイルの容量を確認できませんでした");
  const file = new File(
    Paths.cache,
    `${Crypto.randomUUID()}-${safeFileName(attachment.name)}`,
  );
  try {
    await file.write(bytes);
    await Sharing.shareAsync(file.uri, { mimeType: attachment.mime });
  } finally {
    if (file.exists) file.delete();
  }
}
