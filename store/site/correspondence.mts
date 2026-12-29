// Typed Ontology SQL correspondence (awai.app-store-sync.v1) and pointer validity helpers.
// Zero external dependencies; pure TypeScript ESM compatible with Node type stripping.

export const AWAI_APP_STORE_SYNC_SCHEMA = "awai.app-store-sync.v1" as const;
export const ITONAMI_CLOUD_SITES_URL = "https://itonami.cloud/sites/" as const;

export const ITONAMI_CLOUD_APP_URL_RE =
  /^https:\/\/itonami\.cloud\/(?:app|cloud-itonami|kotoba-lang)\/[a-z0-9][a-z0-9._-]*\/$/;

export const ITONAMI_CLOUD_ALLOWED_LINK_RE =
  /^https:\/\/itonami\.cloud\/(?:sites\/|(?:app|cloud-itonami|kotoba-lang)\/[a-z0-9][a-z0-9._-]*\/)$/;

// Allowlist-only entries in android/shared/src/network/awai/platform/Catalog.java (PR #529)
// that are NOT published in catalog r115. Never synthesize Store cards or links for these.
export const ALLOWLIST_ONLY_EXCLUDED_IDS: ReadonlySet<string> = new Set([
  "network.itonami.soudan",
  "network.itonami.bengoshi",
]);

export type RelationType = "exact-match" | "classification-only";

export interface AppCorrespondence {
  appId: string;
  url: string;
  relationType: RelationType;
  source?: string;
}

export interface StoreCorrespondenceResolution {
  schema: typeof AWAI_APP_STORE_SYNC_SCHEMA;
  mode: "upstream" | "deterministic-fallback";
  status: "verified" | "unmeasured";
  upstreamUrl: string | null;
  entries: ReadonlyMap<string, AppCorrespondence>;
  skippedCount: number;
  fallbackReason?: string;
}

export type PointerValidityStatus = "valid" | "expiring-soon" | "expired";

export interface PointerValidity {
  status: PointerValidityStatus;
  issuedAt: number;
  expiresAt: number;
  catalogExpiresAt: number;
  evaluatedAt: number;
  issuedAtIso: string;
  expiresAtIso: string;
  catalogExpiresAtIso: string;
  remainingSeconds: number;
  remainingDays: number;
  warningThresholdDays: number;
}

// Verified live against https://itonami.cloud/sites/registry.json and HTTP 200 probes on 2026-12-29
// for all 20 r118 apps. Only confirmed HTTP 200 targets are listed; unmapped apps and unregistered
// 404 classification-only targets remain excluded unless supplied by a verified upstream
// awai.app-store-sync.v1 payload.
export const DEFAULT_CORRESPONDENCE_ENTRIES: ReadonlyArray<readonly [string, AppCorrespondence]> = [
  [
    "network.itonami.shirohan",
    {
      appId: "network.itonami.shirohan",
      url: "https://itonami.cloud/app/shirohan/",
      relationType: "exact-match",
      source: "deterministic-fallback",
    },
  ],
  [
    "network.itonami.dougaka",
    {
      appId: "network.itonami.dougaka",
      url: "https://itonami.cloud/app/dougaka/",
      relationType: "exact-match",
      source: "deterministic-fallback",
    },
  ],
  [
    "network.itonami.hiring",
    {
      appId: "network.itonami.hiring",
      url: "https://itonami.cloud/cloud-itonami/cloud-itonami-isic-7810/",
      relationType: "classification-only",
      source: "deterministic-fallback",
    },
  ],
];

const APP_ID_RE = /^(?:app\.aozora|network\.(?:itonami|awai)\.[a-z0-9.]+)$/;
const DEFAULT_WARNING_THRESHOLD_DAYS = 7;

export function isAllowedItonamiCloudAppUrl(url: unknown): url is string {
  return (
    typeof url === "string" &&
    !url.includes("..") &&
    !url.includes("?") &&
    !url.includes("#") &&
    ITONAMI_CLOUD_APP_URL_RE.test(url)
  );
}

