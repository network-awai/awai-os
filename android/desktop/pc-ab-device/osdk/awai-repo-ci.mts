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
//     The run then waits for its turn (--wait-min 0..600, default 120): the shortest job goes first, and whoever waited 25 minutes before that. While it waits it
//     says on stderr which gate it waits for. The jobs of a repository run side by side, each with a ticket of its own.
//   node awai-repo-ci.mts queue       (who runs, who waits, and the gates a new job would meet)
//   node awai-repo-ci.mts sweep       (the same sweep alone)
//   node awai-repo-ci.mts image-build --image awai-ci-clj24:YYYYMMDD   (builds ./ci-images/<name>.Containerfile on gad)
//   node awai-repo-ci.mts watch --repos-file <{repos:[]}> [--execute] [--once] [--interval 300]
//     Event source for repos without hosted CI: every open same-repo PR head and the default-branch
//     head that has no settled `awai-vm/<job>` status yet is run and published (pending first).
//     `success` settles; `error`/`failure` are retried under REPO_CI_RETRY_POLICY (bounded, backoff).

import { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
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
  type AdmissionResult,
  type PrRef,
} from "./awai-pr-ci.mts";
import { JOB_MEMORY_MIB, MIN_JOB_MEMORY_MIB, QUEUE_DIR, type CiRequest, type QueueGate, type Reserve } from "./awai-repo-ci-gad.mts";
import { compareArgs, notNeededText, parseChanged, pathsErrors, splitByPaths } from "./awai-repo-ci-paths.mts";
import { newerHead, parseUse, settledReceipt, useCommand, useTrap, type StepUse } from "./awai-repo-ci-settled.mts";
import { fetchOnGad, gadSource, placesOf, sendCommit, unpackCommand } from "./awai-repo-ci-source.mts";
import { evaluateCiExecutionPlane } from "./pipeline-functions.mts";

export const AWAI_REPO_CI_SCHEMA = "awai-repo-ci.v1" as const;
export const AWAI_REPO_CI_RECEIPT_SCHEMA = "awai-repo-ci-receipt.v1" as const;
/** Reviewed CI images; definitions live in ./ci-images/<name>.Containerfile and are built on gad by `image-build`. */
export const ALLOWED_IMAGE_RE = /^awai-ci-(?:node24|clj24|native|android|rust):\d{8}$/;
/** Extra build contexts on gad, by image: read-only host directories an image copies from. */
const IMAGE_BUILD_CONTEXTS: Readonly<Record<string, string>> = { "awai-ci-android": "--build-context android-sdk=/home/gad/android-sdk" };
/** Kept job artifacts on gad, one directory per SHA-256. */
export const REPO_CI_ARTIFACT_ROOT = "/home/gad/awai-ci-artifacts" as const;
/**
 * One debug key for all Android jobs. Gradle makes a new one in every fresh home, and then two builds of one commit differ in
 * their signature only. It is Android's public debug key by name and password, made on gad once; it signs no release.
 */
export const DEBUG_KEYSTORE = "/home/gad/awai-ci-debug-key/debug.keystore";
const isAndroidImage = (image: string) => image.startsWith("awai-ci-android:");

/** The gad command that makes DEBUG_KEYSTORE when it is missing; of two at once, the first file stays. */
export function debugKeyCommand(image: string): string {
  const dir = DEBUG_KEYSTORE.slice(0, DEBUG_KEYSTORE.lastIndexOf("/"));
  const make = "keytool -genkeypair -keystore /k/$0 -storetype PKCS12 -alias androiddebugkey -storepass android -keypass android -keyalg RSA -keysize 2048 -validity 10950 -dname 'CN=Android Debug,O=Android,C=US'";
  return `test -s ${q(DEBUG_KEYSTORE)} || { mkdir -p ${q(dir)} && docker run --rm --network none --user ${GAD_HOST.user} --cap-drop ALL --volume ${q(`${dir}:/k:rw`)} ${q(image)} bash -c ${q(make)} new.$$ && mv -n ${q(dir)}/new.$$ ${q(DEBUG_KEYSTORE)}; }`;
}

const MAX_ARTIFACTS = 5, MAX_ARTIFACT_BYTES = 200 * 1024 * 1024;
export const REPO_CI_LEDGER = "/home/gad/.local/state/itonami-vm/awai-repo-ci-ledger.jsonl" as const;
/** One line per job that a pull request did not need. Not in REPO_CI_LEDGER: that one holds runs. */
export const REPO_CI_NOT_NEEDED = "/home/gad/.local/state/itonami-vm/awai-repo-ci-not-needed.jsonl" as const;
export const MAX_STEPS = 40;
export const DEFAULT_STEP_TIMEOUT_SEC = 900;

export interface RepoCiStep {
  id: string;
  run: string;
  workdir?: string;
  env?: Record<string, string>;
  timeoutSec?: number;
  /**
   * This step needs nothing from the steps next to it that carry the same mark, and changes no file they read. Such steps run
   * PARALLEL_STEPS at a time, each in a container of its own with an equal part of the job's memory.
   */
  parallel?: boolean;
}

/** How many marked steps of one job run at once. */
export const PARALLEL_STEPS = 3;

/**
 * CI tier (AWAI-117): `pr` jobs are owed on every open same-repo PR head and on the default-branch
 * head; `main` jobs (slow suites) only on the default-branch head, or when run explicitly with --job.
 */
export type RepoCiTier = "pr" | "main";
export const REPO_CI_TIERS: readonly RepoCiTier[] = ["pr", "main"];

