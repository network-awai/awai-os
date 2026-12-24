#!/usr/bin/env node
// Awai VM Repository CI Runner (AWAI-4352 / codex:awai-ci-execution-plane).
//
// Replaces GitHub-hosted workflow jobs with jobs declared in the repository's `.awai/ci.json`
// and executed on bare-metal KVM `gad`:
//   - PR head (or any commit) streamed as a tarball from 21mbp to gad `/dev/shm` (thin client,
//     GitHub auth never leaves 21mbp, zero Mac worktrees).
//   - Per job, an optional install phase runs with reviewed egress (public package registries
//     only; live-external-egress standing rule), then every step runs in a fresh container with
//     `--network=none`, `--cap-drop ALL`, `--read-only` rootfs and an unprivileged uid.
//   - 6-gate admission (Murakumo headroom preserved), OSDK receipt appended to the gad ledger with
//     readback, and commit status `awai-vm/<jobId>` on the evaluated commit.
//
//   node awai-repo-ci.mts plan --pr <org/repo#N> | --repo <org/repo> --sha <sha>
//   node awai-repo-ci.mts run  --pr <org/repo#N> | --repo <org/repo> --sha <sha> [--execute] [--publish] [--job <id>]
//     Staging the tarball on gad may take as long as its size needs at 256 KiB/s (at least 300 s);
//     AWAI_REPO_CI_STAGE_TIMEOUT_SEC=<60..14400> sets it instead.
//     Before admission a sweep on gad removes the folders of runs that died (awai-repo-ci-gad.mts).
//   node awai-repo-ci.mts sweep       (the same sweep alone)
//   node awai-repo-ci.mts image-build --image awai-ci-clj24:YYYYMMDD   (builds ./ci-images/<name>.Containerfile on gad)
//   node awai-repo-ci.mts watch --repos-file <{repos:[]}> [--execute] [--once] [--interval 300]
//     Event source for repos without hosted CI: every open same-repo PR head and the default-branch
//     head that has no settled `awai-vm/<job>` status yet is run and published (pending first).
//     `success` settles; `error`/`failure` are retried under REPO_CI_RETRY_POLICY (bounded, backoff).

import { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  GAD_HOST,
  evaluateAdmission,
  evaluateRepoScope,
  gad,
  gadDeviceDecision,
  initOwnerGates,
  getPr,
  parsePrRef,
  probeGad,
  q,
  redact,
  sh,
  sha256,
  stableStringify,
  type PrRef,
} from "./awai-pr-ci.mts";
import { evaluateCiExecutionPlane } from "./pipeline-functions.mts";

export const AWAI_REPO_CI_SCHEMA = "awai-repo-ci.v1" as const;
export const AWAI_REPO_CI_RECEIPT_SCHEMA = "awai-repo-ci-receipt.v1" as const;
/** Reviewed CI images; definitions live in ./ci-images/<name>.Containerfile and are built on gad by `image-build`. */
export const ALLOWED_IMAGE_RE = /^awai-ci-(?:node24|clj24|native|android):\d{8}$/;
/** Extra build contexts on gad, by image: read-only host directories an image copies from. */
const IMAGE_BUILD_CONTEXTS: Readonly<Record<string, string>> = { "awai-ci-android": "--build-context android-sdk=/home/gad/android-sdk" };
/** Kept job artifacts on gad, one directory per SHA-256. */
export const REPO_CI_ARTIFACT_ROOT = "/home/gad/awai-ci-artifacts" as const;
const MAX_ARTIFACTS = 5, MAX_ARTIFACT_BYTES = 200 * 1024 * 1024;
export const REPO_CI_LEDGER = "/home/gad/.local/state/itonami-vm/awai-repo-ci-ledger.jsonl" as const;
export const MAX_STEPS = 40;
export const DEFAULT_STEP_TIMEOUT_SEC = 900;

export interface RepoCiStep {
  id: string;
  run: string;
  workdir?: string;
  env?: Record<string, string>;
  timeoutSec?: number;
}

/**
 * CI tier (AWAI-117): `pr` jobs are owed on every open same-repo PR head and on the default-branch
 * head; `main` jobs (slow suites) only on the default-branch head, or when run explicitly with --job.
 */
export type RepoCiTier = "pr" | "main";
export const REPO_CI_TIERS: readonly RepoCiTier[] = ["pr", "main"];

export interface RepoCiJob {
  id: string;
  tier?: RepoCiTier;
  workdir?: string;
  install?: string[];
  steps: RepoCiStep[];
  /** Files to keep when every step passed, relative to the repository root. */
  artifacts?: string[];
}

export interface RepoCiSpec {
  schema: typeof AWAI_REPO_CI_SCHEMA;
  image: string;
  jobs: RepoCiJob[];
}

const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SAFE_ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const SECRET_KEY_RE = /token|secret|password|passwd|credential|api[_-]?key|private[_-]?key|cookie/i;

function safePath(p: string | undefined): boolean {
  if (p === undefined) return true;
  return typeof p === "string" && !p.startsWith("/") && !p.split("/").includes("..") && /^[A-Za-z0-9._/-]*$/.test(p);
}

