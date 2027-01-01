// AWAI-4861: recompile-parts on a small build of its own. Two rounds with the recorded commands, and a record only after the proof.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { BUILD_ACTIONS, STAGE_TARGET_FILES_STEP, type BuildActionSpec } from "./build-ops.mts";
import { KEY_TABLE, PART_ENTRY, PARTS } from "./recompile-parts.mts";

const spec = BUILD_ACTIONS["recompile-parts"] as BuildActionSpec, sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const step = spec.impl.kind === "hosted" ? spec.impl.step : "", LIB = "VENDOR/lib64/libminigbm_gralloc_upstream.so", MAPPER = "VENDOR/lib64/hw/mapper.minigbm_upstream.so";
const PATCH = "--- a/a.c\n+++ b/a.c\n@@ -1 +1 @@\n-red\n+blue\n";

function build(t: TestContext, over: { source?: string; archive?: string; patch?: string; writes?: boolean } = {}) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "recompile-"))); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (p: string) => path.join(dir, p), put = (p: string, text: string, mode?: number) => { mkdirSync(path.dirname(at(p)), { recursive: true }); writeFileSync(at(p), text); if (mode) chmodSync(at(p), mode); };
  const P = "external/minigbm-upstream", O = `out_x/soong/.intermediates/${P}`, CLANG = "prebuilts/clang/bin/clang";
  // The "compiler" turns the letters into capitals. A link writes what its response file names.
  put(`src/${CLANG}`, "#!/bin/sh\ntr a-z A-Z < \"$2\" > \"$4\"\n", 0o755);
  put(`src/${P}/a.c`, "red\n"); put(`src/${P}/b.c`, "same\n");
  const git = (...a: string[]) => execFileSync("git", ["-C", at(`src/${P}`), "-c", "user.name=t", "-c", "user.email=t", ...a], { encoding: "utf8" });
  git("init", "-q"); git("add", "."); git("commit", "-q", "-m", "x"); const commit = git("rev-parse", "HEAD").trim();
  if (over.source) put(`src/${P}/a.c`, over.source);
  mkdirSync(at("layer"));
  const obj = (n: string) => `${CLANG} -c ${P}/${n}.c -o ${O}/obj/${n}.o`, link = `cat $(cat ${O}/unstripped/lib.so.rsp) > ${O}/unstripped/lib.so # @${O}/unstripped/lib.so.rsp`;
  const commands = [obj("a"), obj("b"), link, `cp ${O}/unstripped/lib.so ${O}/lib.so`, `cp ${O}/obj/b.o ${O}/mapper.so`, ...(over.writes ? [`touch out_x/linked/left-${P.slice(9)}`] : []), `build_license_metadata ${P}`, "other command"];
  put("src/prebuilts/build-tools/linux-x86/bin/ninja", `#!/bin/sh\ncat "$(dirname "$2")/commands.txt"\n`, 0o755); put("commands.txt", commands.join("\n"));
  for (const [f, text] of [["obj/a.o", "RED\n"], ["obj/b.o", "SAME\n"], ["unstripped/lib.so", "RED\nSAME\n"], ["lib.so", "RED\nSAME\n"], ["mapper.so", "SAME\n"]]) put(`${O.replace("out_x", "built/out_x")}/${f}`, text);
  put("built/out_x/soong/build.x.0.ninja", `build $\n        ${O}/unstripped/lib.so: $\n        g.ld $\n        ${O}/obj/a.o $\n        ${O}/obj/b.o | ${CLANG}\n    libFlags = \n\nbuild other: phony\n`);
  for (const d of ["soong/.temp", "linked"]) mkdirSync(at(`built/out_x/${d}`), { recursive: true });
  execFileSync("python3", ["-c", "import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],'w')\nz.writestr(sys.argv[2],sys.argv[4])\nz.writestr(sys.argv[3],'SAME\\n')", at("tf.zip"), LIB, MAPPER, over.archive ?? "RED\nSAME\n"]);
  const patch = over.patch ?? PATCH, archive = sha(readFileSync(at("tf.zip")));
  writeFileSync(at("in.json"), JSON.stringify({ workdir: dir, testMode: true, procRoot: at("proc"), name: "graphics-2d", source: at("src"), layer: at("layer"), built: at("built/out_x"), targetFiles: at("tf.zip"), targetFilesSha256: archive, out: at("new"), jobs: 2,
    part: { product: "x", files: { [LIB]: `${P}/lib.so`, [MAPPER]: `${P}/mapper.so` }, projects: { [P]: { commit, patch: "a/b.patch", patchSha256: sha(patch), text: patch } } } }));
  // commands.txt lies beside out/, where part.ninja is: the fake ninja looks there.
  writeFileSync(at("step.py"), step.replace('open(out + "/part.ninja", "w")', 'shutil.copy(a["workdir"] + "/commands.txt", out); open(out + "/part.ninja", "w")'));
  const r = spawnSync("python3", [at("step.py"), at("in.json"), at("out.json")], { encoding: "utf8" });
  assert.ok(existsSync(at("out.json")), r.stderr);
  return { at, commit, archive, patch, out: JSON.parse(readFileSync(at("out.json"), "utf8")) };
}

