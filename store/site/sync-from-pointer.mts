#!/usr/bin/env node
// Typed auto-sync, drift detector, verifier, and reversible publisher for store.itonami.app
// (AWAI-4412 / AWAI-3758 / codex:app-store-sync).
//
// Zero .sh/.mjs scripts, zero secret logging (ADR-0093), dry-run by default.
//   node store/site/sync-from-pointer.mts --out <dir> [--dry-run | --publish] [--sync-url <url>]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSite, repositoryInput, verifyStore } from "./build.mjs";
import {
  ALLOWLIST_ONLY_EXCLUDED_IDS,
  ITONAMI_CLOUD_ALLOWED_LINK_RE,
  ITONAMI_CLOUD_SITES_URL,
  defaultCorrespondenceResolution,
  fetchAppStoreSync,
  parseAppStoreSyncPayload,
  type StoreCorrespondenceResolution,
} from "./correspondence.mts";
import { renderGadStoreSyncBlueprint } from "./gad-auto-sync-blueprint.mts";
import { verifyPublication } from "./verify-publication.mjs";

export const SYNC_DRIFT_SCHEMA = "awai.store-sync-drift.v1" as const;
export const SYNC_RECEIPT_SCHEMA = "awai.store-sync-receipt.v1" as const;
export const DEFAULT_SITE_URL = "https://store.itonami.app" as const;
export const DEFAULT_ZONE = "itonami.app" as const;
export const DEFAULT_DNSLINK_RECORD = "_dnslink.store.itonami.app" as const;
export const DEFAULT_WARN_DAYS = 7;

const OWNED_ZONES: ReadonlySet<string> = new Set([
  "itonami.app",
  "awai.network",
  "kotoba.cloud",
  "yataverse.com",
]);
const DNSLINK_RE = /^dnslink=\/ipfs\/b[a-z2-7]{20,120}$/;
const STRICT_CSP =
  "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'";
const UNSAFE_HTML_RE =
  /<script|<iframe|<form|<object|<embed|\son[a-z]+=|\sstyle=|javascript:/i;

const sha256 = (data: Buffer | string): string =>
  createHash("sha256").update(data).digest("hex");

const hasNoTransform = (header: string | null): boolean =>
  (header ?? "")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .split(",")
    .some((part) => part.trim().toLowerCase() === "no-transform");

