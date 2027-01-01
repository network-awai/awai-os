// AWAI-4953: the source commit of an image that was not built from an empty output directory: the archive of a full build with other
// apps, or a short build on top of it.
//
// Such an image shows a commit only when code finds a reason for every difference to the full build it goes back to. `derived` in
// android/desktop/manifest/builds/<target>-<build>.json holds the comparison; derivedReasons reads both commits and explains it again.
// Files compiled again (recompile-parts.mts), with a patch or with a newer file of this repository, and the keyboard table are explained by the record of
// that step, and by nothing else. An image can have several such records.
// One file without a reason, or one changed input that is not named, and the image stays "not shown".
//
//   node derived-source.mts record --target T --build B --commit C --from FULL-BUILD --comparison FILE [--inputs FILE] [--compiled RECORD]    prints the build source
//
// FILE is the result of compare-target-files with the full build as the reference.
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { KEY_TABLE, PART_ENTRY, PARTS, pinnedRevision, type PatchedFile, type RecompiledPart } from "./recompile-parts.mts";
import { repoBuildSource, repoHistory, sourceInputs, type BuildSource, type SourceHistory } from "./build-source.mts";

export type Difference = { path: string; causes: { cause: string; shown: string[] }[]; /** the file of this image */ sha256?: string; /** the file of the full build, for a file compiled again */ was?: string; /** the changed lines of a list */ lines?: string[] };
/** An input that is no app and is not the same at both commits. `was` and `is` pin the two versions this explanation is for. */
export type ChangedInput = { input: string; was: string; is: string; /** the file of the image that shows it, or null when it has no effect in this image */ image: string | null; why: string };
type Again = RecompiledPart | PatchedFile;
export type Derived = { from: string; referenceSha256: string; equal: number; differences: Difference[]; inputs: ChangedInput[]; /** the records of the files that were compiled again */ compiled?: Again | Again[] };
export type Comparison = {
  schema: string; reference: { sha256: string }; candidate: { sha256: string }; equal: number; onlyInReference: string[];
  onlyInCandidate: string[]; onlyInCandidateSha256?: Record<string, string>;
  different: { path: string; causes: { cause: string; shown: string[] }[]; sha256?: string[]; detail: string[] }[];
};
type Source = (target: string, build: string) => BuildSource | undefined;

const APP = /^SYSTEM\/product\/(?:priv-)?app\/([A-Za-z0-9]+)\/\1\.apk$/;
const APP_INPUT = /^projects\/device\/mainline\/generic\/files\/awai-standard-apps\/(?:[A-Za-z0-9]+\.apk|Android\.bp|product\.mk|receipt\.json|SHA256SUMS)$/;
/** The programs that write the lists beside the apps. APP_INPUT lets those lists change with the apps, so a change of the programs is an input of its own. */
const STAGE = "android/desktop/mainline-standard-apps/stage-standard-apps.py", ACTIONS = "android/desktop/pc-ab-device/osdk/vm-arm64-actions.mts", APP_LAYER = "APP_LAYER_BODY";
const NUMBER = "build number or date", MADE = "made from other files compared here", SAME = "order or comments only";
/** Files that a build makes from the others. The kernel, boot.img and init_boot.img are not among them: they have to be equal. */
const FROM_OTHERS = new Set(["META/care_map.pb", "META/vbmeta_digest.txt", ...["system", "system_dlkm", "vbmeta", "vendor", "vendor_boot", "vendor_dlkm"].map((n) => `IMAGES/${n}.img`)]);
/** vendor_boot.img has the first ramdisk and the kernel modules in it, so nothing but its AVB footer may differ. */
const FOOTER = "only the AVB footer";
const ENTRY = new RegExp(`^${PART_ENTRY}$`);
/** The files that the launcher and Agent access are compiled from: a change of one needs the record that it was compiled again. */
const LAUNCHER = "packages/apps/Launcher3", AGENT = "packages/apps/AwaiAgentAccess";
const COMPILED_FROM: [name: string, files: RegExp][] = [["the launcher", /^(?:android\/desktop\/mainline-generic\/itonami-launcher\/|projects\/packages\/apps\/Launcher3\/files\/)/],
  ["Agent access", /^(?:android\/desktop\/pc-ab-device\/agent-access|projects\/packages\/apps\/AwaiAgentAccess\/files)\/(?!README\.md$)/]];
