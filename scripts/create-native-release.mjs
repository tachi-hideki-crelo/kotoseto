import { readFile, writeFile } from "node:fs/promises";
import { nativeReleaseSchema } from "../packages/api/src/native-release.ts";

// Run only after verifying the built APK's package, version and existing signing certificate.
const [verificationPath, publicApkUrl, outputPath, notes] =
  process.argv.slice(2);
if (!verificationPath || !publicApkUrl || !outputPath) {
  console.error(
    "Usage: node scripts/create-native-release.mjs verification.json public-apk-url release.json [notes]",
  );
  process.exitCode = 1;
} else {
  try {
    const verified = JSON.parse(await readFile(verificationPath, "utf8"));
    if (
      !verified.matchesPreviousSigner ||
      !verified.apk?.zipChecksumsValid ||
      verified.status !== "FINISHED"
    )
      throw new Error("Unverified package");
    const release = nativeReleaseSchema.parse({
      version: verified.version,
      versionCode: verified.versionCode,
      packageName: verified.package,
      downloadUrl: publicApkUrl,
      sha256: verified.apk.sha256,
      notes:
        notes ??
        "ウィジェットでのタスク完了、月の切り替え、日付からのタスク追加に対応しました。カレンダーは2×2から利用できます。",
    });
    await writeFile(outputPath, `${JSON.stringify(release, null, 2)}\n`);
    console.log(
      `Verified Android release ${release.version} (${release.versionCode}) saved.`,
    );
  } catch {
    console.error(
      "検証済みAPKの情報と公開ダウンロードURLを確認してください。更新情報は生成されませんでした。",
    );
    process.exitCode = 1;
  }
}
