import { z } from "zod";

export const nativeReleaseSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  versionCode: z.number().int().positive(),
  packageName: z.literal("dev.crelo.kotoseto"),
  downloadUrl: z
    .string()
    .regex(/^https:\/\/expo\.dev\/artifacts\/eas\/[A-Za-z0-9_-]+\.apk$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  notes: z.string().max(2000),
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