/** Validates `.awai/ci.json` fail-closed (image allowlist, safe ids/paths, zero secret env, step caps). */
export function validateRepoCiSpec(raw: unknown): { ok: true; spec: RepoCiSpec } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const s = raw as Partial<RepoCiSpec> | null;
  if (!s || typeof s !== "object") return { ok: false, errors: ["spec must be an object"] };
  if (s.schema !== AWAI_REPO_CI_SCHEMA) errors.push(`schema must be ${AWAI_REPO_CI_SCHEMA}`);
  if (typeof s.image !== "string" || !ALLOWED_IMAGE_RE.test(s.image)) errors.push("image must be an allowlisted awai-ci-{node24,clj24,native,android}:YYYYMMDD image");
  if (!Array.isArray(s.jobs) || s.jobs.length === 0) errors.push("jobs must be a non-empty array");
  let total = 0;
  const jobIds = new Set<string>();
  for (const j of s.jobs ?? []) {
    if (!j || !SAFE_ID.test(j.id ?? "") || jobIds.has(j.id)) errors.push(`invalid or duplicate job id '${j?.id}'`);
    jobIds.add(j?.id);
    if (!safePath(j?.workdir)) errors.push(`job ${j?.id}: unsafe workdir`);
    if (j?.tier !== undefined && !REPO_CI_TIERS.includes(j.tier)) errors.push(`job ${j?.id}: tier must be one of ${REPO_CI_TIERS.join(", ")}`);
    if (j?.install !== undefined && (!Array.isArray(j.install) || j.install.some((c) => typeof c !== "string" || !c.trim()))) {
      errors.push(`job ${j?.id}: install must be non-empty strings`);
    }
    if (j?.artifacts !== undefined && (!Array.isArray(j.artifacts) || j.artifacts.length === 0 || j.artifacts.length > MAX_ARTIFACTS
      || j.artifacts.some((f) => typeof f !== "string" || !safePath(f) || !SAFE_ARTIFACT_NAME.test(f.split("/").pop() ?? "")))) {
      errors.push(`job ${j?.id}: artifacts must be 1..${MAX_ARTIFACTS} safe repository paths`);
    }
    if (!Array.isArray(j?.steps) || j.steps.length === 0) errors.push(`job ${j?.id}: steps must be non-empty`);
    const stepIds = new Set<string>();
    for (const st of j?.steps ?? []) {
      total++;
      if (!SAFE_ID.test(st?.id ?? "") || stepIds.has(st.id)) errors.push(`job ${j.id}: invalid or duplicate step id '${st?.id}'`);
      stepIds.add(st?.id);
      if (typeof st?.run !== "string" || !st.run.trim()) errors.push(`step ${st?.id}: run must be a non-empty string`);
      if (/\.(?:sh|mjs)\b/.test(st?.run ?? "")) errors.push(`step ${st?.id}: zero .sh/.mjs policy`);
      if (!safePath(st?.workdir)) errors.push(`step ${st?.id}: unsafe workdir`);
      for (const k of Object.keys(st?.env ?? {})) {
        if (!/^[A-Z_][A-Z0-9_]*$/.test(k) || SECRET_KEY_RE.test(k)) errors.push(`step ${st?.id}: forbidden env key ${k} (ADR-0093)`);
      }
      if (st?.timeoutSec !== undefined && (!Number.isInteger(st.timeoutSec) || st.timeoutSec < 1 || st.timeoutSec > 3600)) {
        errors.push(`step ${st?.id}: timeoutSec must be 1..3600`);
      }
    }
  }
  if (total > MAX_STEPS) errors.push(`at most ${MAX_STEPS} steps`);
  return errors.length ? { ok: false, errors } : { ok: true, spec: s as RepoCiSpec };
}

/** The slowest 21mbp -> gad upload rate a stage is sized for (the 249 MB awai-os tarball ran at ~0.5 MB/s over Tailscale). */
export const STAGE_MIN_BYTES_PER_SEC = 256 * 1024;
const STAGE_FLOOR_SEC = 300, STAGE_MARGIN_SEC = 120, STAGE_CAP_SEC = 4 * 3600;

/**
 * How long staging a tarball on gad may take: AWAI_REPO_CI_STAGE_TIMEOUT_SEC when set (60..14400), else sized from the
 * payload at STAGE_MIN_BYTES_PER_SEC plus a margin, never below the earlier fixed 300 s and never above 4 h.
 */
export function stageTimeoutMs(bytes: number, env: Record<string, string | undefined> = process.env): number {
  const set = env.AWAI_REPO_CI_STAGE_TIMEOUT_SEC;
  if (set !== undefined && set !== "") {
    if (!/^\d+$/.test(set) || Number(set) < 60 || Number(set) > STAGE_CAP_SEC) throw new Error(`AWAI_REPO_CI_STAGE_TIMEOUT_SEC must be 60..${STAGE_CAP_SEC} seconds, not ${set}`);
    return Number(set) * 1000;
  }
  if (!Number.isFinite(bytes) || bytes < 0) throw new Error(`stage payload size ${bytes}`);
  return Math.min(STAGE_CAP_SEC, Math.max(STAGE_FLOOR_SEC, Math.ceil(bytes / STAGE_MIN_BYTES_PER_SEC) + STAGE_MARGIN_SEC)) * 1000;
}

export function joinWorkdir(jobDir: string | undefined, stepDir: string | undefined): string {
  const parts = [jobDir, stepDir].filter((p): p is string => Boolean(p) && p !== ".");
  return parts.length ? `/w/${parts.join("/")}` : "/w";
}

