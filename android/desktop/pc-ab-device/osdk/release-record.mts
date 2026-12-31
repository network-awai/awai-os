#!/usr/bin/env node
// AWAI-4808: one release record and one tag for an Awai OS release that covers several targets.
//
//   node release-record.mts check   [--dir releases]     every record is well formed; a published one still passes
//   node release-record.mts dry-run --in RECORD.json     whether it may be published, and what publishing would do
//   node release-record.mts refresh --in RECORD.json     rewrite the criteria results and source commits
//
// Tag: awai-<codename>-<build>, for example awai-meiji-1796450147, where <build> is the newest build it contains.
// The per-model tags (awai-meiji-7735hs-<build>-os-ota) stay as they are: installed units update from them, and a
// record names the per-model asset each artifact came from.
//
// A release is publishable only when every required criterion of every target it declares is measured pass in that
// target's ship profile. Unknown is not pass, and a target or criterion without a measurement is unknown. The record
// repeats the results so that it can be read alone; a result that differs from the profile makes it unpublishable.
// Each target also names the awai-os commit its image was built from. Without one that is shown, it is unpublishable;
// two targets may name different commits only while the source of each is the same at the newest one (AWAI-4866).
// The build record also holds the chain from that archive to the update packages; an ota that is not its end is refused (AWAI-4953).
// Nothing here creates a tag or a release. The publish-common-release Action (sign-publish.mts) does, and calls
// requirePublishable on the record as merged on main.
import { readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { repoBuildSource, repoHistory, signingReasons, sourceReasons, type BuildSource, type SourceHistory } from "./build-source.mts";
import { loadProducts, type Products } from "./products.mts";
import { assess, loadShipProfile, measured, type ShipProfile, type Value } from "./ship-os.mts";

export const REQUIRED_ROLES = ["ota-full", "ota-manifest", "ota-manifest-signature"] as const;
const ROLES = [...REQUIRED_ROLES, "ota-incremental", "disk-image", "installer-image"] as const;
export type Role = (typeof ROLES)[number];
export type ReleaseArtifact = {
  role: Role;
  /** Asset name in the common release: <target>-<name>, because targets share one release. */
  name: string; bytes: number; sha256: string;
  /** The per-model release asset with the same bytes. */
  from?: { tag: string; name: string };
};
/** `awaiOs`: the commit the image was built from, or null when that is not shown (manifest/builds/<target>-<build>.json). */
export type ReleaseTarget = { id: string; build: string; awaiOs?: string | null; artifacts: ReleaseArtifact[]; criteria: Record<string, Value> };
export type ReleaseRecord = {
  schema: "awai.os.release-record.v1"; tag: string; codename: string; issueKey: string;
  state: "draft" | "published" | "withdrawn"; note?: string; targets: ReleaseTarget[];
};
export type ReleaseContext = { codename: string; products: Products; profile: (target: string) => ShipProfile; source: (target: string, build: string) => BuildSource | undefined; history: SourceHistory };
export type TargetVerdict = { id: string; build: string; verdict: "ship" | "not-ship" | "unknown"; passed: number; required: number; failed: string[]; unknown: string[] };
export type ReleaseVerdict = { tag: string; publishable: boolean; malformed: string[]; reasons: string[]; targets: TargetVerdict[] };

const REPO = new URL("../../../../", import.meta.url);
const BUILD = /^\d{10}$/;
export const releaseTag = (codename: string, builds: string[]): string => `awai-${codename.toLowerCase()}-${[...builds].sort().at(-1)}`;

/** The context from the files `read` returns by repository path; publish-common-release reads them from merged main. */
export function contextFrom(read: (path: string) => string, source: ReleaseContext["source"], history: SourceHistory): ReleaseContext {
  const products = loadProducts("android/desktop/products.json", (f) => read(String(f)));
  const { codename } = JSON.parse(read("release.json")) as { codename: string };
  return {
    codename, products, source, history,
    profile: (id) => {
      const target = products.targets.find((t) => t.id === id);
      if (!target) throw new Error(`target ${id} is not in products.json`);
      return loadShipProfile(`android/desktop/pc-ab-device/osdk/${target.shipProfile}`, read);
    },
  };
}
export const repoContext = (): ReleaseContext => contextFrom((path) => readFileSync(new URL(path, REPO), "utf8"), repoBuildSource, repoHistory());

/** The measured result of every criterion of one target's build; a build or criterion nobody measured is unknown. */
export function criteriaResults(profile: ShipProfile, build: string): Record<string, Value> {
  const candidate = profile.candidates.find((c) => c.build === build);
  return Object.fromEntries(profile.criteria.map((c) => [c.id, (candidate && measured(profile, candidate, c.id)?.value) ?? "unknown"]));
}

function malformedReasons(r: ReleaseRecord, ctx: ReleaseContext): string[] {
  const out: string[] = [];
  if (r.schema !== "awai.os.release-record.v1") out.push("unknown schema");
  if (!["draft", "published", "withdrawn"].includes(r.state)) out.push(`unknown state ${r.state}`);
  if (!Array.isArray(r.targets) || r.targets.length === 0) return [...out, "declares no target"];
  const names = new Set<string>(), ids = new Set<string>();
  for (const t of r.targets) {
    if (ids.has(t.id)) out.push(`${t.id}: declared twice`);
    ids.add(t.id);
    if (!ctx.products.targets.some((p) => p.id === t.id)) out.push(`${t.id}: not a target in products.json`);
    if (!BUILD.test(t.build)) out.push(`${t.id}: build must have 10 digits`);
    const source = ctx.source(t.id, t.build);
    for (const a of t.artifacts ?? []) {
      if (!ROLES.includes(a.role)) out.push(`${t.id}/${a.name}: unknown role ${a.role}`);
      if (!a.name?.startsWith(`${t.id}-`) || /[/\s]/.test(a.name)) out.push(`${t.id}/${a.name}: the asset name must start with ${t.id}-`);
      if (/target[-_]?files/i.test(a.name ?? "") || (a.sha256 && [source?.targetFilesSha256, source?.signing?.signedTargetFilesSha256].includes(a.sha256))) out.push(`${t.id}/${a.name}: target-files are never published`);
      if (names.has(a.name)) out.push(`${t.id}/${a.name}: asset name used twice`);
      names.add(a.name);
      if (!/^[0-9a-f]{64}$/.test(a.sha256 ?? "")) out.push(`${t.id}/${a.name}: no SHA-256`);
      if (!Number.isSafeInteger(a.bytes) || a.bytes <= 0) out.push(`${t.id}/${a.name}: no size`);
    }
  }
  if (r.codename !== ctx.codename && r.state === "draft") out.push(`codename ${r.codename} is not the current one (${ctx.codename})`);
  const tag = releaseTag(r.codename ?? "", r.targets.map((t) => t.build));
  if (r.tag !== tag) out.push(`tag must be ${tag}`);
  return out;
}

export function assessRelease(r: ReleaseRecord, ctx: ReleaseContext): ReleaseVerdict {
  const malformed = malformedReasons(r, ctx), reasons = [...malformed], targets: TargetVerdict[] = [];
  if (r.state === "withdrawn") reasons.push("withdrawn");
  for (const t of Array.isArray(r.targets) ? r.targets : []) {
    if (!ctx.products.targets.some((p) => p.id === t.id)) continue;
    const profile = ctx.profile(t.id);
    const candidate = profile.candidates.find((c) => c.build === t.build) ?? { build: t.build, label: "not measured", measurements: {} };
    const a = assess(profile, candidate);
    targets.push({ id: t.id, ...a });
    if (a.required === 0) reasons.push(`${t.id}: its ship profile requires nothing`);
    for (const id of a.failed) reasons.push(`${t.id}: ${id} failed`);
    for (const id of a.unknown) reasons.push(`${t.id}: ${id} is unknown`);
    const measured = criteriaResults(profile, t.build), recorded = t.criteria ?? {};
    for (const id of new Set([...Object.keys(measured), ...Object.keys(recorded)])) {
      if (recorded[id] !== measured[id]) reasons.push(`${t.id}: records ${id} as ${recorded[id] ?? "nothing"}, the ship profile has ${measured[id] ?? "no such criterion"}`);
    }
    for (const role of REQUIRED_ROLES) {
      if (!(t.artifacts ?? []).some((x) => x.role === role)) reasons.push(`${t.id}: no ${role} artifact`);
    }
  }
  if (malformed.length === 0) reasons.push(...sourceReasons(r.targets, ctx.source, ctx.history), ...r.targets.flatMap((t) => signingReasons(t, ctx.source(t.id, t.build))));
  return { tag: r.tag, publishable: reasons.length === 0, malformed, reasons, targets };
}

export const releaseTitle = (r: ReleaseRecord): string => `Awai OS ${r.codename} ${r.tag.split("-").at(-1)}`;

/** The gate a publishing program calls before it creates the tag. */
export function requirePublishable(r: ReleaseRecord, ctx: ReleaseContext = repoContext()): ReleaseVerdict {
  const v = assessRelease(r, ctx);
  if (!v.publishable) throw new Error(`${r.tag} is not publishable: ${v.reasons.join("; ")}`);
  return v;
}

/** A draft that repeats a pass which was measured then and does not count any more. The draft stays as it is and cannot be published. */
function superseded(r: ReleaseRecord, ctx: ReleaseContext): Set<string> {
  return new Set(r.targets.flatMap((t) => {
    const profile = ctx.products.targets.some((p) => p.id === t.id) ? ctx.profile(t.id) : undefined;
    const first = profile?.candidates.find((c) => c.build === t.build)?.measurements ?? {};
    return Object.keys(first).filter((id) => first[id].value === "pass").map((id) => `${t.id}: records ${id} as pass,`);
  }));
}

/** What the per-PR check refuses: a malformed record, a pass its ship profile does not have, a published one that does not pass. */
export function checkRecords(records: { file: string; record: ReleaseRecord }[], ctx: ReleaseContext): string[] {
  const problems: string[] = [];
  for (const { file, record } of records) {
    const v = assessRelease(record, ctx);
    if (file !== `${record.tag}.json`) problems.push(`${file}: the file must be named ${record.tag}.json`);
    const old = record.state === "published" || v.malformed.length > 0 ? new Set<string>() : superseded(record, ctx);
    const bad = record.state === "published" ? v.reasons : [...v.malformed, ...v.reasons.filter((x) => (x.includes(" as pass, the ship profile has") && !old.has(x.split(" the ship profile has")[0])) || x.includes(": records the awai-os commit "))];
    problems.push(...bad.map((x) => `${file}: ${x}`));
  }
  return problems;
}

export function readRecords(dir: string | URL = new URL("releases/", REPO)): { file: string; record: ReleaseRecord }[] {
  const root = dir instanceof URL ? fileURLToPath(dir) : dir;
  return readdirSync(root).filter((f) => f.endsWith(".json")).sort()
    .map((file) => ({ file, record: JSON.parse(readFileSync(join(root, file), "utf8")) as ReleaseRecord }));
}

export function main(argv: string[], print: (s: string) => void = console.log): number {
  const [command, ...rest] = argv;
  const flag = (name: string): string | undefined => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
  const file = flag("--in");
  const ctx = repoContext();
  if (command === "check") {
    const records = readRecords(flag("--dir"));
    for (const { record } of records) {
      const v = assessRelease(record, ctx);
      print(`${record.tag} (${record.state}): ${v.publishable ? "publishable" : "not publishable"}; ${v.targets.map((t) => `${t.id} ${t.build} ${t.passed}/${t.required}`).join(", ")}`);
    }
    const problems = checkRecords(records, ctx);
    for (const p of problems) print(`ERROR ${p}`);
    return problems.length > 0 ? 1 : 0;
  }
  if ((command === "dry-run" || command === "refresh") && file) {
    const record = JSON.parse(readFileSync(file, "utf8")) as ReleaseRecord;
    if (command === "refresh") {
      if (record.state !== "draft") throw new Error("only a draft can be refreshed");
      for (const t of record.targets) Object.assign(t, { awaiOs: ctx.source(t.id, t.build)?.awaiOs ?? null, criteria: criteriaResults(ctx.profile(t.id), t.build) });
      writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
      return 0;
    }
    const v = assessRelease(record, ctx);
    print(JSON.stringify({ ...v, dryRun: true, tagCreated: false, wouldPublish: v.publishable ? { tag: record.tag, title: releaseTitle(record), assets: record.targets.flatMap((t) => t.artifacts.map((a) => a.name)) } : null }, null, 2));
    return v.publishable ? 0 : 1;
  }
  print("usage: release-record.mts check [--dir DIR] | dry-run --in RECORD.json | refresh --in RECORD.json");
  return 2;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