export function defaultCorrespondenceResolution(
  fallbackReason?: string,
  upstreamUrl: string | null = null,
): StoreCorrespondenceResolution {
  const entries = new Map<string, AppCorrespondence>();
  for (const [id, entry] of DEFAULT_CORRESPONDENCE_ENTRIES) {
    entries.set(id, { ...entry });
  }
  return {
    schema: AWAI_APP_STORE_SYNC_SCHEMA,
    mode: "deterministic-fallback",
    status: fallbackReason ? "unmeasured" : "verified",
    upstreamUrl,
    entries,
    skippedCount: 0,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}

export function parseAppStoreSyncPayload(
  payload: unknown,
  upstreamUrl: string | null = null,
): StoreCorrespondenceResolution {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("app-store-sync-shape");
  }
  const obj = payload as Record<string, unknown>;
  if (obj.schema !== AWAI_APP_STORE_SYNC_SCHEMA) {
    throw new Error("app-store-sync-schema");
  }
  const rawList = obj.entries ?? obj.rows ?? obj.mappings;
  if (!Array.isArray(rawList)) {
    throw new Error("app-store-sync-entries");
  }

  const entries = new Map<string, AppCorrespondence>();
  let skippedCount = 0;

  for (const item of rawList) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      skippedCount += 1;
      continue;
    }
    const row = item as Record<string, unknown>;
    const appId = row.appId ?? row.app_id;
    const url = row.url ?? row.itonamiCloudUrl ?? row.itonami_cloud_url;
    const relationType = row.relationType ?? row.relation_type;
    const status = row.status ?? row.catalog_status;

    if (
      typeof appId !== "string" ||
      !APP_ID_RE.test(appId) ||
      ALLOWLIST_ONLY_EXCLUDED_IDS.has(appId) ||
      status === "allowlist-only" ||
      relationType === "allowlist-only" ||
      relationType === "unmapped" ||
      url === null ||
      url === undefined ||
      url === ""
    ) {
      skippedCount += 1;
      continue;
    }

    if (
      (relationType !== "exact-match" && relationType !== "classification-only") ||
      !isAllowedItonamiCloudAppUrl(url)
    ) {
      skippedCount += 1;
      continue;
    }

    entries.set(appId, {
      appId,
      url,
      relationType,
      source: typeof row.source === "string" && row.source.trim() ? row.source.trim() : "upstream",
    });
  }

  return {
    schema: AWAI_APP_STORE_SYNC_SCHEMA,
    mode: "upstream",
    status: "verified",
    upstreamUrl,
    entries,
    skippedCount,
  };
}

function isDisallowedIpv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const octets = m.slice(1).map((n) => Number(n));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isAllowedSyncUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  // Narrow read-only exception: Yataverse OSDK loopback server GET endpoint.
  if (
    parsed.protocol === "http:" &&
    parsed.hostname === "127.0.0.1" &&
    parsed.port === "8788"
  ) {
    return true;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return false;
  }
  if (host.startsWith("[") || host.includes(":")) {
    return false;
  }
  if (isDisallowedIpv4(host)) return false;
  return true;
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const lenHeader = response.headers?.get?.("content-length");
  if (lenHeader !== null && lenHeader !== undefined) {
    const declared = Number(lenHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error("response-too-large");
    }
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) throw new Error("response-too-large");
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("response-too-large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString("utf8");
}

export interface FetchAppStoreSyncOptions {
  url: string;
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
}

export async function fetchAppStoreSync({
  url,
  timeoutMs = 5000,
  maxBytes = 262_144,
  fetchImpl = fetch,
}: FetchAppStoreSyncOptions): Promise<StoreCorrespondenceResolution> {
  if (!isAllowedSyncUrl(url)) {
    return defaultCorrespondenceResolution("disallowed-url", url);
  }
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      return defaultCorrespondenceResolution(`http-${response.status}`, url);
    }
    const text = await readBoundedText(response, maxBytes);
    const parsed = JSON.parse(text) as unknown;
    return parseAppStoreSyncPayload(parsed, url);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const reason =
      message === "response-too-large" ||
      message === "app-store-sync-shape" ||
      message === "app-store-sync-schema" ||
      message === "app-store-sync-entries"
        ? message
        : error instanceof SyntaxError
          ? "invalid-json"
          : "fetch-error";
    return defaultCorrespondenceResolution(reason, url);
  }
}

function isoSeconds(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export interface PointerValidityInput {
  issuedAt: number;
  expiresAt: number;
  catalogExpiresAt: number;
  now: number;
  warningThresholdDays?: number;
}

export function evaluatePointerValidity({
  issuedAt,
  expiresAt,
  catalogExpiresAt,
  now,
  warningThresholdDays = DEFAULT_WARNING_THRESHOLD_DAYS,
}: PointerValidityInput): PointerValidity {
  const remainingSeconds = expiresAt - now;
  const remainingDays =
    remainingSeconds <= 0
      ? 0
      : remainingSeconds < 86_400
        ? 1
        : Math.floor(remainingSeconds / 86_400);
  const status: PointerValidityStatus =
    now >= expiresAt || now >= catalogExpiresAt
      ? "expired"
      : remainingSeconds <= warningThresholdDays * 86_400
        ? "expiring-soon"
        : "valid";

  return {
    status,
    issuedAt,
    expiresAt,
    catalogExpiresAt,
    evaluatedAt: now,
    issuedAtIso: isoSeconds(issuedAt),
    expiresAtIso: isoSeconds(expiresAt),
    catalogExpiresAtIso: isoSeconds(catalogExpiresAt),
    remainingSeconds,
    remainingDays,
    warningThresholdDays,
  };
}