/** Host pnpm store directory paired with a run's work directory (sibling, not inside /w). */
/** The GitHub tarball of a public repository, fetched by gad itself (HTTPS only). */
export function publicTarballUrl(slug: string, sha: string): string {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug)) throw new Error(`repository slug ${slug}`);
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("sha must be a 40-char commit SHA");
  return `https://codeload.github.com/${slug}/tar.gz/${sha}`;
}

/**
 * The gad-side fetch of a public repository's tarball: download over HTTPS into the job's store directory, require
 * the commit id recorded in the archive (`git get-tar-commit-id`) to be the target SHA, extract it into workDir and
 * delete the download. 21mbp streams nothing, so a large repository (amu's tarball is ~0.9 GB) is not bounded by the
 * 21mbp -> gad upload rate (~0.35 MB/s over Tailscale) or by an in-memory buffer.
 */
export function publicStageFetch(slug: string, sha: string, workDir: string, timeoutSec: number): string {
  const url = publicTarballUrl(slug, sha);
  const tgz = `${repoCiStoreDir(workDir)}/.src.tgz`;
  return [
    `mkdir -p ${q(workDir)} ${q(repoCiStoreDir(workDir))}`,
    `curl -fsSL --proto =https --max-time ${Math.max(60, Math.floor(timeoutSec))} -o ${q(tgz)} ${q(url)}`,
    `test "$(gzip -dc ${q(tgz)} | git get-tar-commit-id)" = ${q(sha)}`,
    `tar -xz -C ${q(workDir)} --strip-components=1 -f ${q(tgz)}`,
    `rm -f ${q(tgz)}`,
  ].join(" && ");
}

export function repoCiStoreDir(workDir: string): string {
  return `${workDir}.store`;
}

/** docker run argv for one phase; install phases get reviewed egress, steps get --network none. */
export function buildRepoCiDockerArgs(input: {
  name: string;
  workDir: string;
  image: string;
  workdir: string;
  network: "none" | "bridge";
  env?: Record<string, string>;
  command: string;
}): string[] {
  const args = [
    "run", "--rm", "--init",
    "--name", input.name,
    "--label", "awai.pr-ci=1",
    "--label", `awai.network_policy=${input.network === "none" ? "egress-off" : "reviewed-egress"}`,
    "--user", GAD_HOST.user,
    "--network", input.network,
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    "--memory", "6144m",
    "--cpus", "4",
    "--pids-limit", "1024",
    "--read-only",
    "--tmpfs", "/tmp:rw,exec,nosuid,size=1024m",
    // HOME is its own tmpfs, not /tmp: repos fail-closed on state paths under /tmp (itonami ADR-0006).
    "--tmpfs", "/home/ci:rw,exec,nosuid,size=512m",
    "--env", "HOME=/home/ci",
    "--env", "CI=1",
    "--env", "LANG=C.UTF-8",
    "--env", "LC_ALL=C.UTF-8",
    // The pnpm store lives outside /w: git-hosted dependencies are prepared with a nested
    // `pnpm install` inside the store, and a store under /w makes that nested install find the
    // repo's pnpm-workspace.yaml and race the outer install on /w/node_modules (ENOTEMPTY).
    "--env", "npm_config_store_dir=/awai-store",
    "--volume", `${input.workDir}:/w:rw`,
    "--volume", `${repoCiStoreDir(input.workDir)}:/awai-store:rw`,
    "--workdir", input.workdir,
  ];
  for (const [k, v] of Object.entries(input.env ?? {})) args.push("--env", `${k}=${v}`);
  // Same shell contract as a GitHub workflow `run:` step (`bash -e {0}`), so ported scripts that
  // use bash syntax (arrays, PIPESTATUS, [[ ]]) behave identically and fail on the first error.
  args.push(input.image, "bash", "-e", "-c", input.command);
  return args;
}

/** The end of a step's log. Lines are cut first: one long line, such as Tauri's environment dump, would hide the error. */
export function logTailCommand(file: string): string {
  return `cut -c1-300 ${q(file)} | tail -c 3000`;
}

export interface RepoCiStepResult {
  id: string;
  phase: "install" | "step";
  passed: boolean;
  exitCode: number;
  durationMs: number;
}

export interface RepoCiArtifact {
  path: string;
  bytes: number;
  sha256: string;
  stored: string;
  readbackSha256: string;
}

/**
 * The gad command that keeps one artifact: refuse a link or an oversized file, hash it, copy it into the directory of its
 * hash, drop the copy from the page cache and hash the copy again. Prints "bytes sha256 stored readbackSha256".
 */
export function keepArtifactCommand(workDir: string, file: string, root: string = REPO_CI_ARTIFACT_ROOT): string {
  const name = file.split("/").pop()!;
  return [
    `f=${q(`${workDir}/${file}`)}`, `test -f "$f"`, `test ! -L "$f"`, `n=$(stat -c %s "$f")`, `test "$n" -gt 0`, `test "$n" -le ${MAX_ARTIFACT_BYTES}`,
    `case "$(realpath "$f")" in "$(realpath ${q(workDir)})"/*) ;; *) exit 1;; esac`,
    `h=$(sha256sum "$f" | cut -c1-64)`, `d=${q(root)}/$h`, `mkdir -p "$d"`, `cp "$f" "$d/.part.$$"`, `sync "$d/.part.$$"`, `mv "$d/.part.$$" "$d/"${q(name)}`,
    `dd if="$d/"${q(name)} iflag=nocache count=0 status=none`, `r=$(sha256sum "$d/"${q(name)} | cut -c1-64)`, `echo "$n $h $d/"${q(name)}" $r"`,
  ].join(" && ");
}

