// AWAI-4866: which awai-os commit an image was built from, and whether that is shown.
//
// android/desktop/manifest/builds/<target>-<build>.json says it for one build. `awaiOs` is the commit only when the build started
// from an empty output directory and its whole source was staged from that commit and compared with the target's source
// record; otherwise it is null and `why` says what is missing. The one other way is `derived` (derived-source.mts): every difference to
// such a build is explained by code. A release may then use the commit (release-record.mts).
//
//   node build-source.mts inputs --target 7735hs --commit COMMIT     the digest of all source this target is built from
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { derivedReasons, type Derived } from "./derived-source.mts";

export type BuildSource = {
  schema: "awai.build-source.v1"; target: string; build: string;
  awaiOs: string | null;
  /** Without a commit: what is missing. */
  why?: string;
  targetFilesSha256?: string;
  /** sourceInputs of the target at `awaiOs`. */
  inputsSha256?: string;
  /** Where the build's own result and the comparison before it are recorded. */
  evidence?: string;
  /** From the archive above to the update packages, read from the files at the sitting. Without it nothing of this build is published. */
  signing?: { signedTargetFilesSha256: string; otaFullSha256: string; otaIncrementalSha256?: string };
  /** Not from an empty output directory: the full build it goes back to, and every difference to it. */
  derived?: Derived;
};
/** What a check needs of Git: text and blob names at a commit, and the order of two commits. */
export type SourceHistory = {
  text: (commit: string, path: string) => string;
  blobs: (commit: string, paths: string[]) => Map<string, string>;
  isAncestor: (older: string, newer: string) => boolean;
};
export const buildSourcePath = (target: string, build: string): string => `android/desktop/manifest/builds/${target}-${build}.json`;
const COMMIT = /^[0-9a-f]{40}$/;

type SourceRecord = { notUsed?: unknown; projects: Record<string, { patches?: { patch: string }[]; files?: { source?: string }[] }>; directories?: Record<string, { files?: { source?: string }[] }> };

/** SHA-256 over the target's source record and every repository file it names. The reasons for unused patches do not count. */
export function sourceInputs(target: string, commit: string, git: SourceHistory): string {
  const name = `android/desktop/manifest/source-record-${target}.json`;
  const { notUsed: _notUsed, ...record } = JSON.parse(git.text(commit, name)) as SourceRecord;
  const parts = [...Object.values(record.projects), ...Object.values(record.directories ?? {})];
  const paths = [...new Set(["android/desktop/manifest/pinned-manifest.xml", "android/desktop/mainline-generic/ab/kernel-manifest.xml",
    ...parts.flatMap((p) => [...("patches" in p ? (p.patches as { patch: string }[]).map((x) => x.patch) : []), ...(p.files ?? []).flatMap((f) => (f.source ? [f.source] : []))])])].sort();
  const blobs = git.blobs(commit, paths), missing = paths.filter((p) => !blobs.has(p));
  if (missing.length) throw new Error(`${commit.slice(0, 8)} does not have ${missing.slice(0, 3).join(", ")}`);
  return createHash("sha256").update(JSON.stringify([record, paths.map((p) => [p, blobs.get(p)])])).digest("hex");
}

export function gitHistory(git: (args: string[]) => string): SourceHistory {
  const at = (c: string) => { if (!COMMIT.test(c)) throw new Error(`not a commit: ${c}`); return c; };
  return {
    text: (commit, path) => git(["show", `${at(commit)}:${path}`]),
    blobs: (commit, paths) => new Map(git(["ls-tree", "-r", "-z", at(commit), "--", ...paths]).split("\0").filter(Boolean).map((l) => {
      const [meta, path] = l.split("\t");
      return [path, meta.split(" ")[2]];
    })),
    isAncestor: (older, newer) => { try { git(["merge-base", "--is-ancestor", at(older), at(newer)]); return true; } catch { return false; } },
  };
}

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
export const repoHistory = (): SourceHistory => gitHistory((args) => execFileSync("git", ["-C", REPO, ...args], { encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] }));