const PRODUCT: Record<string, string> = { "7735hs": "lineage_Generic_x86_64_awai_ab", "vm-arm64": "lineage_Generic_arm64_awai_ab" };
const LISTS = new Set(["META/apkcerts.txt", "META/filesystem_config.txt"]);
const BUILDER = /^[-+] ro\.build\.(?:host|user)=[a-z]+$/;

const records = (c: Derived["compiled"]): Again[] => c ? [c].flat() : [];
const sourcesOf = (c: Again) => c.schema === "awai.recompiled-part.v1" ? c.sources ?? [] : [];
/** The part that has this file of the source tree, and the name of the file in the source record. */
const partOf = (target: string, path: string) => Object.values(PARTS).flatMap((p) => "sources" in p && p.product === PRODUCT[target] && path in p.sources ? [p] : [])[0];
const inputOf = (path: string): string => { const p = [LAUNCHER, AGENT].find((x) => path.startsWith(`${x}/`)); return p ? `projects/${p}/files/${path.slice(p.length + 1)}` : path; };
const digest = (v: unknown): string => createHash("sha256").update(JSON.stringify(v) ?? "").digest("hex");

/** Everything a target is built from at one commit: name -> digest. The apps have the digest of their file. */
export function inputsAt(target: string, commit: string, git: SourceHistory): Map<string, string> {
  type Part = { files?: { path?: string; source?: string; sha256?: string }[]; patches?: { patch: string }[] };
  const { notUsed: _notUsed, projects, directories, ...rest } = JSON.parse(git.text(commit, `android/desktop/manifest/source-record-${target}.json`)) as { notUsed?: unknown; projects: Record<string, Part>; directories?: Record<string, Part> };
  const out = new Map<string, string>(), sources = new Set(["android/desktop/manifest/pinned-manifest.xml", "android/desktop/mainline-generic/ab/kernel-manifest.xml"]);
  for (const [k, v] of Object.entries(rest)) out.set(`record/${k}`, digest(v));
  for (const [kind, parts] of [["projects", projects], ["directories", directories ?? {}]] as const) {
    for (const [name, { files, patches, ...other }] of Object.entries(parts)) {
      out.set(`${kind}/${name}`, digest(other));
      // The order of patches counts, so they are one input.
      if (patches) { out.set(`${kind}/${name}/patches`, digest(patches)); for (const p of patches) sources.add(p.patch); }
      for (const f of files ?? []) {
        const key = `${kind}/${name}/files/${f.path ?? f.source}`;
        if (out.has(key)) throw new Error(`${key} is named twice`);
        out.set(key, APP_INPUT.test(key) && f.sha256 ? f.sha256 : digest(f));
        if (f.source) sources.add(f.source);
      }
    }
  }
  sources.add(STAGE);
  const blobs = git.blobs(commit, [...sources, ACTIONS]);
  for (const s of sources) out.set(s, blobs.get(s) ?? "none");
  // Of this file only the program of app-layer counts: the rest changes often and writes nothing into an image.
  const body = blobs.has(ACTIONS) ? git.text(commit, ACTIONS).split(`export const ${APP_LAYER} = String.raw\``)[1]?.split("`;")[0] : undefined;
  out.set(`${ACTIONS}#${APP_LAYER}`, body ? digest(body) : "none");
  return out;
}
export function changedInputs(target: string, from: string, to: string, git: SourceHistory): { input: string; was: string; is: string }[] {
  const a = inputsAt(target, from, git), b = inputsAt(target, to, git);
  return [...new Set([...a.keys(), ...b.keys()])].sort().filter((k) => a.get(k) !== b.get(k)).map((input) => ({ input, was: a.get(input) ?? "none", is: b.get(input) ?? "none" }));
}