/** Reads the line of keepArtifactCommand; a copy that does not read back with the same hash is not an artifact. */
export function parseKeptArtifact(file: string, line: string): RepoCiArtifact {
  const m = /^(\d+) ([0-9a-f]{64}) (\/\S+) ([0-9a-f]{64})$/.exec(line.trim());
  if (!m) throw new Error(`artifact ${file}: no result from gad`);
  if (m[2] !== m[4]) throw new Error(`artifact ${file}: the stored copy reads back as ${m[4]}, not ${m[2]}`);
  return { path: file, bytes: Number(m[1]), sha256: m[2]!, stored: m[3]!, readbackSha256: m[4]! };
}

export function buildRepoCiReceipt(input: {
  repo: string;
  sha: string;
  jobId: string;
  prNumber: number | null;
  admissionDigest: string;
  steps: RepoCiStepResult[];
  totalSteps: number;
  durationMs: number;
  recordedAt: string;
  error?: string;
  artifacts?: RepoCiArtifact[];
}) {
  const plane = evaluateCiExecutionPlane({ executionPlane: GAD_HOST.executionPlane, phase: "ci", repo: input.repo });
  const passed = input.steps.filter((s) => s.passed).length;
  const allRan = input.steps.length === input.totalSteps;
  const state =
    plane.decision !== "canonical" || input.error ? "error" : allRan && passed === input.totalSteps ? "success" : "failure";
  const base = {
    schema: AWAI_REPO_CI_RECEIPT_SCHEMA,
    repo: input.repo,
    sha: input.sha,
    prNumber: input.prNumber,
    context: `awai-vm/${input.jobId}`,
    state,
    executionPlane: GAD_HOST.executionPlane,
    hostId: GAD_HOST.hostId,
    planeDecision: plane.decision,
    admissionDigest: input.admissionDigest,
    steps: input.steps,
    stepsPassed: passed,
    stepsTotal: input.totalSteps,
    durationMs: input.durationMs,
    networkPolicy: "egress-off-steps+reviewed-egress-install",
    macosWorktreesCreated: 0,
    recordedAt: input.recordedAt,
    ...(input.artifacts?.length ? { artifacts: input.artifacts } : {}),
  };
  return { ...base, receiptDigest: sha256(stableStringify(base)) };
}

export type RepoCiReceipt = ReturnType<typeof buildRepoCiReceipt>;

export function repoCiStatusDescription(r: RepoCiReceipt): string {
  return `${r.state === "success" ? "PASS" : r.state.toUpperCase()} ${r.stepsPassed}/${r.stepsTotal} steps on ${r.hostId}; receipt ${r.receiptDigest.slice(0, 16)}${r.artifacts ? `; ${r.artifacts.map((a) => `${a.path.split("/").pop()} sha256 ${a.sha256.slice(0, 16)}`).join(", ")}` : ""}`.slice(0, 140);
}

/** The gad command that runs one phase. The container is gone afterwards even when the client was killed meanwhile. */
export function phaseCommand(argv: string[], name: string, log: string, timeoutSec: number): string {
  return `timeout -k 30 ${timeoutSec} docker ${argv.map(q).join(" ")} > ${q(log)} 2>&1; rc=$?; docker rm -f ${q(name)} >/dev/null 2>&1; ${logTailCommand(log)}; exit $rc`;
}

const HELPER_DIR = "/home/gad/.local/state/itonami-vm/awai-repo-ci-bin";

/**
 * Runs awai-repo-ci-gad.mts on gad. The file is kept there under its own hash, so clients of different versions do not
 * overwrite each other's, and it is sent only when gad does not have it yet.
 */
export function gadHelperCommand(source: string, args: string[]): string {
  const file = `${HELPER_DIR}/${sha256(source)}.mts`;
  const b64 = Buffer.from(source).toString("base64");
  return `f=${q(file)}; if ! test -s "$f"; then mkdir -p ${q(HELPER_DIR)} && echo ${b64} | base64 -d > "$f.$$" && mv "$f.$$" "$f"; fi; exec /home/gad/.local/bin/node --no-warnings "$f" ${args.map(q).join(" ")}`;
}

function gadHelper(args: string[], timeoutMs: number) {
  return gad(gadHelperCommand(readFileSync(new URL("./awai-repo-ci-gad.mts", import.meta.url), "utf8"), args), undefined, timeoutMs);
}

/** Removes what dead runs left on gad. A sweep that fails stops nothing: admission still checks the free memory. */
function sweepDeadRuns(): unknown {
  const r = gadHelper(["sweep"], 180_000);
  try {
    if (r.status === 0) return (JSON.parse(r.stdout.toString("utf8")) as { removed: unknown[] }).removed;
  } catch {
    // reported below
  }
  return { error: `sweep on gad failed (${r.status}): ${r.stderr.trim().slice(-200)}` };
}