const isoFromEpoch = (seconds: number): string =>
  new Date(seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

export interface RepoStoreSummary {
  pointerSequence: number;
  pointerIssuedAt: number;
  pointerExpiresAt: number;
  catalogRevision: number;
  catalogExpiresAt: number;
  sourceRevision: string;
  appsCount: number;
  development: boolean;
  trust: {
    mode: string;
    sequence?: number;
    rootSha256?: string;
    expiresAt?: number;
    catalogKeys?: string[];
    pointerKeys?: string[];
  };
}

export interface LiveManifestLike {
  schema?: string;
  pointerSequence?: number;
  pointerExpiresAt?: number;
  catalogRevision?: number;
  sourceRevision?: string;
  development?: boolean;
  apps?: Array<{ id?: string }>;
  trust?: { mode?: string; sequence?: number };
}

export interface StoreDriftReport {
  schema: typeof SYNC_DRIFT_SCHEMA;
  needsRepublish: boolean;
  reasons: string[];
  warningReasons: string[];
  repoSummary: RepoStoreSummary;
  liveSummary: {
    reachable: boolean;
    pointerSequence: number | null;
    pointerExpiresAt: number | null;
    catalogRevision: number | null;
    sourceRevision: string | null;
    appsCount: number | null;
    trustMode: string | null;
    trustSequence: number | null;
  };
}

export function detectStoreDrift(input: {
  repo: RepoStoreSummary;
  live: LiveManifestLike | null;
  now: number;
  warnDays?: number;
}): StoreDriftReport {
  const { repo, live, now, warnDays = DEFAULT_WARN_DAYS } = input;
  const reasons: string[] = [];
  const warningReasons: string[] = [];

  if (!live || typeof live !== "object") {
    reasons.push("live-manifest-unreachable");
  } else {
    const liveSeq = typeof live.pointerSequence === "number" ? live.pointerSequence : null;
    const liveRev = typeof live.catalogRevision === "number" ? live.catalogRevision : null;
    const liveApps = Array.isArray(live.apps) ? live.apps.length : 0;
    const liveSource = typeof live.sourceRevision === "string" ? live.sourceRevision : null;
    const liveTrustMode = live.trust?.mode ?? null;
    const liveTrustSeq = typeof live.trust?.sequence === "number" ? live.trust.sequence : null;

    if (liveSeq === null || liveSeq < repo.pointerSequence) reasons.push("pointer-behind");
    if (liveRev === null || liveRev < repo.catalogRevision) reasons.push("catalog-behind");
    if (liveApps !== repo.appsCount) reasons.push("app-count-drift");
    if (liveSource !== repo.sourceRevision) reasons.push("source-revision-drift");
    if (liveTrustMode !== repo.trust.mode || liveTrustSeq !== (repo.trust.sequence ?? null)) {
      reasons.push("trust-mode-drift");
    }
    if (typeof live.pointerExpiresAt === "number") {
      if (live.pointerExpiresAt <= now) reasons.push("live-pointer-expired");
    } else if (liveSeq !== null && liveSeq <= 3) {
      // Legacy seq <= 3 manifest (r109) expired on 2026-12-21 and did not emit pointerExpiresAt.
      reasons.push("live-pointer-expired");
    }
  }

  if (repo.pointerExpiresAt <= now) {
    warningReasons.push("repo-pointer-expired");
  } else if (repo.pointerExpiresAt - now <= warnDays * 86_400) {
    warningReasons.push("repo-pointer-expiring-soon");
  }

  return {
    schema: SYNC_DRIFT_SCHEMA,
    needsRepublish: reasons.length > 0,
    reasons,
    warningReasons,
    repoSummary: repo,
    liveSummary: live
      ? {
          reachable: true,
          pointerSequence: typeof live.pointerSequence === "number" ? live.pointerSequence : null,
          pointerExpiresAt: typeof live.pointerExpiresAt === "number" ? live.pointerExpiresAt : null,
          catalogRevision: typeof live.catalogRevision === "number" ? live.catalogRevision : null,
          sourceRevision: typeof live.sourceRevision === "string" ? live.sourceRevision : null,
          appsCount: Array.isArray(live.apps) ? live.apps.length : null,
          trustMode: live.trust?.mode ?? null,
          trustSequence: typeof live.trust?.sequence === "number" ? live.trust.sequence : null,
        }
      : {
          reachable: false,
          pointerSequence: null,
          pointerExpiresAt: null,
          catalogRevision: null,
          sourceRevision: null,
          appsCount: null,
          trustMode: null,
          trustSequence: null,
        },
  };
}

export interface BuiltSiteVerification {
  ok: boolean;
  errors: string[];
  files: Record<string, { bytes: number; sha256: string }>;
}

export function verifyBuiltSiteDirectory(
  outDir: string,
  expectedManifest: {
    apps: Array<{ id: string }>;
    files: Record<string, string>;
  },
): BuiltSiteVerification {
  const errors: string[] = [];
  const fileStats: Record<string, { bytes: number; sha256: string }> = {};
  const required = ["index.html", "style.css", "logo.png", "site-manifest.json"];

  for (const name of required) {
    const full = join(outDir, name);
    if (!existsSync(full)) {
      errors.push(`missing-file:${name}`);
      continue;
    }
    const bytes = readFileSync(full);
    const digest = sha256(bytes);
    fileStats[name] = { bytes: bytes.length, sha256: digest };
    if (name !== "site-manifest.json" && expectedManifest.files[name] !== digest) {
      errors.push(`digest-mismatch:${name}`);
    }
  }

  if (errors.length === 0) {
    const html = readFileSync(join(outDir, "index.html"), "utf8");
    const manifestRaw = readFileSync(join(outDir, "site-manifest.json"), "utf8");
    const manifest = JSON.parse(manifestRaw) as { apps: Array<{ id: string }> };

    if (UNSAFE_HTML_RE.test(html)) errors.push("unsafe-html-construct");
    if (!html.includes(`content="${STRICT_CSP}"`)) errors.push("csp-mismatch");
    if (!html.includes(ITONAMI_CLOUD_SITES_URL)) errors.push("missing-itonami-cloud-sites-link");

    for (const [, href] of html.matchAll(/<a[^>]*href="([^"]+)"/g)) {
      const ok =
        href === "site-manifest.json" ||
        href.startsWith("#") ||
        ITONAMI_CLOUD_ALLOWED_LINK_RE.test(href) ||
        /^https:\/\/raw\.githubusercontent\.com\/network-awai\/awai-os\/[0-9a-f]{40}\/store\/distribution\//.test(
          href,
        );
      if (!ok) errors.push(`disallowed-link:${href}`);
    }

    for (const excludedId of ALLOWLIST_ONLY_EXCLUDED_IDS) {
      if (html.includes(excludedId) || manifestRaw.includes(excludedId)) {
        errors.push(`allowlist-only-leaked:${excludedId}`);
      }
    }

    if (manifest.apps.length !== expectedManifest.apps.length) {
      errors.push("manifest-app-count-mismatch");
    }
  }

  return { ok: errors.length === 0, errors, files: fileStats };
}

