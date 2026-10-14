"""Verify the actual Android release bundle against its source map and source."""

import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]


def verify(apk_path, source_map_path, receipt_path):
    with zipfile.ZipFile(apk_path) as apk:
        bundle = apk.read("assets/index.android.bundle")
    map_bytes = Path(source_map_path).read_bytes()
    receipt = json.loads(Path(receipt_path).read_text())
    if hashlib.sha256(bundle).hexdigest() != receipt["bundleSha256"]:
        raise ValueError("APK bundle does not match the build receipt")
    if hashlib.sha256(map_bytes).hexdigest() != receipt["sourceMapSha256"]:
        raise ValueError("APK source map does not match the build receipt")
    source_map = json.loads(map_bytes)
    sources = dict(zip(source_map["sources"], source_map["sourcesContent"]))
    for relative in [
        "packages/api/src/native-release.ts",
        "apps/native/src/lib/app-updates.ts",
        "apps/native/src/components/AppUpdateNotice.tsx",
    ]:
        compiled = [v for k, v in sources.items() if k.endswith("/" + relative)]
        if len(compiled) != 1 or compiled[0] != (root / relative).read_text():
            raise ValueError(f"APK source is stale: {relative}")

    schema = (root / "packages/api/src/native-release.ts").read_text()
    pattern = re.search(r"const directApk =\s*/([^\n]+?)/;", schema)
    if not pattern or pattern[1].encode() not in bundle:
        raise ValueError("APK does not contain the current download validator")
    if b"/api/native/release?v=3" not in bundle:
        raise ValueError("APK does not contain the supported update protocol")
    return {
        "bundleAndSourceMapMatchBuild": True,
        "bundledSourcesMatch": True,
        "updateProtocol": 3,
    }


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("Usage: python3 scripts/verify-native-bundle.py APK SOURCE_MAP BUILD_RECEIPT")
    try:
        print(json.dumps(verify(sys.argv[1], sys.argv[2], sys.argv[3])))
    except (ValueError, KeyError, OSError, zipfile.BadZipFile) as error:
        sys.exit(str(error))