test("the record names the archive, the commit, the patch, the compiler and the proof, and the finished build stays as it is", (t) => {
  const { at, commit, archive, patch, out } = build(t);
  assert.equal(out.ok, true, out.error);
  const { compiler, commands, ...rest } = out.record;
  assert.deepEqual(rest, { schema: "awai.recompiled-part.v1", part: "graphics-2d", targetFilesSha256: archive, projects: [{ project: "external/minigbm-upstream", commit, patch: "a/b.patch", patchSha256: sha(patch) }],
    unchanged: { outputs: 5, different: 0 }, files: [{ entry: LIB, was: sha("RED\nSAME\n"), without: sha("RED\nSAME\n"), sha256: sha("BLUE\nSAME\n") }, { entry: MAPPER, was: sha("SAME\n"), without: sha("SAME\n"), sha256: sha("SAME\n") }] });
  assert.equal(compiler.path, "prebuilts/clang/bin/clang"); assert.equal(compiler.sha256, sha(readFileSync(at("src/prebuilts/clang/bin/clang")))); assert.equal(commands.run, 5);
  assert.equal(readFileSync(at(`new/files/${LIB}`), "utf8"), "BLUE\nSAME\n");
  assert.equal(readFileSync(at("src/external/minigbm-upstream/a.c"), "utf8"), "red\n");
  assert.equal(readFileSync(at("built/out_x/soong/.intermediates/external/minigbm-upstream/lib.so"), "utf8"), "RED\nSAME\n");
  assert.ok(!existsSync(at("new/tree")));
});

test("no record when the source, the archive or the patch is another one, or when a command writes elsewhere", (t) => {
  assert.match(build(t, { source: "green\n" }).out.error, /is not commit [0-9a-f]{40}: a\.c/);
  assert.match(build(t, { archive: "OTHER\n" }).out.error, /without the patch 1 of 6 outputs are not the file of the finished build: VENDOR\/lib64\/libminigbm/);
  assert.match(build(t, { patch: PATCH.replace("-red", "-green") }).out.error, /patch/);
  assert.match(build(t, { patch: PATCH.replace("a/a.c", "a/n.c").replace("b/a.c", "b/n.c").replace("@@ -1 +1 @@\n-red\n", "@@ -0,0 +1 @@\n").replace("--- a/n.c", "--- /dev/null") }).out.error, /changes none of the files/);
  assert.match(build(t, { writes: true }).out.error, /wrote into the finished build/);
});