/** Why the record of the files compiled again does not hold: the archive, the sources, the patches, the compiler, and the proof of the run without a patch. */
function compiledReasons(c: Again, s: BuildSource, full: BuildSource, git: SourceHistory): string[] {
  const out: string[] = [], no = (t: string) => { out.push(`${s.target}: ${t}`); }, hex = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
  type Patches = Record<string, { patches?: { patch: string; sha256: string }[]; files?: { path?: string; sha256?: string }[] }>;
  const projects = (commit: string) => (JSON.parse(git.text(commit, `android/desktop/manifest/source-record-${s.target}.json`)) as { projects: Patches }).projects;
  const before = projects(full.awaiOs!), now = projects(s.awaiOs!), pins = git.text(s.awaiOs!, "android/desktop/manifest/pinned-manifest.xml");
  if (!["awai.recompiled-part.v1", "awai.patched-file.v1"].includes(c.schema) || !c.files.length || !c.projects.length && !sourcesOf(c).length) no("no record of files compiled again");
  if (c.targetFilesSha256 !== full.targetFilesSha256) no(`the files were not compiled from the archive of ${s.derived!.from}`);
  if (c.schema === "awai.patched-file.v1") {
    const [p] = c.projects, [f] = c.files, list = (x: Patches) => x[KEY_TABLE.project]?.patches?.map((y) => [y.patch, y.sha256]) ?? [];
    if (c.projects.length !== 1 || p.project !== KEY_TABLE.project || p.patch !== KEY_TABLE.patch || p.commit !== pinnedRevision(pins, p.project)) no("the keyboard table was not made from its pinned commit");
    if (c.files.length !== 1 || f.entry !== KEY_TABLE.entry || f.was !== KEY_TABLE.was || f.without !== f.was || f.sha256 !== KEY_TABLE.is) no("the record has another keyboard table");
    if (JSON.stringify(list(now)) !== JSON.stringify([...list(before), [p.patch, p.patchSha256]])) no(`${p.project} has other patches than that one`);
    else if (createHash("sha256").update(git.text(s.awaiOs!, p.patch)).digest("hex") !== p.patchSha256) no(`${p.patch} is another file`);
    return out;
  }
  for (const p of c.projects) {
    if (p.commit !== pinnedRevision(pins, p.project)) no(`${p.project} was not compiled from its pinned commit`);
    if (before[p.project]?.patches?.length) no(`${p.project} already had patches in ${s.derived!.from}`);
    if (JSON.stringify(now[p.project]?.patches?.map((x) => [x.patch, x.sha256])) !== JSON.stringify([[p.patch, p.patchSha256]])) no(`${p.project} was compiled with another patch than the source has`);
    else if (createHash("sha256").update(git.text(s.awaiOs!, p.patch)).digest("hex") !== p.patchSha256) no(`${p.patch} is another file`);
  }
  const sha = (commit: string, f: string) => createHash("sha256").update(git.text(commit, f)).digest("hex");
  for (const x of c.sources ?? []) {
    const part = partOf(s.target, x.path), of = part?.sources[x.path], project = part?.copies.find((p) => x.path.startsWith(`${p}/`));
    if (of?.source !== x.source) { no(`${x.source} is no source of a part`); continue; }
    // Where the stage step of this target edits the file, the source record has the SHA-256 of the edited one.
    const staged = now[project!]?.files?.find((f) => f.path === x.path.slice(project!.length + 1))?.sha256, text = git.text(s.awaiOs!, x.source);
    if (staged && staged !== createHash("sha256").update(of.edit ? text.replace(of.edit[0], () => of.edit![1]) : text).digest("hex")) no(`the source record has another ${x.path}`);
    if (x.was !== sha(full.awaiOs!, x.source)) no(`${s.derived!.from} had another ${x.source}`);
    else if (x.sha256 !== sha(s.awaiOs!, x.source)) no(`${x.source} is another file than the one that was compiled`);
  }
  if (!(c.sources?.length ? /\/javac$/ : /\/clang(?:\+\+)?$/).test(c.compiler.path) || !hex(c.compiler.sha256) || !(c.commands.run > 0) || !hex(c.commands.sha256)) no("the compiler or its commands are not recorded");
  if (!(c.unchanged.outputs > 0) || c.unchanged.different !== 0) no("without the patch the files were not the same as in the full build");
  for (const f of c.files) if (!ENTRY.test(f.entry) || !hex(f.was) || !hex(f.sha256) || f.without !== f.was) no(`no proof for ${f.entry}`);
  return out;
}

