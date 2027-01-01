import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { BuildJournal, execute, REPO_ROOT, runFunction, validate, type BuildOpsContext } from "./build-ops.mts";
import { SOURCE_PATCH_PROFILES } from "./fleet-builders.mts";
import { EVALUATION_KEYS, pcSourceInput, pcSourceRecord, proposeRecord, requireRecordedSource } from "./pc-source-compare.mts";

const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
/** The step exactly as the Function sends it. */
const sent = await (async () => {
  let program = "", user = "", input: Record<string, unknown> = {};
  const ctx = { runner: (_p: string, i: Record<string, unknown>) => { program = String(i.program); user = String(i.user); input = i.input as Record<string, unknown>; return { ok: true }; }, now: () => "2026-12-30T00:00:00.000Z" };
  await runFunction(ctx as unknown as BuildOpsContext, "compare-pc-source", {});
  return { program, user, input };
})();
/** The shared tree, the Function's default. */
const SOURCE = String(sent.input.source);

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
function repo(dir: string, files: Record<string, string>): string {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  for (const [name, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); writeFileSync(path.join(dir, name), text); }
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "x");
  return git(dir, "rev-parse", "HEAD").trim();
}
const diff = (name: string, from: string, to: string) => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n-${from}\n+${to}\n`;

test("compare-pc-source passes on pins plus recorded patches and names every other change", (t) => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "pc-source-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const clean = path.join(base, "clean");
  const a = repo(path.join(clean, "device/a"), { "f": "one\n", "g": "same\n", ".gitignore": "*.pyc\nlocal.mk\n" });
  const b = repo(path.join(clean, "device/b"), { "h": "b\n", "setup.sh.txt": "x\n" });
  const created = "diff --git a/new.c b/new.c\nnew file mode 100644\n--- /dev/null\n+++ b/new.c\n@@ -0,0 +1 @@\n+int x;\n";
  const patches: Record<string, string> = { "1.patch": diff("f", "one", "two") + created, "2.patch": diff("f", "two", "three") };
  writeFileSync(path.join(clean, "device/a/f"), "three\n"); writeFileSync(path.join(clean, "device/a/new.c"), "int x;\n"); writeFileSync(path.join(clean, "device/a/logo"), "png");
  mkdirSync(path.join(clean, "device/a/__pycache__")); writeFileSync(path.join(clean, "device/a/__pycache__/m.pyc"), "cache");
  mkdirSync(path.join(clean, "vendor/awai"), { recursive: true }); writeFileSync(path.join(clean, "vendor/awai/fw.bin"), "fw");
  mkdirSync(path.join(clean, ".repo")); symlinkSync("device/b/setup.sh.txt", path.join(clean, "setup"));
  const record = {
    projects: { "device/a": { patches: Object.entries(patches).map(([patch, text]) => ({ patch, sha256: sha(text), origin: "test" })), files: [{ path: "logo", sha256: sha("png") }] } },
    directories: { "vendor/awai": { origin: "test", files: [{ path: "fw.bin", sha256: sha("fw") }] } },
  };
  const pinnedManifest = `<manifest><project name="a" path="device/a" revision="${a}"/><project name="b" path="device/b" revision="${b}"><linkfile src="setup.sh.txt" dest="setup"/></project><project name="v" path="vendor/other" revision="${b}"/><project name="m" path="prebuilts/mac" revision="${b}" groups="notdefault,platform-darwin"/></manifest>`;
  cpSync(path.join(clean, "device/b"), path.join(clean, "vendor/other"), { recursive: true });
  let n = 0;
  const run = (change: (dir: string) => void, over: object = {}) => {
    const dir = path.join(base, `t${++n}`), work = path.join(base, `w${n}`), out = path.join(work, "out.json");
    cpSync(clean, dir, { recursive: true, verbatimSymlinks: true }); mkdirSync(work);
    change(dir);
    const state = () => git(path.join(dir, "device/a"), "status", "--porcelain") + sha(readFileSync(path.join(dir, "device/a/.git/index")));
    git(path.join(dir, "device/a"), "status"); // settles the copied index, so a write by the step would show
    const before = state();
    writeFileSync(path.join(work, "in.json"), JSON.stringify({ testMode: true, workdir: work, source: dir, record, patches, pinnedManifest, ...over }));
    const p = spawnSync("python3", ["-I", "-", path.join(work, "in.json"), out], { input: sent.program, encoding: "utf8" });
    assert.equal(p.status, 0, p.stderr);
    assert.equal(state(), before, "the source tree changed");
    const r = JSON.parse(readFileSync(out, "utf8"));
    return { r, found: (r.differences ?? []).map((d: Record<string, string>) => [[d.project, d.path].filter(Boolean).join("/"), d.why]) };
  };
  const put = (rel: string, text: string) => (dir: string) => { mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); writeFileSync(path.join(dir, rel), text); };

  const ok = run(() => {});
  assert.equal(ok.r.ok, true, ok.r.error);
  assert.deepEqual([ok.r.projects, ok.r.notOnThisHost, ok.r.compared, ok.r.recordedDirectories, ok.r.pythonCaches],
    [3, ["prebuilts/mac"], { "device/a": { files: 3, patches: 2 } }, ["vendor/awai"], 1]);

  const cases: [string, (dir: string) => void, string[][]][] = [
    ["a change in a project without patches", put("device/b/h", "edited\n"), [["device/b/h", "changed, not recorded"]]],
    ["a new file", put("device/b/sub/n", "n"), [["device/b/sub/n", "changed, not recorded"]]],
    ["a further change of a patched file", put("device/a/f", "four\n"), [["device/a/f", "differs from the recorded change"]]],
    ["a patched file set back to the pin", put("device/a/f", "one\n"), [["device/a/f", "recorded change is not in the tree"]]],
    ["a file the patches create is gone", (d) => rmSync(path.join(d, "device/a/new.c")), [["device/a/new.c", "missing"]]],
    ["a copied file with other content", put("device/a/logo", "other"), [["device/a/logo", "differs from the recorded change"]]],
    ["an ignored build input", put("device/a/local.mk", "X := 1\n"), [["device/a/local.mk", "changed, not recorded"]]],
    ["a change hidden by an index flag", (d) => { git(path.join(d, "device/b"), "update-index", "--assume-unchanged", "h"); put("device/b/h", "hidden\n")(d); }, [["device/b/h", "hidden from git status by an index flag"]]],
    ["a directory in no project", put("device/c/Android.bp", ""), [["device/c", "in no project, not recorded"]]],
    ["a file at the top", put("Android.bp", ""), [["Android.bp", "in no project, not recorded"]]],
    ["another file in a recorded directory", put("vendor/awai/x.mk", ""), [["vendor/awai/x.mk", "in no project, not recorded"]]],
    ["a local commit", (d) => { git(path.join(d, "device/b"), "commit", "-q", "--allow-empty", "-m", "y"); }, []],
  ];
  for (const [name, change, want] of cases) {
    const { r, found } = run(change);
    assert.equal(r.ok, false, name);
    if (want.length) assert.deepEqual(found, want, name); else assert.match(found[0][1], new RegExp(`pinned ${b}`), name);
    assert.equal(r.differenceCount, found.length, name);
  }
  assert.match(run(() => {}, { patches: { ...patches, "1.patch": "x" } }).r.error, /not the recorded SHA-256/);
});

test("a build's layers and binds are compared as the build sees them", (t) => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "pc-layers-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const lower = path.join(base, "lower"), layer = path.join(base, "layer"), inputs = path.join(base, "inputs"), app = path.join(base, "app");
  const write = (dir: string, rel: string, text: string) => { mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); writeFileSync(path.join(dir, rel), text); };
  const a = repo(path.join(lower, "device/a"), { f: "one\n", ".gitignore": "*.pyc\n" }), b = repo(path.join(lower, "device/b"), { h: "b\n" });
  const phone = repo(path.join(lower, "vendor/phone"), { "Android.bp": "x\n" }), kernel = repo(path.join(base, "kernel"), { Makefile: "k\n" });
  // The shared checkout has another task's patch in device/b; the layer sets it back.
  write(lower, "device/b/h", "shared patch\n"); write(layer, "device/b/h", "b\n");
  write(layer, "device/a/f", "two\n"); write(layer, "device/a/generated.mk", "X := 1\n"); write(layer, "packages/App/App.java", "class App {}\n");
  write(layer, "out/soong/x", "object"); write(app, "App.java", "class App {}\n");
  cpSync(path.join(base, "kernel"), path.join(layer, "kernel/k"), { recursive: true });
  mkdirSync(inputs); const key = execFileSync("openssl", ["genrsa", "2048"], { stdio: ["ignore", "pipe", "ignore"] }).toString(); writeFileSync(path.join(inputs, "qa-avb.pem"), key);
  const patch = diff("f", "one", "two").replace(/^diff .*\n/, ""); // some patches have no Git header
  const record = {
    emptied: ["vendor/phone"], directories: { "packages/App": { origin: "test", files: [{ path: "App.java", sha256: sha("class App {}\n") }] } },
    projects: { "device/a": { patches: [{ patch: "1.patch", sha256: sha(patch), origin: "test" }], files: [{ path: "generated.mk", sha256: sha("X := 1\n") }] } },
  };
  const project = (p: string, revision: string) => `<project name="${p}" path="${p}" revision="${revision}"/>`;
  const manifests = { pinnedManifest: `<manifest>${project("device/a", a)}${project("device/b", b)}${project("vendor/phone", phone)}</manifest>`, extraManifest: `<manifest>${project("kernel/k", kernel)}</manifest>` };
  const phoneGit = path.join(base, "phone-git"); cpSync(path.join(lower, "vendor/phone/.git"), path.join(phoneGit, ".git"), { recursive: true });
  const phoneBind = { target: "vendor/phone", source: phoneGit }, keyBind = { target: ".awai-qa-inputs", source: inputs };
  let n = 0;
  const run = (change: (dir: string) => void, over: Record<string, unknown> = {}) => {
    const work = path.join(base, `w${++n}`), own = path.join(work, "layer"); mkdirSync(work); cpSync(layer, own, { recursive: true }); change(own);
    writeFileSync(path.join(work, "in.json"), JSON.stringify({ testMode: true, workdir: work, source: lower, record, patches: { "1.patch": patch }, ...manifests,
      layers: [own], binds: [phoneBind, keyBind], hide: [], whole: true, keys: EVALUATION_KEYS, ...over }));
    const p = spawnSync("python3", ["-I", "-", path.join(work, "in.json"), path.join(work, "out.json")], { input: sent.program, encoding: "utf8" });
    assert.equal(p.status, 0, p.stderr);
    const r = JSON.parse(readFileSync(path.join(work, "out.json"), "utf8"));
    return { r, own, found: (r.differences ?? []).map((d: Record<string, string>) => [[d.project, d.path].filter(Boolean).join("/"), d.why]) };
  };
  const ok = run(() => {});
  assert.equal(ok.r.ok, true, ok.r.error);
  assert.deepEqual([ok.r.changedByLayers, ok.r.reusedOutput, ok.r.recordedDirectories], [["device/a", "device/b", "kernel/k", "vendor/phone"], [path.join(ok.own, "out")], ["packages/App"]]);
  const publicKey = execFileSync("openssl", ["pkey", "-pubout", "-outform", "DER"], { input: key });
  assert.deepEqual(ok.r.evaluationKeys, { ".awai-qa-inputs/qa-avb.pem": sha(publicKey) });
  assert.doesNotMatch(JSON.stringify(ok.r), /PRIVATE KEY/);

  const cases: [string, (dir: string) => void, string[][]][] = [
    ["a further change of a patched file", (d) => write(d, "device/a/f", "three\n"), [["device/a/f", "differs from the recorded change"]]],
    ["an old generated file", (d) => write(d, "device/a/generated.mk", "X := 0\n"), [["device/a/generated.mk", "differs from the recorded change"]]],
    // The same size and time as the pinned file: the layer's own index would call it unchanged.
    ["an unrecorded project", (d) => write(d, "device/b/h", "c\n"), [["device/b/h", "changed, not recorded"]]],
    ["the shared checkout's own patch showing through", (d) => rmSync(path.join(d, "device/b"), { recursive: true }), [["device/b/h", "changed, not recorded"]]],
    ["a directory in no project", (d) => write(d, "vendor/x/Android.bp", ""), [["vendor/x", "in no project, not recorded"]]],
    ["a file at the top", (d) => write(d, "Android.bp", ""), [["Android.bp", "in no project, not recorded"]]],
    ["another app source", (d) => write(d, "packages/App/App.java", "class B {}\n"), [["packages/App/App.java", "differs from the record"]]],
    ["a kernel at another commit", (d) => { git(path.join(d, "kernel/k"), "commit", "-q", "--allow-empty", "-m", "y"); }, []],
    ["no kernel source", (d) => rmSync(path.join(d, "kernel"), { recursive: true }), []],
  ];
  for (const [name, change, want] of cases) {
    const { r, found } = run(change);
    assert.equal(r.ok, false, name);
    if (want.length) assert.deepEqual(found, want, name); else assert.match(found[0][1], new RegExp(`pinned ${kernel}`), name);
  }
  assert.deepEqual(run(() => {}, { binds: [keyBind] }).found, [["vendor/phone/Android.bp", "this project is recorded as empty"]]);
  // A prebuilt kernel among the build inputs is not a key.
  writeFileSync(path.join(inputs, "kernel"), "bzImage");
  assert.deepEqual(run(() => {}).found, [[".awai-qa-inputs/kernel", "not an evaluation key file"]]);

  // A component build: only what its layers and binds change, and that completely. A bound app has no Git directory.
  const own = path.join(base, "a-src"); write(own, "f", "two\n"); write(own, "generated.mk", "X := 1\n"); write(own, ".gitignore", "*.pyc\n");
  const component = (over: object) => run(() => {}, { layers: [], whole: false, binds: [{ target: "device/a", source: own }, { target: "packages/App", source: app }], ...over });
  const part = component({});
  assert.equal(part.r.ok, true, part.r.error);
  assert.deepEqual([part.r.projects, part.r.changedByLayers], [1, ["device/a"]]);
  write(app, "Extra.java", "class Extra {}\n"); rmSync(path.join(own, "generated.mk"));
  assert.deepEqual(component({}).found, [["device/a/generated.mk", "missing"], ["packages/App/Extra.java", "in no project, not recorded"]]);

  // The proposed record names the files that differ; a file of this repository by its path.
  const license = readFileSync(path.join(REPO_ROOT, "android/desktop/products.json"), "utf8");
  const next = proposeRecord({ schema: "awai.pc-source-record.v1", pinnedManifestSha256: "", projects: {}, directories: {} },
    { differences: [{ project: "device/a", path: "p.json", sha256: sha(license) }, { project: "device/a", path: "g.mk", sha256: "ab" }, { project: "device/a", path: "gone" }] });
  assert.deepEqual(next.projects["device/a"].files, [{ path: "g.mk", sha256: "ab", stagedBy: "" }, { path: "p.json", source: "android/desktop/products.json" }]);
});

test("the record: patches are pinned twice, copied files equal their source, and pc-graphics applies the recorded files", () => {
  const record = pcSourceRecord(), inputs = readFileSync(path.join(REPO_ROOT, "android/desktop/manifest/manifest-inputs.sha256"), "utf8");
  const all = Object.values(record.projects).flatMap((p) => p.patches);
  for (const p of all) {
    assert.equal(sha(readFileSync(path.join(REPO_ROOT, p.patch))), p.sha256, p.patch);
    if (!p.patch.startsWith("scripts/")) assert.ok(inputs.includes(`${p.sha256}  ${p.patch}\n`), `${p.patch} is not in manifest-inputs.sha256`);
    assert.ok(p.origin.length > 10, p.patch);
  }
  for (const p of Object.values(record.projects)) for (const f of p.files ?? []) {
    assert.ok(f.source || f.origin, f.path);
    if (f.source) assert.equal(sha(readFileSync(path.join(REPO_ROOT, f.source))), f.sha256, f.path);
  }
  const { script, files } = SOURCE_PATCH_PROFILES["pc-graphics"], applier = readFileSync(path.join(REPO_ROOT, script), "utf8");
  const listed = [...applier.matchAll(/"([^"]+\.patch)", "([0-9a-f]{64})"/g)].map((m) => [`android/desktop/pc-ab-device/patches/${m[1]}`, m[2]]);
  assert.equal(listed.length, 4);
  assert.deepEqual(files, [script, ...listed.map(([f]) => f)]);
  for (const [f, digest] of listed) assert.equal(all.find((p) => p.patch === f)?.sha256, digest, f);
  assert.match(SOURCE, /\/awai-desktop-e0b6e768\/src$/);
  assert.equal(sent.user, "gad");
  assert.deepEqual(sent.input, JSON.parse(JSON.stringify(pcSourceInput(SOURCE))));
});

for (const target of ["7735hs", "vm-arm64"]) test(`the ${target} record: every patch is pinned twice and every staged file names its source or the Action that writes it`, () => {
  const record = pcSourceRecord(`source-record-${target}.json`), inputs = readFileSync(path.join(REPO_ROOT, "android/desktop/manifest/manifest-inputs.sha256"), "utf8");
  const pin = (f: string) => sha(readFileSync(path.join(REPO_ROOT, "android/desktop", f)));
  assert.equal(record.pinnedManifestSha256, pin("manifest/pinned-manifest.xml"));
  assert.equal(record.kernelManifestSha256, pin("mainline-generic/ab/kernel-manifest.xml"));
  const patches = Object.values(record.projects).flatMap((p) => p.patches ?? []);
  assert.ok(patches.length >= (target === "7735hs" ? 64 : 57));
  for (const p of patches) {
    assert.equal(sha(readFileSync(path.join(REPO_ROOT, p.patch))), p.sha256, p.patch);
    assert.ok(inputs.includes(`${p.sha256}  ${p.patch}\n`), `${p.patch} is not in manifest-inputs.sha256`);
    assert.ok(p.origin.length > 10, p.patch);
  }
  // Every patch file is taken or has a reason why not.
  const files = execFileSync("git", ["-C", REPO_ROOT, "ls-files", "--", "android/desktop/*.patch"], { encoding: "utf8" }).split("\n").filter((f) => f && !f.includes("/evidence/"));
  assert.deepEqual([...new Set([...patches.map((p) => p.patch), ...Object.keys(record.notUsed ?? {})])].filter((f) => f.startsWith("android/desktop/")).sort(), files.sort());
  for (const [f, why] of Object.entries(record.notUsed ?? {})) { assert.ok(why.length > 30, f); assert.ok(!patches.some((p) => p.patch === f), f); }
  for (const p of [...Object.values(record.projects), ...Object.values(record.directories)]) for (const f of p.files ?? []) {
    if (f.source) assert.ok(existsSync(path.join(REPO_ROOT, f.source)), f.path);
    else assert.ok(f.stagedBy && /^[0-9a-f]{64}$/.test(f.sha256 ?? ""), `${f.path} has no source and no Action`);
  }
  // The app lock of the target holds exactly the APKs of the record.
  const lock = JSON.parse(readFileSync(path.join(REPO_ROOT, `android/desktop/mainline-standard-apps/lock-${target}.json`), "utf8")) as { home: { sha256: string }; apps: { sha256: string }[] };
  const apks = record.projects["device/mainline/generic"].files!.filter((f) => f.path.endsWith(".apk"));
  assert.deepEqual(apks.map((f) => f.sha256).sort(), [lock.home, ...lock.apps].map((x) => x.sha256).sort());
});

test("the arm64 VM takes every patch of the PC product except those for PC hardware (AWAI-4878)", () => {
  const taken = (t: string) => new Set(Object.values(pcSourceRecord(`source-record-${t}.json`).projects).flatMap((p) => p.patches.map((x) => path.basename(x.patch))));
  const pc = taken("7735hs"), arm = taken("vm-arm64");
  // The colours of a screen without 3D (AWAI-4861): the PC image was built without them and has to match its commit.
  assert.deepEqual([...arm].filter((p) => !pc.has(p)).sort(), ["drm-hwcomposer-upstream-2d-send-frames.patch", "minigbm-upstream-2d-real-format.patch"]);
  assert.deepEqual([...pc].filter((p) => !arm.has(p)).sort(), ["libdrm-2.4.133-radeon.patch", "mesa-26.2.3-radeon.patch", "minigbm-upstream-radeon.patch", "virtio-common-aw-mesa-drm-labels.patch",
    "virtio-common-aw-mesa-sphal.patch", "virtio-common-awai-pc-gpu-sysfs.patch", "virtio-common-awai-pc.patch", "virtio-common-rtw89-8851be.patch"]);
});

test("apply-pc-graphics applies in order, repeats without a change, and changes nothing after a conflict", (t) => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "pc-graphics-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(path.join(base, "patches"));
  const projects = ["external/libdrm", "external/mesa", "external/minigbm-upstream", "device/virt/virtio_x86_64"];
  let text = readFileSync(path.join(REPO_ROOT, SOURCE_PATCH_PROFILES["pc-graphics"].script), "utf8"), i = 0;
  text = text.replace(/"([^"]+\.patch)", "[0-9a-f]{64}"/g, (_m, name) => {
    const file = i === 3 ? "BoardConfig.mk" : "f", body = diff(file, i === 3 ? "-DDRV_AMDGPU" : "old", `new${i++}`);
    writeFileSync(path.join(base, "patches", name), body);
    return `"${name}", "${sha(body)}"`;
  });
  writeFileSync(path.join(base, "apply.py"), text);
  const tree = (name: string, over: Record<string, string> = {}) => {
    const src = path.join(base, name);
    projects.forEach((p, k) => repo(path.join(src, p), k === 3 ? { "BoardConfig.mk": over[p] ?? "-DDRV_AMDGPU\n" } : { f: over[p] ?? "old\n" }));
    return { run: (...args: string[]) => spawnSync("python3", ["-I", path.join(base, "apply.py"), ...args, src], { encoding: "utf8" }),
      read: () => projects.map((p, k) => readFileSync(path.join(src, p, k === 3 ? "BoardConfig.mk" : "f"), "utf8").trim()) };
  };
  const ok = tree("ok");
  assert.equal(ok.run("--check").status, 0);
  assert.deepEqual(ok.read(), ["old", "old", "old", "-DDRV_AMDGPU"]);
  assert.equal(ok.run().status, 0);
  assert.deepEqual(ok.read(), ["new0", "new1", "new2", "new3"]);
  assert.equal(ok.run().stdout.match(/already applied/g)?.length, 4);
  const pinned = tree("pinned", { [projects[3]]: "-DDRV_XE\n" });
  assert.match(pinned.run().stdout, /not needed/);
  assert.deepEqual(pinned.read(), ["new0", "new1", "new2", "-DDRV_XE"]);
  const conflict = tree("conflict", { [projects[2]]: "other\n" });
  assert.equal(conflict.run().status, 1);
  assert.deepEqual(conflict.read(), ["old", "old", "other", "-DDRV_AMDGPU"]);
});

test("a build does not start on source with an unrecorded change", () => {
  const answer = (r: object) => () => r as Record<string, unknown>;
  // A component build on the shared checkout alone.
  const params = { product: "lineage_Generic_x86_64_awai_ab", lowerSource: SOURCE, targets: "Updater sysconfig_awai_updater" };
  requireRecordedSource(answer({ ok: true }), "", params, "2026-12-30T00:00:00.000Z");
  for (const r of [{ ok: false, error: "1 differences from the recorded source: external/mesa/x: changed, not recorded" }, {}]) {
    assert.throws(() => requireRecordedSource(answer(r), "", params, "2026-12-30T00:00:00.000Z"), /awai-desktop-e0b6e768\/src: /);
  }
  /** What a build with these parameters asks the build host to compare. */
  const asked = (over: object) => {
    const seen: string[] = [];
    const r = requireRecordedSource((_p, i) => { const x = i as Record<string, any>; seen.push([x.user, x.input.layers ? (x.input.whole ? "whole build" : "layers") : "shared checkout"].join(": ")); return { ok: true }; }, "", { ...params, ...over }, "2026-12-30T00:00:00.000Z");
    assert.match(String((r.awaiOs as Record<string, unknown>).commit), /^[0-9a-f]{40}$/);
    return seen;
  };
  const layer = SOURCE.replace(/awai-desktop.*/, "github/workspaces/x/upper");
  assert.deepEqual(asked({}), ["gad: shared checkout"]);
  assert.deepEqual(asked({ lowerLayers: layer }), ["gad: shared checkout", "root: layers"]);
  assert.deepEqual(asked({ binds: `packages/apps/Updater=${layer}` }), ["gad: shared checkout", "root: layers"]);
  assert.deepEqual(asked({ targets: "target-files-package otatools", lowerLayers: layer }), ["root: whole build"]);
  // The older products are the shared checkout as it is; the launcher QA tries changes that are not merged yet.
  assert.deepEqual(asked({ targets: undefined, product: "lineage_virtio_x86_64" }), ["gad: shared checkout"]);
  assert.deepEqual(asked({ targets: "droid hosttar", product: "lineage_cf_phone_x86_64", lowerLayers: layer }), ["gad: shared checkout"]);
  assert.deepEqual(asked({ targets: undefined, product: "lineage_Generic_arm64_awai_ab", lowerLayers: layer }), ["root: whole build"]);
});

test("source-build-overlay runs the check first and sends no build step when it fails", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "pc-source-build-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const layers = SOURCE.replace(/awai-desktop.*/, "github/workspaces/x");
  const run = async (runId: string, same: boolean) => {
    const sentPrograms: string[] = [];
    let clock = Date.parse("2026-12-30T00:00:00.000Z");
    const c: BuildOpsContext = { writer: { journal: new BuildJournal(path.join(dir, runId)), mirror: async () => "local:test" }, now: () => new Date((clock += 1000)).toISOString(),
      runner: (_p, i) => { sentPrograms.push(String((i as Record<string, unknown>).program)); return sentPrograms.length === 1 && !same ? { ok: false, error: "external/mesa/x: changed, not recorded" } : { ok: true }; } };
    const v = await validate(c, "source-build-overlay", { lowerSource: SOURCE, layerRoot: `${layers}/layer` }, { runId });
    assert.equal(v.decision, "allow-execute", v.reasons.join());
    const outcome = await execute(c, runId, v.receipt, "AWAI-4863").then((r) => JSON.stringify(r), (e) => String(e));
    assert.equal(sentPrograms[0], sent.program);
    return { n: sentPrograms.length, outcome };
  };
  const stopped = await run("differs", false);
  assert.equal(stopped.n, 1);
  assert.match(stopped.outcome, /external\/mesa\/x: changed, not recorded/);
  assert.equal((await run("same", true)).n, 2);
});
