import { INDEXES } from "./indexes.js";
import { CUSTOMER_INDEXES } from "./customer-indexes.js";
import { VM_ARM64_BUILDS } from "./vm-arm64-builds.js";
import { FDROID_RELEASE } from "./fdroid-release.js";
import { FDROID_PREFIX, serveFdroid } from "./fdroid.js";
import { REPORT_PATH, handleReport } from "./report.js";
import edge from "./first-unit-edge.js";

const INDEX = /^\/v1\/pc\/pilot\/([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9._-]{1,128})\/builds\.json$/;
const ISO_INDEX = /^\/v1\/pc\/pilot\/([A-Za-z0-9_-]{1,64})\/iso\.json$/;
const CUSTOMER_INDEX = /^\/v1\/pc\/([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9._-]{1,128})\/builds\.json$/;
const VM_ARM64_BUILDS_PATH = "/v1/vm/arm64/builds.json";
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
      return edge.fetch(request, env);
    }
    if (url.pathname === REPORT_PATH) return handleReport(request, env);
    const head = request.method === "HEAD";
    if (!head && request.method !== "GET") {
      return new Response('{"error":"method-not-allowed"}', {
        status: 405,
        headers: { ...JSON_HEADERS, allow: "GET, HEAD" },
      });
    }
    if (url.pathname.startsWith(FDROID_PREFIX)) return serveFdroid(request, url, FDROID_RELEASE);
    if (url.pathname === VM_ARM64_BUILDS_PATH && !url.search) {
      return new Response(head ? null : JSON.stringify(VM_ARM64_BUILDS), { headers: JSON_HEADERS });
    }
    const match = INDEX.exec(url.pathname);
    const iso = ISO_INDEX.exec(url.pathname);
    if ((!match && !iso) || url.search) {
      const customer = CUSTOMER_INDEX.exec(url.pathname);
      if (customer && !url.search) {
        const customerKey = `${customer[1]}/${customer[2]}`;
        if (Object.prototype.hasOwnProperty.call(CUSTOMER_INDEXES, customerKey)) {
          return new Response(head ? null : JSON.stringify(CUSTOMER_INDEXES[customerKey]), { headers: JSON_HEADERS });
        }
      }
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