/** A small launcher: one Java file of this repository, a list for Kotlin with the folder in it, a jar and an app. */
function launcher(t: TestContext, over: { layer?: string; text?: string; kapt?: string; edit?: [string, string] } = {}) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "recompile-source-"))); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (p: string) => path.join(dir, p), put = (p: string, text: string, mode?: number) => { mkdirSync(path.dirname(at(p)), { recursive: true }); writeFileSync(at(p), text); if (mode) chmodSync(at(p), mode); };
  const L = "packages/apps/L", O = `out_x/soong/.intermediates/${L}/Lib/android_common`, BAR = `${L}/src/Bar.java`, APK = "SYSTEM/system_ext/priv-app/Launcher3QuickStep/Launcher3QuickStep.apk";
  put("src/prebuilts/jdk/bin/javac", "#!/bin/sh\ntr a-z A-Z < \"$1\" > \"$2\"\n", 0o755); put(`src/${L}/src/Other.java`, "other\n");
  put(`layer/${BAR}`, over.layer ?? "old pc\n");
  const list = (root: string) => `<m path="${root}/out_x/soong/a.jar"/>${over.kapt ?? ""}\n`;
  put("src/prebuilts/build-tools/linux-x86/bin/ninja", `#!/bin/sh\ncat "$(dirname "$2")/commands.txt"\n`, 0o755);
  put("commands.txt", [`echo "<m path=\\"$PWD/out_x/soong/a.jar\\"/>" > ${O}/kotlinc-build.xml`, `prebuilts/jdk/bin/javac ${BAR} ${O}/javac/L.jar.tmp && cp ${O}/javac/L.jar.tmp ${O}/javac/L.jar`, `cp ${O}/javac/L.jar ${O}/javac/L.apk`, "other command"].join("\n"));
  put(`built/${O}/kotlinc-build.xml`, list("/first/source")); put(`built/${O}/javac/L.jar`, "OLD PC\n"); put(`built/${O}/javac/L.apk`, "OLD PC\n"); mkdirSync(at("built/out_x/soong/.temp"), { recursive: true });
  execFileSync("python3", ["-c", "import sys,zipfile\nzipfile.ZipFile(sys.argv[1],'w').writestr(sys.argv[2],'OLD PC\\n')", at("tf.zip"), APK]);
  writeFileSync(at("in.json"), JSON.stringify({ workdir: dir, testMode: true, procRoot: at("proc"), name: "launcher-7735hs", source: at("src"), layer: at("layer"), built: at("built/out_x"), targetFiles: at("tf.zip"), targetFilesSha256: sha(readFileSync(at("tf.zip"))), out: at("new"), jobs: 2,
    part: { product: "x", files: { [APK]: `${L}/Lib/android_common/javac/L.apk` }, projects: {}, copies: [L], modules: [`${L}/Lib`], commands: "/Lib/android_common/", sources: { [BAR]: { source: "a/Bar.java", text: over.text ?? "new pc\n", ...(over.edit ? { edit: over.edit } : {}) } } } }));
  writeFileSync(at("step.py"), step.replace('open(out + "/part.ninja", "w")', 'shutil.copy(a["workdir"] + "/commands.txt", out); open(out + "/part.ninja", "w")'));
  const r = spawnSync("python3", [at("step.py"), at("in.json"), at("out.json")], { encoding: "utf8" });
  assert.ok(existsSync(at("out.json")), r.stderr);
  return { at, APK, BAR, out: JSON.parse(readFileSync(at("out.json"), "utf8")) };
}

test("a newer file of this repository: the record names both versions, and only the folder may differ in Kotlin's work files (AWAI-5088)", (t) => {
  const { at, APK, BAR, out } = launcher(t);
  assert.equal(out.ok, true, out.error);
  assert.deepEqual(out.record.sources, [{ path: BAR, source: "a/Bar.java", was: sha("old pc\n"), sha256: sha("new pc\n") }]);
  assert.deepEqual(out.record.unchanged, { outputs: 2, different: 0, onlyTheFolder: 1 });
  assert.deepEqual([out.record.projects, out.record.compiler.path, out.record.commands.run], [[], "prebuilts/jdk/bin/javac", 3]);
  assert.deepEqual(out.record.files, [{ entry: APK, was: sha("OLD PC\n"), without: sha("OLD PC\n"), sha256: sha("NEW PC\n") }]);
  assert.equal(readFileSync(at(`layer/${BAR}`), "utf8"), "old pc\n");
});

