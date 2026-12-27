#!/usr/bin/env node
/**
 * 7-Ratchet Static Analysis Runner for network-awai/awai-os (AWAI-4732, parent AWAI-4729, Item #1642).
 *
 * Canonical ratchet IDs (network-awai-apex docs/agent-delivery-research-20261227.ja.md §7.3):
 *   1. ratchet-zero-sh-mjs
 *   2. ratchet-no-broad-find-grep-du
 *   3. ratchet-adr-0093-secrets-pii
 *   4. ratchet-sync-io-and-polling
 *   5. ratchet-max-file-lines
 *   6. ratchet-unapproved-runtime-dep
 *   7. ratchet-unmeasured-not-zero
 *
 * Zero external dependencies (Node built-ins only) and works without `.git` (CI unpacks git archive).
 * Usage:
 *   node scripts/static-ratchets.mts [--check] [--baseline FILE] [--root DIR] [--json]
 *   node scripts/static-ratchets.mts --update-baseline [--init] [--baseline FILE] [--root DIR] [--json]
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const RATCHET_SCHEMA = "awai.static-ratchets.v1" as const;
export const RATCHET_REPO = "network-awai/awai-os" as const;
export const RATCHET_POLICY_SCOPE = "codex:AWAI-4732" as const;
export const MAX_FILE_LINES = 800;
export const MAX_SCAN_BYTES = 4 * 1024 * 1024;
export const DEFAULT_BASELINE_REL = "contracts/ratchet-baseline.json" as const;

export const RATCHET_IDS = [
  "ratchet-zero-sh-mjs",
  "ratchet-no-broad-find-grep-du",
  "ratchet-adr-0093-secrets-pii",
  "ratchet-sync-io-and-polling",
  "ratchet-max-file-lines",
  "ratchet-unapproved-runtime-dep",
  "ratchet-unmeasured-not-zero",
] as const;

export type RatchetId = (typeof RATCHET_IDS)[number];
export type RatchetMode = "hard-deny" | "ratchet";

export interface DepManifest {
  npm: string[];
  cargo: string[];
  clojure: string[];
  bazel: string[];
}

export interface RatchetFinding {
  id: RatchetId;
  count: number;
  mode: RatchetMode;
  description: string;
  samples: string[];
  files?: string[];
  secretCount?: number;
  piiPathIpCount?: number;
  threshold?: number;
  pinnedFiles?: Record<string, number>;
  hermesViolations?: string[];
  runtimeDeps?: DepManifest;
}

export interface RatchetBaselineEntry {
  id: RatchetId;
  mode: RatchetMode;
  count: number;
  description: string;
  files?: string[];
  secretCount?: number;
  piiPathIpCount?: number;
  threshold?: number;
  pinnedFiles?: Record<string, number>;
  hermesViolations?: number;
  approvedRuntimeDeps?: DepManifest;
}

export interface RatchetBaseline {
  schema: typeof RATCHET_SCHEMA;
  repo: typeof RATCHET_REPO;
  policyScope: typeof RATCHET_POLICY_SCOPE;
  proposalOnly: true;
  grantsAuthority: false;
  dataEqualsAuthority: false;
  baselineDigest: string;
  ratchets: Record<RatchetId, RatchetBaselineEntry>;
}

export interface RatchetCheckResult {
  schema: typeof RATCHET_SCHEMA;
  repo: typeof RATCHET_REPO;
  policyScope: typeof RATCHET_POLICY_SCOPE;
  ok: boolean;
  proposalOnly: true;
  grantsAuthority: false;
  dataEqualsAuthority: false;
  baselineDigest: string;
  failures: string[];
  summary: Record<RatchetId, { count: number; baseline: number; mode: RatchetMode; ok: boolean }>;
  findings: Record<RatchetId, RatchetFinding>;
}

const SKIP_DIRS = new Set([
  ".git",
  ".awai-ci",
  "node_modules",
  ".pnpm-store",
  "target",
  "dist",
  "build",
  "out",
  ".gradle",
  ".next",
  "storybook-static",
  "__pycache__",
  ".agent-output",
  "release-apk",
  "archive",
  "vendor",
  ".cache",
]);

const LOCKFILES = new Set(["package-lock.json", "pnpm-lock.yaml", "Cargo.lock", "MODULE.bazel.lock"]);
const TEXT_EXT_RE = /\.(?:mts|ts|tsx|json|md|yml|yaml|toml|edn|html|py|rs|kt|java|txt|env|cfg|conf)$/;
const SOURCE_EXT_RE = /\.(?:mts|ts|tsx|js|jsx|rs|kt|java|py|clj|cljc|cljs)$/;
const RUNTIME_EXT_RE = /\.(?:ts|tsx|mts|js|jsx)$/;
const RUNTIME_ROOTS = ["apps/", "packages/", "dapps/", "otehon/", "deploy/", "android/agent-home/src/"];
const UNMEASURED_ROOTS = ["android/desktop/pc-ab-device/osdk/", "scripts/", "packages/", "apps/", "dapps/", "deploy/"];
const MAX_SAMPLES = 15;

// Build sensitive patterns dynamically so this file never triggers key/secret scanners.
const PEM_RE = new RegExp(
  "-----BEGIN (?:[A-Z0-9]+ )*" + "PRI" + "VATE KEY(?: BLOCK)?-----(?:\\s|\\\\r|\\\\n|[\"'`+,])*(?:[A-Za-z-]+: [^\\n]*\\s+)*[A-Za-z0-9+/=]{40}",
);
const AGE_RE = new RegExp("AGE-SECRET" + "-KEY-(?:PQ-)?1[0-9A-Z]{50}");
const TOKEN_RE = new RegExp(
  "\\b(?:" + "gh[pousr]_" + "|" + "github_pat_" + "|" + "sk-" + "(?:proj|live|ant)-" + "|" + "lin_api_" + "|" + "AK" + "IA" + ")[A-Za-z0-9_-]{16,}",
);
const BEARER_RE = new RegExp("\\bBea" + "rer\\s+([A-Za-z0-9._~+/-]{20,})");
const BEARER_PLACEHOLDER_RE = /(?:replace|example|redacted|dummy|test|token|placeholder|your|xxxx|0000)/i;
const SYNTHETIC_TEST_TOKEN_RE = /(?:1234567890123456|0{16,}|A{16,}|x{16,})/;
const LOCAL_PATH_RE = new RegExp("(?:/" + "Use" + "rs/|/" + "ho" + "me/)[A-Za-z0-9._-]+");
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
const SAFE_EMAIL_DOMAIN_RE = /^(?:example\.(?:com|org|net)|localhost|.*noreply.*|invalid)$/i;
const PRIVATE_IP_RE = /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})\b/;

const CMD_WORD = "(?:fi" + "nd|d" + "u|e?gr" + "ep|fgr" + "ep)";
const EXEC_FILE_BROAD_RE = new RegExp("(?:execFileSync|execFile|spawnSync|spawn)\\s*\\(\\s*[\"'`]" + CMD_WORD + "[\"'`]");
const EXEC_SHELL_BROAD_RE = new RegExp("(?:execSync|exec)\\s*\\(\\s*[\"'`][^\"'`]*\\b" + CMD_WORD + "\\s+");
const WORKFLOW_BROAD_RE = new RegExp("(?:^|[;&|]\\s*|\\$\\(\\s*)" + CMD_WORD + "\\s+");
const SYNC_IO_RE = /\b(?:readFileSync|writeFileSync|appendFileSync|readdirSync|statSync|existsSync|mkdirSync|rmSync|execSync|execFileSync|spawnSync)\b|\bsetInterval\s*\(|\bwhile\s*\(\s*true\s*\)/;
const HERMES_RE = /\bhermes(?:[-_./]|$)/i;
const UNMEASURED_COERCE_RE = new RegExp(
  "(?:\\b(?:unmeasured|unknown|changeFailureRate|crashRate|cfr|latency|throughput|score|coveragePct|ratio|delaySteps|loopGain)\\w*\\s*(?:\\?\\?|\\|\\|)\\s*(?:0\\b|[\"']pass[\"'])" +
    "|===\\s*[\"'](?:unmeasured|unknown)[\"']\\s*\\?\\s*(?:0\\b|[\"']pass[\"'])" +
    "|!==\\s*[\"'](?:unmeasured|unknown)[\"']\\s*\\?[^:\\n]+:\\s*(?:0\\b|[\"']pass[\"']))",
  "i",
);

const isComment = (line: string): boolean => /^\s*(?:#|\/\/|\/\*|\*)/.test(line);
const isTestFile = (rel: string): boolean =>
  /(?:^|\/)(?:tests?|__tests__|fixtures?|testdata)\//.test(rel) || /(?:^|[._-])test(?:[._-]|s?\.)|_test\.|\.test\./.test(path.posix.basename(rel));
const isSelfFile = (rel: string): boolean => rel === "scripts/static-ratchets.mts" || rel === "scripts/static-ratchets.test.mts";

function sha256(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function walkRepoFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (rel: string): void => {
    const abs = rel ? path.join(root, rel) : root;
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith("dist-") || child === "docs/evidence") continue;
        visit(child);
      } else if (entry.isFile()) {
        try {
          if (statSync(path.join(root, child)).size <= MAX_SCAN_BYTES) out.push(child);
        } catch {
          // ignore unreadable transient files
        }
      }
    }
  };
  visit("");
  return out;
}

function pushSample(samples: string[], item: string): void {
  if (samples.length < MAX_SAMPLES) samples.push(item);
}

function readText(root: string, rel: string, cache: Map<string, string>): string {
  let content = cache.get(rel);
  if (content === undefined) {
    content = readFileSync(path.join(root, rel), "utf8");
    cache.set(rel, content);
  }
  return content;
}

function scanZeroShMjs(files: string[]): RatchetFinding {
  const hits = files.filter((f) => /^(?:scripts|ci|ontology\/scripts)\/.+\.(?:sh|mjs)$/.test(f)).sort();
  return {
    id: "ratchet-zero-sh-mjs",
    count: hits.length,
    mode: hits.length === 0 ? "hard-deny" : "ratchet",
    description: "Zero new .sh / .mjs automation scripts in scripts/, ci/, ontology/scripts/",
    files: hits,
    samples: hits.slice(0, MAX_SAMPLES),
  };
}

function scanBroadCmdsInLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || isComment(trimmed)) return false;
  if (/\bgit\s+(?:e?gr|fgr)ep\b/.test(trimmed)) return false;
  return WORKFLOW_BROAD_RE.test(trimmed);
}

function scanNoBroadFindGrepDu(root: string, files: string[], cache: Map<string, string>): RatchetFinding {
  let count = 0;
  const samples: string[] = [];
  for (const rel of files) {
    if (isSelfFile(rel)) continue;
    if (/\.(?:mts|ts|tsx)$/.test(rel) && !isTestFile(rel)) {
      const lines = readText(root, rel, cache).split("\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (isComment(line) || line.includes("ratchet-allow:")) continue;
        if (EXEC_FILE_BROAD_RE.test(line) || (EXEC_SHELL_BROAD_RE.test(line) && !/\bgit\s+grep\b/.test(line))) {
          count++;
          pushSample(samples, `${rel}:${i + 1}`);
        }
      }
    } else if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(rel)) {
      const lines = readText(root, rel, cache).split("\n");
      let inRunBlock = false;
      let runIndent = 0;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (inRunBlock) {
          const indent = line.search(/\S/);
          if (line.trim() && indent <= runIndent) inRunBlock = false;
          else if (scanBroadCmdsInLine(line)) {
            count++;
            pushSample(samples, `${rel}:${i + 1}`);
          }
          if (inRunBlock) continue;
        }
        const m = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(line);
        if (!m) continue;
        const rest = m[2]!.trim();
        if (/^[|>][-+]?$/.test(rest)) {
          inRunBlock = true;
          runIndent = m[1]!.length;
        } else if (scanBroadCmdsInLine(rest)) {
          count++;
          pushSample(samples, `${rel}:${i + 1}`);
        }
      }
    } else if (rel === ".awai/ci.json") {
      try {
        const spec = JSON.parse(readText(root, rel, cache)) as { jobs?: { id?: string; steps?: { id?: string; run?: string }[] }[] };
        for (const job of spec.jobs ?? []) {
          for (const step of job.steps ?? []) {
            if (typeof step.run === "string" && scanBroadCmdsInLine(step.run)) {
              count++;
              pushSample(samples, `${rel}:${job.id ?? "?"}/${step.id ?? "?"}`);
            }
          }
        }
      } catch {
        // invalid JSON handled by repo CI tests
      }
    }
  }
  return {
    id: "ratchet-no-broad-find-grep-du",
    count,
    mode: count === 0 ? "hard-deny" : "ratchet",
    description: "No direct broad find/du/grep/egrep/fgrep invocations (AWAI-4545)",
    samples,
  };
}

function scanSecretsPii(root: string, files: string[], cache: Map<string, string>): RatchetFinding {
  let secretCount = 0;
  let piiPathIpCount = 0;
  const secretSamples: string[] = [];
  const piiSamples: string[] = [];
  for (const rel of files) {
    if (isSelfFile(rel) || rel === DEFAULT_BASELINE_REL) continue;
    const base = path.posix.basename(rel);
    if (LOCKFILES.has(base) || !TEXT_EXT_RE.test(rel)) continue;
    const text = readText(root, rel, cache);
    const inTest = isTestFile(rel);
    if (PEM_RE.test(text)) {
      secretCount++;
      pushSample(secretSamples, `${rel}:pem-key`);
    }
    if (AGE_RE.test(text)) {
      secretCount++;
      pushSample(secretSamples, `${rel}:age-secret`);
    }
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const tm = TOKEN_RE.exec(line);
      if (tm && !(inTest && SYNTHETIC_TEST_TOKEN_RE.test(tm[0]))) {
        secretCount++;
        pushSample(secretSamples, `${rel}:${i + 1}:token`);
      }
      const bm = BEARER_RE.exec(line);
      if (bm && !BEARER_PLACEHOLDER_RE.test(bm[1]!) && !(inTest && SYNTHETIC_TEST_TOKEN_RE.test(bm[1]!))) {
        secretCount++;
        pushSample(secretSamples, `${rel}:${i + 1}:bearer`);
      }
      if (LOCAL_PATH_RE.test(line)) {
        piiPathIpCount++;
        pushSample(piiSamples, `${rel}:${i + 1}:local-path`);
      }
      if (PRIVATE_IP_RE.test(line)) {
        piiPathIpCount++;
        pushSample(piiSamples, `${rel}:${i + 1}:private-ip`);
      }
      EMAIL_RE.lastIndex = 0;
      let em: RegExpExecArray | null;
      while ((em = EMAIL_RE.exec(line)) !== null) {
        if (!SAFE_EMAIL_DOMAIN_RE.test(em[1]!)) {
          piiPathIpCount++;
          pushSample(piiSamples, `${rel}:${i + 1}:email`);
        }
      }
    }
  }
  const samples = [...secretSamples, ...piiSamples].slice(0, MAX_SAMPLES);
  const count = secretCount + piiPathIpCount;
  return {
    id: "ratchet-adr-0093-secrets-pii",
    count,
    secretCount,
    piiPathIpCount,
    mode: count === 0 ? "hard-deny" : "ratchet",
    description: "ADR-0093 secrets (hard-deny) and legacy local paths / private IPs / emails (ratchet)",
    samples,
  };
}

function scanSyncIoAndPolling(root: string, files: string[], cache: Map<string, string>): RatchetFinding {
  let count = 0;
  const samples: string[] = [];
  for (const rel of files) {
    if (!RUNTIME_EXT_RE.test(rel) || isTestFile(rel) || isSelfFile(rel)) continue;
    if (/\.(?:gen|generated)\./.test(rel)) continue;
    if (!RUNTIME_ROOTS.some((r) => rel.startsWith(r))) continue;
    if (/(?:^|\/)scripts\//.test(rel) || rel.startsWith("android/desktop/pc-ab-device/osdk/")) continue;
    const lines = readText(root, rel, cache).split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (isComment(line) || line.includes("ratchet-allow:")) continue;
      if (SYNC_IO_RE.test(line)) {
        count++;
        pushSample(samples, `${rel}:${i + 1}`);
      }
    }
  }
  return {
    id: "ratchet-sync-io-and-polling",
    count,
    mode: count === 0 ? "hard-deny" : "ratchet",
    description: "Blocking sync I/O and unnecessary polling loops on runtime paths (JUN-1876)",
    samples,
  };
}

function scanMaxFileLines(root: string, files: string[], cache: Map<string, string>): RatchetFinding {
  const pinnedFiles: Record<string, number> = {};
  for (const rel of files) {
    if (!SOURCE_EXT_RE.test(rel) || isSelfFile(rel)) continue;
    if (rel.includes("src-tauri/gen/") || /\.(?:gen|generated)\./.test(rel)) continue;
    const text = readText(root, rel, cache);
    const lineCount = text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    if (lineCount > MAX_FILE_LINES) pinnedFiles[rel] = lineCount;
  }
  const sortedKeys = Object.keys(pinnedFiles).sort();
  const sortedPinned: Record<string, number> = {};
  for (const k of sortedKeys) sortedPinned[k] = pinnedFiles[k]!;
  return {
    id: "ratchet-max-file-lines",
    count: sortedKeys.length,
    mode: sortedKeys.length === 0 ? "hard-deny" : "ratchet",
    threshold: MAX_FILE_LINES,
    pinnedFiles: sortedPinned,
    description: `Source files exceeding ${MAX_FILE_LINES} lines pinned monotonically`,
    samples: sortedKeys.slice(0, MAX_SAMPLES).map((k) => `${k}:${sortedPinned[k]}`),
  };
}

function parseCargoDeps(text: string): { runtime: string[]; all: string[] } {
  const runtime: string[] = [];
  const all: string[] = [];
  let section = "";
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const sec = /^\[\[?([^\]]+)\]\]?$/.exec(line);
    if (sec) {
      section = sec[1]!.trim();
      continue;
    }
    const isRuntime = section === "dependencies" || /^target\.[^.]+\.dependencies$/.test(section);
    const isAnyDep = isRuntime || section === "dev-dependencies" || section === "build-dependencies" || section === "workspace.dependencies" || /\.dev-dependencies$|\.build-dependencies$/.test(section);
    if (!isAnyDep) continue;
    const keyMatch = /^"?([A-Za-z0-9_-]+)"?(?:\.[A-Za-z0-9_-]+)?\s*=/.exec(line);
    if (!keyMatch) continue;
    const key = keyMatch[1]!;
    all.push(key);
    if (isRuntime) runtime.push(key);
  }
  return { runtime, all };
}

function parseEdnDeps(text: string): { runtime: string[]; all: string[] } {
  const runtime: string[] = [];
  const all: string[] = [];
  const re = /:deps\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    while (i < text.length && depth > 0) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") depth--;
      i++;
    }
    const body = text.slice(start, i - 1);
    let inner = 0;
    for (const raw of body.split("\n")) {
      const line = raw.replace(/;.*$/, "").trim();
      if (inner === 0 && line) {
        const sym = /^([A-Za-z0-9._/-]+)\s+\{/.exec(line);
        if (sym) {
          runtime.push(sym[1]!);
          all.push(sym[1]!);
        }
      }
      for (const ch of line) {
        if (ch === "{") inner++;
        else if (ch === "}") inner = Math.max(0, inner - 1);
      }
    }
  }
  return { runtime, all };
}

function scanRuntimeDeps(root: string, files: string[], cache: Map<string, string>): RatchetFinding {
  const sets = { npm: new Set<string>(), cargo: new Set<string>(), clojure: new Set<string>(), bazel: new Set<string>() };
  const hermes = new Set<string>();
  const checkHermes = (name: string, where: string): void => {
    if (HERMES_RE.test(name)) hermes.add(`${where}:${name}`);
  };
  for (const rel of files) {
    const base = path.posix.basename(rel);
    if (base === "package.json") {
      try {
        const pkg = JSON.parse(readText(root, rel, cache)) as Record<string, Record<string, unknown> | undefined>;
        for (const sec of ["dependencies", "optionalDependencies", "devDependencies", "peerDependencies"]) {
          for (const dep of Object.keys(pkg[sec] ?? {})) {
            checkHermes(dep, rel);
            if (sec === "dependencies" || sec === "optionalDependencies") sets.npm.add(dep);
          }
        }
      } catch {
        // skip unparseable fixture JSON
      }
    } else if (base === "Cargo.toml") {
      const parsed = parseCargoDeps(readText(root, rel, cache));
      for (const dep of parsed.all) checkHermes(dep, rel);
      for (const dep of parsed.runtime) sets.cargo.add(dep);
    } else if (base === "deps.edn") {
      const parsed = parseEdnDeps(readText(root, rel, cache));
      for (const dep of parsed.all) checkHermes(dep, rel);
      for (const dep of parsed.runtime) sets.clojure.add(dep);
    } else if (base === "MODULE.bazel") {
      const text = readText(root, rel, cache);
      const re = /bazel_dep\s*\(\s*name\s*=\s*"([^"]+)"/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        checkHermes(m[1]!, rel);
        sets.bazel.add(m[1]!);
      }
    }
  }
  const hermesViolations = [...hermes].sort();
  return {
    id: "ratchet-unapproved-runtime-dep",
    count: hermesViolations.length,
    mode: "hard-deny",
    description: "Unapproved external runtime dependencies & Hermes ban (KOTOBA-262 / owner-gates rule 3)",
    hermesViolations,
    runtimeDeps: {
      npm: [...sets.npm].sort(),
      cargo: [...sets.cargo].sort(),
      clojure: [...sets.clojure].sort(),
      bazel: [...sets.bazel].sort(),
    },
    samples: hermesViolations.slice(0, MAX_SAMPLES),
  };
}

function scanUnmeasuredNotZero(root: string, files: string[], cache: Map<string, string>): RatchetFinding {
  let count = 0;
  const samples: string[] = [];
  for (const rel of files) {
    if (!/\.(?:mts|ts)$/.test(rel) || isTestFile(rel) || isSelfFile(rel)) continue;
    if (!UNMEASURED_ROOTS.some((r) => rel.startsWith(r))) continue;
    const lines = readText(root, rel, cache).split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (isComment(line) || line.includes("ratchet-allow:")) continue;
      if (UNMEASURED_COERCE_RE.test(line)) {
        count++;
        pushSample(samples, `${rel}:${i + 1}`);
      }
    }
  }
  return {
    id: "ratchet-unmeasured-not-zero",
    count,
    mode: count === 0 ? "hard-deny" : "ratchet",
    description: "Prevent coercing unmeasured/unknown metrics to 0 or 'pass' (AWAI-18 / JUN-1876)",
    samples,
  };
}

export function runAllRatchets(root: string): Record<RatchetId, RatchetFinding> {
  const files = walkRepoFiles(root);
  const cache = new Map<string, string>();
  return {
    "ratchet-zero-sh-mjs": scanZeroShMjs(files),
    "ratchet-no-broad-find-grep-du": scanNoBroadFindGrepDu(root, files, cache),
    "ratchet-adr-0093-secrets-pii": scanSecretsPii(root, files, cache),
    "ratchet-sync-io-and-polling": scanSyncIoAndPolling(root, files, cache),
    "ratchet-max-file-lines": scanMaxFileLines(root, files, cache),
    "ratchet-unapproved-runtime-dep": scanRuntimeDeps(root, files, cache),
    "ratchet-unmeasured-not-zero": scanUnmeasuredNotZero(root, files, cache),
  };
}

function buildBaselineEntry(f: RatchetFinding): RatchetBaselineEntry {
  const entry: RatchetBaselineEntry = {
    id: f.id,
    mode: f.mode,
    count: f.count,
    description: f.description,
  };
  if (f.id === "ratchet-zero-sh-mjs") entry.files = f.files ?? [];
  if (f.id === "ratchet-adr-0093-secrets-pii") {
    entry.secretCount = 0;
    entry.piiPathIpCount = f.piiPathIpCount ?? 0;
    entry.count = entry.piiPathIpCount;
  }
  if (f.id === "ratchet-max-file-lines") {
    entry.threshold = MAX_FILE_LINES;
    entry.pinnedFiles = f.pinnedFiles ?? {};
  }
  if (f.id === "ratchet-unapproved-runtime-dep") {
    entry.mode = "hard-deny";
    entry.count = 0;
    entry.hermesViolations = 0;
    entry.approvedRuntimeDeps = f.runtimeDeps ?? { npm: [], cargo: [], clojure: [], bazel: [] };
  }
  return entry;
}

export function buildBaseline(findings: Record<RatchetId, RatchetFinding>): RatchetBaseline {
  const ratchets = {} as Record<RatchetId, RatchetBaselineEntry>;
  for (const id of RATCHET_IDS) ratchets[id] = buildBaselineEntry(findings[id]);
  return {
    schema: RATCHET_SCHEMA,
    repo: RATCHET_REPO,
    policyScope: RATCHET_POLICY_SCOPE,
    proposalOnly: true,
    grantsAuthority: false,
    dataEqualsAuthority: false,
    baselineDigest: sha256(ratchets),
    ratchets,
  };
}

export function evaluateRatchets(findings: Record<RatchetId, RatchetFinding>, baseline: RatchetBaseline): RatchetCheckResult {
  const failures: string[] = [];
  const summary = {} as RatchetCheckResult["summary"];
  for (const id of RATCHET_IDS) {
    const f = findings[id];
    const b = baseline.ratchets[id];
    if (!b) {
      failures.push(`${id}: missing baseline entry`);
      summary[id] = { count: f.count, baseline: 0, mode: f.mode, ok: false };
      continue;
    }
    const beforeLen = failures.length;
    if (id === "ratchet-adr-0093-secrets-pii") {
      if ((f.secretCount ?? 0) > 0) failures.push(`${id}: hard-deny secret count ${f.secretCount} > 0 (${f.samples.join(", ")})`);
      if ((f.piiPathIpCount ?? 0) > (b.piiPathIpCount ?? b.count)) {
        failures.push(`${id}: pii/path/ip count ${f.piiPathIpCount} increased above baseline ${b.piiPathIpCount ?? b.count}`);
      }
    } else if (id === "ratchet-max-file-lines") {
      const pinned = b.pinnedFiles ?? {};
      for (const [file, lines] of Object.entries(f.pinnedFiles ?? {})) {
        const cap = pinned[file];
        if (cap === undefined) failures.push(`${id}: unpinned file ${file} has ${lines} lines (> ${MAX_FILE_LINES})`);
        else if (lines > cap) failures.push(`${id}: pinned file ${file} grew ${cap} -> ${lines} lines`);
      }
      if (f.count > b.count) failures.push(`${id}: count ${f.count} increased above baseline ${b.count}`);
    } else if (id === "ratchet-unapproved-runtime-dep") {
      const hermes = f.hermesViolations ?? [];
      if (hermes.length > 0) failures.push(`${id}: hard-deny hermes dependency detected (${hermes.join(", ")})`);
      const approved = b.approvedRuntimeDeps ?? { npm: [], cargo: [], clojure: [], bazel: [] };
      const unapproved: string[] = [];
      for (const eco of ["npm", "cargo", "clojure", "bazel"] as const) {
        const allow = new Set(approved[eco] ?? []);
        for (const dep of f.runtimeDeps?.[eco] ?? []) {
          if (!allow.has(dep)) unapproved.push(`${eco}:${dep}`);
        }
      }
      if (unapproved.length > 0) {
        failures.push(`${id}: unapproved runtime dependencies (${unapproved.slice(0, MAX_SAMPLES).join(", ")})`);
      }
      const depCount = hermes.length + unapproved.length;
      summary[id] = { count: depCount, baseline: 0, mode: "hard-deny", ok: failures.length === beforeLen };
      continue;
    } else if (id === "ratchet-zero-sh-mjs") {
      const allowed = new Set(b.files ?? []);
      const added = (f.files ?? []).filter((p) => !allowed.has(p));
      if (added.length > 0) failures.push(`${id}: added .sh/.mjs files (${added.slice(0, MAX_SAMPLES).join(", ")})`);
      if (f.count > b.count) failures.push(`${id}: count ${f.count} increased above baseline ${b.count}`);
    } else if (f.count > b.count) {
      failures.push(`${id}: count ${f.count} increased above baseline ${b.count} (${f.samples.join(", ")})`);
    }
    summary[id] = { count: f.count, baseline: b.count, mode: b.mode, ok: failures.length === beforeLen };
  }
  return {
    schema: RATCHET_SCHEMA,
    repo: RATCHET_REPO,
    policyScope: RATCHET_POLICY_SCOPE,
    ok: failures.length === 0,
    proposalOnly: true,
    grantsAuthority: false,
    dataEqualsAuthority: false,
    baselineDigest: baseline.baselineDigest,
    failures,
    summary,
    findings,
  };
}

export function updateBaselineMonotonic(
  findings: Record<RatchetId, RatchetFinding>,
  existing: RatchetBaseline | null,
  options: { init?: boolean } = {},
): RatchetBaseline {
  if ((findings["ratchet-adr-0093-secrets-pii"].secretCount ?? 0) > 0) {
    throw new Error(`hard-deny secret detected: ${findings["ratchet-adr-0093-secrets-pii"].samples.join(", ")}`);
  }
  if ((findings["ratchet-unapproved-runtime-dep"].hermesViolations ?? []).length > 0) {
    throw new Error(`hard-deny hermes dependency detected: ${findings["ratchet-unapproved-runtime-dep"].hermesViolations!.join(", ")}`);
  }
  if (!existing) {
    if (!options.init) throw new Error("baseline missing; pass --init to create initial baseline");
    return buildBaseline(findings);
  }
  const check = evaluateRatchets(findings, existing);
  if (!check.ok) throw new Error(`refusing non-monotonic baseline update:\n${check.failures.join("\n")}`);
  const next = {} as Record<RatchetId, RatchetBaselineEntry>;
  for (const id of RATCHET_IDS) {
    const f = findings[id];
    const b = existing.ratchets[id];
    const entry = buildBaselineEntry(f);
    if (id === "ratchet-max-file-lines") {
      const pinned: Record<string, number> = {};
      for (const [k, v] of Object.entries(f.pinnedFiles ?? {})) pinned[k] = Math.min(v, b.pinnedFiles?.[k] ?? v);
      entry.pinnedFiles = pinned;
      entry.count = Object.keys(pinned).length;
      entry.mode = entry.count === 0 ? "hard-deny" : "ratchet";
    } else if (id === "ratchet-unapproved-runtime-dep") {
      const approved = {} as DepManifest;
      for (const eco of ["npm", "cargo", "clojure", "bazel"] as const) {
        const allow = new Set(b.approvedRuntimeDeps?.[eco] ?? []);
        approved[eco] = (f.runtimeDeps?.[eco] ?? []).filter((d) => allow.has(d)).sort();
      }
      entry.approvedRuntimeDeps = approved;
    } else if (id === "ratchet-zero-sh-mjs") {
      const allow = new Set(b.files ?? []);
      entry.files = (f.files ?? []).filter((p) => allow.has(p)).sort();
      entry.count = entry.files.length;
      entry.mode = entry.count === 0 ? "hard-deny" : "ratchet";
    }
    next[id] = entry;
  }
  return {
    schema: RATCHET_SCHEMA,
    repo: RATCHET_REPO,
    policyScope: RATCHET_POLICY_SCOPE,
    proposalOnly: true,
    grantsAuthority: false,
    dataEqualsAuthority: false,
    baselineDigest: sha256(next),
    ratchets: next,
  };
}

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const flagValue = (k: string): string | undefined => {
    const idx = args.indexOf(k);
    return idx >= 0 ? args[idx + 1] : undefined;
  };
  const root = path.resolve(flagValue("--root") ?? DEFAULT_REPO_ROOT);
  const baselinePath = path.resolve(root, flagValue("--baseline") ?? DEFAULT_BASELINE_REL);
  const asJson = args.includes("--json");
  const update = args.includes("--update-baseline");
  const init = args.includes("--init");
  const findings = runAllRatchets(root);
  if (update) {
    const existing = existsSync(baselinePath) ? (JSON.parse(readFileSync(baselinePath, "utf8")) as RatchetBaseline) : null;
    try {
      const next = updateBaselineMonotonic(findings, existing, { init });
      mkdirSync(path.dirname(baselinePath), { recursive: true });
      writeFileSync(baselinePath, `${JSON.stringify(next, null, 2)}\n`);
      if (asJson) process.stdout.write(`${JSON.stringify(next, null, 2)}\n`);
      else {
        console.log(`updated ${path.relative(root, baselinePath)} (digest ${next.baselineDigest.slice(0, 12)})`);
        for (const id of RATCHET_IDS) console.log(`  ${id}: ${next.ratchets[id].count} (${next.ratchets[id].mode})`);
      }
    } catch (err) {
      console.error((err as Error).message);
      process.exit(1);
    }
  } else {
    if (!existsSync(baselinePath)) {
      console.error(`baseline missing at ${baselinePath}; run with --update-baseline --init`);
      process.exit(1);
    }
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as RatchetBaseline;
    const result = evaluateRatchets(findings, baseline);
    if (asJson) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else {
      for (const id of RATCHET_IDS) {
        const s = result.summary[id];
        console.log(`${s.ok ? "PASS" : "FAIL"}  ${id}  count=${s.count} baseline=${s.baseline} mode=${s.mode}`);
      }
      if (!result.ok) {
        console.error("\nRatchet failures:");
        for (const msg of result.failures) console.error(`  - ${msg}`);
      }
    }
    process.exit(result.ok ? 0 : 1);
  }
}
