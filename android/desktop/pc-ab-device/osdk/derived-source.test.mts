// AWAI-4953: an image that goes back to a full build shows its commit only while code explains every difference.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { repoBuildSource, repoHistory, sourceReasons, type BuildSource } from "./build-source.mts";
import { KEY_TABLE, PARTS, pinnedRevision, type PatchedFile, type RecompiledPart } from "./recompile-parts.mts";
import { changedInputs, derivedReasons, derivedSource, type Comparison } from "./derived-source.mts";
import { AWAI_4953_DECISION, computeInputsDigest, computeTotals } from "./derived-source-decision.mts";

const git = repoHistory();
const IMAGES = [["7735hs", "1796452023", "1796452002"], ["vm-arm64", "1796452024", "1796452014"]] as const;
/** The record of an image that has one. */
const one = (d: NonNullable<BuildSource["derived"]>): RecompiledPart => [d.compiled!].flat()[0];
const why = (s: BuildSource, source = repoBuildSource): string => derivedReasons(s, source, git).join("\n");
/** The recorded image with one thing changed. */
const changed = (s: BuildSource, edit: (d: NonNullable<BuildSource["derived"]>) => void): BuildSource => { const c = structuredClone(s); edit(c.derived!); return c; };

for (const [target, build, full] of IMAGES) {
  const s = repoBuildSource(target, build)!, at = (p: string) => s.derived!.differences.findIndex((x) => x.path === p);
  test(`${target} ${build}: every difference to ${full} has its reason, and the release check takes the commit`, () => {
    assert.equal(s.derived!.from, full);
    assert.equal(why(s), "");
    assert.deepEqual(sourceReasons([{ id: target, build, awaiOs: s.awaiOs }], repoBuildSource, git), []);
  });

  test(`${target} ${build}: one file without a reason is enough for a refusal`, () => {
    for (const path of ["SYSTEM/bin/sh", "SYSTEM/framework/services.jar", "VENDOR/etc/fstab.generic", "META/misc_info.txt", "IMAGES/boot.img", "IMAGES/init_boot.img", "SYSTEM/product/app/Other/Other.apk", "SYSTEM/product/app/AwaiHome/oat/x86_64/AwaiHome.odex"]) {
      for (const cause of ["no cause found", "made from other files compared here", "build number or date", "order or comments only", "only in this image", "only in the full build"]) {
        const one = changed(s, (d) => { d.differences.push({ path, causes: [{ cause, shown: ["x"] }], sha256: "0".repeat(64) }); });
        assert.equal(why(one), `${target}: nothing explains the difference in ${path}`);
        const source: typeof repoBuildSource = (t, b) => (b === build ? one : repoBuildSource(t, b));
        assert.deepEqual(sourceReasons([{ id: target, build, awaiOs: s.awaiOs }], source, git), [`${target}: nothing explains the difference in ${path}`]);
      }
    }
  });

  test(`${target} ${build}: a reason holds only for what it says`, () => {
    const home = "SYSTEM/product/app/AwaiHome/AwaiHome.apk";
    assert.match(why(changed(s, (d) => { d.differences[at(home)].sha256 = "0".repeat(64); })), /nothing explains the difference in .*AwaiHome\.apk/, "another APK than the lock of that commit names");
    assert.match(why(changed(s, (d) => { d.differences.splice(at(home), 1); })), /AwaiHome\.apk changed in the source and not in the image/);
    assert.match(why(changed(s, (d) => { d.differences[at("SYSTEM/build.prop")].causes[0].shown.push("+ ro.debuggable=1"); })), /SYSTEM\/build\.prop/);
    assert.match(why(changed(s, (d) => { d.differences[at("META/apkcerts.txt")].lines!.push('+ name="Other.apk" certificate="PRESIGNED" private_key="" partition="system"'); })), /apkcerts/);
    assert.match(why(changed(s, (d) => { d.differences[at("META/apkcerts.txt")].lines!.push('- name="AwaiHome.apk" certificate="PRESIGNED" private_key="" partition="system"'); })), /apkcerts/);
    assert.match(why(changed(s, (d) => { d.differences[at("META/filesystem_config.txt")].lines![1] = "+ system/product/app/AwaiStandardNyuryoku/AwaiStandardNyuryoku.apk 0 0 4755 capabilities=0x0"; })), /filesystem_config/);
    assert.match(why(changed(s, (d) => { d.differences[at("IMAGES/vendor_boot.img")].causes[0].shown = ["content"]; })), /vendor_boot/);
    assert.match(why(changed(s, (d) => { d.differences[at("VENDOR/etc/selinux/vendor_service_contexts")].causes = [{ cause: "source difference", shown: ["+ x"] }]; })), /vendor_service_contexts/);
    assert.match(why(changed(s, (d) => { d.differences.push(structuredClone(d.differences[0])); })), /named twice/);
  });

  test(`${target} ${build}: a changed input that is no app has to be named with both versions`, () => {
    assert.match(why(changed(s, (d) => { d.inputs.pop(); })), /changed since .* and the record does not say what that does/);
    assert.match(why(changed(s, (d) => { d.inputs[0].is = "0".repeat(40); })), /does not say what that does/);
    assert.match(why(changed(s, (d) => { d.inputs[0].why = "fine"; })), /does not say what that does/);
    assert.match(why(changed(s, (d) => { d.inputs[0].image = "SYSTEM/etc/hosts"; })), /should show in SYSTEM\/etc\/hosts, which is unchanged/);
  });

  test(`${target} ${build}: another program that writes the lists beside the apps has to be named, although no list and no app shows it`, () => {
    const stage = "android/desktop/mainline-standard-apps/stage-standard-apps.py", actions = "android/desktop/pc-ab-device/osdk/vm-arm64-actions.mts";
    const other = (over: Partial<typeof git>): string => derivedReasons(s, repoBuildSource, { ...git, ...over }).join("\n");
    const staged = other({ blobs: (c, paths) => { const m = new Map(git.blobs(c, paths)); if (c === s.awaiOs && m.has(stage)) m.set(stage, "1".repeat(40)); return m; } });
    assert.equal(staged, `${target}: ${stage} changed since ${full} and the record does not say what that does`);
    const edited = (from: string, to: string) => other({ text: (c, p) => { const t = git.text(c, p); if (p !== actions || c !== s.awaiOs) return t; assert.ok(t.includes(from)); return t.replace(from, to); } });
    assert.equal(edited("dex_preopt: { enabled: false }", "dex_preopt: { enabled: true }"), `${target}: ${actions}#APP_LAYER_BODY changed since ${full} and the record does not say what that does`);
    assert.equal(edited("/** AwaiHome.apk files", "/** The AwaiHome.apk files"), "", "the rest of that file writes nothing into an image");
  });

  test(`${target} ${build}: it goes back to a full build with a shown commit, and to that archive`, () => {
    assert.match(why(changed(s, (d) => { d.referenceSha256 = "0".repeat(64); })), /not with the archive of/);
    assert.match(why(changed(s, (d) => { d.from = build; })), /no full build with a shown commit/);
    assert.match(why(changed(s, (d) => { d.from = "1796450147"; })), /no full build with a shown commit/);
    assert.match(why(s, (t, b) => (b === full ? { ...repoBuildSource(t, b)!, inputsSha256: "0" } : repoBuildSource(t, b))), /does not hold the source that build/);
  });
}

