import type { Env } from "@taskroom/api/context";
import { directApkKey, parseNativeRelease } from "@taskroom/api/native-release";

// Only the configured application release is public. Neither shared attachments
// nor caller-supplied R2 keys can be addressed through this download route.
export async function downloadNativeApk(
  request: Request,
  env: Env,
): Promise<Response> {
  const release = parseNativeRelease(env.ANDROID_RELEASE);
  const key = release && directApkKey(release);
  const url = new URL(request.url);
  if (
    !release ||
    !key ||
    url.search ||
    url.pathname !== new URL(release.downloadUrl).pathname
  )
    return new Response("Not found", { status: 404 });
  try {
    const metadata = await env.FILES.head(key);
    if (!metadata) return new Response("Not found", { status: 404 });
    if (metadata.size === 0 || metadata.size > 180 * 1024 * 1024)
      return new Response("Release unavailable", { status: 503 });
    const headers = new Headers({
      "Content-Type": "application/vnd.android.package-archive",
      "Content-Disposition": `attachment; filename="kotoseto-${release.version}.apk"`,
      "Cache-Control": "public, max-age=86400, immutable",
      "X-Content-Type-Options": "nosniff",
      "Accept-Ranges": "bytes",
      ETag: metadata.httpEtag,
    });
    if (request.method === "HEAD") {
      headers.set("Content-Length", String(metadata.size));
      return new Response(null, { headers });
    }
    const value = request.headers.get("Range");
    const match = value?.match(/^bytes=(\d+)-(\d*)$/);
    let range: { offset: number; length: number } | undefined;
    if (value) {
      const start = match ? Number(match[1]) : NaN;
      const end = match?.[2] ? Number(match[2]) : metadata.size - 1;
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        start >= metadata.size ||
        end < start
      )
        return new Response("Invalid range", {
          status: 416,
          headers: { "Content-Range": `bytes */${metadata.size}` },
        });
      range = {
        offset: start,
        length: Math.min(end, metadata.size - 1) - start + 1,
      };
    }
    const object = await env.FILES.get(key, {
      onlyIf: { etagMatches: metadata.etag },
      ...(range ? { range } : {}),
    });
    if (!object || !("body" in object))
      return new Response("Release unavailable", { status: 503 });
    if (range)
      headers.set(
        "Content-Range",
        `bytes ${range.offset}-${range.offset + range.length - 1}/${metadata.size}`,
      );
    headers.set("Content-Length", String(range?.length ?? metadata.size));
    return new Response(object.body, { status: range ? 206 : 200, headers });
  } catch {
    console.error(
      JSON.stringify({ event: "native_apk_unavailable", cause: "storage" }),
    );
    return new Response("Release unavailable", {
      status: 503,
      headers: { "Retry-After": "60" },
    });
  }
}
