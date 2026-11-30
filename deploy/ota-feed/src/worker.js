import { INDEXES } from "./indexes.js";
import { fetchFirstUnit } from "./first-unit-worker.js";

const INDEX = /^\/v1\/pc\/pilot\/([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9._-]{1,128})\/builds\.json$/;
const JSON_HEADERS = {
  "content-type": "application/json",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    const privateOrigin = env?.FIRST_UNIT_ORIGIN;
    if (url.protocol === "https:" && url.hostname !== "ota.awai.network" &&
        url.origin === privateOrigin) {
      return fetchFirstUnit(request, env, privateOrigin);
    }
    const head = request.method === "HEAD";
    if (!head && request.method !== "GET") {
      return new Response('{"error":"method-not-allowed"}', {
        status: 405,
        headers: { ...JSON_HEADERS, allow: "GET, HEAD" },
      });
    }
    const match = INDEX.exec(url.pathname);
    if (!match || url.search) {
      return new Response(head ? null : '{"error":"not-found"}', {
        status: 404,
        headers: JSON_HEADERS,
      });
    }
    const offers = INDEXES[`${match[1]}/${match[2]}`] ?? [];
    return new Response(head ? null : JSON.stringify(offers), { headers: JSON_HEADERS });
  },
};