test("arm64: the edit of the stage step is made in the new file and taken back in the old one", (t) => {
  const { at, APK, out } = launcher(t, { edit: ["x86", "pc"], text: "new x86\n" });
  assert.equal(out.ok, true, out.error);
  assert.deepEqual([out.record.sources[0].was, out.record.sources[0].sha256], [sha("old x86\n"), sha("new x86\n")]);
  assert.equal(readFileSync(at(`new/files/${APK}`), "utf8"), "NEW PC\n");
  assert.match(launcher(t, { edit: ["x86", "pc"], text: "new\n" }).out.error, /the edit does not fit/);
});

test("no record when the layer has another file, or a work file differs in more than the folder", (t) => {
  assert.match(launcher(t, { layer: "older pc\n" }).out.error, /without the patch [34] of \d outputs are not the file/);
  assert.match(launcher(t, { kapt: "more" }).out.error, /without the patch 1 of 3 outputs are not the file of the finished build: .*kotlinc-build\.xml/);
  assert.match(launcher(t, { text: "old pc\n" }).out.error, /changes none of the files/);
});

test("the bytes of a Java object stream do not depend on where its blocks end", () => {
  const code = step.slice(step.indexOf("def joined"), step.indexOf("def source_text"));
  const out = execFileSync("python3", ["-c", `import re,zipfile,os,tempfile\n${code}
def w(root, size):
    b=b"k"*1000+b"\\0"+bytes([len(root)+6])+root.encode()+b"/a.kt!!"+b"z"*900
    f=tempfile.NamedTemporaryFile(delete=False); f.write(b"\\xac\\xed\\0\\x05")
    for i in range(0,len(b),size): c=b[i:i+size]; f.write((b"\\x7a"+len(c).to_bytes(4,"big") if len(c)>255 else b"\\x77"+bytes([len(c)]))+c)
    f.close(); return f.name
x,y=w("/one/source",1024),w("/quite/another/folder",1024)
print(without_folder(x,"/one/source")==without_folder(y,"/quite/another/folder"), without_folder(x,"/one/source")==without_folder(y,"/one/source"))
os.unlink(x); os.unlink(y)`], { encoding: "utf8" });
  assert.equal(out.trim(), "True False");
});

test("only the named files of the graphics, the launcher, Agent access and the keyboard table can come from here", () => {
  const entry = new RegExp(`^${PART_ENTRY}$`);
  for (const p of Object.values(PARTS)) for (const f of Object.keys(p.files)) assert.match(f, entry);
  assert.match(KEY_TABLE.entry, entry);
  for (const f of ["VENDOR/bin/sh", "VENDOR/apex/com.android.vndk.apex", "VENDOR/lib64/libc.so", "VENDOR/usr/keylayout/gpio-keys.kl", "VENDOR/usr/keylayout/Generic.kcm", "SYSTEM/usr/keylayout/Generic.kl", "SYSTEM/system_ext/priv-app/AwaiAgentAccess/Other.apk", "SYSTEM/lib64/libminigbm_gralloc_upstream.so", "VENDOR/lib64/../libminigbm_x.so", "SYSTEM/system_ext/priv-app/Launcher3QuickStep/Other.apk", "SYSTEM/system_ext/priv-app/SystemUI/SystemUI.apk", "SYSTEM/system_ext/priv-app/Launcher3QuickStep/oat/x86/Launcher3QuickStep.odex"]) assert.doesNotMatch(f, entry);
});

