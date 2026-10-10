import {
  type NativeRelease,
  nativeReleaseSchema,
} from "@taskroom/api/native-release";
import { requireOptionalNativeModule } from "expo";
import { API_ORIGIN } from "./auth";

interface UpdatesModule {
  installedVersion(): Promise<{ version: string; versionCode: number }>;
  installUpdate(
    json: string,
  ): Promise<"permission_required" | "installer_opened">;
}
const native = requireOptionalNativeModule<UpdatesModule>("KotosetoGlance");
export async function checkAppUpdate(): Promise<{
  installed: string;
  release: NativeRelease | null;
} | null> {
  if (!native) return null;
  const current = await native.installedVersion();
  const response = await fetch(`${API_ORIGIN}/api/native/release`, {
    credentials: "omit",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok)
    throw new Error(
      "アプリの更新情報を取得できませんでした。再試行してください。",
    );
  const body: unknown = await response.json();
  const candidate =
    body && typeof body === "object" && "release" in body ? body.release : null;
  if (candidate === null) return { installed: current.version, release: null };
  const parsed = nativeReleaseSchema.safeParse(candidate);
  if (!parsed.success)
    throw new Error("アプリの更新情報を確認できませんでした。");
  return {
    installed: current.version,
    release: parsed.data.versionCode > current.versionCode ? parsed.data : null,
  };
}
export async function installAppUpdate(release: NativeRelease) {
  if (!native) throw new Error("Androidアプリから更新してください");
  return native.installUpdate(
    JSON.stringify(nativeReleaseSchema.parse(release)),
  );
}