interface Target {
  ref: PrRef;
  sha: string;
  prNumber: number | null;
}

function resolveTarget(args: string[]): Target {
  const pr = flag(args, "--pr");
  if (pr) {
    const ref = parsePrRef(pr);
    const view = getPr(ref);
    if (view.state !== "open") throw new Error(`PR ${pr} is ${view.state}`);
    if (view.head.repo?.full_name !== ref.slug) throw new Error("fork heads are rejected");
    return { ref, sha: view.head.sha, prNumber: ref.number };
  }
  const repo = flag(args, "--repo") ?? "";
  const sha = flag(args, "--sha") ?? "";
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("--sha must be a 40-char commit SHA");
  const [org, name] = repo.split("/");
  return { ref: { org: org ?? "", repo: name ?? "", slug: repo, number: 0 }, sha, prNumber: null };
}

export function runRepoCi(target: Target, opts: { execute: boolean; publish: boolean; onlyJob?: string }) {
  const scope = evaluateRepoScope(target.ref);
  if (!scope.ok) return { ok: false, phase: "VALIDATE_ONLY", code: "SCOPE_REJECTED", reason: scope.reason };
  const specRaw = sh("gh", ["api", `repos/${target.ref.slug}/contents/.awai/ci.json?ref=${target.sha}`, "-H", "Accept: application/vnd.github.raw"], { timeoutMs: 30_000 });
  if (specRaw.status !== 0) return { ok: false, phase: "VALIDATE_ONLY", code: "NO_AWAI_CI_SPEC" };
  const v = validateRepoCiSpec(JSON.parse(specRaw.stdout.toString("utf8")));
  if (!v.ok) return { ok: false, phase: "VALIDATE_ONLY", code: "INVALID_AWAI_CI_SPEC", errors: v.errors };
  const jobs = v.spec.jobs.filter((j) => !opts.onlyJob || j.id === opts.onlyJob);
  const swept = opts.execute ? sweepDeadRuns() : [];
  if (!Array.isArray(swept) || swept.length) console.error(JSON.stringify({ sweep: swept }));
  const probe = probeGad();
  const device = gadDeviceDecision(probe);
  const admission = evaluateAdmission(target.ref, probe, GAD_HOST.hostId, device);
  if (!opts.execute || !admission.admitted) {
    return { ok: admission.admitted, phase: "VALIDATE_ONLY", repo: target.ref.slug, sha: target.sha, jobs: jobs.map((j) => j.id), admission };
  }

  const imageOk = gad(`docker image inspect ${q(v.spec.image)} >/dev/null 2>&1`, undefined, 30_000).status === 0;
  if (!imageOk) return { ok: false, phase: "VALIDATE_AND_EXECUTE", code: "IMAGE_NOT_PROVISIONED", image: v.spec.image };

  const results: Array<Record<string, unknown>> = [];
  const isPublic = (sh("gh", ["api", `repos/${target.ref.slug}`, "-q", ".private"], { timeoutMs: 30_000 }).stdout.toString("utf8").trim()) === "false";
  for (const job of jobs) {
    const started = Date.now();
    const runId = `rci-${target.sha.slice(0, 12)}-${job.id}-${started.toString(36)}`.slice(0, 63);
    const workDir = `${GAD_HOST.ciRoot}/${runId}`;
    const steps: RepoCiStepResult[] = [];
    const totalSteps = (job.install?.length ?? 0) + job.steps.length;
    const artifacts: RepoCiArtifact[] = [];
    let error: string | undefined;
    let failedTail: string | null = null;
    let tmp: string | null = null;
    try {
      // Stage as a local git repository (single snapshot commit of the evaluated tree) so steps that
      // inspect git metadata work; runner scratch (.awai-ci/) is excluded from the work tree status.
      const snapshot = [
        `cd ${q(workDir)} && git init -q && mkdir -p .awai-ci && echo .awai-ci/ >> .git/info/exclude`,
        `git add -A && git -c user.name=awai-repo-ci -c user.email=awai-repo-ci@awai.invalid -c commit.gpgsign=false commit -q -m ${q(`awai-repo-ci snapshot ${target.sha}`)}`,
      ].join(" && ");
      if (isPublic) {
        // a public repository: gad fetches the tarball itself and checks its commit id
        const t = 900_000;
        const up = gad(`${publicStageFetch(target.ref.slug, target.sha, workDir, t / 1000)} && ${snapshot}`, undefined, t + 60_000);
        if (up.status !== 0) throw new Error(`stage on gad failed: ${up.stderr.trim().slice(-400)}`);
      } else {
        // a private one: streamed from 21mbp through a temporary file (no in-memory bound on its size)
        tmp = mkdtempSync(join(tmpdir(), "awai-repo-ci-"));
        const file = join(tmp, "src.tgz");
        const out = openSync(file, "w");
        let got: ReturnType<typeof spawnSync>;
        try {
          got = spawnSync("gh", ["api", `repos/${target.ref.slug}/tarball/${target.sha}`], { stdio: ["ignore", out, "pipe"], timeout: 1_800_000 });
        } finally {
          closeSync(out);
        }
        const bytes = statSync(file).size;
        if (got.status !== 0 || bytes < 100) throw new Error(`tarball fetch failed: ${String(got.stderr ?? "").trim()}`);
        const input = openSync(file, "r");
        let up: ReturnType<typeof spawnSync>;
        try {
          up = spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", GAD_HOST.ssh,
            `mkdir -p ${q(workDir)} ${q(repoCiStoreDir(workDir))} && tar -xz -C ${q(workDir)} --strip-components=1 && ${snapshot}`],
            { stdio: [input, "pipe", "pipe"], timeout: stageTimeoutMs(bytes), maxBuffer: 16 * 1024 * 1024 });
        } finally {
          closeSync(input);
        }
        if (up.status !== 0) throw new Error(`stage to gad failed: ${String(up.stderr ?? "").trim().slice(-400)}`);
      }
      const phases: Array<{ id: string; phase: "install" | "step"; run: string; workdir: string; network: "none" | "bridge"; env?: Record<string, string>; timeoutSec: number }> = [
        ...(job.install ?? []).map((run, i) => ({ id: `install-${i + 1}`, phase: "install" as const, run, workdir: joinWorkdir(job.workdir, undefined), network: "bridge" as const, timeoutSec: DEFAULT_STEP_TIMEOUT_SEC })),
        ...job.steps.map((st) => ({ id: st.id, phase: "step" as const, run: st.run, workdir: joinWorkdir(job.workdir, st.workdir), network: "none" as const, env: st.env, timeoutSec: st.timeoutSec ?? DEFAULT_STEP_TIMEOUT_SEC })),
      ];
      for (const p of phases) {
        const t0 = Date.now();
        const name = `${runId}-${p.id}`.slice(0, 63);
        const argv = buildRepoCiDockerArgs({ name, workDir, image: v.spec.image, workdir: p.workdir, network: p.network, env: p.env, command: p.run });
        const r = gad(phaseCommand(argv, name, `${workDir}/.awai-ci/${p.id}.log`, p.timeoutSec), undefined, (p.timeoutSec + 60) * 1000);
        const passed = r.status === 0;
        steps.push({ id: p.id, phase: p.phase, passed, exitCode: r.status, durationMs: Date.now() - t0 });
        if (!passed) {
          failedTail = redact(r.stdout.toString("utf8"));
          break;
        }
      }
      if (steps.length === totalSteps && steps.every((s) => s.passed)) {
        for (const file of job.artifacts ?? []) {
          const kept = gad(keepArtifactCommand(workDir, file), undefined, 120_000);
          if (kept.status !== 0) throw new Error(`artifact ${file} was not kept: ${kept.stderr.toString("utf8").trim().slice(-200) || "missing, linked or too large"}`);
          artifacts.push(parseKeptArtifact(file, kept.stdout.toString("utf8")));
        }
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      if (tmp) rmSync(tmp, { recursive: true, force: true });
      gad(`docker ps -aq --filter name=${q(runId)} | xargs -r docker rm -f >/dev/null 2>&1; rm -rf ${q(workDir)} ${q(repoCiStoreDir(workDir))} 2>/dev/null; true`, undefined, 120_000);
    }
    const receipt = buildRepoCiReceipt({
      repo: target.ref.slug, sha: target.sha, jobId: job.id, prNumber: target.prNumber, admissionDigest: admission.digest,
      steps, totalSteps, durationMs: Date.now() - started, recordedAt: new Date().toISOString(), error, artifacts,
    });
    const append = gad(`mkdir -p "$(dirname ${q(REPO_CI_LEDGER)})" && cat >> ${q(REPO_CI_LEDGER)} && grep -c ${q(receipt.receiptDigest)} ${q(REPO_CI_LEDGER)}`, Buffer.from(`${JSON.stringify(receipt)}\n`), 30_000);
    const readbackVerified = append.status === 0 && Number(append.stdout.toString("utf8").trim()) >= 1;
    let published = false;
    if (opts.publish && readbackVerified) {
      const pub = sh("gh", ["api", "-X", "POST", `repos/${target.ref.slug}/statuses/${target.sha}`, "-f", `state=${receipt.state}`, "-f", `context=${receipt.context}`, "-f", `description=${repoCiStatusDescription(receipt)}`], { timeoutMs: 30_000 });
      published = pub.status === 0;
    }
    results.push({ job: job.id, state: receipt.state, steps: `${receipt.stepsPassed}/${receipt.stepsTotal}`, failedStep: steps.find((s) => !s.passed)?.id ?? null, failedTail, error: error ?? null, receiptDigest: receipt.receiptDigest, ...(artifacts.length ? { artifacts } : {}), readbackVerified, published });
  }
  return {
    ok: results.every((r) => r.state === "success" && r.readbackVerified && (!opts.publish || r.published)),
    phase: "VALIDATE_AND_EXECUTE",
    repo: target.ref.slug,
    sha: target.sha,
    results,
  };
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

