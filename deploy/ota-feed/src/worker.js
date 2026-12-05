import { INDEXES } from "./indexes.js";
import { FDROID_RELEASE } from "./fdroid-release.js";
import { FDROID_PREFIX, serveFdroid } from "./fdroid.js";

const INDEX = /^\/v1\/pc\/pilot\/([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9._-]{1,128})\/builds\.json$/;
const ISO_INDEX = /^\/v1\/pc\/pilot\/([A-Za-z0-9_-]{1,64})\/iso\.json$/;
const JSON_HEADERS = {
  "content-type": "application/json",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

export default {
  fetch(request) {
    const head = request.method === "HEAD";
    if (!head && request.method !== "GET") {
      return new Response('{"error":"method-not-allowed"}', {
        status: 405,
        headers: { ...JSON_HEADERS, allow: "GET, HEAD" },
      });
    }
    const url = new URL(request.url);
    if (url.pathname.startsWith(FDROID_PREFIX)) return serveFdroid(request, url, FDROID_RELEASE);
    const match = INDEX.exec(url.pathname);
    const iso = ISO_INDEX.exec(url.pathname);
    if ((!match && !iso) || url.search) {
      return new Response(head ? null : '{"error":"not-found"}', {
        status: 404,
        headers: JSON_HEADERS,
      });
    }
    const key = iso ? `iso:${iso[1]}` : `${match[1]}/${match[2]}`;
    const offers = INDEXES[key] ?? [];
    return new Response(head ? null : JSON.stringify(offers), { headers: JSON_HEADERS });
  },
};
