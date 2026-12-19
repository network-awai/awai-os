// AWAI-4332: boot reports from Awai PCs, sent by the Updater once per boot before the first unlock
// (updater-boot-report.patch). A report says which build booted, on which slot, with which verified
// boot state and /data size, so an unattended OTA restart can be read back without adb.
//
// Reports are not authenticated: a stored report is an unverified claim of a unit, read by the owner
// through wrangler. Only units listed here are stored. The Worker keeps no IP address, header or other
// request data, and a report expires after 90 days.

export const REPORT_PATH = "/v1/report";
export const REPORT_SCHEMA = "awai.boot-report.v1";
export const REPORT_TTL_SECONDS = 90 * 24 * 60 * 60;
const MAX_BYTES = 512;

// SHA-256 of ro.serialno -> unit id (android/desktop/pc-ab-device/osdk/device-inventory.json).
export const REPORT_UNITS = {
  e8fc7e1ae6fe960be4f43b7681bd8ebad061a08fc8adc271e8d8bbc457f837dd: "7735hs-609cbf",
};

const FIELDS = {
  schema: (v) => v === REPORT_SCHEMA,
  serialSha256: (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v),
  build: (v) => typeof v === "string" && /^[0-9]{1,12}$/.test(v),
  slot: (v) => v === "a" || v === "b",
  vbstate: (v) => ["green", "yellow", "orange", "red"].includes(v),
  dataKiB: (v) => Number.isSafeInteger(v) && v > 0 && v < 2 ** 40,
  bootCount: (v) => Number.isSafeInteger(v) && v >= -1 && v < 1e9,
  userUnlocked: (v) => typeof v === "boolean",
};

const HEADERS = {
  "content-type": "application/json",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

const reply = (status, error, extra = {}) =>
  new Response(error ? JSON.stringify({ error }) : null, { status, headers: { ...HEADERS, ...extra } });

/** The report as stored, or { error } naming the first problem. */
export function parseReport(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return { error: "not-json" };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "not-an-object" };
  const keys = Object.keys(body).sort();
  if (keys.join(",") !== Object.keys(FIELDS).sort().join(",")) return { error: "fields" };
  for (const [name, valid] of Object.entries(FIELDS)) {
    if (!valid(body[name])) return { error: `bad-${name}` };
  }
  const unit = REPORT_UNITS[body.serialSha256];
  if (!unit) return { error: "unknown-unit" };
  const { build, slot, vbstate, dataKiB, bootCount, userUnlocked } = body;
  return { unit, report: { unit, build, slot, vbstate, dataKiB, bootCount, userUnlocked } };
}

export async function handleReport(request, env, now = new Date()) {
  if (request.method !== "POST") return reply(405, "method-not-allowed", { allow: "POST" });
  if (new URL(request.url).search) return reply(404, "not-found");
  if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) {
    return reply(415, "content-type");
  }
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (!(declared > 0 && declared <= MAX_BYTES)) return reply(413, "size");
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_BYTES) return reply(413, "size");
  const parsed = parseReport(new TextDecoder().decode(bytes));
  if (parsed.error === "unknown-unit") return reply(404, "unknown-unit");
  if (parsed.error) return reply(400, parsed.error);
  if (!env?.BOOT_REPORTS) return reply(503, "storage");
  const receivedAt = now.toISOString();
  await env.BOOT_REPORTS.put(`boot/${parsed.unit}/${receivedAt}`, JSON.stringify({ ...parsed.report, receivedAt }), {
    expirationTtl: REPORT_TTL_SECONDS,
  });
  return reply(204);
}