export const STALE_PENDING_MS = 2 * 60 * 60 * 1000;

/**
 * Bounded retry of non-success results on the same commit. `error` is the runner's own trouble
 * (stage, gad, ledger), so it is retried more; `failure` is a job's verdict and gets one retry for
 * flakiness. Retry n (1-based) waits baseMs * 2^(n-1), capped at maxBackoffMs, after the last result.
 * Once a context has `maxRetries + 1` results of that state the last one stands.
 */
export interface RepoCiRetryRule {
  maxRetries: number;
  baseBackoffMs: number;
  maxBackoffMs: number;
}
export type RepoCiRetryPolicy = Readonly<Record<"error" | "failure", RepoCiRetryRule>>;
export const REPO_CI_RETRY_POLICY: RepoCiRetryPolicy = {
  error: { maxRetries: 3, baseBackoffMs: 10 * 60 * 1000, maxBackoffMs: 2 * 60 * 60 * 1000 },
  failure: { maxRetries: 1, baseBackoffMs: 30 * 60 * 1000, maxBackoffMs: 2 * 60 * 60 * 1000 },
};

/** Wait before retry number `retry` (1-based) under `rule`. */
export function repoCiRetryBackoffMs(rule: RepoCiRetryRule, retry: number): number {
  return Math.min(rule.maxBackoffMs, rule.baseBackoffMs * 2 ** Math.max(0, retry - 1));
}