/** Why the differences to the full build do not show the commit; an empty list when they do. */
export function derivedReasons(s: BuildSource, source: Source, git: SourceHistory): string[] {
  const d = s.derived!, full = source(s.target, d.from), out: string[] = [], no = (t: string) => { out.push(`${s.target}: ${t}`); };
  if (!full?.awaiOs || full.derived) return [`${s.target}: ${d.from} is no full build with a shown commit`];
  if (sourceInputs(s.target, full.awaiOs, git) !== full.inputsSha256) return [`${s.target}: ${full.awaiOs.slice(0, 8)} does not hold the source that build ${d.from} was made from`];
  if (!full.targetFilesSha256 || d.referenceSha256 !== full.targetFilesSha256) no(`the comparison is not with the archive of ${d.from}`);
  if (!s.targetFilesSha256) no("no digest of its own archive");
  if (!git.isAncestor(full.awaiOs, s.awaiOs!)) no(`${s.awaiOs!.slice(0, 8)} does not come after ${full.awaiOs.slice(0, 8)}`);

  const changed = changedInputs(s.target, full.awaiOs, s.awaiOs!, git), now = inputsAt(s.target, s.awaiOs!, git), byPath = new Map(d.differences.map((x) => [x.path, x]));
  if (byPath.size !== d.differences.length) no("a file is named twice");
  const parts = records(d.compiled), compiled = new Map(parts.flatMap((c) => c.files).filter((f) => f.sha256 !== f.was).map((f) => [f.entry, f])), projects = new Set(parts.flatMap((c) => c.projects.map((p) => p.project)));
  const sources = new Set(parts.flatMap((c) => sourcesOf(c).flatMap((x) => [x.source, inputOf(x.path)])));
  for (const c of parts) out.push(...compiledReasons(c, s, full, git));
  if (new Set(parts.flatMap((c) => c.files.map((f) => f.entry))).size !== parts.reduce((n, c) => n + c.files.length, 0)) no("two records name the same file");
  for (const f of compiled.keys()) if (!byPath.has(f)) no(`${f} was compiled again and is unchanged in the image`);
  const shownBy = new Set<string>(), apps = new Set<string>();
  for (const c of changed) {
    const app = /\/awai-standard-apps\/([A-Za-z0-9]+)\.apk$/.exec(c.input);
    if (APP_INPUT.test(c.input)) { if (app) apps.add(app[1]); continue; }
    const from = COMPILED_FROM.find(([, files]) => files.test(c.input))?.[0];
    const told = d.inputs.find((i) => i.input === c.input && i.was === c.was && i.is === c.is);
    if (!told || told.why.length < 20) no(`${c.input} changed since ${d.from} and the record does not say what that does`);
    else if (/^projects\/(.+)\/patches$/.test(c.input) && parts.length && !projects.has(c.input.slice(9, -8))) no(`${c.input} changed, and that project was not compiled again`);
    else if (from && !sources.has(c.input)) no(`${c.input} changed, and ${from} was not compiled again with it`);
    else if (told.image !== null) { shownBy.add(told.image); if (!byPath.has(told.image)) no(`${c.input} should show in ${told.image}, which is unchanged`); }
  }
  const there = new Set([...byPath.keys()].map((p) => APP.exec(p)?.[1]));
  for (const a of apps) if (!there.has(a)) no(`${a}.apk changed in the source and not in the image`);
  // A line of a list may only say that an app of this image is there.
  const added = (line: string): boolean => {
    const m = /^\+ (?:name="([A-Za-z0-9]+)\.apk" certificate="PRESIGNED" private_key="" partition="(?:system|product)"|system\/product\/app\/([A-Za-z0-9]+)(?: 0 0 755|\/\2\.apk 0 0 644) capabilities=0x0)$/.exec(line);
    return !!m && apps.has(m[1] ?? m[2]) && there.has(m[1] ?? m[2]);
  };
  for (const x of d.differences) {
    const app = APP.exec(x.path)?.[1], only = (...c: string[]) => x.causes.length > 0 && x.causes.every((k) => c.includes(k.cause));
    const again = compiled.get(x.path);
    const explained = again ? x.was === again.was && x.sha256 === again.sha256
      : app ? apps.has(app) && !!x.sha256 && x.sha256 === now.get(`projects/device/mainline/generic/files/awai-standard-apps/${app}.apk`)
      : x.path.endsWith("/build.prop") ? x.causes.length > 0 && x.causes.every((k) => k.cause === NUMBER || (k.shown.length > 0 && k.shown.every((l) => BUILDER.test(l))))
      : LISTS.has(x.path) ? !!x.lines?.length && x.lines.every(added)
      : x.path === "IMAGES/vendor_boot.img" ? only(MADE) && x.causes.every((k) => k.shown.join() === FOOTER)
      : FROM_OTHERS.has(x.path) ? only(MADE)
      : shownBy.has(x.path) && only(SAME);
    if (!explained) no(`nothing explains the difference in ${x.path}`);
  }
  return out;
}