export interface LiveReadbackCheck {
  path: string;
  ok: boolean;
  status: number | null;
  bytes: number | null;
  sha256: string | null;
  noTransform: boolean;
  reason?: string;
}

export interface LiveReadbackResult {
  ok: boolean;
  siteUrl: string;
  checks: LiveReadbackCheck[];
  manifestVerified: boolean;
  expiryDateVisible: boolean;
  itonamiCloudLinkVisible: boolean;
}

export async function verifyLiveSiteReadback(input: {
  siteUrl: string;
  expectedFiles: Record<string, Buffer>;
  expectedManifest: {
    development: boolean;
    pointerSequence: number;
    catalogRevision: number;
    pointerExpiresAt: number;
    apps: Array<{ id: string }>;
  };
  fetchImpl?: typeof fetch;
}): Promise<LiveReadbackResult> {
  const { siteUrl, expectedFiles, expectedManifest, fetchImpl = fetch } = input;
  const base = siteUrl.replace(/\/+$/, "");

  if (expectedManifest.development === false && fetchImpl === fetch) {
    const prod = await verifyPublication(expectedFiles["site-manifest.json"], {
      localFiles: {
        "index.html": expectedFiles["index.html"],
        "style.css": expectedFiles["style.css"],
        "logo.png": expectedFiles["logo.png"],
      },
    });
    return {
      ok: prod.ok,
      siteUrl: base,
      checks: prod.results.map((r: Record<string, unknown>) => ({
        path: String(r.target ?? ""),
        ok: Boolean(r.ok),
        status: typeof r.status === "number" ? r.status : null,
        bytes: typeof r.bytes === "number" ? r.bytes : null,
        sha256: typeof r.sha256 === "string" ? r.sha256 : null,
        noTransform: Boolean(r.noTransform),
        ...(typeof r.reason === "string" ? { reason: r.reason } : {}),
      })),
      manifestVerified: prod.ok,
      expiryDateVisible: prod.ok,
      itonamiCloudLinkVisible: prod.ok,
    };
  }

  const targets: Array<{ path: string; file: string; mediaType: string }> = [
    { path: "/", file: "index.html", mediaType: "text/html" },
    { path: "/index.html", file: "index.html", mediaType: "text/html" },
    { path: "/style.css", file: "style.css", mediaType: "text/css" },
    { path: "/logo.png", file: "logo.png", mediaType: "image/png" },
    { path: "/site-manifest.json", file: "site-manifest.json", mediaType: "application/json" },
  ];

  const expectedExpiryDate = isoFromEpoch(expectedManifest.pointerExpiresAt).slice(0, 10);
  const checks: LiveReadbackCheck[] = [];
  let manifestVerified = false;
  let expiryDateVisible = false;
  let itonamiCloudLinkVisible = false;

  for (const t of targets) {
    const expected = expectedFiles[t.file];
    const expectedDigest = sha256(expected);
    try {
      const response = await fetchImpl(`${base}${t.path}`, {
        method: "GET",
        redirect: "error",
        headers: { "accept-encoding": "identity", "cache-control": "no-cache" },
        signal: AbortSignal.timeout(15_000),
      });
      const ct = (response.headers.get("content-type") ?? "").toLowerCase().split(";")[0].trim();
      const cc = response.headers.get("cache-control");
      const noTransform = hasNoTransform(cc);
      if (response.status !== 200) {
        checks.push({
          path: t.path,
          ok: false,
          status: response.status,
          bytes: null,
          sha256: null,
          noTransform,
          reason: "status",
        });
        continue;
      }
      const body = Buffer.from(await response.arrayBuffer());
      const actualDigest = sha256(body);
      let reason: string | undefined;
      if (ct !== t.mediaType) reason = "content-type";
      else if (!noTransform) reason = "cache-control-no-transform";
      else if (body.length !== expected.length) reason = "size";
      else if (actualDigest !== expectedDigest) reason = "digest";

      if (!reason && t.path === "/site-manifest.json") {
        const parsed = JSON.parse(body.toString("utf8")) as LiveManifestLike;
        if (
          typeof parsed.pointerSequence === "number" &&
          parsed.pointerSequence >= expectedManifest.pointerSequence &&
          typeof parsed.catalogRevision === "number" &&
          parsed.catalogRevision >= expectedManifest.catalogRevision &&
          Array.isArray(parsed.apps) &&
          parsed.apps.length === expectedManifest.apps.length
        ) {
          manifestVerified = true;
        } else {
          reason = "manifest-stale-or-count-mismatch";
        }
      }
      if (!reason && t.path === "/") {
        const html = body.toString("utf8");
        expiryDateVisible = html.includes(expectedExpiryDate);
        itonamiCloudLinkVisible = html.includes(ITONAMI_CLOUD_SITES_URL);
        if (!expiryDateVisible) reason = "missing-expiry-date";
        else if (!itonamiCloudLinkVisible) reason = "missing-itonami-cloud-link";
      }

      checks.push({
        path: t.path,
        ok: !reason,
        status: response.status,
        bytes: body.length,
        sha256: actualDigest,
        noTransform,
        ...(reason ? { reason } : {}),
      });
    } catch {
      checks.push({
        path: t.path,
        ok: false,
        status: null,
        bytes: null,
        sha256: null,
        noTransform: false,
        reason: "fetch-error",
      });
    }
  }

  return {
    ok: checks.every((c) => c.ok) && manifestVerified && expiryDateVisible && itonamiCloudLinkVisible,
    siteUrl: base,
    checks,
    manifestVerified,
    expiryDateVisible,
    itonamiCloudLinkVisible,
  };
}

