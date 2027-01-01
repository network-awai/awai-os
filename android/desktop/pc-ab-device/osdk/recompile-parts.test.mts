// AWAI-4861: recompile-parts on a small build of its own. Two rounds with the recorded commands, and a record only after the proof.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { BUILD_ACTIONS, STAGE_TARGET_FILES_STEP, type BuildActionSpec } from "./build-ops.mts";
import { PART_ENTRY, PARTS } from "./recompile-parts.mts";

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

test("only the graphics files of the arm64 VM can come from here", () => {
  const entry = new RegExp(`^${PART_ENTRY}$`);
  for (const f of Object.keys(PARTS["graphics-2d"].files)) assert.match(f, entry);
  for (const f of ["VENDOR/bin/sh", "VENDOR/apex/com.android.vndk.apex", "VENDOR/lib64/libc.so", "SYSTEM/lib64/libminigbm_gralloc_upstream.so", "VENDOR/lib64/../libminigbm_x.so"]) assert.doesNotMatch(f, entry);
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
