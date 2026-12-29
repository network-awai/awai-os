#!/usr/bin/env node
/**
 * Checks a build record (build-record-step.mts, AWAI-3061) against this repository and joins it to the released image.
 *
 * The record itself is made on the build host from the target-files. This program needs neither the host nor the package:
 * it compares the record with the patches and the pinned manifest of the commit it names, with the artifact digests of
 * the release evidence (runs.json) and with the fleet manifest that ships the image. The receipt depends on these inputs only.
 *
 *   node build-record-verify.mts --record FILE [--runs FILE] [--fleet FILE] [--out FILE | --check FILE]
 *
 * Exit code: 0 for "complete" or "partial" (a patch the record did not find, or an input that was not given, stays listed
 * as unmeasured), 1 when a check fails or --check finds another receipt, 2 for wrong usage.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const BUILD_RECORD_RECEIPT_SCHEMA = "awai.build-record-receipt.v1" as const;
const KERNEL_MANIFEST = "android/desktop/mainline-generic/ab/kernel-manifest.xml";

export interface BuildRecord {
  schema: string;
  build: string;
  awaiOsRevision: string;
  targetFiles: { sha256: string; bytes: number };
  sourceManifest: {
    sha256: string; projects: number; unpinned: string[]; repositoryPinSha256: string;
    differFromRepositoryPin: Record<string, { build: string; pinned: string | null }>; onlyInRepositoryPin: string[];
  };
  kernel: { release: string | null; sha256: string; configSha256?: string };
  derivation: { build: string; sha256: string }[];
  patches: { patch: string; sha256: string; state: string }[];
  apps: { path: string; sha256: string; package: string; versionCode: string | null }[];
}
export interface ReleaseRuns {
  build: string;
  artifacts: { targetFiles?: { sha256: string; bytes: number }; factoryRaw?: { sha256: string; bytes: number }; factoryZst?: { sha256: string } };
}
export interface FleetManifest { image: { url?: string; filename?: string; zstSha256: string; rawSha256: string; rawBytes: number } }
export interface VerifyInputs {
  recordSha256: string;
  /** Patches and pinned manifest of the commit the record names. */
  patches: Record<string, string>;
  pinnedManifest: string;
  /** The local manifest that adds the kernel projects (mainline-generic/ab/kernel-manifest.xml) of the same commit. */
  kernelManifest: string;
  runs?: ReleaseRuns;
  fleet?: FleetManifest;
}
export interface Check { id: string; status: "pass" | "fail" | "unmeasured"; detail: string }
export interface BuildRecordReceipt {
  schema: typeof BUILD_RECORD_RECEIPT_SCHEMA;
  build: string;
  awaiOsRevision: string;
  recordSha256: string;
  targetFilesSha256: string;
  image: { rawSha256: string; zstSha256: string; rawBytes: number } | null;
  status: "complete" | "partial" | "failed";
  checks: Check[];
  patches: { total: number; applied: number; changedLater: number; notFound: string[] };
}

const SHA256 = /^[0-9a-f]{64}$/, REVISION = /^[0-9a-f]{40}$/;
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** path -> revision of a Repo manifest, read the same way as the build-record step: a project without one takes the default. */
export function manifestRevisions(xml: string): Map<string, string | null> {
  const attrs = (tag: string) => Object.fromEntries([...tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => [m[1], m[2] ?? m[3]]));
  const body = xml.replace(/<!--[\s\S]*?-->/g, "");
  const fallback = attrs(body.match(/<default\b[^>]*>/)?.[0] ?? "").revision ?? null;
  return new Map([...body.matchAll(/<project\b[^>]*>/g)].map((m) => { const a = attrs(m[0]); return [a.path ?? a.name, a.revision ?? fallback]; }));
}