export interface DnsCutoverGateAssessment {
  rule: "owner-gates-policy.rule-24.dns-route-cutover";
  decision: "agent-autonomous-execute" | "requires-owner-gate" | "fail-closed-block";
  requiresOwner: boolean;
  reason: string;
  zone: string;
  recordName: string;
  changeKind: "update-record";
  recordType: "TXT";
  ttlSeconds: number;
  currentDnslink: string | null;
  nextDnslink: string;
  rollbackDnslink: string | null;
  recordSnapshotSha256: string;
  zoneInventorySha256: string;
  evaluatedAt: string;
  ownerSingleStep: string | null;
}

export function buildDnsCutoverGateAssessment(input: {
  zone: string;
  recordName: string;
  currentDnslink: string | null;
  nextDnslink: string;
  ttlSeconds?: number;
  hasCloudflareToken: boolean;
  zoneInventorySha256: string;
  now: number;
}): DnsCutoverGateAssessment {
  const ttlSeconds = input.ttlSeconds ?? 300;
  const recordSnapshotSha256 = sha256(input.currentDnslink ?? "");
  const evaluatedAt = isoFromEpoch(input.now);
  const base = {
    rule: "owner-gates-policy.rule-24.dns-route-cutover" as const,
    zone: input.zone,
    recordName: input.recordName,
    changeKind: "update-record" as const,
    recordType: "TXT" as const,
    ttlSeconds,
    currentDnslink: input.currentDnslink,
    nextDnslink: input.nextDnslink,
    rollbackDnslink: input.currentDnslink,
    recordSnapshotSha256,
    zoneInventorySha256: input.zoneInventorySha256,
    evaluatedAt,
  };

  if (/gftd/i.test(input.zone)) {
    return {
      ...base,
      decision: "fail-closed-block",
      requiresOwner: true,
      reason: "gftd-zone-forbidden",
      ownerSingleStep: null,
    };
  }
  if (!OWNED_ZONES.has(input.zone)) {
    return {
      ...base,
      decision: "fail-closed-block",
      requiresOwner: true,
      reason: "zone-not-owned",
      ownerSingleStep: null,
    };
  }
  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0 || ttlSeconds > 300) {
    return {
      ...base,
      decision: "fail-closed-block",
      requiresOwner: true,
      reason: "ttl-exceeds-300s",
      ownerSingleStep: null,
    };
  }
  if (!DNSLINK_RE.test(input.nextDnslink)) {
    return {
      ...base,
      decision: "fail-closed-block",
      requiresOwner: true,
      reason: "invalid-next-dnslink",
      ownerSingleStep: null,
    };
  }
  if (!input.hasCloudflareToken) {
    return {
      ...base,
      decision: "requires-owner-gate",
      requiresOwner: true,
      reason: "cloudflare-dns-token-unavailable",
      ownerSingleStep: `In Cloudflare account cloud-kotoba (zone ${input.zone}), update TXT record ${input.recordName} (TTL ${ttlSeconds}s, DNS only) to ${input.nextDnslink} (rollback: ${input.currentDnslink ?? "none"}).`,
    };
  }
  return {
    ...base,
    decision: "agent-autonomous-execute",
    requiresOwner: false,
    reason: "rule-24-approved",
    ownerSingleStep: null,
  };
}