/** Why the builds of a release do not show a common source; an empty list when they do. */
export function sourceReasons(targets: { id: string; build: string; awaiOs?: string | null }[], source: (target: string, build: string) => BuildSource | undefined, git: SourceHistory): string[] {
  const out: string[] = [], shown: { id: string; commit: string; inputs: string }[] = [];
  for (const t of targets) {
    const s = source(t.id, t.build), commit = s?.awaiOs ?? null;
    if ((t.awaiOs ?? null) !== commit) out.push(`${t.id}: records the awai-os commit ${t.awaiOs ?? "as not shown"}, ${buildSourcePath(t.id, t.build)} ${s ? `has ${commit ?? "none"}` : "does not exist"}`);
    if (!s || commit === null) { out.push(`${t.id}: the awai-os commit of build ${t.build} is not shown${s?.why ? `: ${s.why}` : ""}`); continue; }
    if (s.target !== t.id || s.build !== t.build || !COMMIT.test(commit)) { out.push(`${t.id}: ${buildSourcePath(t.id, t.build)} is for ${s.target} ${s.build}`); continue; }
    try {
      let reasons: string[];
      if (sourceInputs(t.id, commit, git) !== s.inputsSha256) out.push(`${t.id}: ${commit.slice(0, 8)} does not hold the source that build ${t.build} was made from`);
      else if (s.derived && (reasons = derivedReasons(s, source, git)).length) out.push(...reasons);
      else shown.push({ id: t.id, commit, inputs: s.inputsSha256 });
    } catch (error) { out.push(`${t.id}: ${(error as Error).message}`); }
  }
  // DesignDecision awai-4866.release-source-commit: another commit is fine while nothing the target is built from changed.
  const newest = shown.find((x) => shown.every((y) => y.commit === x.commit || git.isAncestor(y.commit, x.commit)));
  if (shown.length > 0 && !newest) out.push("the awai-os commits of the targets are not on one line of history");
  for (const x of newest ? shown : []) {
    if (x.commit === newest!.commit) continue;
    try { if (sourceInputs(x.id, newest!.commit, git) !== x.inputs) out.push(`${x.id}: its source changed between ${x.commit.slice(0, 8)} and ${newest!.commit.slice(0, 8)}, which ${newest!.id} is built from`); }
    catch (error) { out.push(`${x.id}: ${(error as Error).message}`); }
  }
  return out;
}

const SHA256 = /^[0-9a-f]{64}$/;
/** Why the update packages of a target are not shown to come from the archive in its build record: the image could be another one with the same number. */
export function signingReasons(t: { id: string; build: string; artifacts?: { role: string; sha256: string }[] }, s: BuildSource | undefined): string[] {
  const c = s?.signing, of = (role: string) => (t.artifacts ?? []).filter((a) => a.role === role).map((a) => a.sha256);
  if (!c || !SHA256.test(s.targetFilesSha256 ?? "")) return [`${t.id}: nothing shows that the update packages of build ${t.build} were made from the archive in its build record`];
  const out: string[] = [];
  if (!SHA256.test(c.signedTargetFilesSha256) || c.signedTargetFilesSha256 === s.targetFilesSha256) out.push(`${t.id}: the build record names no signed archive of its own`);
  for (const [role, sha256] of [["ota-full", c.otaFullSha256], ["ota-incremental", c.otaIncrementalSha256]] as const) {
    if (of(role).some((x) => x !== sha256)) out.push(`${t.id}: the ${role} was not made from the signed archive of build ${t.build}`);
  }
  return out;
}

export function readBuildSource(read: (path: string) => string, exists: (path: string) => boolean): (target: string, build: string) => BuildSource | undefined {
  return (target, build) => (exists(buildSourcePath(target, build)) ? JSON.parse(read(buildSourcePath(target, build))) as BuildSource : undefined);
}
export const repoBuildSource = readBuildSource((p) => readFileSync(new URL(p, new URL("../../../../", import.meta.url)), "utf8"), (p) => existsSync(new URL(p, new URL("../../../../", import.meta.url))));

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flag = (name: string) => process.argv[process.argv.indexOf(name) + 1] ?? "";
  if (process.argv[2] === "inputs" && process.argv.includes("--target") && process.argv.includes("--commit")) console.log(sourceInputs(flag("--target"), flag("--commit"), repoHistory()));
  else { console.error("usage: build-source.mts inputs --target TARGET --commit COMMIT"); process.exitCode = 2; }
}