export function verifyBuildRecord(record: BuildRecord, inputs: VerifyInputs): BuildRecordReceipt {
  if (record.schema !== "awai.build-record.v1") throw new Error(`not a build record: ${record.schema}`);
  const checks: Check[] = [];
  const check = (id: string, problems: string[], detail: string) =>
    checks.push(problems.length ? { id, status: "fail", detail: problems.slice(0, 10).join("; ") } : { id, status: "pass", detail });
  const unmeasured = (id: string, detail: string) => checks.push({ id, status: "unmeasured", detail });
  const { sourceManifest: source, kernel, derivation, patches, apps } = record;

  const last = derivation.at(-1);
  check("derivation", [
    ...(last?.sha256 === record.targetFiles.sha256 && last?.build === record.build ? [] : ["the last step is not the recorded target-files"]),
    ...derivation.filter((d) => !SHA256.test(d.sha256)).map((d) => `${d.build}: no SHA-256`),
  ], `${derivation.length} target-files, ${derivation[0]?.build} to ${record.build}`);

  const pinned = manifestRevisions(inputs.pinnedManifest), differ = Object.entries(source.differFromRepositoryPin);
  const outside = differ.filter(([, d]) => d.pinned === null).map(([p]) => p);
  check("pinned-manifest", [
    ...(sha256(inputs.pinnedManifest) === source.repositoryPinSha256 ? [] : ["pinned-manifest.xml of the commit has another SHA-256"]),
    ...source.unpinned.map((p) => `${p}: no fixed revision`),
    ...differ.filter(([p, d]) => (pinned.get(p) ?? null) !== d.pinned).map(([p]) => `${p}: another pinned revision in the repository`),
    ...source.onlyInRepositoryPin.filter((p) => !pinned.has(p)).map((p) => `${p}: not in the repository pin`),
    // Every project is in both manifests, only in the image, or only in the pin.
    ...(source.projects - outside.length + source.onlyInRepositoryPin.length === pinned.size ? [] : [`${pinned.size} pinned projects do not fit the ${source.projects} of the image`]),
  ], `${source.projects} projects with fixed revisions, ${differ.length - outside.length} at another revision than the pin, ${outside.length} not in it`);
  const added = manifestRevisions(inputs.kernelManifest);
  check("kernel-manifest", outside.filter((p) => added.get(p) !== source.differFromRepositoryPin[p].build).map((p) => `${p}: not pinned to the revision of the image`),
    outside.length ? `pins the projects that pinned-manifest.xml lacks: ${outside.join(", ")}` : "no project outside pinned-manifest.xml");

  const built = differ.map(([, d]) => d.build).concat([...pinned.values()].filter((r): r is string => r !== null));
  const commit = kernel.release?.match(/-g([0-9a-f]{12,40})$/)?.[1];
  if (!commit) unmeasured("kernel-source", `the kernel release names no commit: ${kernel.release}`);
  else check("kernel-source", built.some((r) => REVISION.test(r) && r.startsWith(commit)) ? [] : [`no project is at the kernel commit ${commit}`], `${kernel.release} is the revision of a recorded project`);

  const listed = new Map(patches.map((p) => [p.patch, p.sha256]));
  check("patch-inputs", [
    ...(listed.size === patches.length ? [] : ["a patch is listed twice"]),
    ...patches.filter((p) => !(p.patch in inputs.patches)).map((p) => `${p.patch}: not in the commit`),
    ...Object.entries(inputs.patches).flatMap(([p, text]) => !listed.has(p) ? [`${p}: not in the record`] : listed.get(p) === sha256(text) ? [] : [`${p}: another SHA-256`]),
  ], `${patches.length} patches equal those of the commit`);
  const known = new Set(["applied", "applied, changed again later"]);
  const notFound = patches.filter((p) => !known.has(p.state)).map((p) => p.patch).sort();
  if (notFound.length) unmeasured("patches-applied", `${notFound.length} of ${patches.length} patches were not found in the kept source; this does not say that the image lacks them`);
  else check("patches-applied", patches.length ? [] : ["no patch recorded"], `${patches.length} patches found in the source`);

  // An APK may declare no versionCode at all; the digest still fixes it, so it is named and not refused.
  const versionless = apps.filter((a) => !a.versionCode).map((a) => a.path);
  check("apps", [
    ...(apps.length ? [] : ["no app recorded"]),
    ...(new Set(apps.map((a) => a.path)).size === apps.length ? [] : ["an app path is listed twice"]),
    ...apps.filter((a) => !a.package || !SHA256.test(a.sha256)).map((a) => `${a.path}: package or digest missing`),
  ], `${apps.length} apps with package and digest` + (versionless.length ? `; no versionCode declared: ${versionless.join(", ")}` : ""));

  const { runs, fleet } = inputs, made = runs?.artifacts;
  if (!made?.targetFiles) unmeasured("release-target-files", "no release evidence with a target-files digest was given");
  else check("release-target-files", [
    ...(runs!.build === record.build ? [] : [`the release evidence is for build ${runs!.build}`]),
    ...(made.targetFiles.sha256 === record.targetFiles.sha256 && made.targetFiles.bytes === record.targetFiles.bytes ? [] : ["the release was made from other target-files"]),
  ], "the release evidence names the same target-files");
  let image: BuildRecordReceipt["image"] = null;
  if (!made?.factoryRaw || !made.factoryZst || !fleet) unmeasured("release-image", "the release evidence or the fleet manifest does not give the image digests");
  else {
    image = { rawSha256: fleet.image.rawSha256, zstSha256: fleet.image.zstSha256, rawBytes: fleet.image.rawBytes };
    const name = fleet.image.filename ?? fleet.image.url ?? "";
    check("release-image", [
      ...(name.split(/[^0-9]+/).includes(record.build) ? [] : [`the fleet manifest ships ${name}`]),
      ...(made.factoryRaw.sha256 === image.rawSha256 && made.factoryRaw.bytes === image.rawBytes ? [] : ["raw image: other digest or size"]),
      ...(made.factoryZst.sha256 === image.zstSha256 ? [] : ["compressed image: other digest"]),
    ], "the fleet manifest ships the image of the release evidence");
  }

  const has = (s: Check["status"]) => checks.some((c) => c.status === s);
  return {
    schema: BUILD_RECORD_RECEIPT_SCHEMA, build: record.build, awaiOsRevision: record.awaiOsRevision, recordSha256: inputs.recordSha256,
    targetFilesSha256: record.targetFiles.sha256, image, status: has("fail") ? "failed" : has("unmeasured") ? "partial" : "complete", checks,
    patches: { total: patches.length, applied: patches.filter((p) => p.state === "applied").length, changedLater: patches.filter((p) => p.state === "applied, changed again later").length, notFound },
  };
}