async function fetchLiveManifest(
  siteUrl: string,
  fetchImpl: typeof fetch,
): Promise<{ live: LiveManifestLike | null; error?: string }> {
  try {
    const response = await fetchImpl(`${siteUrl.replace(/\/+$/, "")}/site-manifest.json`, {
      method: "GET",
      headers: { accept: "application/json", "cache-control": "no-cache" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return { live: null, error: `http-${response.status}` };
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > 262_144) return { live: null, error: "oversize" };
    return { live: JSON.parse(text) as LiveManifestLike };
  } catch {
    return { live: null, error: "fetch-error" };
  }
}

async function resolveCurrentDnslink(
  recordName: string,
  fetchImpl: typeof fetch,
): Promise<string | null> {
  try {
    const url = new URL("https://cloudflare-dns.com/dns-query");
    url.searchParams.set("name", recordName);
    url.searchParams.set("type", "TXT");
    const response = await fetchImpl(url.toString(), {
      method: "GET",
      headers: { accept: "application/dns-json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { Answer?: Array<{ type?: number; data?: string }> };
    const answers = (body.Answer ?? [])
      .filter((a) => a?.type === 16 && typeof a.data === "string")
      .map((a) => a.data!.replace(/^"|"$/g, "").replace(/\\(.)/g, "$1"))
      .filter((v) => v.startsWith("dnslink="));
    return answers.length === 1 ? answers[0] : null;
  } catch {
    return null;
  }
}

function findYataverseCli(explicit?: string): string | null {
  const candidates = [
    explicit,
    process.env.YATAVERSE_CLI,
    "/home/gad/workspaces/app-itonami-yataverse/bin/yataverse.mts",
    join(homedir(), "github/network-awai/app-itonami-yataverse/bin/yataverse.mts"),
  ].filter((c): c is string => Boolean(c));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return resolve(candidate);
  }
  return null;
}

export function extractCarFilePaths(packedCars: unknown): string[] {
  if (!Array.isArray(packedCars)) return [];
  return packedCars.map((entry) => {
    if (typeof entry === "string" && entry.trim()) return entry;
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const file = (entry as Record<string, unknown>).file;
      if (typeof file === "string" && file.trim()) return file;
    }
    throw new Error("site-pack-invalid-car-entry");
  });
}

function runJsonCommand(bin: string, args: string[]): Record<string, unknown> {
  const stdout = execFileSync(bin, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(stdout.trim()) as Record<string, unknown>;
}

const CLOUDFLARE_ZONE_ID_RE = /^[0-9a-f]{32}$/;

export async function updateCloudflareTxtRecord(input: {
  token: string;
  zone: string;
  zoneId?: string;
  recordName: string;
  nextDnslink: string;
  ttlSeconds: number;
  fetchImpl: typeof fetch;
}): Promise<{ ok: boolean; zoneId?: string; recordId?: string; zoneInventorySha256: string; error?: string }> {
  const headers = {
    authorization: `Bearer ${input.token}`,
    "content-type": "application/json",
  };
  let zoneId =
    input.zoneId && CLOUDFLARE_ZONE_ID_RE.test(input.zoneId) ? input.zoneId : "";
  let zoneInventorySha256 = "";

  if (zoneId) {
    zoneInventorySha256 = sha256(JSON.stringify([{ id: zoneId, name: input.zone }]));
  } else {
    const zoneRes = await input.fetchImpl(
      `https://api.cloudflare.com/client/v4/zones?name=${encodeURIComponent(input.zone)}`,
      { method: "GET", headers, redirect: "error", signal: AbortSignal.timeout(15_000) },
    );
    const zoneBody = (await zoneRes.json()) as {
      success?: boolean;
      result?: Array<{ id: string; name: string }>;
    };
    zoneInventorySha256 = sha256(JSON.stringify(zoneBody.result ?? []));
    if (!zoneRes.ok || !zoneBody.success || !zoneBody.result?.length) {
      return { ok: false, zoneInventorySha256, error: `zone-lookup-failed-${zoneRes.status}` };
    }
    zoneId = zoneBody.result[0].id;
  }

  const recRes = await input.fetchImpl(
    `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/dns_records?type=TXT&name=${encodeURIComponent(input.recordName)}`,
    { method: "GET", headers, redirect: "error", signal: AbortSignal.timeout(15_000) },
  );
  const recBody = (await recRes.json()) as {
    success?: boolean;
    result?: Array<{ id: string; name: string; type: string; content: string; ttl: number }>;
  };
  if (!recRes.ok || !recBody.success || recBody.result?.length !== 1) {
    return {
      ok: false,
      zoneId,
      zoneInventorySha256,
      error: recRes.ok
        ? `expected-single-txt-record-got-${recBody.result?.length ?? 0}`
        : `dns-list-failed-${recRes.status}`,
    };
  }
  const record = recBody.result[0];
  const putRes = await input.fetchImpl(
    `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(record.id)}`,
    {
      method: "PUT",
      headers,
      body: JSON.stringify({
        type: "TXT",
        name: input.recordName,
        content: input.nextDnslink,
        ttl: input.ttlSeconds,
        proxied: false,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    },
  );
  const putBody = (await putRes.json()) as { success?: boolean };
  if (!putRes.ok || !putBody.success) {
    return {
      ok: false,
      zoneId,
      recordId: record.id,
      zoneInventorySha256,
      error: `dns-put-failed-${putRes.status}`,
    };
  }
  return { ok: true, zoneId, recordId: record.id, zoneInventorySha256 };
}

export interface RunSyncPipelineOptions {
  root?: string;
  outDir: string;
  siteUrl?: string;
  syncUrl?: string;
  correspondenceFile?: string;
  warnDays?: number;
  now?: number;
  dryRun?: boolean;
  publish?: boolean;
  forcePublish?: boolean;
  skipLiveCheck?: boolean;
  checkOnly?: boolean;
  yataverseCli?: string;
  zone?: string;
  zoneId?: string;
  recordName?: string;
  fetchImpl?: typeof fetch;
}

export async function runSyncPipeline(options: RunSyncPipelineOptions): Promise<Record<string, unknown>> {
  const root = options.root ?? resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const siteUrl = options.siteUrl ?? DEFAULT_SITE_URL;
  const zone = options.zone ?? DEFAULT_ZONE;
  const recordName = options.recordName ?? DEFAULT_DNSLINK_RECORD;
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const warnDays = options.warnDays ?? DEFAULT_WARN_DAYS;
  const publish = Boolean(options.publish && !options.dryRun);
  const dryRun = !publish;
  const fetchImpl = options.fetchImpl ?? fetch;

  let correspondence: StoreCorrespondenceResolution;
  if (options.correspondenceFile) {
    correspondence = parseAppStoreSyncPayload(
      JSON.parse(readFileSync(options.correspondenceFile, "utf8")),
      `file:${options.correspondenceFile}`,
    );
  } else if (options.syncUrl) {
    correspondence = await fetchAppStoreSync({ url: options.syncUrl, fetchImpl });
  } else {
    correspondence = defaultCorrespondenceResolution();
  }

  const repoInput = { ...repositoryInput(root, now), correspondence };
  const verifiedStore = await verifyStore(repoInput);
  const repoSummary: RepoStoreSummary = {
    pointerSequence: verifiedStore.sequence,
    pointerIssuedAt: verifiedStore.pointerIssuedAt,
    pointerExpiresAt: verifiedStore.pointerExpiresAt,
    catalogRevision: verifiedStore.revision,
    catalogExpiresAt: verifiedStore.catalogExpiresAt,
    sourceRevision: verifiedStore.sourceRevision,
    appsCount: verifiedStore.apps.length,
    development: verifiedStore.development,
    trust: verifiedStore.trust,
  };

  const liveResult = options.skipLiveCheck
    ? { live: null, error: "skipped" }
    : await fetchLiveManifest(siteUrl, fetchImpl);
  const drift = detectStoreDrift({
    repo: repoSummary,
    live: liveResult.live,
    now,
    warnDays,
  });

  let buildInfo: Record<string, unknown> = { ok: false, skipped: true };
  let publishInfo: Record<string, unknown> = { executed: false, mode: dryRun ? "dry-run" : "publish" };
  let verificationInfo: Record<string, unknown> = { built: null, live: null };
  let requiresOwner = false;
  let ownerAction: string | null = null;

  if (!options.checkOnly) {
    const { store, files } = await buildSite(repoInput);
    const outDir = resolve(options.outDir);
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    for (const [name, bytes] of Object.entries(files)) {
      writeFileSync(join(outDir, name), bytes as Buffer);
    }
    const manifest = JSON.parse((files["site-manifest.json"] as Buffer).toString("utf8"));
    const builtCheck = verifyBuiltSiteDirectory(outDir, manifest);
    verificationInfo.built = builtCheck;
    buildInfo = {
      ok: builtCheck.ok,
      outDir,
      pointerSequence: store.sequence,
      catalogRevision: store.revision,
      apps: store.apps.length,
      validity: store.validity,
      files: manifest.files,
    };
    if (!builtCheck.ok) {
      throw new Error(`built-site-verification-failed:${builtCheck.errors.join(",")}`);
    }

    if (publish && !drift.needsRepublish && !options.forcePublish) {
      publishInfo = { executed: false, skipped: true, reason: "no-drift" };
    } else if (publish) {
      const yataverseCli = findYataverseCli(options.yataverseCli);
      if (!yataverseCli) {
        requiresOwner = true;
        ownerAction = "Provide --yataverse-cli or YATAVERSE_CLI pointing to app-itonami-yataverse/bin/yataverse.mts to pack and upload CAR blocks.";
        publishInfo = { executed: false, ok: false, reason: "yataverse-cli-missing" };
      } else {
        const carDir = `${outDir}-cars`;
        rmSync(carDir, { recursive: true, force: true });
        mkdirSync(carDir, { recursive: true });
        const packed = runJsonCommand(process.execPath, [yataverseCli, "site-pack", outDir, "-o", carDir]);
        const rootCid = String(packed.root ?? "");
        const nextDnslink = String(packed.dnslink ?? "");
        const cars = extractCarFilePaths(packed.cars);

        // Probe before uploading: if the exact root CID is already served on yataverse.com,
        // skip car-put so DNS cutover can proceed idempotently even without write credentials on gad.
        let yataverseProbeStatus = 0;
        try {
          const preProbe = await fetchImpl(`https://yataverse.com/ipfs/${encodeURIComponent(rootCid)}`, {
            method: "GET",
            redirect: "error",
            signal: AbortSignal.timeout(15_000),
          });
          yataverseProbeStatus = preProbe.status;
        } catch {
          yataverseProbeStatus = 0;
        }

        const carReceipts: Array<Record<string, unknown>> = [];
        let carPutSkipped: string | null = null;
        let carPutError: string | null = null;
        if (yataverseProbeStatus === 200) {
          carPutSkipped = "already-present-on-yataverse";
        } else {
          try {
            for (const car of cars) {
              const putReceipt = runJsonCommand(process.execPath, [yataverseCli, "car-put", car]);
              carReceipts.push({
                car,
                verified: putReceipt.verified === true,
                receiptVerified: putReceipt.receiptVerified === true,
                receiptCid: putReceipt.receiptCid ?? null,
              });
              if (putReceipt.verified !== true || putReceipt.receiptVerified !== true) {
                throw new Error(`car-put-verification-failed:${car}`);
              }
            }
            const postProbe = await fetchImpl(`https://yataverse.com/ipfs/${encodeURIComponent(rootCid)}`, {
              method: "GET",
              redirect: "error",
              signal: AbortSignal.timeout(15_000),
            });
            yataverseProbeStatus = postProbe.status;
          } catch (error) {
            const msg = error instanceof Error ? error.message.slice(0, 160) : "car-put-error";
            carPutError = msg;
          }
        }

        if (yataverseProbeStatus !== 200) {
          requiresOwner = true;
          ownerAction = "Provision Yataverse write credentials (dedicated CACAO Ed25519 did:key in CACAO_WRITER_DIDS or SA token) or upload the CAR from a host with yataverse write auth.";
          publishInfo = {
            executed: false,
            ok: false,
            reason: carPutError ? "yataverse-write-auth-unavailable" : "yataverse-probe-failed",
            rootCid,
            nextDnslink,
            yataverseProbeStatus,
            cars: carReceipts,
            ...(carPutError ? { error: carPutError } : {}),
          };
        } else {
          const currentDnslink = await resolveCurrentDnslink(recordName, fetchImpl);
          const cfToken = process.env.CLOUDFLARE_API_TOKEN?.trim() ?? "";
          const cfZoneId = options.zoneId ?? process.env.CLOUDFLARE_ZONE_ID?.trim();
          const zoneInventorySha256 = sha256(JSON.stringify({ zone, zoneId: cfZoneId ?? null, recordName, currentDnslink }));
          const dnsGate = buildDnsCutoverGateAssessment({
            zone,
            recordName,
            currentDnslink,
            nextDnslink,
            ttlSeconds: 300,
            hasCloudflareToken: Boolean(cfToken),
            zoneInventorySha256,
            now,
          });

          let dnsUpdate: Record<string, unknown> = { executed: false };
          if (dnsGate.decision === "agent-autonomous-execute" && cfToken) {
            const updated = await updateCloudflareTxtRecord({
              token: cfToken,
              zone,
              zoneId: cfZoneId,
              recordName,
              nextDnslink,
              ttlSeconds: 300,
              fetchImpl,
            });
            dnsUpdate = { executed: true, ...updated };
            if (updated.ok) {
              if (!options.fetchImpl) {
                for (let attempt = 0; attempt < 3; attempt += 1) {
                  await new Promise((r) => setTimeout(r, 2000));
                  const observed = await resolveCurrentDnslink(recordName, fetchImpl);
                  if (observed === nextDnslink) break;
                }
              }
              const liveReadback = await verifyLiveSiteReadback({
                siteUrl,
                expectedFiles: files as Record<string, Buffer>,
                expectedManifest: manifest,
                fetchImpl,
              });
              verificationInfo.live = liveReadback;
            }
          } else if (dnsGate.requiresOwner) {
            requiresOwner = true;
            ownerAction = dnsGate.ownerSingleStep;
          }

          publishInfo = {
            executed: true,
            ok: yataverseProbeStatus === 200 && carReceipts.every((r) => r.verified && r.receiptVerified),
            rootCid,
            nextDnslink,
            currentDnslink,
            rollbackDnslink: currentDnslink,
            yataverseProbeStatus,
            ...(carPutSkipped ? { carPutSkipped } : {}),
            cars: carReceipts,
            dnsGate,
            dnsUpdate,
          };
        }
      }
    }
  }

  const body = {
    schema: SYNC_RECEIPT_SCHEMA,
    evaluatedAt: isoFromEpoch(now),
    dryRun,
    repo: repoSummary,
    live: liveResult,
    drift,
    correspondence: verifiedStore.correspondenceSource,
    build: buildInfo,
    publish: publishInfo,
    verification: verificationInfo,
    requiresOwner,
    ownerAction,
  };
  const receiptSha256 = sha256(JSON.stringify(body));
  return { ...body, receiptSha256 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args[i + 1];
  };
  if (args.includes("--print-systemd-blueprint")) {
    console.log(JSON.stringify(renderGadStoreSyncBlueprint({ syncUrl: value("--sync-url") }), null, 2));
    process.exit(0);
  }
  const outDir = value("--out") ?? "/Volumes/Extreme SSD/261201-development/.tmp/store-site-sync";
  const nowArg = value("--now") ?? process.env.AWAI_STORE_NOW;
  const warnArg = value("--warn-days");
  const publish = args.includes("--dry-run")
    ? false
    : args.includes("--publish")
      ? true
      : process.env.AWAI_STORE_PUBLISH === "1";
  const receipt = await runSyncPipeline({
    outDir,
    siteUrl: value("--site-url"),
    syncUrl: value("--sync-url") ?? process.env.AWAI_STORE_SYNC_URL,
    correspondenceFile: value("--correspondence-file"),
    warnDays: warnArg ? Number(warnArg) : undefined,
    now: nowArg ? Number(nowArg) : undefined,
    dryRun: !publish,
    publish,
    forcePublish: args.includes("--force-publish"),
    skipLiveCheck: args.includes("--skip-live-check"),
    checkOnly: args.includes("--check-only"),
    yataverseCli: value("--yataverse-cli"),
  });
  const receiptOut = value("--receipt-out");
  const serialized = JSON.stringify(receipt, null, 2) + "\n";
  if (receiptOut) {
    mkdirSync(dirname(resolve(receiptOut)), { recursive: true });
    writeFileSync(resolve(receiptOut), serialized, "utf8");
  }
  process.stdout.write(serialized);
}