export interface RepoCiJob {
  id: string;
  tier?: RepoCiTier;
  /** Image for this job (AWAI-4839: a spec mixes node and Rust jobs). Missing: the spec image. */
  image?: string;
  workdir?: string;
  install?: string[];
  steps: RepoCiStep[];
  /** Files to keep when every step passed, relative to the repository root. */
  artifacts?: string[];
  /** What it depends on (awai-repo-ci-paths.mts). A pull request that changes none of it does not run the job. Missing: it always runs. */
  paths?: string[];
  /** The memory limit of its containers, 1024..6144 (the default). A job that needs less gets its turn when memory is short. */
  memoryMiB?: number;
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
  if (typeof s.image !== "string" || !ALLOWED_IMAGE_RE.test(s.image)) errors.push("image must be an allowlisted awai-ci-{node24,clj24,native,android,rust}:YYYYMMDD image");
  if (!Array.isArray(s.jobs) || s.jobs.length === 0) errors.push("jobs must be a non-empty array");
  let total = 0;
  const jobIds = new Set<string>();
  for (const j of s.jobs ?? []) {
    if (!j || !SAFE_ID.test(j.id ?? "") || jobIds.has(j.id)) errors.push(`invalid or duplicate job id '${j?.id}'`);
    jobIds.add(j?.id);
    if (!safePath(j?.workdir)) errors.push(`job ${j?.id}: unsafe workdir`);
    if (j?.tier !== undefined && !REPO_CI_TIERS.includes(j.tier)) errors.push(`job ${j?.id}: tier must be one of ${REPO_CI_TIERS.join(", ")}`);
    if (j?.image !== undefined && !ALLOWED_IMAGE_RE.test(j.image)) errors.push(`job ${j?.id}: image must be an allowlisted awai-ci-{node24,clj24,native,android,rust}:YYYYMMDD image`);
    if (j?.install !== undefined && (!Array.isArray(j.install) || j.install.some((c) => typeof c !== "string" || !c.trim()))) {
      errors.push(`job ${j?.id}: install must be non-empty strings`);
    }
    if (j?.artifacts !== undefined && (!Array.isArray(j.artifacts) || j.artifacts.length === 0 || j.artifacts.length > MAX_ARTIFACTS
      || j.artifacts.some((f) => typeof f !== "string" || !safePath(f) || !SAFE_ARTIFACT_NAME.test(f.split("/").pop() ?? "")))) {
      errors.push(`job ${j?.id}: artifacts must be 1..${MAX_ARTIFACTS} safe repository paths`);
    }
    if (j?.memoryMiB !== undefined && (!Number.isInteger(j.memoryMiB) || j.memoryMiB < MIN_JOB_MEMORY_MIB || j.memoryMiB > JOB_MEMORY_MIB)) {
      errors.push(`job ${j?.id}: memoryMiB must be ${MIN_JOB_MEMORY_MIB}..${JOB_MEMORY_MIB}`);
    }
    errors.push(...pathsErrors(j?.paths).map((e) => `job ${j?.id}: ${e}`));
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
      if (st?.parallel !== undefined && typeof st.parallel !== "boolean") errors.push(`step ${st?.id}: parallel must be true or false`);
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

/** Image one job runs: its own when it names a reviewed one (AWAI-4839), else the spec image. */
export function jobImage(spec: Pick<RepoCiSpec, "image">, job: Pick<RepoCiJob, "image">): string {
  return job.image ?? spec.image;
}

/** Every image the jobs will run, each once, in job order: checked before the first job starts. */
export function runImages(spec: Pick<RepoCiSpec, "image">, jobs: Array<Pick<RepoCiJob, "image">>): string[] {
  return [...new Set(jobs.map((job) => jobImage(spec, job)))];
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
  /** Slot of the run, and whether old clients must count it (awai-repo-ci-gad.mts, queueGates). */
  slot?: number;
  oldLabel?: boolean;
  memoryMiB?: number;
}): string[] {
  const args = [
    "run", "--rm", "--init",
    "--name", input.name,
    ...(input.oldLabel === false ? [] : ["--label", "awai.pr-ci=1"]),
    "--label", `awai.repo-ci-slot=${input.slot ?? 0}`,
    "--label", `awai.network_policy=${input.network === "none" ? "egress-off" : "reviewed-egress"}`,
    "--user", GAD_HOST.user,
    "--network", input.network,
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    "--memory", `${input.memoryMiB ?? JOB_MEMORY_MIB}m`,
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
  let command = input.command;
  if (isAndroidImage(input.image)) {
    args.push("--volume", `${DEBUG_KEYSTORE}:/awai-debug.keystore:ro`);
    command = `mkdir -p "$ANDROID_USER_HOME" && cp /awai-debug.keystore "$ANDROID_USER_HOME/debug.keystore"\n${command}`;
  }
  args.push(input.image, "bash", "-e", "-c", command);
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
  /** Measured by the step's own container; missing when it was killed or set its own EXIT trap. */
  use?: StepUse;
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
  /** When the job was asked for and when it got its slot, on gad's clock. */
  queue?: { requestedAt: string; startedAt: string; waitMs: number; slot: number };
  /** The most the run took: what the queue keeps for the next runs of this job comes from it (reserveOf). */
  peak?: Reserve;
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
    ...(input.queue ? { queue: input.queue } : {}),
    ...(input.peak ? { peak: input.peak } : {}),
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

/** Neighbouring marked phases together, every other phase alone; the order stays. */
export function phaseGroups<T extends { parallel?: boolean }>(phases: T[]): T[][] {
  const groups: T[][] = [];
  for (const p of phases) {
    const last = groups.at(-1);
    if (p.parallel && last?.[0]!.parallel) last.push(p);
    else groups.push([p]);
  }
  return groups;
}

/**
 * The most memory a run took at once: its largest step, or of a group the PARALLEL_STEPS largest together. Null when a step
 * was not measured, because a killed one may have taken the most.
 */
export function memoryPeakOf(steps: RepoCiStepResult[], parallel: ReadonlySet<string>): number | null {
  if (!steps.length || steps.some((s) => !s.use)) return null;
  return Math.max(...phaseGroups(steps.map((s) => ({ mib: s.use!.memoryPeakMiB, parallel: parallel.has(s.id) })))
    .map((g) => g.map((x) => x.mib).sort((a, b) => b - a).slice(0, PARALLEL_STEPS).reduce((n, x) => n + x, 0)));
}

/** Prints the size of a run's folders now and the largest that its ticket noted, `awai-folder <MiB>` each. */
export function folderPeakCommand(workDir: string, ticket: string): string {
  return `du -scm ${q(workDir)} ${q(repoCiStoreDir(workDir))} 2>/dev/null | sed -n 's/^\\([0-9]*\\)[[:space:]]*total$/awai-folder \\1/p'; sed -n 's/.*"folderPeakMiB":\\([0-9]*\\).*/awai-folder \\1/p' ${q(ticket)} 2>/dev/null; true`;
}

export const parseFolderPeak = (text: string): number => Math.max(0, ...[...text.matchAll(/^awai-folder (\d+)$/gm)].map((m) => Number(m[1])));

/**
 * The gad command that runs a group of phases, at most `width` at a time. All of them run to their end, so a failure does not
 * hide another one. Prints one line per phase, `awai-phase <id> <exit code> <milliseconds>`, then the log of the first that
 * failed, in the order of the group.
 */
export function groupCommand(phases: Array<{ id: string; command: string }>, awaiCiDir: string, width = PARALLEL_STEPS): string {
  const of = (id: string, what: string) => q(`${awaiCiDir}/${id}.${what}`);
  const one = (p: { id: string; command: string }) =>
    `( s=$(date +%s%3N); ( ${p.command} ) > ${of(p.id, "tail")} 2>&1; echo "awai-phase ${p.id} $? $(( $(date +%s%3N) - s ))" > ${of(p.id, "rc")} ) &`;
  const lines = phases.map((p) => `while [ "$(jobs -rp | wc -l)" -ge ${width} ]; do wait -n; done\n${one(p)}`);
  return `bash -c ${q([...lines, "wait", ...phases.map((p) => `cat ${of(p.id, "rc")}`), ...phases.map((p) => `grep -q "^awai-phase [^ ]* 0 " ${of(p.id, "rc")} || { cat ${of(p.id, "tail")}; exit 1; }`)].join("\n"))}`;
}

/** Reads what groupCommand printed. A phase without its line did not run to its end. */
export function parseGroup(ids: string[], text: string): { results: Array<{ id: string; exitCode: number; durationMs: number }>; tail: string } {
  const seen = new Map<string, { exitCode: number; durationMs: number }>();
  const lines = text.split("\n");
  // only the first lines are the group's own; a step's log may hold anything
  for (const l of lines.slice(0, ids.length)) {
    const m = /^awai-phase (\S+) (\d+) (\d+)$/.exec(l);
    if (m && ids.includes(m[1]!)) seen.set(m[1]!, { exitCode: Number(m[2]), durationMs: Number(m[3]) });
  }
  return { results: ids.map((id) => ({ id, ...(seen.get(id) ?? { exitCode: -1, durationMs: 0 }) })), tail: lines.slice(ids.length).join("\n") };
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

function readQueue(): { gates: QueueGate[]; tickets: unknown[]; withoutTicket: string[] } | null {
  const r = gadHelper(["queue"], 60_000);
  try {
    return r.status === 0 ? JSON.parse(r.stdout.toString("utf8")) : null;
  } catch {
    return null;
  }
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

/** The checks that need no turn (scope, host, egress, owned device) with the gates that gad measured under its lock. */
export function repoCiAdmission(ref: PrRef, base: AdmissionResult, queue: QueueGate[]): AdmissionResult {
  const measured = new Set(["g3-memory-murakumo-headroom", "g4-storage", "g5-concurrency"]);
  const gates = [...base.gates.filter((g) => !measured.has(g.id)), ...queue];
  return { admitted: gates.every((g) => g.passed) && [...measured].every((id) => queue.some((g) => g.id === id)), gates, digest: sha256(stableStringify({ ref: ref.slug, n: ref.number, gates })) };
}

const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

interface Lease {
  slot: number;
  oldLabel: boolean;
  gates: QueueGate[];
  requestedAtMs: number;
  startedAtMs: number;
  /** Null while gad still holds the slot for this run. */
  lost: () => Promise<string | null>;
  release: () => void;
}

/** The last complete JSON line of a holder's output that has `key`. */
export function lastLine(text: string, key: string): Record<string, any> | null {
  for (const l of text.split("\n").slice(0, -1).reverse()) {
    try {
      const v = JSON.parse(l) as Record<string, any>;
      if (v[key]) return v;
    } catch {
      // not a line of the holder
    }
  }
  return null;
}

/**
 * Takes a ticket on gad and waits for the slot. The holder on gad lives as long as this process keeps the ssh session, so
 * when this client is killed, gad ends its containers and frees the slot. A lost connection asks again and keeps its place.
 */
async function takeLease(request: CiRequest, waitMs: number, outdatedBy: () => string | null): Promise<{ lease: Lease } | { outdated: string } | { refused: QueueGate[]; error?: string }> {
  const dir = mkdtempSync(join(tmpdir(), "awai-repo-ci-lease-"));
  const end = Date.now() + waitMs;
  const source = readFileSync(new URL("./awai-repo-ci-gad.mts", import.meta.url), "utf8");
  let refused: QueueGate[] = [], said = "", saidAt = 0, error = "", asked = "";
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt) await sleep(10_000);
      const out = join(dir, `out-${attempt}`), err = join(dir, `err-${attempt}`);
      const fds = [openSync(out, "w"), openSync(err, "w")];
      const child: ChildProcess = spawn("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=8", GAD_HOST.ssh, gadHelperCommand(source, ["hold", JSON.stringify(request)])], { stdio: ["pipe", fds[0]!, fds[1]!] });
      fds.forEach(closeSync);
      let ended: string | null = null;
      child.once("error", (e) => (ended = e.message));
      child.once("exit", (code, signal) => (ended = `the session with gad ended (${signal ?? code})`));
      child.stdin!.on("error", () => {});
      while (!ended) {
        await sleep(1000);
        const text = readFileSync(out, "utf8");
        const go = lastLine(text, "go");
        if (go) {
          return { lease: {
            slot: go.slot, oldLabel: go.oldLabel, gates: go.gates, requestedAtMs: go.requestedAtMs, startedAtMs: go.startedAtMs,
            // the phases block this process, so let it take note of an exit first
            lost: async () => (await sleep(50), ended),
            release: () => void child.kill(),
          } };
        }
        // a request for another commit of this pull request came: GitHub says which one is its head, asked once per commit
        const newer = lastLine(text, "newer")?.newer as string | undefined;
        if (newer && newer !== asked) {
          asked = newer;
          const outdated = outdatedBy();
          if (outdated) {
            child.kill();
            return { outdated };
          }
        }
        const wait = lastLine(text, "wait");
        if (wait) {
          refused = wait.gates;
          const text = `${request.repo} ${request.job}: waits ${Math.round(wait.sinceMs / 60_000)} min, position ${wait.position}, for ${refused.filter((g) => !g.passed).map((g) => `${g.id} (${g.detail})`).join("; ")}`;
          const key = `${wait.position} ${refused.filter((g) => !g.passed).map((g) => g.id)}`;
          if (key !== said || Date.now() - saidAt > 120_000) {
            said = key;
            saidAt = Date.now();
            console.error(text);
          }
        }
        if (Date.now() > end && (wait || Date.now() > end + 60_000)) {
          child.kill();
          return { refused };
        }
      }
      error = `${ended}: ${readFileSync(err, "utf8").trim().slice(-300)}`;
      console.error(`${request.repo} ${request.job}: ${error}; asks again`);
    }
    return { refused, error };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function postStatus(target: Target, state: string, context: string, description: string): boolean {
  return sh("gh", ["api", "-X", "POST", `repos/${target.ref.slug}/statuses/${target.sha}`, "-f", `state=${state}`, "-f", `context=${context}`, "-f", `description=${description}`], { timeoutMs: 30_000 }).status === 0;
}

const publishStatus = (target: Target, receipt: RepoCiReceipt): boolean => postStatus(target, receipt.state, receipt.context, repoCiStatusDescription(receipt));

/** The head of the pull request on GitHub when it is another commit than this run's; null also when GitHub gives no clear answer. */
function newerHeadOf(target: Target): string | null {
  if (target.prNumber === null) return null;
  const head = sh("gh", ["api", `repos/${target.ref.slug}/pulls/${target.prNumber}`, "-q", '.state+" "+.head.sha'], { timeoutMs: 30_000 });
  return newerHead(target.sha, head.status === 0 ? head.stdout.toString("utf8") : null);
}

const outdatedResult = (newer: string) => ({ state: "outdated", readbackVerified: false, error: `the pull request has a newer commit, ${newer}; run that one` });

/** Asked when the turn comes: a newer head of the pull request, or a success of the same job of the same commit while this run waited. */
function whyNeedless(target: Target, job: RepoCiJob, requestedAtMs: number): { result: Record<string, unknown>; receipt?: RepoCiReceipt } | null {
  const newer = newerHeadOf(target);
  if (newer) return { result: outdatedResult(newer) };
  const stepsTotal = (job.install?.length ?? 0) + job.steps.length;
  const lines = gad(`grep -F ${q(target.sha)} ${q(REPO_CI_LEDGER)} || true`, undefined, 30_000);
  const receipt = lines.status === 0 ? settledReceipt(lines.stdout.toString("utf8"), { repo: target.ref.slug, sha: target.sha, context: `awai-vm/${job.id}`, stepsTotal, requestedAtMs }) : null;
  if (!receipt) return null;
  return { receipt, result: { state: "success", steps: `${receipt.stepsPassed}/${receipt.stepsTotal}`, failedStep: null, failedTail: null, error: null, receiptDigest: receipt.receiptDigest, reused: `another run finished this job of this commit at ${receipt.recordedAt}`, ...(receipt.artifacts?.length ? { artifacts: receipt.artifacts } : {}), readbackVerified: true } };
}

/** Every job of a run in a process of its own, side by side; each waits for its own slot. */
async function runJobsSideBySide(target: Target, spec: RepoCiSpec, jobs: RepoCiJob[], opts: RunOptions) {
  const missing = runImages(spec, jobs).filter((image) => gad(`docker image inspect ${q(image)} >/dev/null 2>&1`, undefined, 30_000).status !== 0);
  if (missing.length > 0) return { ok: false, phase: "VALIDATE_AND_EXECUTE", code: "IMAGE_NOT_PROVISIONED", images: missing };
  const outcomes = await Promise.all(jobs.map((job) => new Promise<Record<string, any>>((ok) => {
    const args = ["--no-warnings", fileURLToPath(import.meta.url), "run", "--repo", target.ref.slug, "--sha", target.sha, "--job", job.id, "--execute", "--wait-min", String((opts.waitMs ?? DEFAULT_WAIT_MS) / 60_000)];
    if (opts.publish) args.push("--publish");
    if (target.prNumber !== null) args.push("--for-pr", String(target.prNumber));
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] });
    let text = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => (text += d));
    child.once("error", (e) => ok({ error: e.message }));
    child.once("close", () => {
      try {
        ok(JSON.parse(text));
      } catch {
        ok({ error: "the run of this job gave no result" });
      }
    });
  })));
  return mergeJobOutcomes(target.ref.slug, target.sha, jobs.map((j) => j.id), outcomes);
}

