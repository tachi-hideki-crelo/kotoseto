import {
  type NativeRelease,
  nativeReleaseSchema,
} from "@taskroom/api/native-release";
import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import { API_ORIGIN } from "./auth";

interface UpdatesModule {
  installedVersion(): Promise<{ version: string; versionCode: number }>;
  installUpdate(
    json: string,
  ): Promise<"permission_required" | "installer_opened">;
}
const native = requireOptionalNativeModule<UpdatesModule>("KotosetoGlance");

export async function installedAppVersion() {
  if (native) return native.installedVersion();
  return { version: Constants.expoConfig?.version ?? "開発版", versionCode: 0 };
}

export function appUpdateErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const safeMessages = [
    "アプリの更新情報を取得できませんでした。再試行してください。",
    "アプリの更新情報を確認できませんでした",
    "更新ファイルの配信先を確認できませんでした",
    "このアプリの更新ファイルではありません",
    "このアプリは最新です",
    "更新ファイルが大きすぎます",
    "更新ファイルのバージョンを確認できませんでした",
    "更新ファイルの署名を確認できませんでした",
    "更新ファイルを保存できませんでした",
    "更新ファイルを取得できませんでした",
    "更新ファイルを確認できませんでした",
  ];
  const safe = safeMessages.find((candidate) => message.includes(candidate));
  return safe
    ? `${safe.replace(/。$/, "")}。`
    : "アプリを更新できませんでした。通信状況を確認して、もう一度お試しください。";
}

export async function checkAppUpdate(): Promise<{
  installed: string;
  release: NativeRelease | null;
} | null> {
  if (!native) return null;
  const current = await native.installedVersion();
  const response = await fetch(`${API_ORIGIN}/api/native/release?v=3`, {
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
