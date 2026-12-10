export const FDROID_PREFIX = "/v1/pc/standard-apps/fdroid/repo/";
const GITHUB = "https://github.com/network-awai/awai-os/releases/download/";
const CDN = "https://release-assets.githubusercontent.com";
const TAG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ASSET = /^[a-f0-9]{64}\.(?:apk|jar|json)$/;
const TYPES = {
  apk: "application/vnd.android.package-archive",
  jar: "application/java-archive",
  json: "application/json",
};

function missing(status = 404) {
  return new Response(null, { status, headers: { "cache-control": "no-store" } });
}

export async function serveFdroid(request, url, release, fetchAsset = fetch) {
  const file = url.pathname.slice(FDROID_PREFIX.length);
  if (url.search || !release || !Object.hasOwn(release.files, file)) return missing();
  const asset = release.files[file];
  if (!TAG.test(release.tag) || !ASSET.test(asset.asset)) return missing(503);
  const options = {
    method: request.method,
    redirect: "manual",
    headers: { "accept-encoding": "identity" },
  };
  try {
    let upstream = await fetchAsset(GITHUB + release.tag + "/" + asset.asset, options);
    if ([301, 302, 303, 307, 308].includes(upstream.status)) {
      const location = upstream.headers.get("location");
      await upstream.body?.cancel();
      if (!location) return missing(502);
      const cdn = new URL(location);
      if (cdn.origin !== CDN || cdn.username || cdn.password) return missing(502);
      upstream = await fetchAsset(cdn.href, options);
    }
    if (upstream.status !== 200) {
      await upstream.body?.cancel();
      return missing(502);
    }
    const length = upstream.headers.get("content-length");
    if (length !== String(asset.bytes)) {
      await upstream.body?.cancel();
      return missing(502);
    }
    return new Response(request.method === "HEAD" ? null : upstream.body, {
      headers: {
        "cache-control": "no-store",
        "content-length": length,
        "content-type": TYPES[asset.asset.split(".").at(-1)],
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return missing(502);
  }
}