/** One result for all jobs. A job that was not admitted, or gave no result, is never a success. */
export function mergeJobOutcomes(repo: string, sha: string, jobs: string[], outcomes: Array<Record<string, any>>): Record<string, unknown> {
  if (outcomes.every((o) => o.phase === "VALIDATE_ONLY")) return { ...outcomes[0], jobs };
  const results = outcomes.flatMap((o, i) => (Array.isArray(o.results) && o.results.length ? o.results : [{ job: jobs[i], state: "not-run", code: o.code ?? null, error: o.error ?? null, admission: o.admission ?? null }]));
  return { ok: outcomes.length === jobs.length && outcomes.every((o) => o.ok === true), phase: "VALIDATE_AND_EXECUTE", repo, sha, results };
}

export const DEFAULT_WAIT_MS = 120 * 60_000;

/** `--wait-min`: how long a run waits for its turn. */
export function waitMsOf(value: string | undefined): number {
  if (value === undefined) return DEFAULT_WAIT_MS;
  if (!/^\d+$/.test(value) || Number(value) > 600) throw new Error("--wait-min must be 0..600");
  return Number(value) * 60_000;
}

interface RunOptions {
  execute: boolean;
  publish: boolean;
  onlyJob?: string;
  waitMs?: number;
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
  const forPr = flag(args, "--for-pr");
  if (forPr !== undefined && !/^[1-9]\d*$/.test(forPr)) throw new Error("--for-pr must be a PR number");
  return { ref: { org: org ?? "", repo: name ?? "", slug: repo, number: Number(forPr ?? 0) }, sha, prNumber: forPr ? Number(forPr) : null };
}

