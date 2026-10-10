import { z } from "zod";

export const MAX_AVATAR_SIZE = 2 * 1024 * 1024;
export const AVATAR_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;
export const avatarUploadResultSchema = z.object({ id: z.uuid() });
export const profileNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .refine(
    (name) =>
      [...name].every((character) => {
        const code = character.charCodeAt(0);
        return code >= 32 && code !== 127;
      }),
    "名前に制御文字は使えません",
  );
export const profileSaveSchema = z.object({
  name: profileNameSchema.nullable(),
  avatarId: z.uuid().nullable(),
  version: z.number().int().min(0),
  operationId: z.uuid(),
});
export interface UserProfile {
  name: string | null;
  avatarId: string | null;
  version: number;
  googleName: string;
  googleImage: string | null;
}

export function avatarPath(id: string) {
  return `/api/profile/avatars/${id}`;
}
// Profile photos come from Google or our authenticated image endpoint.
export function safeAvatarSource(image: string | null | undefined) {
  if (!image) return null;
  if (
    image.startsWith("/api/profile/avatars/") &&
    z.uuid().safeParse(image.slice("/api/profile/avatars/".length)).success
  )
    return image;
  try {
    const url = new URL(image);
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      (url.hostname === "googleusercontent.com" ||
        url.hostname.endsWith(".googleusercontent.com"))
    )
      return image;
  } catch {
    /* Fall back to initials for an unavailable or invalid image. */
  }
  return null;
}