test("stage-target-files takes such a file only in place of the file it was made for", (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "part-files-"))); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (p: string) => path.join(dir, p); writeFileSync(at("lib.so"), "new"); writeFileSync(at("step.py"), STAGE_TARGET_FILES_STEP);
  execFileSync("python3", ["-c", "import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],'w')\nz.writestr(sys.argv[2],'old')\nz.writestr('META/misc_info.txt','')\nz.writestr('SYSTEM/build.prop','ro.build.version.incremental=1\\nro.build.date.utc=1\\n')", at("tf.zip"), LIB]);
  const run = (over: object, n: string) => {
    writeFileSync(at("in.json"), JSON.stringify({ workdir: dir, testMode: true, previousTargetFiles: at("tf.zip"), previousSha256: sha(readFileSync(at("tf.zip"))), tree: at(n), partFiles: [{ entry: LIB, source: at("lib.so"), sha256: sha("new"), was: sha("old"), ...over }] }));
    spawnSync("python3", [at("step.py"), at("in.json"), at("out.json")]); return JSON.parse(readFileSync(at("out.json"), "utf8"));
  };
  const good = run({}, "a"); assert.equal(good.ok, true, good.error); assert.equal(readFileSync(at(`a/${LIB}`), "utf8"), "new");
  assert.match(run({ was: sha("x") }, "b").error, /another file than this part was made for/);
  assert.match(run({ was: undefined }, "c").error, /needs the SHA-256 of the file it replaces/);
  assert.match(run({ entry: "VENDOR/bin/sh" }, "d").error, /invalid replacement VENDOR\/bin\/sh/);
});

test("the keyboard table: one pinned file with one pinned change, and nothing else (AWAI-5170)", (t) => {
  const table = BUILD_ACTIONS["patch-key-table"] as BuildActionSpec, code = table.impl.kind === "hosted" ? table.impl.step : "", patch = readFileSync(new URL(`../../../../${KEY_TABLE.patch}`, import.meta.url), "utf8");
  assert.deepEqual(patch.split("\n").filter((l) => /^[-+](?![-+])/.test(l)), ["-key 1     BACK", "+key 1     ESCAPE"]);
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "key-table-"))); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (p: string) => path.join(dir, p), P = at(`src/${KEY_TABLE.project}`), before = "a\nkey 1     BACK\nb\n", after = before.replace("BACK", "ESCAPE");
  const text = "--- a/k.kl\n+++ b/k.kl\n@@ -1,3 +1,3 @@\n a\n-key 1     BACK\n+key 1     ESCAPE\n b\n";
  mkdirSync(P, { recursive: true }); writeFileSync(path.join(P, "k.kl"), before);
  const git = (...a: string[]) => execFileSync("git", ["-C", P, "-c", "user.name=t", "-c", "user.email=t", ...a], { encoding: "utf8" });
  git("init", "-q"); git("add", "."); git("commit", "-q", "-m", "x"); const commit = git("rev-parse", "HEAD").trim();
  writeFileSync(at("step.py"), code);
  const run = (n: string, over: object = {}, image = before) => {
    execFileSync("python3", ["-c", "import sys,zipfile\nzipfile.ZipFile(sys.argv[1],'w').writestr(sys.argv[2],sys.argv[3])", at("tf.zip"), KEY_TABLE.entry, image]);
    writeFileSync(at("in.json"), JSON.stringify({ workdir: dir, testMode: true, source: at("src"), targetFiles: at("tf.zip"), targetFilesSha256: sha(readFileSync(at("tf.zip"))), out: at(n), table: { ...KEY_TABLE, path: "k.kl", commit, text, was: sha(before), is: sha(after), ...over } }));
    const r = spawnSync("python3", [at("step.py"), at("in.json"), at("out.json")], { encoding: "utf8" }); assert.ok(existsSync(at("out.json")), r.stderr); return JSON.parse(readFileSync(at("out.json"), "utf8"));
  };
  const good = run("a"); assert.equal(good.ok, true, good.error);
  assert.deepEqual(good.record.files, [{ entry: KEY_TABLE.entry, was: sha(before), without: sha(before), sha256: sha(after) }]);
  assert.deepEqual(good.record.projects, [{ project: KEY_TABLE.project, commit, patch: KEY_TABLE.patch, patchSha256: sha(text) }]);
  assert.equal(readFileSync(at(`a/files/${KEY_TABLE.entry}`), "utf8"), after); assert.equal(readFileSync(path.join(P, "k.kl"), "utf8"), before);
  assert.match(run("b", {}, "another\n").error, /the image or the pinned source has another/);
  assert.match(run("c", { text: text.replace("+key 1     ESCAPE", "+key 1     HOME") }).error, /another file than the pinned one/);
});
