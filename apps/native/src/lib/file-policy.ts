import { ALLOWED_MIMES, MAX_FILE_SIZE, safeFileName } from "@taskroom/shared";

export function uploadMetadata(name: string, size: number) {
  const safeName = safeFileName(name);
  const extension = safeName.split(".").pop()?.toLowerCase() ?? "";
  const mime = Object.entries(ALLOWED_MIMES).find(([, extensions]) =>
    extensions.includes(extension),
  )?.[0];
  if (!mime) throw new Error("画像・PDF・Office文書を選択してください");
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_FILE_SIZE)
    throw new Error("ファイルは1件20MBまでです");
  return { name: safeName, size, mime };
}