test("a file that is gone, or an app without a digest, stops the record before it is written", () => {
  const [target, build, full] = IMAGES[0], s = repoBuildSource(target, build)!, d = s.derived!;
  const c = (over: Partial<Comparison>): Comparison => ({ schema: "awai.target-files-comparison.v1", reference: { sha256: d.referenceSha256 }, candidate: { sha256: s.targetFilesSha256! }, equal: d.equal, onlyInReference: [], onlyInCandidate: [],
    different: d.differences.map((x) => ({ path: x.path, causes: x.causes, sha256: ["", x.sha256 ?? ""], detail: x.lines ?? [] })), ...over });
  const make = (over: Partial<Comparison>) => derivedSource(target, build, s.awaiOs!, full, c(over), d.inputs, undefined, repoBuildSource, git);
  assert.equal(make({}).awaiOs, s.awaiOs);
  assert.throws(() => make({ onlyInReference: ["SYSTEM/bin/sh"] }), /nothing explains the difference in SYSTEM\/bin\/sh/);
  assert.throws(() => make({ onlyInCandidate: ["SYSTEM/product/app/Other/Other.apk"] }), /nothing explains/);
  assert.throws(() => make({ schema: "x" }), /not a comparison/);
});

test("the AWAI-4953 DesignDecision recomputes to its recorded totals, winner and digest", () => {
  const d = AWAI_4953_DECISION, totals = computeTotals(d.input);
  assert.deepEqual([computeInputsDigest(d.input), totals], [d.expectedInputsDigest, d.expectedTotals]);
  assert.equal(Object.entries(totals).sort((a, b) => b[1] - a[1])[0][0], d.expectedWinner);
});