type CommitStatus = { context: string; state: string; updated_at?: string; created_at?: string };

/**
 * Whether one `awai-vm/<job>` context is owed a run. `history` is that context's statuses, newest
 * first (GitHub's order). No status: owed. `success`: settled, never rerun. `pending`: owed only when
 * older than STALE_PENDING_MS (crashed watcher). `error`/`failure`: owed while the count of results
 * in that state is within the policy's retries and the backoff since the newest has elapsed. Any
 * other state is treated as settled (fail-closed: no unbounded reruns).
 */
export function repoCiRetryDecision(
  history: CommitStatus[],
  nowMs: number,
  policy: RepoCiRetryPolicy = REPO_CI_RETRY_POLICY,
): { owed: boolean; reason: string; retry?: number; notBeforeMs?: number } {
  const newest = history[0];
  if (!newest) return { owed: true, reason: "no-status" };
  const at = Date.parse(newest.updated_at ?? newest.created_at ?? "") || 0;
  if (newest.state === "success") return { owed: false, reason: "settled-success" };
  if (newest.state === "pending") {
    return nowMs - at > STALE_PENDING_MS ? { owed: true, reason: "stale-pending" } : { owed: false, reason: "in-progress" };
  }
  if (newest.state !== "error" && newest.state !== "failure") return { owed: false, reason: `settled-${newest.state}` };
  const rule = policy[newest.state];
  const results = history.filter((s) => s.state === newest.state).length;
  if (results > rule.maxRetries) return { owed: false, reason: `retries-exhausted-${newest.state}` };
  const notBeforeMs = at + repoCiRetryBackoffMs(rule, results);
  if (nowMs < notBeforeMs) return { owed: false, reason: `backoff-${newest.state}`, retry: results, notBeforeMs };
  return { owed: true, reason: `retry-${newest.state}`, retry: results };
}

/**
 * Jobs still owed a result on a commit. GitHub returns statuses newest first; each `awai-vm/<job>`
 * context's history is decided by repoCiRetryDecision.
 */
export function pendingRepoCiJobs(
  jobIds: string[],
  statuses: CommitStatus[],
  nowMs: number,
  policy: RepoCiRetryPolicy = REPO_CI_RETRY_POLICY,
): string[] {
  const byContext = new Map<string, CommitStatus[]>();
  for (const st of statuses) {
    const h = byContext.get(st.context);
    if (h) h.push(st);
    else byContext.set(st.context, [st]);
  }
  return jobIds.filter((id) => repoCiRetryDecision(byContext.get(`awai-vm/${id}`) ?? [], nowMs, policy).owed);
}

/** Job ids owed on a target by tier: a PR head owes only `pr` jobs, the default-branch head owes every tier. */
export function tierJobIds(jobs: RepoCiJob[], target: "pr" | "default-branch"): string[] {
  return jobs.filter((j) => target === "default-branch" || (j.tier ?? "pr") === "pr").map((j) => j.id);
}

function ghJson(path: string): any {
  const r = sh("gh", ["api", path], { timeoutMs: 60_000 });
  if (r.status !== 0) return null;
  return JSON.parse(r.stdout.toString("utf8"));
}

/**
 * Every status of a commit, newest first, paged (retry counts need the whole history). Null when a
 * page cannot be read, so the target is skipped this pass rather than misjudged.
 */
function commitStatuses(repo: string, sha: string, maxPages = 10): CommitStatus[] | null {
  const all: CommitStatus[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const rows = ghJson(`repos/${repo}/commits/${sha}/statuses?per_page=100&page=${page}`);
    if (!Array.isArray(rows)) return null;
    all.push(...(rows as CommitStatus[]));
    if (rows.length < 100) return all;
  }
  return null;
}

