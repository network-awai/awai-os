/**
 * Machine-readable clauses for `docs/adr/20261123-no-r2-yataverse-only.md` (KOTOBA-1123 intervention).
 *
 * The ADR stays the prose authority. This module restates its decision items as clause records with
 * stable ids and gives a pure evaluator that the conformance test runs over tracked files.
 * The ADR forbids *new* R2 / direct-B2 / `blobs/` dependencies, so files that already matched when the
 * ADR was decided are an explicit, shrinking baseline: a new match fails, and a baseline entry that no
 * longer matches must be removed (so this list cannot go stale silently).
 */

export const ADR_PATH = "docs/adr/20261123-no-r2-yataverse-only.md" as const;
export const SCHEMA_VERSION = "awai.adr-clauses.v1" as const;

export interface AdrClause {
  readonly id: string;
  readonly item: string; // decision item number in the ADR
  readonly rule: string;
  readonly enforcedBy: "conformance-test" | "review-only" | "out-of-scope";
}

export const CLAUSES: readonly AdrClause[] = Object.freeze([
  { id: "ADR-20261123/1-yataverse-protocol-only", item: "1", rule: "Reads use GET https://yataverse.com/ipfs/<cid>; writes use yataverse put + CACAO.", enforcedBy: "review-only" },
  { id: "ADR-20261123/2a-no-new-r2-binding", item: "2", rule: "No new R2 binding (r2_buckets declaration) or R2 S3 endpoint.", enforcedBy: "conformance-test" },
  { id: "ADR-20261123/2b-no-new-direct-b2", item: "2", rule: "No new direct B2 bucket reference (backblazeb2.com endpoint).", enforcedBy: "conformance-test" },
  { id: "ADR-20261123/2c-no-blobs-prefix-read", item: "2", rule: "No direct reads of blobs/<prefix> bucket keys.", enforcedBy: "review-only" },
  { id: "ADR-20261123/3-d1-kv-secrets-out-of-scope", item: "3", rule: "D1, KV and secrets are not covered; only R2 is removed.", enforcedBy: "out-of-scope" },
  { id: "ADR-20261123/4-legacy-key-map-sunset", item: "4", rule: "A legacy key → CID table is allowed only with an explicit sunset.", enforcedBy: "review-only" },
]);

export const FORBIDDEN: readonly { readonly clauseId: string; readonly pattern: RegExp }[] = Object.freeze([
  { clauseId: "ADR-20261123/2a-no-new-r2-binding", pattern: /r2_buckets|\.r2\.cloudflarestorage\.com/i },
  { clauseId: "ADR-20261123/2b-no-new-direct-b2", pattern: /backblazeb2\.com/i },
]);

/** Files that only scan for code and config; prose, evidence and archives are not dependencies. */
export const SCANNED = /\.(mts|ts|tsx|js|mjs|cjs|json|jsonc|toml|ya?ml|clj|cljc|cljs|cljk|kotoba|kt|java|py|rs|go)$/;
export const EXCLUDED = /^(docs|archive)\//;

/** Matches present when the ADR was decided (2026-11-23) and still present at the KOTOBA-1123 audit. */
export const BASELINE: readonly string[] = Object.freeze([
  "android/desktop/pc-ab-device/osdk/awai-repo-ci-b2.test.mts",
  "android/tests/kiken-saito/KikenSaitoDeltaGuardTest.java",
  "distribution/test/worker.test.mjs",
  "otehon/drive/vendor/apex/scripts/awaivol.cljc",
  "otehon/drive/vendor/apex/src/awai/fs/b2.cljc",
]);

export interface Violation { readonly path: string; readonly clauseId: string }
export interface ConformanceResult {
  readonly violations: readonly Violation[];
  readonly staleBaseline: readonly string[];
  readonly scannedFiles: number;
  readonly pass: boolean;
}

export function evaluate(files: readonly { readonly path: string; readonly text: string }[], baseline: readonly string[] = BASELINE): ConformanceResult {
  const allowed = new Set(baseline);
  const matched = new Set<string>();
  const violations: Violation[] = [];
  let scanned = 0;
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    if (!SCANNED.test(f.path) || EXCLUDED.test(f.path) || f.path.startsWith("docs/adr/oac/")) continue;
    scanned++;
    for (const rule of FORBIDDEN) {
      if (!rule.pattern.test(f.text)) continue;
      matched.add(f.path);
      if (!allowed.has(f.path)) violations.push({ path: f.path, clauseId: rule.clauseId });
    }
  }
  const staleBaseline = [...allowed].filter((p) => !matched.has(p)).sort();
  return { violations, staleBaseline, scannedFiles: scanned, pass: violations.length === 0 && staleBaseline.length === 0 };
}