test("files compiled again are explained by the record of that step, and by nothing else (AWAI-4861)", () => {
  const s = repoBuildSource("vm-arm64", "1796452024")!, full = repoBuildSource("vm-arm64", "1796452014")!, part = PARTS["graphics-2d"], H = (c: string) => c.repeat(64);
  const file = (f: string) => readFileSync(new URL(`../../../../${f}`, import.meta.url), "utf8"), sha = (t: string) => createHash("sha256").update(t).digest("hex");
  const record = "android/desktop/manifest/source-record-vm-arm64.json", patches = Object.entries(part.projects);
  // The source of that image with the two patches of today.
  const then: typeof git = { ...git,
    text: (c, p) => { if (c !== s.awaiOs) return git.text(c, p); if (patches.some(([, x]) => x === p)) return file(p); const t = git.text(c, p); if (p !== record) return t;
      const r = JSON.parse(t); for (const [project, patch] of patches) r.projects[project] = { patches: [{ patch, sha256: sha(file(patch)), origin: "x" }] }; return JSON.stringify(r); },
    blobs: (c, paths) => { const m = new Map(git.blobs(c, paths.filter((p) => !patches.some(([, x]) => x === p)))); if (c === s.awaiOs) for (const [, x] of patches) if (paths.includes(x)) m.set(x, "1".repeat(40)); return m; } };
  const pins = git.text(s.awaiOs!, "android/desktop/manifest/pinned-manifest.xml"), entries = Object.keys(part.files), same = "VENDOR/lib64/hw/mapper.minigbm_upstream.so";
  const compiled: RecompiledPart = { schema: "awai.recompiled-part.v1", part: "graphics-2d", targetFilesSha256: full.targetFilesSha256!,
    projects: patches.map(([project, patch]) => ({ project, commit: pinnedRevision(pins, project), patch, patchSha256: sha(file(patch)) })),
    compiler: { path: "prebuilts/clang/host/linux-x86/clang-r596125/bin/clang++", sha256: H("c") }, commands: { run: 164, sha256: H("d") }, unchanged: { outputs: 346, different: 0 },
    files: entries.map((entry) => ({ entry, was: H("a"), without: H("a"), sha256: entry === same ? H("a") : H("b") })) };
  const image = (project: string) => entries.find((e) => part.files[e as keyof typeof part.files].startsWith(`${project}/`))!;
  const good = changed(s, (d) => { d.compiled = compiled;
    for (const e of entries) if (e !== same) d.differences.push({ path: e, causes: [{ cause: "compiled again with a patch", shown: [] }], was: H("a"), sha256: H("b") });
    for (const c of changedInputs("vm-arm64", full.awaiOs!, s.awaiOs!, then)) { const p = patches.find(([q, x]) => c.input === x || c.input.startsWith(`projects/${q}`)); if (p) d.inputs.push({ ...c, image: image(p[0]), why: "the colours of a screen without 3D" }); } });
  const say = (edit: (d: NonNullable<BuildSource["derived"]>) => void) => derivedReasons(changed(good, edit), repoBuildSource, then).join("\n");
  assert.equal(say(() => {}), "");
  assert.match(say((d) => { delete d.compiled; }), /nothing explains the difference in VENDOR\/apex/);
  assert.match(say((d) => { one(d).targetFilesSha256 = H("0"); }), /not compiled from the archive of/);
  assert.match(say((d) => { one(d).projects[0].commit = "0".repeat(40); }), /not compiled from its pinned commit/);
  assert.match(say((d) => { one(d).projects[0].patchSha256 = H("0"); }), /another patch than the source has/);
  assert.match(say((d) => { one(d).projects.pop(); }), /that project was not compiled again/);
  assert.match(say((d) => { one(d).compiler.sha256 = ""; }), /compiler or its commands are not recorded/);
  assert.match(say((d) => { one(d).unchanged.different = 1; }), /without the patch the files were not the same/);
  assert.match(say((d) => { one(d).files[0].without = H("0"); }), /no proof for VENDOR/);
  assert.match(say((d) => { one(d).files[0].entry = "VENDOR/bin/sh"; }), /no proof for VENDOR\/bin\/sh/);
  assert.match(say((d) => { d.differences.at(-1)!.sha256 = H("0"); }), /nothing explains the difference in VENDOR/);
  assert.match(say((d) => { d.differences.at(-1)!.was = H("0"); }), /nothing explains the difference in VENDOR/);
  assert.match(say((d) => { d.differences.pop(); }), /compiled again and is unchanged in the image/);
  assert.match(say((d) => { d.differences.push({ path: "VENDOR/lib64/libgbm_mesa.so", causes: [{ cause: "compiled again with a patch", shown: [] }], was: H("a"), sha256: H("b") }); }), /nothing explains the difference in VENDOR\/lib64\/libgbm_mesa\.so/);
  assert.match(say((d) => { d.inputs.pop(); }), /changed since 1796452014 and the record does not say/);
});