/** One watch pass over repos; returns per-target outcomes. */
export function watchOnce(repos: string[], opts: { execute: boolean; admissionRetries?: number }) {
  const out: Array<Record<string, unknown>> = [];
  for (const repo of repos) {
    const meta = ghJson(`repos/${repo}`);
    if (!meta || meta.archived) continue;
    const base: string = meta.default_branch;
    const targets: Array<{ sha: string; prNumber: number | null }> = [];
    for (const pr of (ghJson(`repos/${repo}/pulls?state=open&per_page=50`) ?? []) as any[]) {
      if (pr.head?.repo?.full_name === repo) targets.push({ sha: pr.head.sha, prNumber: pr.number });
    }
    const head = ghJson(`repos/${repo}/commits/${encodeURIComponent(base)}`);
    if (head?.sha) targets.push({ sha: head.sha, prNumber: null });
    for (const t of targets) {
      const specR = sh("gh", ["api", `repos/${repo}/contents/.awai/ci.json?ref=${t.sha}`, "-H", "Accept: application/vnd.github.raw"], { timeoutMs: 30_000 });
      if (specR.status !== 0) continue;
      let spec: ReturnType<typeof validateRepoCiSpec>;
      try {
        spec = validateRepoCiSpec(JSON.parse(specR.stdout.toString("utf8")));
      } catch {
        continue;
      }
      if (!spec.ok) continue;
      const statuses = commitStatuses(repo, t.sha);
      if (statuses === null) continue;
      const owed = pendingRepoCiJobs(tierJobIds(spec.spec.jobs, t.prNumber === null ? "default-branch" : "pr"), statuses, Date.now());
      if (owed.length === 0) continue;
      if (!opts.execute) {
        out.push({ repo, sha: t.sha, prNumber: t.prNumber, owed, phase: "VALIDATE_ONLY" });
        continue;
      }
      const [org, name] = repo.split("/");
      const target: Target = { ref: { org: org ?? "", repo: name ?? "", slug: repo, number: t.prNumber ?? 0 }, sha: t.sha, prNumber: t.prNumber };
      for (const job of owed) {
        sh("gh", ["api", "-X", "POST", `repos/${repo}/statuses/${t.sha}`, "-f", "state=pending", "-f", `context=awai-vm/${job}`, "-f", "description=queued on host:gad (awai-repo-ci watch)"], { timeoutMs: 30_000 });
        let r: Record<string, unknown> = {};
        for (let attempt = 0; attempt <= (opts.admissionRetries ?? 20); attempt++) {
          r = runRepoCi(target, { execute: true, publish: true, onlyJob: job }) as Record<string, unknown>;
          const adm = r.admission as { admitted?: boolean } | undefined;
          if (r.phase !== "VALIDATE_ONLY" || adm?.admitted !== false) break;
          spawnSync("sleep", ["60"]);
        }
        const res = (r.results as Array<Record<string, unknown>> | undefined)?.[0];
        out.push({ repo, sha: t.sha, prNumber: t.prNumber, job, state: res?.state ?? r.code ?? "admission-refused", steps: res?.steps ?? null, receiptDigest: res?.receiptDigest ?? null, error: res?.error ?? null, at: new Date().toISOString() });
        console.log(JSON.stringify(out[out.length - 1]));
      }
    }
  }
  return out;
}

function main(): void {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? "plan";
  if (cmd === "image-build") {
    const image = flag(args, "--image") ?? "";
    if (!ALLOWED_IMAGE_RE.test(image)) {
      console.error(`--image must match ${ALLOWED_IMAGE_RE}`);
      process.exit(2);
    }
    const dir = fileURLToPath(new URL("./ci-images/", import.meta.url));
    const tar = sh("tar", ["-cz", "-C", dir, "."], { timeoutMs: 60_000 });
    if (tar.status !== 0) throw new Error(`tar ci-images failed: ${tar.stderr.toString("utf8")}`);
    const name = image.split(":")[0];
    const r = gad(
      `set -e; d=$(mktemp -d /dev/shm/awai-ci-img.XXXX); tar -xz -C "$d"; cd "$d"; docker build -q ${IMAGE_BUILD_CONTEXTS[name!] ?? ""} -t ${q(image)} -f ${q(`${name}.Containerfile`)} .; cd /; rm -rf "$d"`,
      tar.stdout,
      1_800_000,
    );
    console.log(JSON.stringify({ ok: r.status === 0, image, imageId: r.stdout.toString("utf8").trim(), err: r.status === 0 ? null : r.stderr.toString("utf8").slice(-800) }));
    process.exit(r.status === 0 ? 0 : 1);
  }
  if (cmd === "sweep") {
    const removed = sweepDeadRuns();
    console.log(JSON.stringify({ removed }));
    process.exit(Array.isArray(removed) ? 0 : 1);
  }
  if (cmd === "watch") {
    const interval = Number(flag(args, "--interval") ?? 300);
    for (;;) {
      // Re-read each pass so repos ported later join the watch without a restart.
      const repos = (JSON.parse(readFileSync(flag(args, "--repos-file") ?? "", "utf8")) as { repos: string[] }).repos;
      const r = watchOnce(repos, { execute: args.includes("--execute") });
      console.log(JSON.stringify({ watchPass: true, targets: r.length, at: new Date().toISOString() }));
      if (args.includes("--once")) return;
      spawnSync("sleep", [String(interval)]);
    }
  }
  if (cmd !== "plan" && cmd !== "run") {
    console.error("usage: awai-repo-ci.mts plan|run (--pr org/repo#N | --repo org/repo --sha SHA) [--execute] [--publish] [--job id] | watch --repos-file F [--execute] [--once]");
    process.exit(2);
  }
  const target = resolveTarget(args);
  const result = runRepoCi(target, {
    execute: cmd === "run" && args.includes("--execute"),
    publish: args.includes("--publish"),
    onlyJob: flag(args, "--job"),
  });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

function isDirect(): boolean {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]!) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirect()) {
  await initOwnerGates();
  main();
}
