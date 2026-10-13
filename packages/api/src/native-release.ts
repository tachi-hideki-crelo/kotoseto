import { z } from "zod";

const expoApk = /^https:\/\/expo\.dev\/artifacts\/eas\/[A-Za-z0-9_-]+\.apk$/;
const directApk =
  /^https:\/\/taskroom\.crelo1119\.workers\.dev\/api\/native\/apk\/(\d+\.\d+\.\d+)\/([a-f0-9]{64})\.apk$/;
export function directApkKey(release: NativeRelease): string | null {
  return directApk.test(release.downloadUrl)
    ? `app-releases/android/kotoseto-${release.version}-${release.sha256}.apk`
    : null;
}

export const nativeReleaseSchema = z
  .object({
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    versionCode: z.number().int().positive(),
    packageName: z.literal("dev.crelo.kotoseto"),
    downloadUrl: z
      .string()
      .refine((value) => expoApk.test(value) || directApk.test(value)),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    notes: z.string().max(2000),
  })
  .superRefine((release, context) => {
    const direct = release.downloadUrl.match(directApk);
    if (
      direct &&
      (direct[1] !== release.version || direct[2] !== release.sha256)
    )
      context.addIssue({
        code: "custom",
        path: ["downloadUrl"],
        message: "Release identity does not match the download",
      });
  });
export type NativeRelease = z.infer<typeof nativeReleaseSchema>;

export function parseNativeRelease(
  raw: string | undefined,
): NativeRelease | null {
  if (!raw) return null;
  try {
    const parsed = nativeReleaseSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch {
    /* Invalid metadata is never offered as an installable update. */
  }
  console.error(JSON.stringify({ event: "native_release_invalid" }));
  return null;
}