for (const [target, build, full] of IMAGES) test(`${target} ${build}: the launcher compiled again explains its three files, and one more changed file is refused (AWAI-5088)`, () => {
  const s = repoBuildSource(target, build)!, base = repoBuildSource(target, full)!, part = PARTS[`launcher-${target}`], H = (c: string) => c.repeat(64);
  const [[path, { source: BAR }]] = Object.entries(part.sources), WORDS = "android/desktop/mainline-generic/itonami-launcher/strings.xml";
  const text = readFileSync(new URL(`../../../../${BAR}`, import.meta.url), "utf8"), sha = (x: string) => createHash("sha256").update(x).digest("hex");
  const record = `android/desktop/manifest/source-record-${target}.json`, own = `projects/packages/apps/Launcher3/files/${path.slice("packages/apps/Launcher3/".length)}`;
  const today = JSON.parse(readFileSync(new URL(`../../../../${record}`, import.meta.url), "utf8")).projects["packages/apps/Launcher3"].files.find((f: { path: string }) => own.endsWith(f.path));
  // The source of that image with the bar of today.
  const later = (also?: string, hash?: string): typeof git => ({ ...git, text: (c, p) => { if (c !== s.awaiOs || p !== BAR && p !== record) return git.text(c, p); if (p === BAR) return text;
    const r = JSON.parse(git.text(c, p)), f = r.projects["packages/apps/Launcher3"].files; f[f.findIndex((x: { path: string }) => x.path === today.path)] = hash ? { ...today, sha256: hash } : today; return JSON.stringify(r); },
    blobs: (c, paths) => { const m = new Map(git.blobs(c, paths)); if (c === s.awaiOs) for (const p of [BAR, also]) if (p && m.has(p)) m.set(p, "1".repeat(40)); return m; } });
  const entries = Object.keys(part.files), compiled: RecompiledPart = { schema: "awai.recompiled-part.v1", part: `launcher-${target}`, targetFilesSha256: base.targetFilesSha256!, projects: [],
    sources: [{ path, source: BAR, was: sha(git.text(base.awaiOs!, BAR)), sha256: sha(text) }], compiler: { path: "prebuilts/jdk/jdk21/linux-x86/bin/javac", sha256: H("c") }, commands: { run: 22, sha256: H("d") },
    unchanged: { outputs: 973, different: 0, onlyTheFolder: 949 }, files: entries.map((entry) => ({ entry, was: H("a"), without: H("a"), sha256: H("b") })) };
  const good = changed(s, (d) => { d.compiled = [...[d.compiled ?? []].flat(), compiled];
    for (const e of entries) d.differences.push({ path: e, causes: [{ cause: "compiled again with a patch", shown: [] }], was: H("a"), sha256: H("b") });
    for (const c of changedInputs(target, base.awaiOs!, s.awaiOs!, later())) if ([BAR, own].includes(c.input)) d.inputs.push({ ...c, image: entries[0], why: "the bar looks at the screen again after an unlock" }); });
  const say = (edit: (d: NonNullable<BuildSource["derived"]>, c: RecompiledPart) => void, g = later()) => derivedReasons(changed(good, (d) => edit(d, [d.compiled!].flat().at(-1)!)), repoBuildSource, g).join("\n");
  assert.equal(say(() => {}), "");
  for (const p of ["SYSTEM/system_ext/priv-app/SystemUI/SystemUI.apk", "SYSTEM/system_ext/priv-app/Launcher3QuickStep/Other.apk"])
    assert.equal(say((d) => { d.differences.push({ path: p, causes: [{ cause: "compiled again with a patch", shown: [] }], was: H("a"), sha256: H("b") }); }), `${target}: nothing explains the difference in ${p}`);
  assert.match(say((_, c) => { c.sources![0].was = H("0"); }), new RegExp(`${full} had another `));
  assert.match(say((_, c) => { c.sources![0].sha256 = H("0"); }), /is another file than the one that was compiled/);
  assert.match(say((_, c) => { c.sources![0].source = WORDS; }), /is no source of a part/);
  assert.match(say((_, c) => { c.sources = []; }), /no record of files compiled again/);
  assert.match(say((_, c) => { c.compiler.path = "prebuilts/clang/bin/clang"; }), /compiler or its commands/);
  assert.match(say((_, c) => { c.unchanged.different = 1; }), /without the patch the files were not the same/);
  assert.match(say((d) => { d.compiled = [...[d.compiled!].flat(), compiled]; }), /two records name the same file/);
  assert.match(say((d) => { d.inputs = d.inputs.filter((i) => ![BAR, own].includes(i.input)); }), /ItonamiTaskbar\.java changed since .* and the record does not say/);
  if (target === "vm-arm64") assert.match(say((d) => { const i = d.inputs.find((x) => x.input === own)!; i.is = changedInputs(target, base.awaiOs!, s.awaiOs!, later(undefined, H("0"))).find((c) => c.input === own)!.is; }, later(undefined, H("0"))), /the source record has another .*ItonamiTaskbar\.java/);
  // Another file of the launcher that changed, even when it is named.
  const g = later(WORDS), hot = changedInputs(target, base.awaiOs!, s.awaiOs!, g).find((c) => c.input === WORDS)!;
  assert.match(say((d) => { d.inputs.push({ ...hot, image: entries[0], why: "named, but not compiled again with it" }); }, g), /strings\.xml changed, and the launcher was not compiled again with it/);
});

