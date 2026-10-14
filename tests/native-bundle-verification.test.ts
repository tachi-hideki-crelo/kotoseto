import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("rejects an APK or source map taken from a different build", () => {
  const dir = mkdtempSync(join(tmpdir(), "kotoseto-bundle-proof-"));
  try {
    const apk = join(dir, "test-only.apk");
    const map = join(dir, "bundle.map");
    const receipt = join(dir, "receipt.json");
    const zipped = spawnSync("python3", [
      "-c",
      "import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],'w'); z.writestr('assets/index.android.bundle',b'different-compiled-code'); z.close()",
      apk,
    ]);
    expect(zipped.status).toBe(0);
    const mapBytes = JSON.stringify({ sources: [], sourcesContent: [] });
    writeFileSync(map, mapBytes);
    const digest = (data: string) =>
      createHash("sha256").update(data).digest("hex");
    for (const [proof, error] of [
      [
        {
          bundleSha256: digest("original-compiled-code"),
          sourceMapSha256: digest(mapBytes),
        },
        "APK bundle does not match the build receipt",
      ],
      [
        {
          bundleSha256: digest("different-compiled-code"),
          sourceMapSha256: digest("another-source-map"),
        },
        "APK source map does not match the build receipt",
      ],
    ] as const) {
      writeFileSync(receipt, JSON.stringify(proof));
      const result = spawnSync(
        "python3",
        ["scripts/verify-native-bundle.py", apk, map, receipt],
        { encoding: "utf8" },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(error);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