/** GitHub's answer to one file read: the text, "none" when GitHub says there is no such file, or what it said instead. */
export type SpecRead = { text: string } | { none: true } | { refused: string };

/**
 * Reads `.awai/ci.json` of a commit. GitHub refuses calls for a while when many runs ask at once (seen 2026-12-24: five
 * times in 25 minutes with 3,600 of 5,000 calls left), so only its 404 means that there is no spec. Anything else is asked again.
 */
export async function readSpec(slug: string, sha: string, call: typeof sh = sh, pausesMs: readonly number[] = [5_000, 15_000, 40_000]): Promise<SpecRead> {
  for (let n = 0; ; n++) {
    const r = call("gh", ["api", `repos/${slug}/contents/.awai/ci.json?ref=${sha}`, "-H", "Accept: application/vnd.github.raw"], { timeoutMs: 30_000 });
    if (r.status === 0) return { text: r.stdout.toString("utf8") };
    if (/\(HTTP 404\)/.test(r.stderr)) return { none: true };
    if (n === pausesMs.length) return { refused: r.stderr.trim().split("\n")[0]?.slice(0, 200) || `gh ended with ${r.status}` };
    await new Promise((done) => setTimeout(done, pausesMs[n]));
  }
}

export async function runRepoCi(target: Target, opts: RunOptions): Promise<Record<string, unknown>> {
  const scope = evaluateRepoScope(target.ref);
  if (!scope.ok) return { ok: false, phase: "VALIDATE_ONLY", code: "SCOPE_REJECTED", reason: scope.reason };
  const read = await readSpec(target.ref.slug, target.sha);
  if ("refused" in read) return { ok: false, phase: "VALIDATE_ONLY", code: "GITHUB_REFUSED", reason: read.refused };
  if ("none" in read) return { ok: false, phase: "VALIDATE_ONLY", code: "NO_AWAI_CI_SPEC" };
  const v = validateRepoCiSpec(JSON.parse(read.text));
  if (!v.ok) return { ok: false, phase: "VALIDATE_ONLY", code: "INVALID_AWAI_CI_SPEC", errors: v.errors };
  const jobs = v.spec.jobs.filter((j) => !opts.onlyJob || j.id === opts.onlyJob);
  if (jobs.length === 0) return { ok: false, phase: "VALIDATE_ONLY", code: "NO_SUCH_JOB", job: opts.onlyJob };
  // a job asked for by name always runs
  const { needed, notNeeded } = opts.onlyJob ? { needed: jobs, notNeeded: [] } : splitByPaths(jobs, changedFiles(target, jobs));
  if (notNeeded.length === 0) return runNeededJobs(target, v.spec, needed, opts);
  const skipped = opts.execute ? sayNotNeeded(target, notNeeded, opts.publish) : notNeeded.map((j) => ({ job: j.id, state: "not-needed", reason: notNeededText(j.paths!) }));
  const rest = needed.length ? await runNeededJobs(target, v.spec, needed, opts) : { ok: true, phase: opts.execute ? "VALIDATE_AND_EXECUTE" : "VALIDATE_ONLY", repo: target.ref.slug, sha: target.sha };
  return { ...rest, ok: rest.ok === true && (!opts.execute || !opts.publish || skipped.every((s) => "published" in s && s.published)), notNeeded: skipped };
}