for (const [target, build, full] of IMAGES) test(`${target} ${build}: the keyboard table and Agent access have their own records, and any other change in /vendor is refused (AWAI-5170)`, () => {
  const s = repoBuildSource(target, build)!, base = repoBuildSource(target, full)!, part = PARTS[`agent-access-${target}`], H = (c: string) => c.repeat(64), sha = (x: string) => createHash("sha256").update(x).digest("hex");
  const file = (f: string) => readFileSync(new URL(`../../../../${f}`, import.meta.url), "utf8"), record = `android/desktop/manifest/source-record-${target}.json`, java = Object.entries(part.sources), patch = file(KEY_TABLE.patch);
  const own = [KEY_TABLE.patch, `projects/${KEY_TABLE.project}/patches`, ...java.map(([, x]) => x.source)], README = "android/desktop/pc-ab-device/agent-access/README.md", WORDS = "android/desktop/pc-ab-device/agent-access/res/values/strings.xml";
  // The source of that image with the table and the two files of today.
  const later = (also?: string): typeof git => ({ ...git, text: (c, p) => { if (c !== s.awaiOs) return git.text(c, p); if (own.includes(p)) return file(p); const t = git.text(c, p); if (p !== record) return t;
    const r = JSON.parse(t); r.projects[KEY_TABLE.project].patches.push({ patch: KEY_TABLE.patch, sha256: sha(patch), origin: "x" }); return JSON.stringify(r); },
    blobs: (c, paths) => { const m = new Map(git.blobs(c, paths.filter((p) => p !== KEY_TABLE.patch))); if (c === s.awaiOs) for (const p of [...own, also]) if (p && paths.includes(p)) m.set(p, "1".repeat(40)); return m; } });
  const pins = git.text(s.awaiOs!, "android/desktop/manifest/pinned-manifest.xml"), entries = Object.keys(part.files), again = (path: string, was: string, is: string) => ({ path, causes: [{ cause: "compiled again with a patch", shown: [] }], was, sha256: is });
  const table: PatchedFile = { schema: "awai.patched-file.v1", part: KEY_TABLE.part, targetFilesSha256: base.targetFilesSha256!, projects: [{ project: KEY_TABLE.project, commit: pinnedRevision(pins, KEY_TABLE.project), patch: KEY_TABLE.patch, patchSha256: sha(patch) }],
    files: [{ entry: KEY_TABLE.entry, was: KEY_TABLE.was, without: KEY_TABLE.was, sha256: KEY_TABLE.is }] };
  const app: RecompiledPart = { schema: "awai.recompiled-part.v1", part: `agent-access-${target}`, targetFilesSha256: base.targetFilesSha256!, projects: [], sources: java.map(([path, { source }]) => ({ path, source, was: sha(git.text(base.awaiOs!, source)), sha256: sha(file(source)) })),
    compiler: { path: "prebuilts/jdk/jdk21/linux-x86/bin/javac", sha256: H("c") }, commands: { run: 15, sha256: H("d") }, unchanged: { outputs: 20, different: 0, onlyTheFolder: 0 }, files: entries.map((entry) => ({ entry, was: H("a"), without: H("a"), sha256: H("b") })) };
  const good = changed(s, (d) => { d.compiled = [...[d.compiled ?? []].flat(), app, table]; d.differences.push(again(KEY_TABLE.entry, KEY_TABLE.was, KEY_TABLE.is), ...entries.map((e) => again(e, H("a"), H("b"))));
    for (const c of changedInputs(target, base.awaiOs!, s.awaiOs!, later())) if (own.includes(c.input)) d.inputs.push({ ...c, image: c.input.includes("agent-access") ? entries[0] : KEY_TABLE.entry, why: "Esc is Esc again, and the bar says what is true" }); });
  const say = (edit: (d: NonNullable<BuildSource["derived"]>, t: PatchedFile, a: RecompiledPart) => void, g = later()) => derivedReasons(changed(good, (d) => { const c = [d.compiled!].flat(); edit(d, c.at(-1) as PatchedFile, c.at(-2) as RecompiledPart); }), repoBuildSource, g).join("\n");
  assert.equal(say(() => {}), "");
  for (const p of ["VENDOR/usr/keylayout/gpio-keys.kl", "VENDOR/etc/init/hw/init.rc", "SYSTEM/system_ext/priv-app/AwaiAgentAccess/Other.apk"]) assert.equal(say((d) => { d.differences.push(again(p, H("a"), H("b"))); }), `${target}: nothing explains the difference in ${p}`);
  assert.match(say((d, t) => { t.files[0].sha256 = H("0"); d.differences.find((x) => x.path === KEY_TABLE.entry)!.sha256 = H("0"); }), /the record has another keyboard table/);
  assert.match(say((_, t) => { t.files.push({ entry: "VENDOR/bin/sh", was: H("a"), without: H("a"), sha256: H("b") }); }), /the record has another keyboard table/);
  assert.match(say((_, t) => { t.projects[0].commit = "0".repeat(40); }), /not made from its pinned commit/);
  assert.match(say((_, t) => { t.projects[0].patchSha256 = H("0"); }), /has other patches than that one/);
  assert.match(say((d) => { d.compiled = [d.compiled!].flat().slice(0, -1); }), /that project was not compiled again[^]*nothing explains the difference in VENDOR\/usr\/keylayout/);
  assert.match(say((d) => { d.inputs = d.inputs.filter((i) => i.input !== KEY_TABLE.patch); }), /keyboard-esc\.patch changed since .* does not say/);
  assert.match(say((_, __, a) => { a.sources!.pop(); }), /LeaseOverlayService\.java changed, and Agent access was not compiled again with it/);
  const named = (f: string) => { const c = changedInputs(target, base.awaiOs!, s.awaiOs!, later(f)).find((x) => x.input === f)!; return say((d) => { d.inputs.push({ ...c, image: null, why: "named, but not compiled again with it" }); }, later(f)); };
  assert.match(named(WORDS), /strings\.xml changed, and Agent access was not compiled again with it/);
  assert.equal(named(README), "");
});