/** The build source of such an image, from the comparison. It is checked before it is given out. */
export function derivedSource(target: string, build: string, commit: string, from: string, c: Comparison, inputs: ChangedInput[], evidence: string | undefined, source: Source, git: SourceHistory, compiled?: Derived["compiled"]): BuildSource {
  if (c.schema !== "awai.target-files-comparison.v1") throw new Error("not a comparison of target-files");
  const s: BuildSource = { schema: "awai.build-source.v1", target, build, awaiOs: commit, targetFilesSha256: c.candidate.sha256, inputsSha256: sourceInputs(target, commit, git), ...(evidence ? { evidence } : {}),
    derived: { from, referenceSha256: c.reference.sha256, equal: c.equal, inputs, ...(compiled ? { compiled } : {}), differences: [
      ...c.onlyInReference.map((path) => ({ path, causes: [{ cause: "only in the full build", shown: [] }] })),
      ...c.onlyInCandidate.map((path) => ({ path, causes: [{ cause: "only in this image", shown: [] }], sha256: c.onlyInCandidateSha256?.[path] })),
      ...c.different.map((x) => records(compiled).some((p) => p.files.some((f) => f.entry === x.path)) ? { path: x.path, causes: [{ cause: "compiled again with a patch", shown: [] }], was: x.sha256?.[0], sha256: x.sha256?.[1] }
        : APP.test(x.path) ? { path: x.path, causes: [{ cause: "another app", shown: [] }], sha256: x.sha256?.[1] }
        : { path: x.path, causes: x.causes, ...(LISTS.has(x.path) ? { lines: x.detail } : {}) }),
    ] } };
  const reasons = derivedReasons(s, source, git);
  if (reasons.length) throw new Error(reasons.join("\n"));
  return s;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flag = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
  const read = (f: string) => JSON.parse(readFileSync(f, "utf8"));
  const compiled = process.argv.flatMap((a, i) => a === "--compiled" ? [read(process.argv[i + 1])] : []);
  const [target, build, commit, from, comparison] = ["--target", "--build", "--commit", "--from", "--comparison"].map(flag);
  if (process.argv[2] === "record" && target && build && commit && from && comparison) {
    try { console.log(JSON.stringify(derivedSource(target, build, commit, from, read(comparison), flag("--inputs") ? read(flag("--inputs")!) : [], flag("--evidence"), repoBuildSource, repoHistory(), compiled.length > 1 ? compiled : compiled[0]), null, 2)); }
    catch (error) { console.error((error as Error).message); process.exitCode = 1; }
  } else if (process.argv[2] === "inputs" && target && commit && from) {
    const full = repoBuildSource(target, from);
    if (!full?.awaiOs) { console.error(`${from} shows no commit`); process.exitCode = 1; }
    else console.log(JSON.stringify(changedInputs(target, full.awaiOs, commit, repoHistory()).filter((c) => !APP_INPUT.test(c.input)), null, 2));
  } else { console.error("usage: derived-source.mts inputs --target T --commit C --from FULL-BUILD | record --target T --build B --commit C --from FULL-BUILD --comparison FILE [--inputs FILE] [--compiled RECORD]... [--evidence PATH]"); process.exitCode = 2; }
}
