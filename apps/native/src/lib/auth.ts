import { expoClient } from "@better-auth/expo/client";
import { inferAdditionalFields } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import * as SecureStore from "expo-secure-store";

const configuredOrigin = process.env.EXPO_PUBLIC_API_ORIGIN?.replace(/\/$/, "");
export const API_ORIGIN = configuredOrigin || "https://kotoseto.com";

if (
  !/^https:\/\/[^/]+$/.test(API_ORIGIN) &&
  !/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(API_ORIGIN)
) {
  throw new Error("EXPO_PUBLIC_API_ORIGIN must be an HTTPS origin");
}

export const AUTH_STORAGE_PREFIX = "kotoseto";

export const authClient = createAuthClient({
  baseURL: `${API_ORIGIN}/api/auth`,
  plugins: [
    inferAdditionalFields({ session: { emailConfirmed: { type: "boolean" } } }),
    expoClient({
      scheme: "kotoseto",
      storagePrefix: AUTH_STORAGE_PREFIX,
      storage: SecureStore,
    }),
  ],
});