async function main(argv: string[]): Promise<number> {
  const s = { type: "string" } as const;
  const { values: v } = parseArgs({ args: argv, options: { record: s, runs: s, fleet: s, out: s, check: s } });
  if (!v.record || (v.out && v.check)) { console.error("usage: build-record-verify.mts --record FILE [--runs FILE] [--fleet FILE] [--out FILE | --check FILE]"); return 2; }
  const json = (file?: string) => (file ? JSON.parse(readFileSync(file, "utf8")) : undefined);
  const raw = readFileSync(v.record), record = JSON.parse(raw.toString("utf8")) as BuildRecord;
  const { recordInputs, REPO_ROOT } = await import("./build-ops.mts");
  const inputs = recordInputs(record.awaiOsRevision); // refuses a revision that is not a commit id
  const kernelManifest = execFileSync("git", ["-C", REPO_ROOT, "show", `${record.awaiOsRevision}:${KERNEL_MANIFEST}`], { encoding: "utf8" });
  const receipt = verifyBuildRecord(record, { recordSha256: sha256(raw), ...inputs, kernelManifest, runs: json(v.runs), fleet: json(v.fleet) });
  const text = JSON.stringify(receipt, null, 1) + "\n";
  if (v.out) writeFileSync(v.out, text, { flag: "wx" });
  else if (!v.check) process.stdout.write(text);
  const same = !v.check || readFileSync(v.check, "utf8") === text;
  for (const c of receipt.checks) console.error(`${c.status.padEnd(10)} ${c.id}: ${c.detail}`);
  console.error(`${receipt.build}: ${receipt.status}${same ? "" : `; ${v.check} is not this receipt`}`);
  return receipt.status === "failed" || !same ? 1 : 0;
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = await main(process.argv.slice(2));