/** The files a pull request changes against the default branch, or null when that is not known completely. */
function changedFiles(target: Target, jobs: RepoCiJob[]): string[] | null {
  if (target.prNumber === null || !jobs.some((j) => j.paths)) return null;
  const base = sh("gh", ["api", `repos/${target.ref.slug}`, "-q", ".default_branch"], { timeoutMs: 30_000 });
  if (base.status !== 0) return null;
  const r = sh("gh", compareArgs(target.ref.slug, base.stdout.toString("utf8").trim(), target.sha), { timeoutMs: 60_000 });
  return r.status === 0 ? parseChanged(r.stdout.toString("utf8")) : null;
}

/** Records on gad that these jobs were not needed, reads the record back, and says so in their checks. */
function sayNotNeeded(target: Target, jobs: RepoCiJob[], publish: boolean) {
  const lines = jobs.map((j) => {
    const base = { schema: "awai-repo-ci-not-needed.v1", repo: target.ref.slug, sha: target.sha, prNumber: target.prNumber, context: `awai-vm/${j.id}`, paths: j.paths!, recordedAt: new Date().toISOString() };
    return { ...base, receiptDigest: sha256(stableStringify(base)) };
  });
  const kept = gad(`mkdir -p "$(dirname ${q(REPO_CI_NOT_NEEDED)})" && cat >> ${q(REPO_CI_NOT_NEEDED)} && grep -cE ${q(lines.map((l) => l.receiptDigest).join("|"))} ${q(REPO_CI_NOT_NEEDED)}`, Buffer.from(lines.map((l) => `${JSON.stringify(l)}\n`).join("")), 30_000);
  const recorded = kept.status === 0 && Number(kept.stdout.toString("utf8").trim()) >= lines.length;
  return lines.map((l) => {
    const reason = notNeededText(l.paths);
    const published = publish && recorded && postStatus(target, "success", l.context, reason);
    return { job: l.context.slice("awai-vm/".length), state: "not-needed", reason, receiptDigest: l.receiptDigest, recorded, published };
  });
}

async function runNeededJobs(target: Target, spec: RepoCiSpec, jobs: RepoCiJob[], opts: RunOptions): Promise<Record<string, unknown>> {
  if (opts.execute && jobs.length > 1) return runJobsSideBySide(target, spec, jobs, opts);
  const probe = probeGad();
  const base = evaluateAdmission(target.ref, probe, GAD_HOST.hostId, gadDeviceDecision(probe));
  const refusal = (queue: QueueGate[], more: Record<string, unknown> = {}) => {
    const admission = repoCiAdmission(target.ref, base, queue);
    return { ok: admission.admitted, phase: "VALIDATE_ONLY", repo: target.ref.slug, sha: target.sha, jobs: jobs.map((j) => j.id), admission, ...more };
  };
  if (!opts.execute) return refusal(readQueue()?.gates ?? []);
  // what no turn can change is refused at once, without a ticket
  if (base.gates.some((g) => !g.passed && !/^g[345]-/.test(g.id))) return refusal([]);

  const isPublic = (sh("gh", ["api", `repos/${target.ref.slug}`, "-q", ".private"], { timeoutMs: 30_000 }).stdout.toString("utf8").trim()) === "false";
  // Every image all jobs will run is checked once, before the first job starts: a missing image
  // refuses the run while nothing has run, so no finished result is lost to a later job's image.
  const missing = runImages(spec, jobs).filter((image) => gad(`docker image inspect ${q(image)} >/dev/null 2>&1`, undefined, 30_000).status !== 0);
  if (missing.length > 0) return { ok: false, phase: "VALIDATE_AND_EXECUTE", code: "IMAGE_NOT_PROVISIONED", images: missing };
  const results: Array<Record<string, unknown>> = [];
  for (const job of jobs) {
    const image = jobImage(spec, job);
    // room for the longest name of a phase, so a container's name always starts with its run's
    const runId = `rci-${target.sha.slice(0, 12)}-${job.id.slice(0, 24)}-${Date.now().toString(36)}`;
    // The commit is brought to gad while the run waits, so its slot is not spent on that.
    const sending = (isPublic ? fetchOnGad : sendCommit)(target.sha, placesOf(target.ref.slug)).catch((e: Error) => e);
    const got = await takeLease({ runId, repo: target.ref.slug, sha: target.sha, job: job.id, memoryMiB: job.memoryMiB ?? JOB_MEMORY_MIB, ...(target.prNumber === null ? {} : { pr: target.prNumber }) }, opts.waitMs ?? DEFAULT_WAIT_MS, () => newerHeadOf(target));
    if ("outdated" in got) {
      void sending;
      results.push({ job: job.id, ...outdatedResult(got.outdated), published: false });
      continue;
    }
    if (!("lease" in got)) return refusal(got.refused, { ok: false, code: got.error ? "QUEUE_UNREACHABLE" : "WAIT_TIMEOUT", ...(got.error ? { error: got.error } : {}) });
    const { lease } = got;
    const settled = whyNeedless(target, job, lease.requestedAtMs);
    if (settled) {
      lease.release();
      void sending; // may still be on its way; its commit is of use to the next run
      results.push({ job: job.id, ...settled.result, published: opts.publish && settled.receipt ? publishStatus(target, settled.receipt) : false });
      continue;
    }
    const admission = repoCiAdmission(target.ref, base, lease.gates);
    const started = Date.now();
    const workDir = `${GAD_HOST.ciRoot}/${runId}`;
    const steps: RepoCiStepResult[] = [];
    const totalSteps = (job.install?.length ?? 0) + job.steps.length;
    const artifacts: RepoCiArtifact[] = [];
    let error: string | undefined;
    let failedTail: string | null = null;
    let peak: Reserve | undefined;
    let tmp: string | null = null;
    let sent: string | Error | null = null;
    try {
      // Stage as a local git repository (single snapshot commit of the evaluated tree) so steps that
      // inspect git metadata work; runner scratch (.awai-ci/) is excluded from the work tree status.
      const snapshot = [
        `cd ${q(workDir)} && git init -q && mkdir -p .awai-ci && echo .awai-ci/ >> .git/info/exclude`,
        `git add -A && git -c user.name=awai-repo-ci -c user.email=awai-repo-ci@awai.invalid -c commit.gpgsign=false commit -q -m ${q(`awai-repo-ci snapshot ${target.sha}`)}`,
      ].join(" && ");
      if (!((sent = await sending) instanceof Error)) {
        const up = gad(`mkdir -p ${q(workDir)} ${q(repoCiStoreDir(workDir))} && ${unpackCommand(gadSource(target.ref.slug), target.sha, workDir)} && ${snapshot}`, undefined, 300_000);
        if (up.status !== 0) throw new Error(`unpacking on gad failed: ${up.stderr.trim().slice(-400)}`);
      } else if (isPublic) {
        // gad fetches the tarball itself and checks its commit id
        console.error(`the commit was not fetched by git (${sent.message}); its archive is fetched instead`);
        const t = 900_000;
        const up = gad(`${publicStageFetch(target.ref.slug, target.sha, workDir, t / 1000)} && ${snapshot}`, undefined, t + 60_000);
        if (up.status !== 0) throw new Error(`stage on gad failed: ${up.stderr.trim().slice(-400)}`);
      } else {
        console.error(`the commit was not sent by git (${sent.message}); its archive is sent instead`);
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
      if (isAndroidImage(image)) {
        const key = gad(debugKeyCommand(image), undefined, 120_000);
        if (key.status !== 0) throw new Error(`no debug key on gad: ${key.stderr.trim().slice(-200)}`);
      }
      const phases: Array<{ id: string; phase: "install" | "step"; run: string; workdir: string; network: "none" | "bridge"; env?: Record<string, string>; timeoutSec: number; parallel?: boolean }> = [
        ...(job.install ?? []).map((run, i) => ({ id: `install-${i + 1}`, phase: "install" as const, run, workdir: joinWorkdir(job.workdir, undefined), network: "bridge" as const, timeoutSec: DEFAULT_STEP_TIMEOUT_SEC })),
        ...job.steps.map((st) => ({ id: st.id, phase: "step" as const, run: st.run, workdir: joinWorkdir(job.workdir, st.workdir), network: "none" as const, env: st.env, timeoutSec: st.timeoutSec ?? DEFAULT_STEP_TIMEOUT_SEC, parallel: st.parallel })),
      ];
      const commandOf = (p: (typeof phases)[number], memoryMiB: number | undefined) => {
        // the number keeps names apart that are the same after the cut
        const name = `${runId}-${phases.indexOf(p)}-${p.id}`.slice(0, 63);
        const argv = buildRepoCiDockerArgs({ name, workDir, image, workdir: p.workdir, network: p.network, env: p.env, command: useTrap(p.id) + p.run, slot: lease.slot, oldLabel: lease.oldLabel, memoryMiB });
        return phaseCommand(argv, name, `${workDir}/.awai-ci/${p.id}.log`, p.timeoutSec);
      };
      for (const group of phaseGroups(phases)) {
        const t0 = Date.now(), p = group[0]!;
        if (group.length > 1) {
          const share = Math.floor((job.memoryMiB ?? JOB_MEMORY_MIB) / PARALLEL_STEPS);
          const seconds = group.reduce((n, g) => n + g.timeoutSec, 0);
          const r = gad(groupCommand(group.map((g) => ({ id: g.id, command: commandOf(g, share) })), `${workDir}/.awai-ci`), undefined, (seconds + 60) * 1000);
          const lost = await lease.lost();
          if (lost) throw new Error(`${lost} during ${group.map((g) => g.id).join(", ")}, and gad ended the run`);
          const got = parseGroup(group.map((g) => g.id), r.stdout.toString("utf8"));
          steps.push(...got.results.map((x) => ({ id: x.id, phase: "step" as const, passed: x.exitCode === 0, exitCode: x.exitCode, durationMs: x.durationMs })));
          if (got.results.some((x) => x.exitCode !== 0)) {
            failedTail = redact(got.tail || r.stderr);
            break;
          }
          continue;
        }
        const r = gad(commandOf(p, job.memoryMiB), undefined, (p.timeoutSec + 60) * 1000);
        const lost = await lease.lost();
        if (lost) throw new Error(`${lost} during ${p.id}, and gad ended the run`);
        const passed = r.status === 0;
        steps.push({ id: p.id, phase: p.phase, passed, exitCode: r.status, durationMs: Date.now() - t0 });
        if (!passed) {
          failedTail = redact(r.stdout.toString("utf8"));
          break;
        }
      }
      const measured = gad(`${useCommand(`${workDir}/.awai-ci`)}; ${folderPeakCommand(workDir, `${QUEUE_DIR}/tickets/${runId}.json`)}`, undefined, 60_000).stdout.toString("utf8");
      const used = parseUse(measured);
      for (const s of steps) if (used.has(s.id)) s.use = used.get(s.id)!;
      const memoryMiB = memoryPeakOf(steps, new Set(job.steps.filter((s) => s.parallel).map((s) => s.id))), folderMiB = parseFolderPeak(measured);
      if (memoryMiB && folderMiB) peak = { memoryMiB, folderMiB };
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
      lease.release();
    }
    const receipt = buildRepoCiReceipt({
      repo: target.ref.slug, sha: target.sha, jobId: job.id, prNumber: target.prNumber, admissionDigest: admission.digest,
      steps, totalSteps, durationMs: Date.now() - started, recordedAt: new Date().toISOString(), error, artifacts, peak,
      queue: { requestedAt: new Date(lease.requestedAtMs).toISOString(), startedAt: new Date(lease.startedAtMs).toISOString(), waitMs: lease.startedAtMs - lease.requestedAtMs, slot: lease.slot },
    });
    const append = gad(`mkdir -p "$(dirname ${q(REPO_CI_LEDGER)})" && cat >> ${q(REPO_CI_LEDGER)} && grep -c ${q(receipt.receiptDigest)} ${q(REPO_CI_LEDGER)}`, Buffer.from(`${JSON.stringify(receipt)}\n`), 30_000);
    const readbackVerified = append.status === 0 && Number(append.stdout.toString("utf8").trim()) >= 1;
    const published = opts.publish && readbackVerified ? publishStatus(target, receipt) : false;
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
export async function watchOnce(repos: string[], opts: { execute: boolean; waitMs?: number }) {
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
      const [org, name] = repo.split("/");
      const target: Target = { ref: { org: org ?? "", repo: name ?? "", slug: repo, number: t.prNumber ?? 0 }, sha: t.sha, prNumber: t.prNumber };
      let owed = pendingRepoCiJobs(tierJobIds(spec.spec.jobs, t.prNumber === null ? "default-branch" : "pr"), statuses, Date.now());
      if (owed.length === 0) continue;
      const owedJobs = spec.spec.jobs.filter((j) => owed.includes(j.id));
      const { notNeeded } = splitByPaths(owedJobs, changedFiles(target, owedJobs));
      owed = owed.filter((id) => !notNeeded.some((j) => j.id === id));
      if (notNeeded.length) for (const s of opts.execute ? sayNotNeeded(target, notNeeded, true) : notNeeded.map((j) => ({ job: j.id, state: "not-needed" }))) out.push({ repo, sha: t.sha, prNumber: t.prNumber, ...s });
      if (owed.length === 0) continue;
      if (!opts.execute) {
        out.push({ repo, sha: t.sha, prNumber: t.prNumber, owed, phase: "VALIDATE_ONLY" });
        continue;
      }
      for (const job of owed) {
        sh("gh", ["api", "-X", "POST", `repos/${repo}/statuses/${t.sha}`, "-f", "state=pending", "-f", `context=awai-vm/${job}`, "-f", "description=queued on host:gad (awai-repo-ci watch)"], { timeoutMs: 30_000 });
        const r = await runRepoCi(target, { execute: true, publish: true, onlyJob: job, waitMs: opts.waitMs ?? 20 * 60_000 });
        const res = (r.results as Array<Record<string, unknown>> | undefined)?.[0];
        out.push({ repo, sha: t.sha, prNumber: t.prNumber, job, state: res?.state ?? r.code ?? "admission-refused", steps: res?.steps ?? null, receiptDigest: res?.receiptDigest ?? null, error: res?.error ?? null, at: new Date().toISOString() });
        console.log(JSON.stringify(out[out.length - 1]));
      }
    }
  }
  return out;
}

async function main(): Promise<void> {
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
  if (cmd === "queue") {
    const queue = readQueue();
    console.log(JSON.stringify(queue ?? { error: "gad does not answer" }, null, 2));
    process.exit(queue ? 0 : 1);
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
      const r = await watchOnce(repos, { execute: args.includes("--execute") });
      console.log(JSON.stringify({ watchPass: true, targets: r.length, at: new Date().toISOString() }));
      if (args.includes("--once")) return;
      spawnSync("sleep", [String(interval)]);
    }
  }
  if (cmd !== "plan" && cmd !== "run") {
    console.error("usage: awai-repo-ci.mts plan|run (--pr org/repo#N | --repo org/repo --sha SHA) [--execute] [--publish] [--job id] [--wait-min N] | queue | sweep | watch --repos-file F [--execute] [--once]");
    process.exit(2);
  }
  const target = resolveTarget(args);
  const result = await runRepoCi(target, {
    execute: cmd === "run" && args.includes("--execute"),
    publish: args.includes("--publish"),
    onlyJob: flag(args, "--job"),
    waitMs: waitMsOf(flag(args, "--wait-min")),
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
  await main();
}
