// Tests for build-ops.mts (codex:osdk-build, Orca item 1336). Fakes only: no build host, no device, no key.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { MURAKUMO_PIN,
  CUTTLEFISH_DAILY_USE_QA_STEP, CUTTLEFISH_APP_CHECK_STEP, CUTTLEFISH_STORAGE_CHECK_STEP, ADD_IMG_STEP, AUDIOFX_REMOVE_ENTRIES, AVB_RELEASE_PUBLIC_KEY, DOCUMENTSUI_TARGETS, PACK_TARGET_FILES_STEP, REMOVE_BUILD_OUTPUT_STEP, productionAvbPublicKey, SOURCE_BUILD_OVERLAY_STEP, BUILD_ACTIONS, INSTALLER_PAYLOAD, BUILD_FUNCTIONS, BUILD_HOST_PROGRAMS, BuildJournal, CUTTLEFISH_BOOT_STEP, CUTTLEFISH_DEV_IMAGE_STEP, CUTTLEFISH_LAUNCHER_QA_STEP, CUTTLEFISH_MANIMANI_IPC_QA_STEP, CUTTLEFISH_PREOTA_RC_QA_STEP, CUTTLEFISH_STORE_YOTEI_QA_STEP, BUILD_RECORD_STEP, IMAGE_APK_INVENTORY_STEP, MAX_RECEIPT_AGE_MS, REPO_ROOT,
  SOURCE_REPAIRS, STAGE_TARGET_FILES_STEP, SERVICES_TARGETS, FRAMEWORK_DEFAULTS_RRO_MODULES, FRAMEWORK_DEFAULTS_RRO_TARGETS, WAGARA_RRO_MODULES, WAGARA_RRO_TARGETS, LINEAGE_SETUPWIZARD_TARGETS, CUTTLEFISH_RC148_4BUG_QA_STEP, cli, coverage, execute, loadCatalog, readPilotStore, trackedScripts, validate, type BuildOpsContext, type RecipeStepRun,
} from "./build-ops.mts";
import { LAUNCHER3_OAT_REMOVE_ENTRIES, LAUNCHER3_QUICKSTEP_TARGETS, LINEAGE_SETTINGS_PROVIDER_OAT_REMOVE_ENTRIES, LINEAGE_SETTINGS_PROVIDER_TARGETS, REMOVABLE_ENTRY, SYSTEM_APP_TARGETS } from "./build-ops.mts";
import { HOSTED_PROGRAM } from "./fleet-ops.mts";
import { cli as guardCli } from "./run-guard.mts";
import { TARGET_FILES_ENTRY_PY } from "./build-recipes.mts";
import { pilot143 } from "../../../agent-home/design/session-versions.mts";

const hex = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const REV = "0".repeat(40);
const T0 = "2026-12-19T09:00:00.000Z";

function ctx(overrides: Partial<BuildOpsContext> = {}): BuildOpsContext & { calls: unknown[] } {
  const dir = mkdtempSync(path.join(tmpdir(), "build-ops-"));
  const calls: unknown[] = [];
  let clock = Date.parse(T0);
  return {
    calls,
    writer: { journal: new BuildJournal(dir), mirror: async () => "local:test" },
    runner: (program, input, timeoutMs) => { calls.push({ program, input, timeoutMs }); return { ok: true, outSha256: "a".repeat(64) }; },
    now: () => new Date((clock += 1000)).toISOString(),
    loadTree: (rev, paths) => Buffer.from(`tree ${rev} ${paths.join(",")}`),
    runLocal: (script, argv) => { calls.push({ script, argv }); return "generated\n"; },
    writeFile: (file, data) => calls.push({ file, data }),
    fleet: async (argv) => { calls.push({ fleet: argv }); return argv[0] === "plan" ? "op-2026-12-19-0123abcd" : { state: "done", summary: "fleet ok" }; },
    ...overrides,
  };
}

test("every .py / .sh under pc-ab-device is classified, and every operation script is reached through OSDK", () => {
  const rows = loadCatalog();
  const tracked = trackedScripts();
  const listed = new Set(rows.map((r) => r.path));
  assert.deepEqual(tracked.filter((p) => !listed.has(p)), [], "build-scripts.json must list every tracked script (add a new script there)");
  // A listed path that is gone from git must be a retired (removed) script.
  assert.deepEqual(rows.filter((r) => !tracked.includes(r.path) && r.disposition !== "retired").map((r) => r.path), []);
  const cov = coverage(rows);
  assert.deepEqual(cov.direct, []);
  assert.ok(cov.afterPct >= 95, `coverage ${cov.afterPct}%`);
  for (const r of rows.filter((x) => x.disposition === "action" || x.disposition === "function")) {
    for (const name of [...String(r.reachedBy).matchAll(/(action|function):([a-z0-9-]+)/g)].map((m) => m[2])) {
      assert.ok(BUILD_ACTIONS[name] || BUILD_FUNCTIONS[name], `${r.path}: ${name} is not an Action or Function`);
    }
  }
  for (const r of rows.filter((x) => x.disposition === "other-scope")) assert.ok(r.ownerScope, `${r.path} needs its owner`);
  for (const r of rows.filter((x) => x.disposition === "retired")) assert.ok(r.reason.length > 40, `${r.path} needs a reason`);
});

test("docs switched: no direct invocation of a wrapped build script", () => {
  const docs = execFileSync("git", ["-C", REPO_ROOT, "ls-files", "--", "android/desktop/*.md", "android/desktop/**/*.md"], { encoding: "utf8" })
    .split("\n").filter((f) => f && !f.includes("/evidence/") && !/-20\d{6}\.md$/.test(f));
  const wrapped = /^\s*(python3? +\S*|\.\/)(gen-device-json|gen-installer-autorun|gen-efi-profile|build-overlay|rebuild-uki|check-ota-source|boot-default|pc-firmware|make-tf-disk|axml_home_priority|apply[a-z-]*|stage-build-candidate)\.py\b/;
  const hits: string[] = [];
  for (const f of docs) readFileSync(path.join(REPO_ROOT, f), "utf8").split("\n").forEach((l, i) => { if (wrapped.test(l)) hits.push(`${f}:${i + 1}: ${l.trim()}`); });
  assert.deepEqual(hits, []);
});

test("hosted step programs are valid Python", () => {
  for (const [name, program] of Object.entries(BUILD_HOST_PROGRAMS)) {
    execFileSync("python3", ["-I", "-c", "import ast, sys; ast.parse(sys.stdin.read())"], { input: program });
    assert.ok(program.includes("finish("), name);
  }
});

test("validate then execute a local Action: receipt binds parameters and script digest", async () => {
  const c = ctx();
  const params = { mode: "fleet", input: "android/desktop/pc-ab-device/devices/fleets/7735hs-fleet-1.json", out: "android/desktop/pc-ab-device/devices/fleets/golden/x.autorun.sh" };
  const v = await validate(c, "gen-installer-autorun", params, { runId: "gia-1", issueKey: "AWAI-4316" });
  assert.equal(v.decision, "allow-execute");
  assert.match(v.receipt, /^[0-9a-f]{64}$/);
  assert.ok(v.implementationSha256["android/desktop/pc-ab-device/gen-installer-autorun.py"]);
  await assert.rejects(execute(c, "gia-1", "f".repeat(64), "orca:1336"), /validate-receipt-missing-or-stale/);
  // A refused execute ends the run; validate again for a new receipt.
  const v2 = await validate(c, "gen-installer-autorun", params, { runId: "gia-2" });
  const r = await execute(c, "gia-2", v2.receipt, "orca:1336");
  assert.equal(r.state, "done");
  assert.deepEqual((c.calls[0] as { argv: string[] }).argv, ["--fleet", path.join(REPO_ROOT, params.input)]);
  assert.equal((c.calls[1] as { file: string }).file, path.join(REPO_ROOT, params.out));
  const run = c.writer.journal.runs().get("gia-2")!;
  assert.equal(run.state, "done");
  assert.match(String(run.evidenceSha256), /^[0-9a-f]{64}$/);
  assert.equal(c.writer.journal.runs().get("gia-1")!.state, "refused");
});

test("a receipt older than 30 minutes is refused", async () => {
  let t = Date.parse(T0);
  const c = ctx({ now: () => new Date(t).toISOString() });
  const v = await validate(c, "boot-default-missing", {}, { runId: "x-1" }).catch((e) => e);
  assert.equal((v as { decision: string }).decision, "fail-closed-block");
  const ok = await validate(c, "axml-home-priority", { input: "/tmp/in/AndroidManifest.xml", out: "/tmp/out/AndroidManifest.xml" }, { runId: "ax-1" });
  t += MAX_RECEIPT_AGE_MS + 1000;
  await assert.rejects(execute(c, "ax-1", ok.receipt, "orca:1336"), /validate-receipt-expired/);
});

test("fail closed: key material, block devices, non-pilot feeds, unknown parameters", async () => {
  const c = ctx();
  const cases: Array<[string, Record<string, string>, RegExp]> = [
    ["axml-home-priority", { input: "/tmp/release.pk8", out: "/tmp/o" }, /forbidden-value:input/],
    ["make-tf-disk", { targetFiles: "/home/gad/github/workspaces/x/tf.zip", stockDisk: "/dev/nvme0n1" }, /forbidden-value:stockDisk/],
    ["stage-build-candidate", { repoRev: REV, source: "/home/gad/github/workspaces/x/src", config: "/home/gad/github/workspaces/x/c.mk", mode: "stage", updaterFeed: "https://ota.awai.network/v1/pc/stable/Generic_x86_64/" }, /invalid-param:updaterFeed/],
    ["source-build", { source: "/home/gad/github/workspaces/x/src", sign: "true" }, /unknown-param:sign/],
    ["source-build", { source: "/srv/elsewhere/src" }, /invalid-param:source/],
    ["stage-target-files", { previousTargetFiles: "/home/gad/github/workspaces/x/a.zip", previousSha256: "a".repeat(64), tree: "/home/gad/github/workspaces/x/t", replacements: JSON.stringify([{ entry: "META/misc_info.txt", source: "/home/gad/github/workspaces/x/m", sha256: "b".repeat(64) }]) }, /invalid-param:replacements/],
    ["rebuild-uki", { repoRev: REV, base: "/home/gad/github/workspaces/x/../../etc/b.efi", baseSha256: "a".repeat(64), initrd: "/home/gad/github/workspaces/x/i", initrdSha256: "a".repeat(64), out: "/home/gad/github/workspaces/x/o.efi" }, /dotdot:base/],
  ];
  let n = 0;
  for (const [action, params, re] of cases) {
    const v = await validate(c, action, params, { runId: `bad-${(n += 1)}` });
    assert.equal(v.decision, "fail-closed-block", action);
    assert.match(v.reasons.join(","), re, action);
    await assert.rejects(execute(c, `bad-${n}`, "a".repeat(64), "orca:1336"), /NOT_VALIDATED|is refused/);
  }
  await assert.rejects(execute(c, "bad-1", "a".repeat(64), "op://vault/item"), /NOT_VALIDATED|is refused|approval/);
});

test("hosted Action: runs HOSTED_PROGRAM with the pinned tree; a different tree makes the receipt stale", async () => {
  let treeText = "tree-v1";
  const c = ctx({ loadTree: () => Buffer.from(treeText) });
  const params = { repoRev: REV, base: "/home/gad/github/workspaces/claude/u/base.efi", baseSha256: "a".repeat(64), initrd: "/home/gad/github/workspaces/claude/u/initrd", initrdSha256: "b".repeat(64), out: "/home/gad/github/workspaces/claude/u/out.efi" };
  const v = await validate(c, "rebuild-uki", params, { runId: "uki-1" });
  const r = await execute(c, "uki-1", v.receipt, "orca:1336");
  assert.equal(r.state, "done");
  const call = c.calls[0] as { program: string; input: { workdir: string; user: string; input: Record<string, unknown> } };
  assert.equal(call.program, HOSTED_PROGRAM);
  assert.match(call.input.workdir, /\/awai-fleet-ops\/op-[0-9-]+-[0-9a-f]{8}$/);
  assert.equal(call.input.user, "gad");
  assert.equal(call.input.input.treeSha256, hex("tree-v1"));
  // Two clients can make the same run id in the same second (2026-12-24: one run took over the folder of another).
  const twin = ctx({ loadTree: () => Buffer.from("other-tree") });
  await execute(twin, "uki-1", (await validate(twin, "rebuild-uki", params, { runId: "uki-1" })).receipt, "orca:1336");
  assert.notEqual((twin.calls[0] as { input: { workdir: string } }).input.workdir, call.input.workdir);
  assert.equal(call.input.input.testMode, undefined);
  const v2 = await validate(c, "rebuild-uki", params, { runId: "uki-2" });
  treeText = "tree-v2";
  await assert.rejects(execute(c, "uki-2", v2.receipt, "orca:1336"), /validate-receipt-missing-or-stale/);
});

test("fleet Action: plans and runs the fleet-ops kind, artifact as a flag", async () => {
  const c = ctx();
  const v = await validate(c, "qemu-boot-check", { raw: "/home/gad/github/workspaces/claude/r/disk.raw", sequence: "disk", artifact: "gbl-140" }, { runId: "qemu-1" });
  const r = await execute(c, "qemu-1", v.receipt, "orca:1336");
  assert.equal(r.state, "done");
  assert.equal(r.fleetOperationId, "op-2026-12-19-0123abcd");
  const [plan, run] = c.calls as Array<{ fleet: string[] }>;
  assert.deepEqual(plan.fleet.slice(0, 5), ["plan", "--kind", "vm-boot-test", "--artifact", "gbl-140"]);
  assert.ok(plan.fleet.includes("raw=/home/gad/github/workspaces/claude/r/disk.raw"));
  assert.deepEqual(run.fleet.slice(0, 3), ["run", "--operation", "op-2026-12-19-0123abcd"]);
});

test("Functions: coverage and the action list need no history; unknown Function refused", async () => {
  const cov = (await cli(["function", "coverage"], { writer: ctx().writer })) as ReturnType<typeof coverage>;
  assert.ok(cov.afterPct >= 95 && cov.beforePct < cov.afterPct);
  const list = (await cli(["actions"])) as Record<string, { replaces: string[] }>;
  assert.ok(list["stage-target-files"].replaces[0].includes("stage1NN.py"));
  await assert.rejects(cli(["function", "nope"], { writer: ctx().writer }), /nope/);
});

// ------------------------------------------------------------------------------- hosted steps, run locally

function runStep(program: string, input: Record<string, unknown>) {
  const dir = mkdtempSync(path.join(tmpdir(), "build-step-"));
  const step = path.join(dir, "step.py"), given = path.join(dir, "input.json"), out = path.join(dir, "result.json");
  writeFileSync(step, program);
  writeFileSync(given, JSON.stringify({ workdir: dir, testMode: true, ...input }));
  execFileSync("python3", ["-I", step, given, out], { timeout: 60_000 });
  return JSON.parse(readFileSync(out, "utf8")) as Record<string, unknown>;
}

function zipOf(file: string, entries: Record<string, string>) {
  execFileSync("python3", ["-I", "-c", `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as z:
    for k, v in json.loads(sys.argv[2]).items(): z.writestr(k, v)
`, file, JSON.stringify(entries)]);
}

test("stage-target-files and add-img-to-target-files: derive an RC tree, rebuild images, pack", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rc-"));
  const prev = path.join(dir, "prev.zip");
  zipOf(prev, {
    "SYSTEM/build.prop": "ro.build.version.incremental=1796450139\nro.build.fingerprint=a/b/c:16/X/1796450139:user/release-keys\nro.other=1796450139\n",
    "VENDOR/build.prop": "ro.vendor.build.fingerprint=a/b/c:16/X/1796450139:user/release-keys\n",
    "PRODUCT/app/Home/Home.apk": "old-apk",
    "META/misc_info.txt": "x=1\n",
    "IMAGES/system.img": "stale",
  });
  const apk = path.join(dir, "Home.apk");
  writeFileSync(apk, "new-apk");
  const tree = path.join(dir, "tree");
  const staged = runStep(STAGE_TARGET_FILES_STEP, {
    previousTargetFiles: prev, previousSha256: hex(readFileSync(prev)), tree, incremental: "1796450140",
    replacements: [{ entry: "PRODUCT/app/Home/Home.apk", source: apk, sha256: hex("new-apk") }],
  });
  assert.equal(staged.ok, true, String(staged.error));
  assert.equal(staged.imagesDropped, 1, "the previous RC's images are left out; add-img rebuilds them");
  assert.equal(existsSync(path.join(tree, "IMAGES")), false);
  assert.equal(readFileSync(path.join(tree, "PRODUCT/app/Home/Home.apk"), "utf8"), "new-apk");
  const sys = readFileSync(path.join(tree, "SYSTEM/build.prop"), "utf8");
  assert.match(sys, /incremental=1796450140/);
  assert.match(sys, /:16\/X\/1796450140:user/);
  assert.match(sys, /ro\.other=1796450139/, "only build identity keys change");
  assert.match(readFileSync(path.join(tree, "VENDOR/build.prop"), "utf8"), /1796450140/);

  const again = runStep(STAGE_TARGET_FILES_STEP, { previousTargetFiles: prev, previousSha256: hex(readFileSync(prev)), tree, replacements: [] });
  assert.equal(again.ok, false);
  const lower = runStep(STAGE_TARGET_FILES_STEP, { previousTargetFiles: prev, previousSha256: hex(readFileSync(prev)), tree: path.join(dir, "t2"), incremental: "1", replacements: [] });
  assert.match(String(lower.error), /larger number/);

  const otatools = path.join(dir, "otatools");
  mkdirSync(path.join(otatools, "bin"), { recursive: true });
  const tool = path.join(otatools, "bin/add_img_to_target_files");
  writeFileSync(tool, `#!/usr/bin/env python3
import os, shutil, sys
t = sys.argv[-1]
if os.path.isdir(os.path.join(t, "IMAGES")):
    sys.exit("target_files appears to already contain images.")  # as the real tool does
os.makedirs(os.path.join(t, "IMAGES"))
open(os.path.join(t, "IMAGES/system.img"), "w").write(open(os.path.join(t, "PRODUCT/app/Home/Home.apk")).read())
`);
  chmodSync(tool, 0o755);
  const outZip = path.join(dir, "rc140-target_files.zip");
  const packed = runStep(ADD_IMG_STEP, { tree, otatools, outZip });
  assert.equal(packed.ok, true, String(packed.error ?? packed.logTail));
  assert.equal((packed.images as Record<string, string>)["system.img"], hex("new-apk"));
  assert.equal(packed.outZipSha256, hex(readFileSync(outZip)));
  const repack = runStep(ADD_IMG_STEP, { tree, otatools, outZip });
  assert.match(String(repack.error), /already exists/);
});

test("stage-target-files previousTree preserves symlinks, empty dirs, boot images, and pack-target-files preserves symlinks", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rctree-"));
  const donor = path.join(dir, "donor");
  mkdirSync(path.join(donor, "SYSTEM/bin"), { recursive: true });
  mkdirSync(path.join(donor, "SYSTEM/system_ext/priv-app/Updater"), { recursive: true });
  mkdirSync(path.join(donor, "BOOT/RAMDISK/dev"), { recursive: true });
  mkdirSync(path.join(donor, "META"), { recursive: true });
  mkdirSync(path.join(donor, "IMAGES"), { recursive: true });
  writeFileSync(path.join(donor, "SYSTEM/bin/toybox"), "tb");
  execFileSync("ln", ["-s", "toybox", path.join(donor, "SYSTEM/bin/sh")]);
  writeFileSync(path.join(donor, "SYSTEM/system_ext/priv-app/Updater/Updater.apk"), "old-upd");
  writeFileSync(path.join(donor, "SYSTEM/build.prop"), "ro.build.version.incremental=1796450143\nro.build.fingerprint=a/b/c:17/X/1796450143:user/release-keys\n");
  writeFileSync(path.join(donor, "META/misc_info.txt"), "avb_system_add_hashtree_footer_args=--prop f:a/b/c:17/X/1796450143:user/release-keys\n");
  writeFileSync(path.join(donor, "IMAGES/boot.img"), "boot-bytes");
  writeFileSync(path.join(donor, "IMAGES/vendor_boot.img"), "vboot-bytes");
  writeFileSync(path.join(donor, "IMAGES/system.img"), "stale-sys");
  const newApk = path.join(dir, "Updater-new.apk");
  writeFileSync(newApk, "new-upd");
  const tree = path.join(dir, "staged");
  const staged = runStep(STAGE_TARGET_FILES_STEP, {
    previousTree: donor, previousBootSha256: hex("boot-bytes"), tree, incremental: "1796450904",
    replacements: [{ entry: "SYSTEM/system_ext/priv-app/Updater/Updater.apk", source: newApk, sha256: hex("new-upd") }],
  });
  assert.equal(staged.ok, true, String(staged.error));
  assert.equal(staged.symlinks, 1);
  assert.deepEqual(staged.imagesPreserved, ["boot.img", "vendor_boot.img"]);
  assert.equal(staged.imagesDropped, 1);
  assert.equal(existsSync(path.join(tree, "BOOT/RAMDISK/dev")), true);
  assert.equal(existsSync(path.join(tree, "IMAGES/system.img")), false);
  assert.equal(readFileSync(path.join(tree, "IMAGES/boot.img"), "utf8"), "boot-bytes");
  assert.match(readFileSync(path.join(tree, "META/misc_info.txt"), "utf8"), /1796450904:user\/release-keys/);

  const otatools = path.join(dir, "otatools");
  mkdirSync(path.join(otatools, "bin"), { recursive: true });
  const tool = path.join(otatools, "bin/add_img_to_target_files");
  writeFileSync(tool, `#!/usr/bin/env python3
import os, sys
assert sys.argv[1] == "--add_missing", sys.argv
t = sys.argv[2]
open(os.path.join(t, "IMAGES/system.img"), "w").write("new-sys")
`);
  chmodSync(tool, 0o755);
  const outZip = path.join(dir, "out.zip");
  const packed = runStep(ADD_IMG_STEP, { tree, otatools, outZip });
  assert.equal(packed.ok, true, String(packed.error ?? packed.logTail));
  const check = execFileSync("python3", ["-I", "-c", `
import stat, zipfile, sys
with zipfile.ZipFile(sys.argv[1]) as z:
    info = z.getinfo("SYSTEM/bin/sh")
    assert stat.S_ISLNK(info.external_attr >> 16), oct(info.external_attr >> 16)
    assert z.read("SYSTEM/bin/sh") == b"toybox"
    assert "BOOT/RAMDISK/dev/" in z.namelist()
print("ok")
`, outZip], { encoding: "utf8" }).trim();
  assert.equal(check, "ok");
  const c = ctx();
  assert.equal((await validate(c, "stage-target-files", {
    previousTree: "/home/gad/github/workspaces/x/donor", previousBootSha256: "a".repeat(64),
    tree: "/home/gad/github/workspaces/x/new",
  }, { runId: "st-tree" })).decision, "allow-execute");
  assert.equal((await validate(c, "stage-target-files", {
    previousTargetFiles: "/home/gad/github/workspaces/x/a.zip", previousSha256: "a".repeat(64),
    previousTree: "/home/gad/github/workspaces/x/donor", previousBootSha256: "a".repeat(64),
    tree: "/home/gad/github/workspaces/x/new",
  }, { runId: "st-both" })).decision, "fail-closed-block");
});

/** Host taps of one Cuttlefish instance, as /sys/class/net shows them on gad. */
function fakeTaps(root: string, inst: number, carrier = "0") {
  for (const kind of ["mtap", "etap", "wtap"]) {
    const d = path.join(root, `cvd-${kind}-${String(inst).padStart(2, "0")}`);
    mkdirSync(d, { recursive: true });
    writeFileSync(path.join(d, "carrier"), carrier + "\n");
  }
  return root;
}

test("cuttlefish-dev-image: rebuilds only the changed partition, replaces an app whole, and refuses other inputs", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cfimg-"));
  const [base, host] = [path.join(dir, "base"), path.join(dir, "host")];
  mkdirSync(base); mkdirSync(path.join(host, "bin"), { recursive: true });
  // The fake image is a tar of its tree; the fake tools pack, unpack and record what lpadd was asked to replace.
  const tool = (name: string, body: string) => { const f = path.join(host, "bin", name); writeFileSync(f, `#!/usr/bin/env python3\nimport os, sys, tarfile\n${body}`); chmodSync(f, 0o755); return f; };
  tool("fsck.erofs", `d = [x for x in sys.argv if x.startswith("--extract=")][0][10:]; os.makedirs(d); tarfile.open(sys.argv[-1]).extractall(d, filter="data")\n`);
  const mkfs = tool("mkfs.erofs", `t = tarfile.open(sys.argv[-2], "w"); t.add(sys.argv[-1], "."); t.close()\n`);
  tool("lpadd", `open(sys.argv[2], "a").write(sys.argv[3] + " " + sys.argv[4] + "\\n"); os.link(sys.argv[5], ${JSON.stringify(path.join(dir, "installed.tar"))})\n`);
  const tree = path.join(dir, "product");
  mkdirSync(path.join(tree, "app/AwaiHome/oat"), { recursive: true }); mkdirSync(path.join(tree, "etc"));
  writeFileSync(path.join(tree, "app/AwaiHome/AwaiHome.apk"), "old"); writeFileSync(path.join(tree, "app/AwaiHome/oat/x.odex"), "old code");
  const prop = (tags: string) => writeFileSync(path.join(tree, "etc/build.prop"), `ro.product.build.tags=${tags}\nro.lineagelegal.url=https://x\nkeep=1\n`);
  const pack = () => execFileSync("tar", ["-cf", path.join(base, "product.img"), "-C", tree, "."]);
  prop("test-keys"); pack();
  for (const n of ["super.img", "userdata.img", "boot.img", "super.img.lock"]) writeFileSync(path.join(base, n), n === "super.img" ? "" : n);
  writeFileSync(path.join(base, "vbmeta.img"), Buffer.concat([Buffer.from("AVB0"), Buffer.alloc(252)]));
  const apk = path.join(dir, "new.apk"); writeFileSync(apk, "new home");
  const input = { baseImages: base, hostPackage: host, mkfsErofs: mkfs, superGroup: "g_a", minFreeGiB: 0, productProps: { "ro.lineagelegal.url": "", "remote_provisioning.hostname": "" },
    entries: [{ entry: "product/app/AwaiHome/AwaiHome.apk", source: apk, sha256: hex("new home") }] };
  const r = runStep(CUTTLEFISH_DEV_IMAGE_STEP, { ...input, out: path.join(dir, "out") });
  assert.equal(r.ok, true, String(r.error));
  assert.equal(r.releaseImage, false);
  const images = path.join(dir, "out/images");
  assert.deepEqual(readdirSync(images).sort(), ["boot.img", "super.img", "userdata.img", "vbmeta.img"]);
  assert.equal(readFileSync(path.join(images, "super.img"), "utf8"), "product_a g_a\n");
  assert.equal(readFileSync(path.join(base, "super.img"), "utf8"), "", "the base image stays as it was");
  assert.equal(readFileSync(path.join(images, "vbmeta.img"))[123], 1);
  const installed = path.join(dir, "installed"); mkdirSync(installed);
  execFileSync("tar", ["-xf", path.join(dir, "installed.tar"), "-C", installed]);
  assert.deepEqual(readdirSync(path.join(installed, "app/AwaiHome")), ["AwaiHome.apk"], "old precompiled code is gone");
  assert.equal(readFileSync(path.join(installed, "app/AwaiHome/AwaiHome.apk"), "utf8"), "new home");
  assert.equal(readFileSync(path.join(installed, "etc/build.prop"), "utf8"), "ro.product.build.tags=test-keys\nkeep=1\n");
  const report = r.report as { entries: Record<string, { fileBytes: number }>; partitions: Record<string, { beforeBytes: number }> };
  assert.equal(report.entries["product/app/AwaiHome/AwaiHome.apk"].fileBytes, 8);
  assert.deepEqual(Object.keys(report.partitions), ["product"]);

  const refuse = (change: Record<string, unknown>, out: string) => String(runStep(CUTTLEFISH_DEV_IMAGE_STEP, { ...input, out: path.join(dir, out), ...change }).error);
  assert.match(refuse({}, "out"), /already exists/);
  assert.match(refuse({ entries: [{ ...input.entries[0], sha256: "0".repeat(64) }] }, "o2"), /digest mismatch/);
  assert.match(refuse({ entries: [{ ...input.entries[0], entry: "product/bin/sh" }] }, "o3"), /entry not allowed/);
  assert.match(refuse({ productProps: { "sys.usb.config": "adb" } }, "o4"), /property not allowed/);
  prop("release-keys"); pack();
  assert.match(refuse({}, "o5"), /not a test-keys build/);
  const c = ctx(), g = "/home/gad/github/workspaces/x/";
  const ok = { baseImages: `${g}images`, hostPackage: `${g}host`, mkfsErofs: `${g}mkfs.erofs`, out: `${g}dev`, entries: "[]" };
  assert.equal((await validate(c, "cuttlefish-dev-image", ok, { runId: "dev-1" })).decision, "allow-execute");
  assert.equal((await validate(c, "cuttlefish-dev-image", { ...ok, out: "/dev/sda" }, { runId: "dev-2" })).decision, "fail-closed-block");
});

test("cuttlefish-boot-check: boots, stops and removes its runtime directory", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cvd-"));
  const host = path.join(dir, "host");
  mkdirSync(path.join(host, "bin"), { recursive: true });
  writeFileSync(path.join(host, "bin/launch_cvd"), `#!/usr/bin/env python3
import os, sys
n = [x.split("=")[1] for x in sys.argv if x.startswith("--base_instance_num=")][0]
d = os.path.join(os.environ["HOME"], "cuttlefish/instances/cvd-" + n + "/logs"); os.makedirs(d)
open(os.path.join(d, "launcher.log"), "w").write("VIRTUAL_DEVICE_BOOT_COMPLETED\\n")
`);
  writeFileSync(path.join(host, "bin/stop_cvd"), "#!/usr/bin/env python3\n");
  chmodSync(path.join(host, "bin/launch_cvd"), 0o755);
  chmodSync(path.join(host, "bin/stop_cvd"), 0o755);
  const shm = path.join(dir, "shm");
  mkdirSync(shm);
  const r = runStep(CUTTLEFISH_BOOT_STEP, { hostPackage: host, images: dir, runTag: "t1", timeoutSec: 30, shmRoot: shm, baseInstanceNum: "7", flags: ["--daemon"], netRoot: fakeTaps(path.join(dir, "net"), 7) });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.runtimeRemoved, true);
  assert.equal(existsSync(path.join(shm, "awai-build-t1")), false);
});

test("cuttlefish-boot-check refuses an instance whose adb port already listens (another session's Cuttlefish)", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cvd-"));
  const shm = path.join(dir, "shm");
  mkdirSync(shm);
  const srv = createServer().listen(6519 + 9, "127.0.0.1");
  await once(srv, "listening");
  try {
    const r = runStep(CUTTLEFISH_BOOT_STEP, { hostPackage: dir, images: dir, runTag: "t2", timeoutSec: 30, shmRoot: shm, baseInstanceNum: "9", flags: [] });
    assert.equal(r.ok, false);
    assert.match(String(r.error), /instance 9 is in use/);
    assert.equal(existsSync(path.join(shm, "awai-build-t2")), false);
  } finally { srv.close(); }
});

test("cuttlefish-daily-use-qa: checks the staged Home, counts missing-disclosure lines and app starts, refuses a wrong digest", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cfdaily-"));
  const host = path.join(dir, "host");
  mkdirSync(path.join(host, "bin"), { recursive: true });
  writeFileSync(path.join(host, "bin/launch_cvd"), "#!/usr/bin/env python3\n");
  writeFileSync(path.join(host, "bin/stop_cvd"), "#!/usr/bin/env python3\n");
  const fakeAdb = (bad: boolean, locked = "0") => writeFileSync(path.join(host, "bin/adb"), `#!/usr/bin/env python3
import sys
BAD = ${bad ? "True" : "False"}
args = sys.argv[1:]
if args[:1] == ["-s"]: args = args[2:]
if args[:1] == ["exec-out"]: sys.stdout.buffer.write(b"\\x89PNG fake"); sys.exit(0)
if args[:1] != ["shell"]: sys.exit(0)
c = args[1]
if "topResumedActivity" in c: print("topResumedActivity=ActivityRecord{1 u0 network.awai.home/.MainActivity t1}")
elif c.startswith("cmd package query-activities"): print("1 activities found:\\n  network.awai.home/.MainActivity\\n")
elif c.startswith("am start -W -n"): print("Status: ok\\nTotalTime: 321\\nComplete")
elif c.startswith("logcat -b crash"): print("FATAL EXCEPTION: main\\nProcess: network.awai.home, PID: 1" if BAD else "FATAL EXCEPTION: main\\nProcess: com.example.other, PID: 9")
elif c.startswith("logcat -d"): print("ANR in com.example.other\\n" + ("chromium: missing-disclosure network.awai.home\\nok" if BAD else "ok"))
else: print({"getprop sys.boot_completed": "1", "getprop persist.sys.timezone": "GMT", "pidof network.awai.home": "42", "cmd uimode night": "Night mode: yes",
  "cmd locale get-device-locale": "ja-JP", "dumpsys trust | grep deviceLocked": "deviceLocked=${locked}", "cmd role get-role-holders --user 0 android.app.role.HOME": "network.awai.home",
  "cat /data/local/tmp/awai-qa.xml": '<hierarchy><node text="Open Awai" bounds="[0,0][10,10]"/></hierarchy>'}.get(c, ""))
`);
  fakeAdb(false);
  for (const b of ["launch_cvd", "stop_cvd", "adb"]) chmodSync(path.join(host, "bin", b), 0o755);
  const shm = path.join(dir, "shm"); mkdirSync(shm);
  const apk = path.join(dir, "home.apk"); writeFileSync(apk, "home");
  const base = { hostPackage: host, images: dir, runTag: "d1", timeoutSec: 30, soakSec: 0, shmRoot: shm, baseInstanceNum: "8", flags: ["--daemon"],
    netRoot: fakeTaps(path.join(dir, "net"), 8), setupRestart: false, homeApk: apk, homeSha256: hex("home") };
  const r = runStep(CUTTLEFISH_DAILY_USE_QA_STEP, { ...base, evidence: path.join(dir, "ev") });
  assert.equal(r.ok, true, JSON.stringify(r));
  const k = r.checks as Record<string, any>;
  assert.equal(k.homeIsTop, true);
  assert.deepEqual(k.rebootPersistence, { language: true, night: true, homeRole: true });
  assert.equal(k.timezoneFollowsLanguage, false);
  assert.deepEqual([k.unlockedAfterRestart, k.setupTaps], [true, ["Open Awai"]]);
  assert.deepEqual(k.apps, [{ app: "network.awai.home/.MainActivity", totalMs: 321, resumed: true }]);
  assert.deepEqual([k.soak.trips, k.soak.returnsToHome, k.soak.homePidStable, k.soak.fatalExceptions, k.soak.homeFatal, k.soak.missingDisclosureLines.length], [1, 1, true, 1, 0, 0]);
  assert.deepEqual([k.problems, k.soak.anrIn], [[], ["com.example.other"]]);
  assert.equal(r.runtimeRemoved, true);
  // A crash of Home or a refused descriptor is not a pass, and a device that stayed locked measured nothing.
  fakeAdb(true);
  const broken = runStep(CUTTLEFISH_DAILY_USE_QA_STEP, { ...base, runTag: "d3", evidence: path.join(dir, "ev3") });
  assert.equal(broken.ok, false);
  assert.deepEqual((broken.checks as Record<string, any>).problems, ["home-crashed", "missing-disclosure"]);
  fakeAdb(false, "1");
  const locked = runStep(CUTTLEFISH_DAILY_USE_QA_STEP, { ...base, runTag: "d4", evidence: path.join(dir, "ev4") });
  assert.equal(locked.ok, false);
  assert.match(String(locked.error), /stayed locked/);
  fakeAdb(false);
  assert.match(String(runStep(CUTTLEFISH_DAILY_USE_QA_STEP, { ...base, runTag: "d2", homeSha256: hex("other"), evidence: path.join(dir, "ev2") }).error), /homeApk does not match/);
  const c = ctx();
  const W = "/home/gad/github/workspaces/x/";
  const ok = { hostPackage: W + "host", images: W + "images", evidence: W + "ev", homeApk: W + "h.apk", homeSha256: hex("home"), runTag: "d1", baseInstanceNum: "9" };
  assert.equal((await validate(c, "cuttlefish-daily-use-qa", ok)).decision, "allow-execute");
  for (const bad of [{ homeApk: "/tmp/h.apk" }, { homeSha256: "x" }, { soakSec: "1; id" }]) {
    assert.equal((await validate(c, "cuttlefish-daily-use-qa", { ...ok, ...bad })).decision, "fail-closed-block", JSON.stringify(bad));
  }
});

test("cuttlefish-app-check: installs, uses, force-stops once the save is shown and finds the data again; one app's failure stays in its own result", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cfapp-"));
  const host = path.join(dir, "host");
  mkdirSync(path.join(host, "bin"), { recursive: true });
  for (const b of ["launch_cvd", "stop_cvd"]) writeFileSync(path.join(host, "bin", b), "#!/usr/bin/env python3\n");
  // A fake device: "good" keeps its note over a forced stop, "loses" does not, "noisy" sends bytes it did not declare.
  writeFileSync(path.join(host, "bin/adb"), `#!/usr/bin/env python3
import json, os, sys
state = os.path.join(${JSON.stringify(dir)}, "state.json")
s = json.load(open(state)) if os.path.exists(state) else {"top": "", "saved": {}, "log": []}
args = sys.argv[1:]
if args[:1] == ["-s"]: args = args[2:]
if args[:1] == ["exec-out"]: sys.stdout.buffer.write(b"\\x89PNG fake"); sys.exit(0)
if args[:1] == ["install"]: print("Success"); sys.exit(0)
if args[:1] == ["pull"] and args[1].endswith("awai-net-log.json"):
    # "page" asks one server at each start, and the second time what was typed goes along. "early" writes no log.
    import base64
    if "early" in args[1]: sys.exit(1)
    said = b"GET /v1 " + (base64.b64encode(b"x my note") if args[2].endswith("again-net-log.json") else b"") + b" HTTP/1.1"
    ev = [{"type": 1, "source": {"id": 5}, "params": {"url": "https://forms.example/v1/pages/abc?alt=proto", "method": "GET"}}, {"type": 2, "source": {"id": 6}, "params": {"host": "https://forms.example"}}, {"type": 3, "source": {"id": 7}, "params": {"bytes": base64.b64encode(said).decode()}}] if "page" in args[1] else []
    open(args[2], "w").write(json.dumps({"constants": {"logEventTypes": {"URL_REQUEST_START_JOB": 1, "HOST_RESOLVER_MANAGER_REQUEST": 2, "SSL_SOCKET_BYTES_SENT": 3}, "netError": {}}})[:-1] + ',\\n"events": [' + ",\\n".join(map(json.dumps, ev)) + "]}\\n"); sys.exit(0)
if args[:1] == ["pull"]:
    # Two TLS hellos: one to the address "noisy" has open (10.1.2.3), one of another app (10.9.9.9).
    be = lambda v: v.to_bytes(2, "big")
    pkt = lambda dst, name: bytes(20) + b"\\x45" + bytes(15) + bytes(dst) + bytes(20) + b"\\x00\\x00" + be(len(name) + 5) + be(len(name) + 3) + b"\\x00" + be(len(name)) + name + b"\\x00\\x17"
    rec = lambda b: bytes(8) + len(b).to_bytes(4, "little") * 2 + b
    open(args[2], "wb").write(bytes(20) + (276).to_bytes(4, "little") + rec(pkt([10, 1, 2, 3], b"example.com")) + rec(pkt([10, 9, 9, 9], b"other.example"))); sys.exit(0)
if args[:1] != ["shell"]: sys.exit(0)
c = args[1]; P = ["network.awai.good", "network.awai.loses", "network.awai.noisy", "network.awai.arm", "network.awai.silent", "network.awai.early", "network.awai.leaks", "network.awai.page", "network.awai.quiet"]
s["log"].append(c)
if c.startswith("am start -W -n"): s["top"] = c.split()[4].strip("'").split("/")[0]; print("TotalTime: 300")
elif c.startswith("am force-stop"):
    if "loses" in c: s["saved"].pop("network.awai.loses", None)
elif c.startswith("input tap"): s["saved"][s["top"]] = True
elif "topResumedActivity" in c: print("topResumedActivity=" + s["top"] + "/.MainActivity")
elif c.startswith("dumpsys package"): print("appId=%d versionCode=7 android.permission.INTERNET" % (10100 + P.index(c.split()[-1])))
elif c.startswith("cmd package query-activities"): print("\\n".join("  %s/.MainActivity" % p for p in P))
elif c.startswith("logcat -b crash -d") and "arm" in s["top"]: print("Process: network.awai.arm, PID: 1")
elif c == "dumpsys netstats": print("mAppUidStatsMap:" + "".join("\\n  %d %d 2 3 4" % (u, s["log"].count(c)) for u in (10100, 10102, 10106)))
elif c.endswith("-nvxL OUTPUT"):
    uid = [l for l in s["log"] if " -I OUTPUT 1 ! -o lo " in l][-1].split()[-1]
    print("Chain OUTPUT\\n pkts bytes\\n  %d 0 all -- * !lo 0.0.0.0/0 0.0.0.0/0 owner UID match %s" % (2 if uid in ("10106", "10107") else 0, uid))
elif c.startswith("cat /proc/net"): print("  0: 0100007F:1F90 00000000:0000 0A 0:0 00:0 0 10100 0 1\\n  1: 0100007F:1F90 0302010A:01BB 01 0:0 00:0 0 10102 0 1")
elif c.startswith("cat /data/local/tmp"):
    n = '<node text="%s" package="' + s["top"] + '" bounds="[0,0][10,10]"/>'
    print("<hierarchy>" + n % "Save" + (n % "my note" if s["saved"].get(s["top"]) and "silent" not in s["top"] else "") + (n % "my note").replace("<node", '<node class="android.widget.EditText"') * ("silent" in s["top"]) + "</hierarchy>")
elif c == "getprop sys.boot_completed": print("1")
json.dump(s, open(state, "w"))
`);
  for (const b of ["launch_cvd", "stop_cvd", "adb"]) chmodSync(path.join(host, "bin", b), 0o755);
  const shm = path.join(dir, "shm"); mkdirSync(shm);
  const apks = path.join(dir, "apks"); mkdirSync(apks);
  const entry = (name: string) => {
    const apk = path.join(apks, name);
    execFileSync("python3", ["-I", "-c", "import sys,zipfile; zipfile.ZipFile(sys.argv[1],'w').writestr('lib/'+('arm64-v8a' if sys.argv[2]=='arm' else 'x86_64')+'/a.so', sys.argv[2])", apk, name]);
    const sha256 = createHash("sha256").update(readFileSync(apk)).digest("hex");
    renameSync(apk, path.join(apks, sha256 + ".apk"));
    return { package: "network.awai." + name, sha256, steps: [{ see: "Save" }, { type: "my note" }, { tap: "Save" }], proof: "~note" };
  };
  const planFile = (apps: unknown[]) => { const f = path.join(dir, "plan.json"); const body = JSON.stringify({ apps }); writeFileSync(f, body); return { plan: f, planSha256: hex(body) }; };
  const base = { hostPackage: host, images: dir, runTag: "a1", timeoutSec: 30, shmRoot: shm, baseInstanceNum: "8", flags: ["--daemon"],
    netRoot: fakeTaps(path.join(dir, "net"), 8), setupRestart: false, apkDir: apks };
  const good = entry("good");
  const missing = { ...good, package: "network.awai.missing", sha256: hex("missing") };
  const all = planFile([good, entry("loses"), entry("noisy"), missing, entry("arm"), entry("silent"), { ...entry("early"), stopAfterMs: 500 }, entry("leaks"),
    { ...entry("page"), netLog: true, screenLock: true }, { ...entry("quiet"), netLog: true, open: "https://forms.example/post", steps: [{ see: "Save" }, { type: "my note" }, { tap: "Save" }, { key: "home" }] }, { ...entry("early"), id: "network.awai.early/no-log", netLog: true }]);
  const r = runStep(CUTTLEFISH_APP_CHECK_STEP, { ...base, ...all, evidence: path.join(dir, "ev") });
  assert.equal(r.ok, true, JSON.stringify(r));
  const apps = Object.fromEntries((r.checks as Record<string, any>).apps.filter((a: any) => !a.id).map((a: any) => [a.package.split(".").pop(), a]));
  const noLog = (r.checks as Record<string, any>).apps.find((a: any) => a.id);
  assert.deepEqual([apps.good.problems, apps.good.complete, apps.good.dataFoundAgain, apps.good.versionCode, apps.good.coldStartMs], [[], true, true, 7, 300]);
  assert.deepEqual([apps.loses.problems, apps.loses.complete], [["saved-data-not-found-after-forced-stop"], false]);
  assert.deepEqual([apps.good.savedShown, apps.loses.savedShown], [true, true]);
  assert.deepEqual([apps.early.stopAfterMs, apps.early.savedShown, apps.early.dataFoundAgain], [500, undefined, true]);
  assert.deepEqual([apps.silent.problems, apps.silent.dataFoundAgain], [["save-not-shown"], undefined], "text still only in its input field is not a save, and says nothing about lost data");
  assert.deepEqual([apps.noisy.problems, apps.noisy.network.hosts, apps.good.network.hosts], [["unexpected-network"], ["example.com"], []]);
  assert.deepEqual([apps.good.network.packetsLeft, apps.good.network.bytesBefore[0] < apps.good.network.bytesAfter[0]], [0, true], "traffic inside the device is not a connection to somebody");
  assert.deepEqual([apps.leaks.problems, apps.leaks.network.packetsLeft], [["unexpected-network"], 4]);
  assert.deepEqual([apps.noisy.network.otherHosts, apps.good.network.otherHosts], [["other.example"], ["example.com", "other.example"]], "names that somebody else on the device connected to");
  const asked = { method: "GET", url: "https://forms.example/v1/pages/abc", queryBytes: 9 };
  assert.deepEqual(apps.page.webLog.map((l: any) => [l.requests, l.looked, l.typedSent]), [[[asked], ["https://forms.example"], []], [[asked], ["https://forms.example"], ["my note"]]], "typed text is found inside base64 too");
  assert.deepEqual([apps.page.problems, apps.quiet.problems, apps.quiet.complete], [["unexpected-network"], [], true]);
  assert.deepEqual(apps.quiet.webLog.map((l: any) => [l.requests, l.typedSent]), [[[], []], [[], []]]);
  assert.deepEqual(noLog.problems, ["no-web-log"], "a log that is not there is not a log without requests");
  assert.deepEqual([apps.arm.abis, apps.arm.problems], [["arm64-v8a"], ["no-x86-64-code"]], "a crash of an APK without x86_64 code is named as that");
  const record = JSON.parse(readFileSync(path.join(dir, "ev", "results.json"), "utf8"));
  assert.deepEqual([record.schema, record.bootCompleted, record.apps.length], ["awai.app-check.v1", true, 11]);
  assert.deepEqual(apps.missing.problems, ["apk-missing-or-changed"]);
  // Between the save and the forced stop there is only the socket read and the one look at the screen that shows the entry.
  const log = JSON.parse(readFileSync(path.join(dir, "state.json"), "utf8")).log as string[];
  const save = log.findIndex((c) => c.startsWith("input tap"));
  assert.match(log[save + 1], /^cat \/proc\/net/);
  assert.equal(log.filter((c) => c.endsWith(" -a android.intent.action.VIEW -d https://forms.example/post")).length, 2);
  assert.equal(log.filter((c) => c.startsWith("locksettings")).join(), "locksettings set-pin 4999,locksettings clear --old 4999");
  assert.equal(log.filter((c) => c.includes("webview-command-line") && c.startsWith("rm")).length, 3, "the log is switched off after each app");
  const stop = log.indexOf("am force-stop network.awai.good");
  assert.ok(stop > save + 2, "the screen is read before the stop");
  assert.deepEqual(log.slice(save + 2, stop).filter((c) => !/awai-qa\.xml/.test(c)), []);
  assert.equal(r.runtimeRemoved, true);
  // Refused: a changed plan, an app that is not in it, a step that is not a label or plain text.
  const again = (tag: string, input: Record<string, unknown>) => String(runStep(CUTTLEFISH_APP_CHECK_STEP, { ...base, ...all, runTag: tag, evidence: path.join(dir, tag), ...input }).error);
  assert.match(again("a2", { planSha256: hex("other") }), /plan does not match/);
  assert.match(again("a3", { only: "network.awai.other" }), /no such app/);
  assert.match(again("a4", planFile([{ ...good, steps: [{ type: "x; reboot" }] }])), /step value refused/);
  assert.match(again("a5", planFile([{ ...good, netLog: "yes" }])), /netLog and screenLock are true or false/);
  assert.match(again("a6", planFile([{ ...good, open: "http://forms.example/" }])), /address to open refused/);
  const c = ctx();
  const W = "/home/gad/github/workspaces/x/";
  const ok = { hostPackage: W + "host", images: W + "images", evidence: W + "ev", apkDir: W + "apks", plan: W + "plan.json", planSha256: hex("p"), runTag: "a1", baseInstanceNum: "3" };
  assert.equal((await validate(c, "cuttlefish-app-check", ok)).decision, "allow-execute");
  for (const bad of [{ baseInstanceNum: "1" }, { only: "a b" }, { plan: "/tmp/p.json" }]) {
    assert.equal((await validate(c, "cuttlefish-app-check", { ...ok, ...bad })).decision, "fail-closed-block", JSON.stringify(bad));
  }
});

test("cuttlefish-app-check: an entry saved in an earlier build must be there after the update, also from another package", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cfover-"));
  const host = path.join(dir, "host"); mkdirSync(path.join(host, "bin"), { recursive: true });
  for (const b of ["launch_cvd", "stop_cvd"]) writeFileSync(path.join(host, "bin", b), "#!/usr/bin/env python3\n");
  // The fake device: an APK says "package:version[:drops]". Data belongs to a package; awai.new takes over from itonami.old.
  writeFileSync(path.join(host, "bin/adb"), `#!/usr/bin/env python3
import json, os, sys, zipfile
state = os.path.join(${JSON.stringify(dir)}, "state.json")
s = json.load(open(state)) if os.path.exists(state) else {"top": "", "data": {}, "ver": {}, "log": []}
args = sys.argv[1:]
if args[:1] == ["-s"]: args = args[2:]
if args[:1] == ["exec-out"]: sys.stdout.buffer.write(b"\\x89PNG fake"); sys.exit(0)
if args[:1] == ["install"]:
    f = zipfile.ZipFile(args[-1]).read("id").decode().split(":"); s["ver"][f[0]] = f[1]; s["log"].append("install " + ":".join(f))
    if f[2:] == ["drops"]: s["data"].pop(f[0], None)
    if f[0] == "network.awai.new" and "network.itonami.old" in s["data"]: s["data"][f[0]] = True
    print("Success")
elif args[:1] == ["uninstall"]: s["ver"].pop(args[1], None); s["data"].pop(args[1], None); s["log"].append("uninstall " + args[1])
elif args[:1] == ["shell"]:
    c = args[1]
    if c.startswith("am start -W -n"): s["top"] = c.split()[-1].strip("'").split("/")[0]; print("TotalTime: 300")
    elif c.startswith("input tap"): s["data"][s["top"]] = True
    elif "topResumedActivity" in c: print("topResumedActivity=" + s["top"] + "/.Main")
    elif c.startswith("dumpsys package"): print("appId=10100 versionCode=" + s["ver"].get(c.split()[-1], "0"))
    elif c.startswith("cmd package query-activities"): print("\\n".join("  %s/.Main" % p for p in s["ver"]))
    elif c.startswith("cat /data/local/tmp"):
        n = '<node text="%s" package="' + s["top"] + '" bounds="[0,0][10,10]"/>'
        print("<hierarchy>" + n % "Save" + (n % "my note" if s["data"].get(s["top"]) else "") + "</hierarchy>")
    elif c == "getprop sys.boot_completed": print("1")
json.dump(s, open(state, "w"))
`);
  for (const b of ["launch_cvd", "stop_cvd", "adb"]) chmodSync(path.join(host, "bin", b), 0o755);
  const shm = path.join(dir, "shm"), apks = path.join(dir, "apks"); mkdirSync(shm); mkdirSync(apks);
  const build = (id: string) => {
    const apk = path.join(apks, "x");
    execFileSync("python3", ["-I", "-c", "import sys,zipfile; zipfile.ZipFile(sys.argv[1],'w').writestr('id',sys.argv[2])", apk, id]);
    const sha256 = createHash("sha256").update(readFileSync(apk)).digest("hex"); renameSync(apk, path.join(apks, sha256 + ".apk"));
    return { package: id.split(":")[0], sha256 };
  };
  const use = { steps: [{ tap: "Save" }], proof: "my note" };
  const run = (tag: string, apps: unknown[]) => {
    const f = path.join(dir, "plan.json"), body = JSON.stringify({ apps }); writeFileSync(f, body);
    return runStep(CUTTLEFISH_APP_CHECK_STEP, { hostPackage: host, images: dir, timeoutSec: 30, shmRoot: shm, baseInstanceNum: "8", flags: ["--daemon"],
      netRoot: fakeTaps(path.join(dir, "net-" + tag), 8), setupRestart: false, apkDir: apks, plan: f, planSha256: hex(body), runTag: tag, evidence: path.join(dir, tag) });
  };
  const v1 = { ...build("network.awai.app:1"), ...use }, old = { ...build("network.itonami.old:1"), ...use };
  const r = run("o1", [
    { ...build("network.awai.app:2"), id: "app:update", over: [v1], carried: "my note" },
    { ...build("network.awai.app:3:drops"), over: [v1], carried: "my note" },
    { ...build("network.awai.new:4"), over: [old, build("network.itonami.old:4")], carried: "my note" },
    { ...build("network.awai.app:5"), over: [{ ...v1, sha256: hex("none") }], carried: "my note" },
  ]);
  assert.equal(r.ok, true, JSON.stringify(r));
  const apps = (r.checks as Record<string, any>).apps;
  assert.deepEqual(apps.map((a: any) => [a.carriedOver, a.problems]), [[true, []], [false, ["data-lost-on-update"]], [true, []], [undefined, ["earlier-build-failed"]]]);
  assert.deepEqual([apps[0].id, apps[0].over[0].versionCode, apps[0].versionCode, apps[2].over.map((o: any) => o.versionCode)], ["app:update", 1, 2, [1, 4]]);
  const state = JSON.parse(readFileSync(path.join(dir, "state.json"), "utf8"));
  assert.deepEqual([state.ver, state.data], [{}, {}], "no build and no data is left for the next app");
  assert.match(String(run("o2", [{ ...v1, over: [build("network.awai.app:1")], carried: "my note" }]).error), /carried goes with/);
});

test("cuttlefish-app-check: a web entry opens in the WebView shell; a page with nothing to use, an error or an undeclared host is a problem", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cfweb-"));
  const host = path.join(dir, "host"); mkdirSync(path.join(host, "bin"), { recursive: true });
  for (const b of ["launch_cvd", "stop_cvd"]) writeFileSync(path.join(host, "bin", b), "#!/usr/bin/env python3\n");
  const facts = (o: object) => ({ event: "facts", facts: { title: "t", text: 400, fields: 0, buttons: 0, scripts: 0, links: 3, saved: 0, path: "/", ...o } });
  const pages: Record<string, object[]> = {
    tool: [{ event: "request", host: "a.example" }, { event: "finished" }, facts({ fields: 1 }), facts({ fields: 2, buttons: 3 })],
    text: [{ event: "request", host: "a.example" }, { event: "finished" }, facts({}), facts({})],
    leaks: [{ event: "request", host: "cdn.example" }, { event: "request", host: "ok.example" }, { event: "finished" }, facts({ buttons: 1 }), facts({ buttons: 1 })],
    broken: [{ event: "console-error", text: "boom", line: 1 }, { event: "finished" }, facts({ text: 0 }), facts({ text: 0 })],
    waits: [{ event: "finished" }, facts({ buttons: 1, loading: true }), facts({ buttons: 1, loading: true })],
    gone: [{ event: "http-error", main: true, host: "a.example", path: "/gone", status: 404 }, { event: "finished" }, facts({}), facts({})],
  };
  writeFileSync(path.join(host, "bin/adb"), `#!/usr/bin/env python3
import json, os, sys
state, pages = os.path.join(${JSON.stringify(dir)}, "state.json"), json.loads(${JSON.stringify(JSON.stringify(pages))})
s = json.load(open(state)) if os.path.exists(state) else {"url": "", "log": []}
args = sys.argv[1:]
if args[:1] == ["-s"]: args = args[2:]
if args[:1] == ["exec-out"]: sys.stdout.buffer.write(b"\\x89PNG fake"); sys.exit(0)
if args[:1] in (["install"], ["uninstall"]): s["log"].append(args[0]); json.dump(s, open(state, "w")); print("Success"); sys.exit(0)
if args[:1] != ["shell"]: sys.exit(0)
c = args[1]; s["log"].append(c)
if c.startswith("am start -W -n"): s["url"] = c.split(" -d ")[1].strip("'"); print("TotalTime: 300")
elif "topResumedActivity" in c: print("topResumedActivity=network.awai.webcheck/.Main")
elif c.startswith("dumpsys package"): print("appId=10100 versionCode=1 android.permission.INTERNET")
elif c.startswith("cmd package query-activities"): print("  network.awai.webcheck/.Main")
elif c.startswith("logcat -d -s awai-webcheck"): print("--------- beginning of main\\n" + "\\n".join(json.dumps(e) for e in pages[s["url"].split("/")[-1]]))
elif c.startswith("cat /data/local/tmp"): print("<hierarchy/>")
elif c == "getprop sys.boot_completed": print("1")
json.dump(s, open(state, "w"))
`);
  for (const b of ["launch_cvd", "stop_cvd", "adb"]) chmodSync(path.join(host, "bin", b), 0o755);
  const shm = path.join(dir, "shm"), apks = path.join(dir, "apks"); mkdirSync(shm); mkdirSync(apks);
  const apk = path.join(apks, "shell");
  execFileSync("python3", ["-I", "-c", "import sys,zipfile; zipfile.ZipFile(sys.argv[1],'w').writestr('classes.dex','x')", apk]);
  const sha256 = createHash("sha256").update(readFileSync(apk)).digest("hex"); renameSync(apk, path.join(apks, sha256 + ".apk"));
  const plan = (apps: unknown[]) => { const f = path.join(dir, "plan.json"), body = JSON.stringify({ apps }); writeFileSync(f, body); return { plan: f, planSha256: hex(body) }; };
  const page = (name: string) => ({ id: "dapp:" + name, package: "network.awai.webcheck", sha256, web: "https://a.example/" + name, hosts: ["ok.example"] });
  const base = { hostPackage: host, images: dir, timeoutSec: 30, shmRoot: shm, baseInstanceNum: "8", flags: ["--daemon"], netRoot: fakeTaps(path.join(dir, "net"), 8), setupRestart: false, apkDir: apks };
  const r = runStep(CUTTLEFISH_APP_CHECK_STEP, { ...base, ...plan(Object.keys(pages).map(page)), runTag: "w1", evidence: path.join(dir, "ev") });
  assert.equal(r.ok, true, JSON.stringify(r));
  const got = Object.fromEntries((r.checks as Record<string, any>).apps.map((a: any) => [a.id.slice(5), a]));
  assert.deepEqual(Object.fromEntries(Object.entries(got).map(([k, v]: any) => [k, v.problems])), {
    tool: [], text: ["nothing-to-use"], leaks: ["undeclared-hosts"], broken: ["first-screen-empty", "page-errors"], waits: ["still-loading"], gone: ["page-did-not-load"] });
  assert.deepEqual([got.tool.complete, got.text.complete, got.leaks.web.undeclaredHosts, got.tool.web.facts.fields], [true, false, ["cdn.example"], 2]);
  const log = JSON.parse(readFileSync(path.join(dir, "state.json"), "utf8")).log as string[];
  assert.deepEqual([log.filter((c) => c === "install").length, log.filter((c) => c === "pm clear network.awai.webcheck").length], [1, 5], "one install, clean data for every further page");
  const refused = (tag: string, e: object) => String(runStep(CUTTLEFISH_APP_CHECK_STEP, { ...base, ...plan([{ ...page("tool"), ...e }]), runTag: tag, evidence: path.join(dir, tag) }).error);
  assert.match(refused("w2", { web: "https://a.example/$(reboot)" }), /web entry refused/);
  assert.match(refused("w3", { web: "http://a.example/x" }), /web entry refused/);
  assert.match(refused("w4", { package: "network.awai.other" }), /web entry refused/);
});

test("cuttlefish-launcher-qa: boot_completed required, fixed adb sequence over a private server, rail found and tapped", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cfqa-"));
  const host = path.join(dir, "host");
  mkdirSync(path.join(host, "bin"), { recursive: true });
  const log = path.join(dir, "adb.log");
  writeFileSync(path.join(host, "bin/launch_cvd"), "#!/usr/bin/env python3\n");
  writeFileSync(path.join(host, "bin/stop_cvd"), "#!/usr/bin/env python3\n");
  writeFileSync(path.join(host, "bin/adb"), `#!/usr/bin/env python3
import os, sys
args = sys.argv[1:]
open(${JSON.stringify(log)}, "a").write(os.environ.get("ANDROID_ADB_SERVER_PORT", "") + " " + " ".join(args) + "\\n")
if args[:1] == ["-s"]: args = args[2:]
if args[:1] == ["exec-out"]: sys.stdout.buffer.write(b"\\x89PNG fake"); sys.exit(0)
if args[:1] == ["pull"]: open(args[2], "w").write("apk"); sys.exit(0)
if args[:1] != ["shell"]: sys.exit(0)
c = args[1]
out = {"getprop sys.boot_completed": ${JSON.stringify(process.env.CFQA_NO_BOOT ? "0" : "1")}, "getprop ro.product.name": "lineage_cf_phone_x86_64",
       "pm path com.android.launcher3": "package:/system_ext/priv-app/Launcher3QuickStep/Launcher3QuickStep.apk",
       "dumpsys window windows": "  Window #3 Window{1 u0 Awai Launcher taskbar}:",
       "cat /data/local/tmp/awai-qa.xml": '<?xml version="1.0"?><hierarchy><node text="" content-desc="Settings" bounds="[20,300][200,360]"/></hierarchy>'}.get(c, "")
print(out)
`);
  for (const b of ["launch_cvd", "stop_cvd", "adb"]) chmodSync(path.join(host, "bin", b), 0o755);
  const shm = path.join(dir, "shm"); mkdirSync(shm);
  const net = fakeTaps(path.join(dir, "net"), 8);
  const base = { hostPackage: host, images: dir, runTag: "q1", timeoutSec: 30, shmRoot: shm, baseInstanceNum: "8", flags: ["--daemon"], quickstepSha256: hex("apk"), netRoot: net };
  // An instance without host taps, or whose tap has carrier (another session's guest), is refused before launch.
  assert.match(String(runStep(CUTTLEFISH_LAUNCHER_QA_STEP, { ...base, baseInstanceNum: "44", evidence: path.join(dir, "ev0") }).error), /instance 44 has no host tap cvd-mtap-44/);
  fakeTaps(path.join(dir, "net"), 6, "1");
  assert.match(String(runStep(CUTTLEFISH_LAUNCHER_QA_STEP, { ...base, baseInstanceNum: "6", evidence: path.join(dir, "ev0") }).error), /instance 6 is in use \(cvd-mtap-06 has carrier\)/);
  assert.equal(existsSync(path.join(dir, "ev0")), false);
  const r = runStep(CUTTLEFISH_LAUNCHER_QA_STEP, { ...base, evidence: path.join(dir, "ev") });
  assert.equal(r.ok, true, JSON.stringify(r));
  const checks = r.checks as Record<string, unknown>;
  assert.deepEqual([checks.bootCompleted, checks.bootCompletedAfterSetup, checks.product, checks.launcherApkMatches, checks.railAppFound], [true, true, "lineage_cf_phone_x86_64", true, true]);
  assert.equal(r.railShownOnHome, true);
  assert.deepEqual((r.steps as Array<{ step: string }>).map((x) => x.step),
    ["01-home", "02-recents", "03-app-launch", "04-home-rail", "05-rail-launch", "06-home-again", "07-recents-history", "08-history-restore"]);
  assert.ok(existsSync(path.join(dir, "ev/05-rail-launch.png")));
  const calls = readFileSync(log, "utf8");
  assert.match(calls, /^15008 /m);
  assert.doesNotMatch(calls, /^(?!15008 )\S/m);
  assert.match(calls, /shell input tap 110 330/);
  assert.equal(r.runtimeRemoved, true);
  assert.equal(runStep(CUTTLEFISH_LAUNCHER_QA_STEP, { ...base, runTag: "q2", evidence: path.join(dir, "ev") }).error, "evidence directory already exists");
  // The Action: host paths, a free instance number and a known rail app only.
  const c = ctx();
  const ok = { hostPackage: "/home/gad/github/workspaces/x/cf/host", images: "/home/gad/github/workspaces/x/cf/images", evidence: "/home/gad/github/workspaces/x/ev", runTag: "qa1", baseInstanceNum: "12" };
  assert.equal((await validate(c, "cuttlefish-launcher-qa", ok)).decision, "allow-execute");
  for (const bad of [{ images: "/etc" }, { baseInstanceNum: "0" }, { railApp: "sh -c id" }, { evidence: "/tmp/ev" }, { gpuMode: "host" }]) {
    assert.equal((await validate(c, "cuttlefish-launcher-qa", { ...ok, ...bad })).decision, "fail-closed-block", JSON.stringify(bad));
  }
  assert.equal((await validate(c, "cuttlefish-launcher-qa", { ...ok, gpuMode: "guest_swiftshader" })).decision, "allow-execute");
  const flags = (BUILD_ACTIONS["cuttlefish-launcher-qa"].impl as { input: (p: Record<string, string>) => { flags: string[] } })
    .input({ ...ok, gpuMode: "guest_swiftshader", timeoutSec: "900" }).flags;
  assert.deepEqual(flags.filter((f) => f.startsWith("--gpu_mode=")), ["--gpu_mode=guest_swiftshader"]);
  // A failed boot keeps the tail of the device logs before the runtime is removed.
  writeFileSync(path.join(host, "bin/launch_cvd"), `#!/usr/bin/env python3
import os, sys
d = os.path.join(os.environ["HOME"], "cuttlefish/instances/cvd-8/logs"); os.makedirs(d)
open(os.path.join(d, "launcher.log"), "w").write("crosvm exited\\n"); sys.exit(1)
`);
  const failed = runStep(CUTTLEFISH_LAUNCHER_QA_STEP, { ...base, runTag: "q3", evidence: path.join(dir, "ev3") });
  assert.equal(failed.ok, false);
  assert.equal(readFileSync(path.join(dir, "ev3/launcher.log.tail.txt"), "utf8"), "crosvm exited\n");
  assert.equal(existsSync(path.join(shm, "awai-qa-q3")), false);
});

test("source-build-overlay: the development Cuttlefish product builds only droid hosttar and collects its images and host package", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ovl-cf-"));
  const src = path.join(dir, "src");
  mkdirSync(path.join(src, "build/soong"), { recursive: true });
  writeFileSync(path.join(src, "build/soong/soong_ui.bash"), `#!/usr/bin/env python3
import io, os, tarfile, zipfile
o = os.environ["OUT_DIR"]; p = os.path.join(o, "target/product/vsoc_x86_64")
os.makedirs(os.path.join(p, "system_ext/priv-app/Launcher3QuickStep")); os.makedirs(os.path.join(p, "product/etc")); os.makedirs(os.path.join(o, "host/linux-x86"))
for n in ("super.img", "boot.img", "vbmeta.img", "android-info.txt"): open(os.path.join(p, n), "w").write(n)
open(os.path.join(p, "product/etc/build.prop"), "w").write("ro.product.product.name=lineage_cf_phone_x86_64\\n")
with zipfile.ZipFile(os.path.join(p, "system_ext/priv-app/Launcher3QuickStep/Launcher3QuickStep.apk"), "w") as z: z.writestr("classes2.dex", "ItonamiTaskbar lineage_cf_phone_x86_64 ItonamiTaskbar")
with tarfile.open(os.path.join(o, "host/linux-x86/cvd-host_package.tar.gz"), "w:gz") as t:
    b = b"launch"; i = tarfile.TarInfo("bin/launch_cvd"); i.size = len(b); t.addfile(i, io.BytesIO(b))
`);
  chmodSync(path.join(src, "build/soong/soong_ui.bash"), 0o755);
  const input = { lowerSource: src, lowerLayers: [], layerRoot: path.join(dir, "layer"), hide: [], binds: [], product: "lineage_cf_phone_x86_64",
    variant: "userdebug", jobs: 4, outDirName: "out_cf", targets: "droid hosttar", minFreeGiB: 0, stopBelowGiB: 0 };
  const r = runStep(SOURCE_BUILD_OVERLAY_STEP, input);
  assert.equal(r.ok, true, JSON.stringify(r));
  const cf = r.cuttlefish as Record<string, unknown>;
  assert.deepEqual([cf.itonamiTaskbarRefs, cf.cfGateString, (cf.props as Record<string, string>)["ro.product.product.name"]], [2, true, "lineage_cf_phone_x86_64"]);
  assert.ok(existsSync(path.join(dir, "layer/out/cf/host/bin/launch_cvd")) && existsSync(path.join(dir, "layer/out/cf/images/super.img")));
  for (const bad of [{ targets: "target-files-package otatools" }, { product: "lineage_Generic_x86_64_awai_ab", targets: "droid hosttar" }]) {
    assert.match(String(runStep(SOURCE_BUILD_OVERLAY_STEP, { ...input, ...bad, layerRoot: path.join(dir, "l-" + Object.values(bad).join("").length) }).error), /builds only droid hosttar/);
  }
});

test("recipe Actions: fixed argv steps, no shell; the receipt binds the steps and the scripts they name", async () => {
  const steps: unknown[] = [];
  const c = ctx({ runStep: (s) => { steps.push(s); return "built\n"; } });
  const v = await validate(c, "build-tcg2-probe", { gblCheckout: "/w/gbl", out: "/w/out" });
  assert.equal(v.decision, "allow-execute");
  assert.ok(v.implementationSha256.steps && v.implementationSha256["android/desktop/mainline-generic/efi/tcg2-probe.c"]);
  const r = await execute(c, v.runId, v.receipt, "AWAI-1336");
  assert.equal(r.state, "done");
  assert.equal(steps.length, 5);
  const link = steps[4] as { argv: string[] };
  assert.equal(link.argv[0], "lld-link");
  assert.ok(link.argv.includes("/out:/w/out/BOOTX64.EFI"));
  // Optional groups and {...args}: args are plain strings only, never a signing argument.
  const a = await validate(ctx(), "shirohan-build", { args: JSON.stringify(["--out", ".agent-output/shirohan-build"]) });
  assert.equal(a.decision, "allow-execute");
  for (const bad of [["--keystore", "/x"], ["--storepass=x"], ["$(id)"], ["../../etc"], ["a;b"], ["/dev/sda"]]) {
    const b = await validate(ctx(), "shirohan-build", { args: JSON.stringify(bad) });
    assert.equal(b.decision, "fail-closed-block", JSON.stringify(bad));
  }
});

test("a guarded recipe step gets the run receipt, and run-guard accepts only that run's program and argv", async () => {
  const steps: RecipeStepRun[] = [];
  const c = ctx({ runStep: (s) => { steps.push(s); return "ok\n"; } });
  const lock=path.join(mkdtempSync(path.join(tmpdir(),"staging-")),"lock.json");
  writeFileSync(lock,"{}");
  const v = await validate(c, "stage-standard-apps", { source: "/w/src", buildTools: "/w/bt", lock });
  assert.equal(v.implementationSha256["standard-apps.lock"],hex("{}"));
  for(const f of ["session-apk.mts","session-publishers.mts","session-versions.mts"])
    assert.ok(v.implementationSha256["android/agent-home/design/"+f]);
  for(const file of ["apps/murakumo/scripts/verify-native-pins.py","apps/murakumo/native-pins.json"])
    assert.equal(v.implementationSha256[file],hex(readFileSync(path.join(REPO_ROOT,file),"utf8")));
  assert.equal(v.decision, "allow-execute");
  const r = await execute(c, v.runId, v.receipt, "AWAI-1336");
  assert.equal(r.state, "done");
  assert.equal(steps.length, 4);
  assert.deepEqual(steps[0].argv,["node","android/agent-home/design/session-apk.mts","stage","/w/bt","x86_64",lock]);
  for (const i of [0,1,3]) assert.equal(steps[i].env?.AWAI_OSDK_RUN_RECEIPT, undefined);
  for (const i of [1,3]) {
    assert.equal(path.isAbsolute(steps[i].argv[4]),true);
    assert.ok(existsSync(steps[i].argv[4]));
  }
  const g = steps[2];
  const program = "android/desktop/mainline-standard-apps/stage-standard-apps.py";
  assert.deepEqual(g.argv.slice(0, 2), ["python3", program]);
  assert.equal(g.env?.AWAI_OSDK_RUN_RECEIPT, v.receipt);
  const file = path.join(REPO_ROOT, program);
  const now = Date.parse(T0) + 60_000;
  // The run is done now; while it was executing the same binding was valid. Rebuild that moment from the journal.
  const text = readFileSync(String(g.env?.AWAI_OSDK_RUN_JOURNAL), "utf8").split("\n").filter((l) => !l.includes('"state":"done"')).join("\n");
  const tmp = path.join(mkdtempSync(path.join(tmpdir(), "guard-")), "actions.jsonl");
  writeFileSync(tmp, text);
  const env = { ...g.env, AWAI_OSDK_RUN_JOURNAL: tmp };
  assert.deepEqual(guardCli(["check", "--program", program, "--file", file, "--", ...g.argv.slice(2)], env, now), { code: 0, reasons: [] });
  assert.equal(guardCli(["check", "--program", program, "--file", file, "--", "--lock", "/other"], env, now).code, 64);
  assert.equal(guardCli(["check", "--program", program, "--file", file, "--", ...g.argv.slice(2)], {}, now).code, 64);
});

test("a failing recipe step stops the run and records failed", async () => {
  let n = 0;
  const c = ctx({ runStep: () => { n += 1; if (n === 2) throw new Error("exit 1"); return "ok"; } });
  const v = await validate(c, "lineage-source-sync", { source: "/w/src" });
  const r = await execute(c, v.runId, v.receipt, "AWAI-1336");
  assert.equal(r.state, "failed");
  assert.equal(n, 2);
});

test("run-tests and recipe Functions run read-only steps and record nothing", async () => {
  const seen: string[][] = [];
  const c = ctx({ runStep: (s) => { seen.push(s.argv); return s.argv.includes("-c") ? '{"sha256":"x"}' : "ok\n"; } });
  const deps = { writer: c.writer, runStep: c.runStep, runner: c.runner };
  assert.deepEqual(await cli(["function", "run-tests", "--param", "suite=bootanimation"], deps), { ok: true, steps: 1, stdoutTail: "ok\n" });
  assert.equal(seen[0][0], "python3");
  await assert.rejects(cli(["function", "run-tests", "--param", "suite=nope"], deps), /INVALID_ARGUMENT|suite/);
  await assert.rejects(cli(["function", "run-tests", "--param", "suite=installer-shots"], deps), /missing-param:out/);
  assert.deepEqual(await cli(["function", "target-files-entry", "--param", "targetFiles=/w/tf.zip", "--param", "entry=SYSTEM/build.prop"], deps), { sha256: "x" });
  assert.equal(c.writer.journal.lines().length, 0);
});

test("pilot Store read pins both layers, never writes or prints the APK and rejects transfer substitution", async () => {
  const tf="/home/gad/github/workspaces/test/tf-1796450143.zip";
  const sha256=pilot143.packages.store.sha256;
  const c=ctx({runner:(_program,input)=>{
    assert.equal(input.targetFiles,tf);
    assert.equal(input.archiveSha256,pilot143.targetFilesSha256);
    assert.equal(input.apkSha256,sha256);
    assert.equal(input.entry,"SYSTEM/product/app/AwaiStandardItonamiStore/AwaiStandardItonamiStore.apk");
    return {sha256,bytes:3,data:input.payload?"YWJj":""};
  }});
  const args=["function","pilot-store-base","--param","targetFiles="+tf];
  assert.deepEqual(JSON.parse(JSON.stringify(await cli(args,c))),{sha256,bytes:3,transferable:true});
  await assert.rejects(cli([...args,"--param","entry=other"],c),/unknown-param/);
  for(const path of [tf.replace("143","142"),tf.replace("test",".."),"/tmp/tf-1796450143.zip"])
    assert.throws(()=>readPilotStore(c.runner,path),/expected pilot/);
  assert.throws(()=>readPilotStore(c.runner,tf,true),/transfer mismatch/);
  for(const reply of [{sha256:REV,bytes:3,data:""},{sha256,bytes:3,data:"YWJj"},{sha256,bytes:0,data:""}])
    assert.throws(()=>readPilotStore(()=>reply,tf),/invalid pilot/);
  assert.throws(()=>readPilotStore(()=>({sha256,bytes:64*1024*1024,data:""}),tf,true),/invalid pilot/);
  assert.equal(c.writer.journal.lines().length,0);
});

test("pilot Store host reader rejects changed ZIP, duplicate entry, wrong digest and excessive transfers",()=>{
  const dir=mkdtempSync(path.join(tmpdir(),"tf-store-"));
  const file=path.join(dir,"tf.zip");
  const make=(count:number)=>execFileSync("python3",["-I","-c",
    "import sys,zipfile,warnings\nwarnings.simplefilter('ignore',UserWarning)\nwith zipfile.ZipFile(sys.argv[1],'w') as z:\n for i in range(int(sys.argv[2])): z.writestr('sample.apk',b'abc')",file,String(count)]);
  const probe=(change:Record<string,unknown>={})=>{
    let response:Record<string,unknown>={};
    const runner=(program:string,input:Record<string,unknown>)=>{
      const request={...input,targetFiles:realpathSync(file),entry:"sample.apk",archiveSha256:hex(readFileSync(file)),
        apkSha256:hex("abc"),...change};
      response=JSON.parse(execFileSync("python3",["-I","-c",program],{input:JSON.stringify(request),encoding:"utf8"}));
      return response;
    };
    assert.throws(()=>readPilotStore(runner,"/home/gad/github/workspaces/test/tf-1796450143.zip",true),/pilot/i);
    return response;
  };
  make(1);
  assert.deepEqual(probe(),{sha256:hex("abc"),bytes:3,data:"YWJj"});
  assert.deepEqual(probe({archiveSha256:REV}),{error:"archive-mismatch"});
  assert.deepEqual(probe({apkSha256:REV}),{error:"apk-mismatch"});
  assert.deepEqual(probe({limit:2}),{error:"transfer-limit"});
  make(2);
  assert.deepEqual(probe(),{error:"invalid-entry"});
});

test("target-files-entry program reads one entry", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tf-entry-"));
  const zip = path.join(dir, "tf.zip");
  execFileSync("python3", ["-I", "-c", "import sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],'w') as z: z.writestr('SYSTEM/build.prop','ro.a=1\\nro.b=2\\n')", zip]);
  const out = JSON.parse(execFileSync("python3", ["-I", "-c", TARGET_FILES_ENTRY_PY, zip, "SYSTEM/build.prop", "ro.b"], { encoding: "utf8" }));
  assert.deepEqual(out.lines, ["ro.b=2"]);
  assert.equal(out.sha256, hex("ro.a=1\nro.b=2\n"));
});

test("build-installer-usb ships and records every installer payload file", () => {
  for (const f of INSTALLER_PAYLOAD) assert.ok(existsSync(path.join(REPO_ROOT, f)), f);
  const spec = BUILD_ACTIONS["build-installer-usb"];
  assert.equal(spec.impl.kind, "hosted");
  if (spec.impl.kind === "hosted") {
    assert.deepEqual(spec.impl.input({ dryRun: "true" }).payload, INSTALLER_PAYLOAD);
    for (const f of INSTALLER_PAYLOAD) assert.ok(spec.impl.tree?.some(p => f === p || f.startsWith(p + "/")), f);
  }
  // Every on-device entry point build-overlay.py copies is in the payload list.
  const overlay = readFileSync(path.join(REPO_ROOT, "android/desktop/pc-ab-device/installer/build-overlay.py"), "utf8");
  const files = JSON.parse(overlay.match(/INSTALLER_FILES = (\[[^\]]*\])/)![1].replace(/'/g, '"')) as string[];
  for (const f of files) assert.ok(INSTALLER_PAYLOAD.includes(`android/desktop/pc-ab-device/installer/${f}`), f);
});

test("source-build-overlay: validated layers and binds; the build runs in the merged tree and reports the target-files", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ovl-"));
  const src = path.join(dir, "src");
  mkdirSync(path.join(src, "build/soong"), { recursive: true });
  writeFileSync(path.join(src, "build/soong/soong_ui.bash"), `#!/usr/bin/env python3
import os
d = os.path.join(os.environ["OUT_DIR"], "target/product/Generic_x86_64/obj/PACKAGING/target_files_intermediates"); os.makedirs(d)
open(os.path.join(d, os.environ["TARGET_PRODUCT"] + "-target_files.zip"), "w").write("tf")
`);
  chmodSync(path.join(src, "build/soong/soong_ui.bash"), 0o755);
  const input = { lowerSource: src, lowerLayers: [], layerRoot: path.join(dir, "layer"), hide: ["vendor/motorola"], binds: [{ target: ".awai-qa-inputs", source: dir }],
    product: "lineage_Generic_x86_64_awai_ab", variant: "user", jobs: 4, outDirName: "out_awai_ab", minFreeGiB: 0, stopBelowGiB: 0 };
  const r = runStep(SOURCE_BUILD_OVERLAY_STEP, input);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.targetFilesSha256, hex("tf"));
  assert.equal(runStep(SOURCE_BUILD_OVERLAY_STEP, input).error, "layerRoot already exists");
  assert.match(String(runStep(SOURCE_BUILD_OVERLAY_STEP, { ...input, layerRoot: path.join(dir, "l2"), hide: ["../etc"] }).error), /invalid hide or bind target/);
  const busy = path.join(dir, "busy"); mkdirSync(busy); writeFileSync(path.join(busy, "f"), "");
  assert.match(String(runStep(SOURCE_BUILD_OVERLAY_STEP, { ...input, layerRoot: path.join(dir, "l4"), mergedAt: busy }).error), /mergedAt must be an existing, empty directory/);
  // A floor above the disk's free space stops the build.
  writeFileSync(path.join(src, "build/soong/soong_ui.bash"), "#!/usr/bin/env python3\nimport time\ntime.sleep(30)\n");
  const full = runStep(SOURCE_BUILD_OVERLAY_STEP, { ...input, layerRoot: path.join(dir, "l3"), stopBelowGiB: 999999 });
  assert.deepEqual([full.ok, full.stoppedForSpace], [false, true]);
  // The Action: the shared source only, lists of paths and targets checked before any receipt.
  const c = ctx();
  const base = { lowerSource: "/home/gad/awai-desktop-e0b6e768/src", layerRoot: "/home/gad/github/workspaces/x/layer",
    lowerLayers: "/home/gad/github/workspaces/a/upper", hide: "vendor/motorola", binds: ".awai-qa-inputs=/home/gad/github/workspaces/a/inputs" };
  assert.equal((await validate(c, "source-build-overlay", base)).decision, "allow-execute");
  for (const bad of [{ lowerSource: "/home/gad/github/workspaces/x/src" }, { hide: "vendor/../etc" }, { binds: ".awai-qa-inputs=/etc" }, { lowerLayers: "/srv/x" }, { targets: "m shell" }]) {
    assert.equal((await validate(c, "source-build-overlay", { ...base, ...bad })).decision, "fail-closed-block", JSON.stringify(bad));
  }
  assert.equal((await validate(c, "source-build-overlay", { ...base, targets: "Updater sysconfig_awai_updater" })).decision, "allow-execute");
  // Updater target copies built APK/XML artifacts into layerRoot/out and sets TMPDIR inside layerRoot.
  writeFileSync(path.join(src, "build/soong/soong_ui.bash"), `#!/usr/bin/env python3
import os, sys
assert sys.argv[3:] == ["Updater", "sysconfig_awai_updater"], sys.argv
assert os.environ["TMPDIR"].endswith("/tmp"), os.environ["TMPDIR"]
out = os.environ["OUT_DIR"]
for rel, body in [
    ("soong/.intermediates/packages/apps/Updater/app/Updater/android_common/Updater-unsigned.apk", "u"),
    ("soong/.intermediates/packages/apps/Updater/app/Updater/android_common/Updater.apk", "s"),
    ("target/product/Generic_x86_64/system/system_ext/etc/permissions/Updater.xml", "p"),
    ("target/product/Generic_x86_64/system/system_ext/etc/sysconfig/sysconfig_awai_updater.xml", "c"),
    ("target/product/Generic_x86_64/system/system_ext/etc/default-permissions/default-permissions_org.lineageos.updater.xml", "d"),
]:
    full = os.path.join(out, rel); os.makedirs(os.path.dirname(full), exist_ok=True); open(full, "w").write(body)
`);
  chmodSync(path.join(src, "build/soong/soong_ui.bash"), 0o755);
  const upd = runStep(SOURCE_BUILD_OVERLAY_STEP, { ...input, layerRoot: path.join(dir, "l-upd"), targets: "Updater sysconfig_awai_updater" });
  assert.equal(upd.ok, true, JSON.stringify(upd));
  assert.equal(upd.tmpDir, path.join(dir, "l-upd", "tmp"));
  assert.equal(((upd.artifacts as Record<string, { sha256: string }>)["Updater-unsigned.apk"]).sha256, hex("u"));
  assert.equal(((upd.artifacts as Record<string, { sha256: string }>)["Updater.xml"]).sha256, hex("p"));
  // stage-target-files accepts SYSTEM/system_ext/priv-app/Updater/Updater.apk, and qemu-boot-check accepts compose+scratch.
  const stageOk = await validate(c, "stage-target-files", {
    previousTargetFiles: "/home/gad/github/workspaces/x/prev.zip",
    previousSha256: "a".repeat(64),
    tree: "/home/gad/github/workspaces/x/tree",
    replacements: JSON.stringify([{ entry: "SYSTEM/system_ext/priv-app/Updater/Updater.apk", source: "/home/gad/github/workspaces/x/Updater.apk", sha256: "b".repeat(64) }]),
    incremental: "1796450903",
  }, { runId: "stage-sys-ext" });
  assert.equal(stageOk.decision, "allow-execute", stageOk.reasons.join());
  const qbc = await validate(c, "qemu-boot-check", {
    raw: "/home/gad/github/workspaces/x/rc117.raw",
    sequence: "android",
    targetFiles: "/home/gad/github/workspaces/x/tf.zip",
    targetSha256: "a".repeat(64),
    vbmeta: "/home/gad/github/workspaces/x/vb.img",
    vbmetaSha256: "b".repeat(64),
    scratch: "/home/gad/github/workspaces/x/vmboot",
  }, { runId: "qbc-scratch" });
  assert.equal(qbc.decision, "allow-execute", qbc.reasons.join());
});

// ---------------------------------------------------------------- codex:rehearsal-signing (item 1341)

/** A stand-in add_img_to_target_files: builds IMAGES/vbmeta.img the way avbtool lays it out, signing through the helper. */
const FAKE_AVB_ADD_IMG = `#!/usr/bin/env python3
import hashlib, os, re, struct, subprocess, sys, tempfile
t = sys.argv[-1]
info = dict(l.split("=", 1) for l in open(os.path.join(t, "META/misc_info.txt")).read().split("\\n") if "=" in l)
key = info["avb_vbmeta_key_path"]
if not os.path.isfile(key):
    sys.exit("Failed to read key " + key)
args = info["avb_vbmeta_args"].split()
rollback = int(args[args.index("--rollback_index") + 1])
helper = args[args.index("--signing_helper_with_files") + 1] if "--signing_helper_with_files" in args else None
if not helper:
    sys.exit("would need the private key")
pub = open(key, "rb").read()
aux = pub[:1032].ljust(1032, b"K") + b"D" * 64
header = bytearray(256); header[:4] = b"AVB0"
struct.pack_into(">QQI", header, 12, 576, len(aux), 2)
struct.pack_into(">QQQQQQ", header, 32, 0, 32, 32, 512, 0, 1032)
struct.pack_into(">QII", header, 112, rollback, 0, 0)
with tempfile.NamedTemporaryFile() as f:
    f.write(b"padding+hash"); f.flush()
    subprocess.run([helper, "SHA256_RSA4096", key, f.name], check=True)
    sig = open(f.name, "rb").read()
auth = bytearray(576); auth[0:32] = hashlib.sha256(bytes(header) + aux).digest(); auth[32:544] = sig
os.makedirs(os.path.join(t, "IMAGES"))
open(os.path.join(t, "IMAGES/vbmeta.img"), "wb").write(bytes(header) + bytes(auth) + aux)
open(os.path.join(t, "IMAGES/system.img"), "w").write("system")
`;

function rehearsalTree() {
  const dir = mkdtempSync(path.join(tmpdir(), "rehearsal-"));
  const tree = path.join(dir, "tree");
  mkdirSync(path.join(tree, "META"), { recursive: true });
  const misc = "avb_enable=true\navb_vbmeta_key_path=/gone/awai-3612-rc-seinfo.ExafMG/qa-only-avb.pem\navb_vbmeta_algorithm=SHA256_RSA4096\navb_vbmeta_args=--padding_size 4096 --rollback_index 5\n";
  writeFileSync(path.join(tree, "META/misc_info.txt"), misc);
  const otatools = path.join(dir, "otatools");
  mkdirSync(path.join(otatools, "bin"), { recursive: true });
  writeFileSync(path.join(otatools, "bin/add_img_to_target_files"), FAKE_AVB_ADD_IMG);
  chmodSync(path.join(otatools, "bin/add_img_to_target_files"), 0o755);
  return { dir, tree, otatools, misc };
}

test("rehearsal: the committed AVB public key is the pinned production key (public part only)", () => {
  const pem = productionAvbPublicKey();
  assert.match(pem, /^-----BEGIN PUBLIC KEY-----/);
  assert.doesNotMatch(pem, /PRIVATE/);
  const py = execFileSync("python3", ["-I", "-c", "import sys,importlib.util as u; s=u.spec_from_file_location('d', sys.argv[1]); m=u.module_from_spec(s); s.loader.exec_module(m); print(m.KEYS['avb-release']['public_key_sha256'])",
    path.join(REPO_ROOT, "android/release-signing/delegated/delegated-sign.py")], { encoding: "utf8" }).trim();
  assert.equal(py, AVB_RELEASE_PUBLIC_KEY.derSha256);
});

test("rehearsal: add-img zero-signs vbmeta with the production public key at the given rollback index, restores misc_info and does not pack", () => {
  const t = rehearsalTree();
  const res = runStep(ADD_IMG_STEP, { tree: t.tree, otatools: t.otatools, outZip: path.join(t.dir, "tf.zip"), vbmeta: "rehearsal-placeholder", rollbackIndex: "5", avbPublicKeyPem: productionAvbPublicKey() });
  assert.equal(res.ok, true, String(res.error ?? res.logTail));
  assert.equal(res.packed, false);
  assert.equal(existsSync(path.join(t.dir, "tf.zip")), false);
  assert.equal(res.rollbackIndex, 5);
  const img = Buffer.from(String(res.vbmetaImage), "base64");
  assert.equal(hex(img), res.vbmetaSha256);
  assert.ok(img.subarray(256 + 32, 256 + 544).equals(Buffer.alloc(512)), "the placeholder signature is zeros");
  assert.equal(readFileSync(path.join(t.tree, "META/misc_info.txt"), "utf8"), t.misc, "misc_info.txt is restored");
  // the build-key mode still stops at the missing build-time key, as osdk-1336-add-img-2 did
  const t2 = rehearsalTree();
  const plain = runStep(ADD_IMG_STEP, { tree: t2.tree, otatools: t2.otatools, outZip: path.join(t2.dir, "tf.zip") });
  assert.equal(plain.ok, false);
  assert.ok((plain.avbMiscInfo as string[]).some((l) => l.includes("qa-only-avb.pem")));
  // a private key is never accepted as the public key
  const t3 = rehearsalTree();
  const priv = runStep(ADD_IMG_STEP, { tree: t3.tree, otatools: t3.otatools, outZip: path.join(t3.dir, "tf.zip"), vbmeta: "rehearsal-placeholder", rollbackIndex: "5", avbPublicKeyPem: `${["-----BEGIN", "PRIVATE", "KEY-----"].join(" ")}\n` }); // a header only, no key (the repo secret scan flags the literal)
  assert.match(String(priv.error), /public key/);
});

test("rehearsal: pack-target-files takes only the signed form of the tree's placeholder", () => {
  const t = rehearsalTree();
  const res = runStep(ADD_IMG_STEP, { tree: t.tree, otatools: t.otatools, outZip: path.join(t.dir, "tf.zip"), vbmeta: "rehearsal-placeholder", rollbackIndex: "5", avbPublicKeyPem: productionAvbPublicKey() });
  const img = Buffer.from(String(res.vbmetaImage), "base64");
  const signed = Buffer.from(img); signed.fill(7, 256 + 32, 256 + 544);
  const other = Buffer.from(signed); other[200] ^= 1;
  const bad = runStep(PACK_TARGET_FILES_STEP, { tree: t.tree, outZip: path.join(t.dir, "tf.zip"), signedVbmeta: other.toString("base64"), signedVbmetaSha256: hex(other) });
  assert.match(String(bad.error), /not the placeholder/);
  const unsigned = runStep(PACK_TARGET_FILES_STEP, { tree: t.tree, outZip: path.join(t.dir, "tf.zip"), signedVbmeta: img.toString("base64"), signedVbmetaSha256: hex(img) });
  assert.match(String(unsigned.error), /no hash or signature/);
  const ok = runStep(PACK_TARGET_FILES_STEP, { tree: t.tree, outZip: path.join(t.dir, "tf.zip"), signedVbmeta: signed.toString("base64"), signedVbmetaSha256: hex(signed) });
  assert.equal(ok.ok, true, String(ok.error));
  assert.equal(ok.outZipSha256, hex(readFileSync(path.join(t.dir, "tf.zip"))));
  assert.equal((ok.images as Record<string, string>)["vbmeta.img"], hex(signed));
});

test("rehearsal: add-img validation needs rollbackIndex and a new vbmetaOut, and execute writes the returned image there", async () => {
  const host = "/home/gad/github/workspaces/claude/r";
  const base = { tree: `${host}/tree`, otatools: `${host}/tools`, outZip: `${host}/tf.zip` };
  const c0 = ctx();
  const missing = await validate(c0, "add-img-to-target-files", { ...base, vbmeta: "rehearsal-placeholder" }, { runId: "img-r0" });
  assert.ok(missing.reasons.includes("rehearsal-placeholder-needs-rollbackIndex-and-vbmetaOut"));
  const stray = await validate(c0, "add-img-to-target-files", { ...base, rollbackIndex: "5" }, { runId: "img-r1" });
  assert.ok(stray.reasons.includes("rollbackIndex-and-vbmetaOut-only-with-rehearsal-placeholder"));
  const img = Buffer.from("AVB0 placeholder");
  const out = path.join(mkdtempSync(path.join(tmpdir(), "vb-")), "vbmeta.img");
  const c = ctx({ runner: (program, input, timeoutMs) => { c.calls.push({ program, input, timeoutMs }); return { ok: true, vbmetaImage: img.toString("base64"), vbmetaSha256: hex(img), packed: false }; } });
  const v = await validate(c, "add-img-to-target-files", { ...base, vbmeta: "rehearsal-placeholder", rollbackIndex: "5", vbmetaOut: out }, { runId: "img-r2" });
  assert.equal(v.decision, "allow-execute", v.reasons.join());
  const r = await execute(c, "img-r2", v.receipt, "orca:1341");
  assert.equal(r.state, "done", r.summary);
  assert.ok(readFileSync(out).equals(img));
  assert.equal((r.evidence as Record<string, unknown>).vbmetaImage, undefined, "the image bytes stay out of the journal evidence");
  const sent = JSON.stringify((c.calls[0] as { input: { input: Record<string, unknown> } }).input.input);
  assert.match(sent, /BEGIN PUBLIC KEY/);
  assert.doesNotMatch(sent, /PRIVATE KEY-----/);
});

// ---------------------------------------------------------------- remove-build-output (item 1341)

test("remove-build-output: deletes a test tree or zip only when a done run produced it and the zip digest matches", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rm-"));
  const tree = path.join(dir, "tree"); mkdirSync(path.join(tree, "META"), { recursive: true });
  writeFileSync(path.join(tree, "META/misc_info.txt"), "x=1\n");
  const zip = path.join(dir, "tf.zip"); writeFileSync(zip, "zip bytes");
  assert.match(String(runStep(REMOVE_BUILD_OUTPUT_STEP, { path: zip, sha256: "0".repeat(64) }).error), /SHA-256 differs/);
  assert.equal(existsSync(zip), true);
  const z = runStep(REMOVE_BUILD_OUTPUT_STEP, { path: zip, sha256: hex("zip bytes") });
  assert.equal(z.ok, true, String(z.error));
  assert.equal(existsSync(zip), false);
  const other = path.join(dir, "other"); mkdirSync(other);
  assert.match(String(runStep(REMOVE_BUILD_OUTPUT_STEP, { path: other }).error), /not a target-files tree/);
  const t = runStep(REMOVE_BUILD_OUTPUT_STEP, { path: tree });
  assert.equal(t.ok, true, String(t.error));
  assert.equal(existsSync(tree), false);

  const host = "/home/gad/github/workspaces/claude/r";
  const c = ctx();
  await validate(c, "pack-target-files", { tree: `${host}/tree`, outZip: `${host}/tf.zip`, signedVbmeta: zip.replace("tf.zip", "missing"), signedVbmetaSha256: "a".repeat(64) }, { runId: "pack-x" });
  const notDone = await validate(c, "remove-build-output", { path: `${host}/tf.zip`, sourceRun: "pack-x", sha256: "a".repeat(64) }, { runId: "rm-0" });
  assert.ok(notDone.reasons.includes("source-run-not-done"));
  const v = await validate(c, "stage-target-files", { previousTargetFiles: `${host}/p.zip`, previousSha256: "b".repeat(64), tree: `${host}/tree` }, { runId: "stage-x" });
  await execute(c, "stage-x", v.receipt, "orca:1341");
  const wrong = await validate(c, "remove-build-output", { path: `${host}/elsewhere`, sourceRun: "stage-x" }, { runId: "rm-1" });
  assert.ok(wrong.reasons.includes("path-not-an-output-of-source-run"));
  const ok = await validate(c, "remove-build-output", { path: `${host}/tree`, sourceRun: "stage-x" }, { runId: "rm-2" });
  assert.equal(ok.decision, "allow-execute", ok.reasons.join());
});

test("Agent Home staging stops before Launcher3 on changed lock or failed APK inspection", async()=>{
  const lock=path.join(mkdtempSync(path.join(tmpdir(),"agent-stage-")),"lock.json");
  const p={source:"/w/src",buildTools:"/w/bt",lock};
  writeFileSync(lock,"{}");
  const steps:RecipeStepRun[]=[];
  const c=ctx({runStep:s=>{steps.push(s);throw Error("incompatible");}});
  const before=await validate(c,"stage-standard-apps",p);
  assert.equal(before.decision,"allow-execute");
  writeFileSync(lock,'{"different":true}');
  await assert.rejects(execute(c,before.runId,before.receipt,"AWAI-4534"),/missing-or-stale/);
  assert.equal(steps.length,0);
  const after=await validate(c,"stage-standard-apps",p);
  const result=await execute(c,after.runId,after.receipt,"AWAI-4534");
  assert.equal(result.state,"failed");
  assert.equal(steps.length,1);
  assert.equal(steps[0].argv[2],"stage");
  assert.equal(steps[0].env?.AWAI_OSDK_RUN_RECEIPT,undefined);
});

test("Agent Home inspection functions constrain role and ABI and never stage", async()=>{
  const seen:RecipeStepRun[]=[];
  const c=ctx({runStep:s=>{seen.push(s);return '{"compatible":false}';}});
  const args=["function","inspect-agent-apk","--param","buildTools=/w/bt","--param","apk=/w/a.apk","--param"];
  for (const [role,abi] of [["agent","x86_64"],["home","arm64-v8a"],["model","arm64-v8a"],["store","x86_64"],["store","arm64-v8a"]]) {
    assert.deepEqual(await cli([...args,"role="+role,"--param","abi="+abi],c),{compatible:false});
    assert.deepEqual(seen.at(-1)?.argv.slice(2),["apk","/w/bt",abi,"/w/a.apk",role]);
  }
  await assert.rejects(cli([...args,"role=other","--param","abi=x86_64"],c),/invalid-param:role/);
  await assert.rejects(cli([...args,"role=agent","--param","abi=any"],c),/invalid-param:abi/);
  assert.equal(seen.length,5);
  assert.equal(c.writer.journal.runs().size,0);
});

test("stage-build-candidate accepts pilot feed template placeholders and requires updaterFeed for otaLayout stage (AWAI-4297)", async () => {
  const c = ctx();
  const base = {
    repoRev: REV,
    source: "/home/gad/github/workspaces/x/src",
    config: "/home/gad/github/workspaces/x/c.mk",
  };
  const ok = await validate(c, "stage-build-candidate", {
    ...base,
    mode: "stage",
    otaLayout: "true",
    updaterFeed: "https://ota.awai.network/v1/pc/pilot/{device}/{incr}/builds.json", gpuDrmNodes: "card0,card1,renderD128",
  }, { runId: "sbc-ok" });
  assert.equal(ok.decision, "allow-execute", ok.reasons.join());

  const badPlaceholder = await validate(c, "stage-build-candidate", {
    ...base,
    mode: "stage",
    otaLayout: "true",
    updaterFeed: "https://ota.awai.network/v1/pc/pilot/{unknown}/builds.json", gpuDrmNodes: "card0/../edid",
  }, { runId: "sbc-bad-ph" });
  assert.equal(badPlaceholder.decision, "fail-closed-block");
  assert.ok(badPlaceholder.reasons.includes("invalid-param:gpuDrmNodes") && badPlaceholder.reasons.includes("invalid-param:updaterFeed"), badPlaceholder.reasons.join());

  const missingFeed = await validate(c, "stage-build-candidate", {
    ...base,
    mode: "stage",
    otaLayout: "true",
  }, { runId: "sbc-no-feed" });
  assert.equal(missingFeed.decision, "fail-closed-block");
  assert.ok(missingFeed.reasons.includes("ota-layout-stage-needs-updaterFeed"), missingFeed.reasons.join());

  const checkOk = await validate(c, "stage-build-candidate", {
    ...base,
    mode: "check",
    otaLayout: "true",
  }, { runId: "sbc-check" });
  assert.equal(checkOk.decision, "allow-execute", checkOk.reasons.join());
});

test("updater-checks suite runs all five plain-JVM Updater policy checks (AWAI-4294/4295/4296/4297)", async () => {
  const { TEST_SUITES } = await import("./build-recipes.mts");
  const joined = TEST_SUITES["updater-checks"].steps.map((s) => s.argv.join(" ")).join("\n");
  for (const cls of [
    "org.lineageos.updater.controller.AbResumePolicyCheck",
    "org.lineageos.updater.misc.ReleaseManifestVerifierCheck",
    "org.lineageos.updater.controller.RebootScheduleCheck",
    "org.lineageos.updater.controller.PcPackagePolicyTest",
    "org.lineageos.updater.misc.DirectBootPolicyCheck",
  ]) {
    assert.ok(joined.includes(cls), `missing ${cls}`);
  }
});

test("source-build-overlay accepts AwaiAgentAccess targets and stage-target-files installs etcFiles without duplicating filesystem_config", async () => {
  const aaTargets = "AwaiAgentAccess privapp_allowlist_network.awai.agentaccess.xml hiddenapi_allowlist_network.awai.agentaccess.xml default-permissions_network.awai.agentaccess.xml";
  const c = ctx();
  const base = { lowerSource: "/home/gad/awai-desktop-e0b6e768/src", layerRoot: "/home/gad/github/workspaces/x/layer-aa",
    lowerLayers: "/home/gad/github/workspaces/a/upper", hide: "vendor/motorola", binds: ".awai-qa-inputs=/home/gad/github/workspaces/a/inputs" };
  const valOv = await validate(c, "source-build-overlay", { ...base, targets: aaTargets }, { runId: "ov-aa" });
  assert.equal(valOv.decision, "allow-execute", valOv.reasons.join());

  const dir = mkdtempSync(path.join(tmpdir(), "aa-etc-"));
  const src = path.join(dir, "src");
  mkdirSync(path.join(src, "build/soong"), { recursive: true });
  writeFileSync(path.join(src, "build/soong/soong_ui.bash"), `#!/usr/bin/env python3
import os, sys
assert sys.argv[3:] == ${JSON.stringify(aaTargets.split(" "))}, sys.argv
out = os.environ["OUT_DIR"]
for rel, body in [
    ("soong/.intermediates/packages/apps/AwaiAgentAccess/AwaiAgentAccess/android_common/AwaiAgentAccess-unsigned.apk", "aa-u"),
    ("soong/.intermediates/packages/apps/AwaiAgentAccess/AwaiAgentAccess/android_common/AwaiAgentAccess.apk", "aa-s"),
    ("target/product/Generic_x86_64/system/system_ext/etc/permissions/privapp_allowlist_network.awai.agentaccess.xml", "aa-p"),
    ("target/product/Generic_x86_64/system/system_ext/etc/sysconfig/hiddenapi_allowlist_network.awai.agentaccess.xml", "aa-h"),
    ("target/product/Generic_x86_64/system/system_ext/etc/default-permissions/default-permissions_network.awai.agentaccess.xml", "aa-d"),
]:
    full = os.path.join(out, rel); os.makedirs(os.path.dirname(full), exist_ok=True); open(full, "w").write(body)
`);
  chmodSync(path.join(src, "build/soong/soong_ui.bash"), 0o755);
  const aaRes = runStep(SOURCE_BUILD_OVERLAY_STEP, {
    lowerSource: src, lowerLayers: [], layerRoot: path.join(dir, "l-aa"), hide: [], binds: [],
    product: "lineage_Generic_x86_64_awai_ab", variant: "user", jobs: 4, outDirName: "out_awai_ab",
    targets: aaTargets, minFreeGiB: 0, stopBelowGiB: 0,
  });
  assert.equal(aaRes.ok, true, JSON.stringify(aaRes));
  assert.equal(((aaRes.artifacts as Record<string, { sha256: string }>)["AwaiAgentAccess-unsigned.apk"]).sha256, hex("aa-u"));
  assert.equal(((aaRes.artifacts as Record<string, { sha256: string }>)["default-permissions_network.awai.agentaccess.xml"]).sha256, hex("aa-d"));

  const donor = path.join(dir, "donor");
  mkdirSync(path.join(donor, "SYSTEM/system_ext/etc/permissions"), { recursive: true });
  mkdirSync(path.join(donor, "META"), { recursive: true });
  mkdirSync(path.join(donor, "IMAGES"), { recursive: true });
  writeFileSync(path.join(donor, "IMAGES/boot.img"), "boot");
  writeFileSync(path.join(donor, "META/misc_info.txt"), "x=1\n");
  writeFileSync(path.join(donor, "SYSTEM/system_ext/etc/permissions/privapp_allowlist_network.awai.agentaccess.xml"), "old-priv");
  writeFileSync(path.join(donor, "META/filesystem_config.txt"), "system/system_ext/etc/permissions/privapp_allowlist_network.awai.agentaccess.xml 0 0 644 capabilities=0x0");
  const newDef = path.join(dir, "def.xml");
  const newPriv = path.join(dir, "priv.xml");
  writeFileSync(newDef, "def-xml");
  writeFileSync(newPriv, "new-priv");
  const staged = runStep(STAGE_TARGET_FILES_STEP, {
    previousTree: donor, previousBootSha256: hex("boot"), tree: path.join(dir, "staged"),
    etcFiles: [
      { entry: "SYSTEM/system_ext/etc/default-permissions/default-permissions_network.awai.agentaccess.xml", source: newDef, sha256: hex("def-xml") },
      { entry: "SYSTEM/system_ext/etc/permissions/privapp_allowlist_network.awai.agentaccess.xml", source: newPriv, sha256: hex("new-priv") },
    ],
  });
  assert.equal(staged.ok, true, String(staged.error));
  assert.deepEqual(staged.etcInstalled, [
    { entry: "SYSTEM/system_ext/etc/default-permissions/default-permissions_network.awai.agentaccess.xml", existed: false, before: null, after: hex("def-xml"), fsConfigAdded: true },
    { entry: "SYSTEM/system_ext/etc/permissions/privapp_allowlist_network.awai.agentaccess.xml", existed: true, before: hex("old-priv"), after: hex("new-priv"), fsConfigAdded: false },
  ]);
  assert.equal(readFileSync(path.join(dir, "staged/SYSTEM/system_ext/etc/default-permissions/default-permissions_network.awai.agentaccess.xml"), "utf8"), "def-xml");
  assert.equal(readFileSync(path.join(dir, "staged/SYSTEM/system_ext/etc/permissions/privapp_allowlist_network.awai.agentaccess.xml"), "utf8"), "new-priv");
  const fsCfg = readFileSync(path.join(dir, "staged/META/filesystem_config.txt"), "utf8").trim().split("\n");
  assert.deepEqual(fsCfg, [
    "system/system_ext/etc/permissions/privapp_allowlist_network.awai.agentaccess.xml 0 0 644 capabilities=0x0",
    "system/system_ext/etc/default-permissions/default-permissions_network.awai.agentaccess.xml 0 0 644 capabilities=0x0",
  ]);
  const badEtc = await validate(c, "stage-target-files", {
    previousTree: "/home/gad/github/workspaces/x/donor", previousBootSha256: "a".repeat(64),
    tree: "/home/gad/github/workspaces/x/new-etc",
    etcFiles: JSON.stringify([{ entry: "SYSTEM/bin/evil.xml", source: "/home/gad/github/workspaces/x/a.xml", sha256: "b".repeat(64) }]),
  }, { runId: "etc-bad" });
  assert.equal(badEtc.decision, "fail-closed-block");
  assert.ok(badEtc.reasons.includes("invalid-param:etcFiles"), badEtc.reasons.join());
});

test("provider-host-build requires brokerSignerSha256 and provider-host suite includes broker pin sources", async () => {
  const { TEST_SUITES } = await import("./build-recipes.mts");
  const steps: RecipeStepRun[] = [];
  const c = ctx({ runStep: (s) => { steps.push(s); return "built\n"; } });

  const missing = await validate(c, "provider-host-build", {}, { runId: "ph-missing" });
  assert.equal(missing.decision, "fail-closed-block");
  assert.ok(missing.reasons.includes("missing-param:brokerSignerSha256"), missing.reasons.join());

  const invalid = await validate(c, "provider-host-build", { brokerSignerSha256: "not-hex" }, { runId: "ph-bad" });
  assert.equal(invalid.decision, "fail-closed-block");
  assert.ok(invalid.reasons.includes("invalid-param:brokerSignerSha256"), invalid.reasons.join());

  const pin = "a".repeat(64);
  const ok = await validate(c, "provider-host-build", { brokerSignerSha256: pin }, { runId: "ph-ok" });
  assert.equal(ok.decision, "allow-execute", ok.reasons.join());
  const run = await execute(c, ok.runId, ok.receipt, "AWAI-4591");
  assert.equal(run.state, "done");
  assert.deepEqual(steps[0].argv, ["python3", "android/provider-host/build.py", "--broker-signer-sha256", pin]);

  const javacStep = TEST_SUITES["provider-host"].steps[1].argv.join(" ");
  assert.ok(javacStep.includes("packages/awai-inference-broker/android/src/network/awai/inference/broker/SignerPinConfig.java"));
  assert.ok(javacStep.includes("android/provider-host/src/network/awai/providerhost/MurakumoBrokerBoundary.java"));
});

test("source-build-overlay accepts the 22 wagara RRO targets and stage-target-files installs overlayFiles", async () => {
  const c = ctx();
  const base = { lowerSource: "/home/gad/awai-desktop-e0b6e768/src", layerRoot: "/home/gad/github/workspaces/x/layer-wagara",
    lowerLayers: "/home/gad/github/workspaces/a/upper", hide: "vendor/motorola", binds: ".awai-qa-inputs=/home/gad/github/workspaces/a/inputs" };
  const valOk = await validate(c, "source-build-overlay", { ...base, targets: WAGARA_RRO_TARGETS }, { runId: "ov-wagara" });
  assert.equal(valOk.decision, "allow-execute", valOk.reasons.join());
  const valBad = await validate(c, "source-build-overlay", { ...base, targets: "AwaiWagaraIconOverlayEvil" }, { runId: "ov-wagara-bad" });
  assert.equal(valBad.decision, "fail-closed-block");

  const dir = mkdtempSync(path.join(tmpdir(), "wagara-ov-"));
  const src = path.join(dir, "src");
  mkdirSync(path.join(src, "build/soong"), { recursive: true });
  writeFileSync(path.join(src, "build/soong/soong_ui.bash"), `#!/usr/bin/env python3
import os, sys
mods = ${JSON.stringify(WAGARA_RRO_MODULES)}
assert sys.argv[3:] == mods, sys.argv
out = os.environ["OUT_DIR"]
for m in mods:
    full = os.path.join(out, "target/product/Generic_x86_64/system/product/overlay", m + ".apk")
    os.makedirs(os.path.dirname(full), exist_ok=True)
    open(full, "w").write("apk:" + m)
`);
  chmodSync(path.join(src, "build/soong/soong_ui.bash"), 0o755);
  const ovRes = runStep(SOURCE_BUILD_OVERLAY_STEP, {
    lowerSource: src, lowerLayers: [], layerRoot: path.join(dir, "l-wagara"), hide: [], binds: [],
    product: "lineage_Generic_x86_64_awai_ab", variant: "user", jobs: 4, outDirName: "out_awai_ab",
    targets: WAGARA_RRO_TARGETS, minFreeGiB: 0, stopBelowGiB: 0,
  });
  assert.equal(ovRes.ok, true, JSON.stringify(ovRes));
  const artifacts = ovRes.artifacts as Record<string, { sha256: string }>;
  assert.equal(Object.keys(artifacts).length, 22);
  assert.equal(artifacts["AwaiWagaraIconOverlaySettings.apk"].sha256, hex("apk:AwaiWagaraIconOverlaySettings"));
  assert.equal(artifacts["AwaiWagaraIconOverlayDougaka.apk"].sha256, hex("apk:AwaiWagaraIconOverlayDougaka"));
  assert.equal(artifacts["AwaiWagaraIconOverlayGaka.apk"].sha256, hex("apk:AwaiWagaraIconOverlayGaka"));
  assert.equal(artifacts["AwaiWagaraIconOverlayMurakumo.apk"].sha256, hex("apk:AwaiWagaraIconOverlayMurakumo"));
  assert.equal(artifacts["AwaiWagaraIconOverlayThemePicker.apk"].sha256, hex("apk:AwaiWagaraIconOverlayThemePicker"));

  const donor = path.join(dir, "donor");
  mkdirSync(path.join(donor, "SYSTEM/product/overlay"), { recursive: true });
  mkdirSync(path.join(donor, "META"), { recursive: true });
  mkdirSync(path.join(donor, "IMAGES"), { recursive: true });
  writeFileSync(path.join(donor, "IMAGES/boot.img"), "boot");
  writeFileSync(path.join(donor, "META/misc_info.txt"), "x=1\n");
  writeFileSync(path.join(donor, "META/filesystem_config.txt"), "system/product/overlay/Launcher3Overlay.apk 0 0 644 capabilities=0x0\n");
  const ovApk = path.join(dir, "AwaiWagaraIconOverlaySettings.apk");
  writeFileSync(ovApk, "ov-apk-bytes");
  const staged = runStep(STAGE_TARGET_FILES_STEP, {
    previousTree: donor, previousBootSha256: hex("boot"), tree: path.join(dir, "staged"),
    overlayFiles: [
      { entry: "SYSTEM/product/overlay/AwaiWagaraIconOverlaySettings.apk", source: ovApk, sha256: hex("ov-apk-bytes") },
    ],
  });
  assert.equal(staged.ok, true, String(staged.error));
  assert.deepEqual(staged.overlayInstalled, [
    { entry: "SYSTEM/product/overlay/AwaiWagaraIconOverlaySettings.apk", existed: false, before: null, after: hex("ov-apk-bytes"), fsConfigAdded: true },
  ]);
  assert.equal(readFileSync(path.join(dir, "staged/SYSTEM/product/overlay/AwaiWagaraIconOverlaySettings.apk"), "utf8"), "ov-apk-bytes");
  const fsCfg = readFileSync(path.join(dir, "staged/META/filesystem_config.txt"), "utf8").trim().split("\n");
  assert.deepEqual(fsCfg, [
    "system/product/overlay/Launcher3Overlay.apk 0 0 644 capabilities=0x0",
    "system/product/overlay/AwaiWagaraIconOverlaySettings.apk 0 0 644 capabilities=0x0",
  ]);
  for (const badEntry of [
    "SYSTEM/priv-app/AwaiWagaraIconOverlaySettings/AwaiWagaraIconOverlaySettings.apk",
    "SYSTEM/product/overlay/../evil.apk",
  ]) {
    const badOv = await validate(c, "stage-target-files", {
      previousTree: "/home/gad/github/workspaces/x/donor", previousBootSha256: "a".repeat(64),
      tree: "/home/gad/github/workspaces/x/new-ov",
      overlayFiles: JSON.stringify([{ entry: badEntry, source: "/home/gad/github/workspaces/x/a.apk", sha256: "b".repeat(64) }]),
    }, { runId: `ov-bad-${badEntry.length}` });
    assert.equal(badOv.decision, "fail-closed-block", badEntry);
    assert.ok(badOv.reasons.includes("invalid-param:overlayFiles") || badOv.reasons.includes("dotdot:overlayFiles"), badOv.reasons.join());
  }
});

test("source-build-overlay accepts DocumentsUI target and stage-target-files removes allowlisted AudioFX entries only", async () => {
  const c = ctx();
  const base = { lowerSource: "/home/gad/awai-desktop-e0b6e768/src", layerRoot: "/home/gad/github/workspaces/x/layer-doc",
    lowerLayers: "/home/gad/github/workspaces/a/upper", hide: "vendor/motorola", binds: ".awai-qa-inputs=/home/gad/github/workspaces/a/inputs" };
  const valDoc = await validate(c, "source-build-overlay", { ...base, targets: DOCUMENTSUI_TARGETS }, { runId: "ov-doc" });
  assert.equal(valDoc.decision, "allow-execute", valDoc.reasons.join());

  const dir = mkdtempSync(path.join(tmpdir(), "doc-audiofx-"));
  const src = path.join(dir, "src");
  mkdirSync(path.join(src, "build/soong"), { recursive: true });
  writeFileSync(path.join(src, "build/soong/soong_ui.bash"), `#!/usr/bin/env python3
import os, sys
assert sys.argv[3:] == ["DocumentsUI"], sys.argv
out = os.path.join(os.environ["OUT_DIR"], "target/product/Generic_x86_64/system/priv-app/DocumentsUI")
os.makedirs(out, exist_ok=True)
open(os.path.join(out, "DocumentsUI.apk"), "w").write("doc-apk")
`);
  chmodSync(path.join(src, "build/soong/soong_ui.bash"), 0o755);
  const ovRes = runStep(SOURCE_BUILD_OVERLAY_STEP, {
    lowerSource: src, lowerLayers: [], layerRoot: path.join(dir, "l-doc"), hide: [], binds: [],
    product: "lineage_Generic_x86_64_awai_ab", variant: "user", jobs: 4, outDirName: "out_awai_ab",
    targets: DOCUMENTSUI_TARGETS, minFreeGiB: 0, stopBelowGiB: 0,
  });
  assert.equal(ovRes.ok, true, JSON.stringify(ovRes));
  const artifacts = ovRes.artifacts as Record<string, { sha256: string }>;
  assert.equal(artifacts["DocumentsUI.apk"].sha256, hex("doc-apk"));

  const donor = path.join(dir, "donor");
  for (const rel of AUDIOFX_REMOVE_ENTRIES) {
    const full = path.join(donor, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, "audiofx:" + rel);
  }
  mkdirSync(path.join(donor, "META"), { recursive: true });
  mkdirSync(path.join(donor, "IMAGES"), { recursive: true });
  writeFileSync(path.join(donor, "IMAGES/boot.img"), "boot");
  writeFileSync(path.join(donor, "META/misc_info.txt"), "x=1\n");
  writeFileSync(path.join(donor, "META/filesystem_config.txt"), [
    "system/system_ext/priv-app/AudioFX 0 0 755 capabilities=0x0",
    "system/system_ext/priv-app/AudioFX/AudioFX.apk 0 0 644 capabilities=0x0",
    "system/system_ext/priv-app/AudioFX/oat 0 0 755 capabilities=0x0",
    "system/system_ext/priv-app/AudioFX/oat/x86_64 0 0 755 capabilities=0x0",
    "system/system_ext/priv-app/AudioFX/oat/x86_64/AudioFX.odex 0 0 644 capabilities=0x0",
    "system/system_ext/priv-app/AudioFX/oat/x86_64/AudioFX.vdex 0 0 644 capabilities=0x0",
    "system/system_ext/etc/permissions/AudioFX.xml 0 0 644 capabilities=0x0",
    "system/priv-app/DocumentsUI/DocumentsUI.apk 0 0 644 capabilities=0x0",
  ].join("\n") + "\n");
  writeFileSync(path.join(donor, "META/apkcerts.txt"), [
    'name="AudioFX.apk" certificate="a.x509.pem" private_key="a.pk8"',
    'name="DocumentsUI.apk" certificate="b.x509.pem" private_key="b.pk8"',
  ].join("\n") + "\n");

  const staged = runStep(STAGE_TARGET_FILES_STEP, {
    previousTree: donor, previousBootSha256: hex("boot"), tree: path.join(dir, "staged"),
    removeEntries: [...AUDIOFX_REMOVE_ENTRIES],
  });
  assert.equal(staged.ok, true, String(staged.error));
  assert.equal((staged.removedEntries as Array<{ existed: boolean }>).filter((r) => r.existed).length, 4);
  for (const rel of AUDIOFX_REMOVE_ENTRIES) {
    assert.equal(existsSync(path.join(dir, "staged", rel)), false, rel);
  }
  assert.equal(existsSync(path.join(dir, "staged/SYSTEM/system_ext/priv-app/AudioFX")), false);
  const fsCfg = readFileSync(path.join(dir, "staged/META/filesystem_config.txt"), "utf8").trim().split("\n");
  assert.deepEqual(fsCfg, ["system/priv-app/DocumentsUI/DocumentsUI.apk 0 0 644 capabilities=0x0"]);
  const apkCerts = readFileSync(path.join(dir, "staged/META/apkcerts.txt"), "utf8").trim().split("\n");
  assert.deepEqual(apkCerts, ['name="DocumentsUI.apk" certificate="b.x509.pem" private_key="b.pk8"']);

  const valRmOk = await validate(c, "stage-target-files", {
    previousTree: "/home/gad/github/workspaces/x/donor", previousBootSha256: "a".repeat(64),
    tree: "/home/gad/github/workspaces/x/new-rm",
    removeEntries: JSON.stringify(AUDIOFX_REMOVE_ENTRIES),
  }, { runId: "rm-audiofx-ok" });
  assert.equal(valRmOk.decision, "allow-execute", valRmOk.reasons.join());

  for (const badEntry of [
    "SYSTEM/priv-app/DocumentsUI/DocumentsUI.apk",
    "SYSTEM/framework/services.jar",
    "SYSTEM/system_ext/priv-app/AudioFX/../evil.apk",
  ]) {
    const valRmBad = await validate(c, "stage-target-files", {
      previousTree: "/home/gad/github/workspaces/x/donor", previousBootSha256: "a".repeat(64),
      tree: "/home/gad/github/workspaces/x/new-rm-bad",
      removeEntries: JSON.stringify([badEntry]),
    }, { runId: `rm-bad-${badEntry.length}` });
    assert.equal(valRmBad.decision, "fail-closed-block", badEntry);
    assert.ok(valRmBad.reasons.includes("invalid-param:removeEntries") || valRmBad.reasons.includes("dotdot:removeEntries"), valRmBad.reasons.join());
  }
});

test("source-build-overlay accepts services target and stage-target-files replaces frameworkFiles safely", async () => {
  const c = ctx();
  const base = { lowerSource: "/home/gad/awai-desktop-e0b6e768/src", layerRoot: "/home/gad/github/workspaces/x/layer-svc",
    lowerLayers: "/home/gad/github/workspaces/a/upper", hide: "vendor/motorola", binds: ".awai-qa-inputs=/home/gad/github/workspaces/a/inputs" };
  const valOk = await validate(c, "source-build-overlay", { ...base, targets: SERVICES_TARGETS }, { runId: "ov-svc" });
  assert.equal(valOk.decision, "allow-execute", valOk.reasons.join());
  const valBad = await validate(c, "source-build-overlay", { ...base, targets: "services framework" }, { runId: "ov-svc-bad" });
  assert.equal(valBad.decision, "fail-closed-block");

  const dir = mkdtempSync(path.join(tmpdir(), "svc-ov-"));
  const src = path.join(dir, "src");
  mkdirSync(path.join(src, "build/soong"), { recursive: true });
  writeFileSync(path.join(src, "build/soong/soong_ui.bash"), `#!/usr/bin/env python3
import os, sys, zipfile
assert sys.argv[3:] == ["services"], sys.argv
out = os.path.join(os.environ["OUT_DIR"], "target/product/Generic_x86_64/system/framework")
os.makedirs(out, exist_ok=True)
with zipfile.ZipFile(os.path.join(out, "services.jar"), "w") as z:
    z.writestr("classes.dex", b"awai-ethernet: ensureAgentAccessOverlayOp")
`);
  chmodSync(path.join(src, "build/soong/soong_ui.bash"), 0o755);
  const ovRes = runStep(SOURCE_BUILD_OVERLAY_STEP, {
    lowerSource: src, lowerLayers: [], layerRoot: path.join(dir, "l-svc"), hide: [], binds: [],
    product: "lineage_Generic_x86_64_awai_ab", variant: "user", jobs: 4, outDirName: "out_awai_ab",
    targets: SERVICES_TARGETS, minFreeGiB: 0, stopBelowGiB: 0,
  });
  assert.equal(ovRes.ok, true, JSON.stringify(ovRes));
  assert.deepEqual(ovRes.servicesChecks, { awaiEthernet: true, ensureAgentAccessOverlayOp: true });

  const donor = path.join(dir, "donor");
  mkdirSync(path.join(donor, "SYSTEM/framework/oat/x86_64"), { recursive: true });
  mkdirSync(path.join(donor, "META"), { recursive: true });
  mkdirSync(path.join(donor, "IMAGES"), { recursive: true });
  writeFileSync(path.join(donor, "IMAGES/boot.img"), "boot");
  writeFileSync(path.join(donor, "META/misc_info.txt"), "x=1\n");
  writeFileSync(path.join(donor, "SYSTEM/framework/services.jar"), "old-jar");
  writeFileSync(path.join(donor, "SYSTEM/framework/oat/x86_64/services.odex"), "old-odex");
  const newJar = path.join(dir, "services.jar");
  const newOdex = path.join(dir, "services.odex");
  writeFileSync(newJar, "new-jar");
  writeFileSync(newOdex, "new-odex");
  const staged = runStep(STAGE_TARGET_FILES_STEP, {
    previousTree: donor, previousBootSha256: hex("boot"), tree: path.join(dir, "staged"),
    frameworkFiles: [
      { entry: "SYSTEM/framework/services.jar", source: newJar, sha256: hex("new-jar") },
      { entry: "SYSTEM/framework/oat/x86_64/services.odex", source: newOdex, sha256: hex("new-odex") },
    ],
  });
  assert.equal(staged.ok, true, String(staged.error));
  assert.equal(readFileSync(path.join(dir, "staged/SYSTEM/framework/services.jar"), "utf8"), "new-jar");
  assert.equal(readFileSync(path.join(dir, "staged/SYSTEM/framework/oat/x86_64/services.odex"), "utf8"), "new-odex");

  const fourteenOverlays = WAGARA_RRO_MODULES.map((m) => ({
    entry: `SYSTEM/product/overlay/${m}.apk`,
    source: `/home/gad/github/workspaces/x/verified-out/overlays/${m}.apk`,
    sha256: "b".repeat(64),
  }));
  const ov14 = await validate(c, "stage-target-files", {
    previousTree: "/home/gad/github/workspaces/x/donor", previousBootSha256: "a".repeat(64),
    tree: "/home/gad/github/workspaces/x/new-14",
    overlayFiles: JSON.stringify(fourteenOverlays),
  }, { runId: "ov-14-ok" });
  assert.equal(ov14.decision, "allow-execute", ov14.reasons.join());

  for (const badEntry of [
    "SYSTEM/framework/framework.jar",
    "SYSTEM/framework/oat/x86_64/../services.odex",
  ]) {
    const badFw = await validate(c, "stage-target-files", {
      previousTree: "/home/gad/github/workspaces/x/donor", previousBootSha256: "a".repeat(64),
      tree: "/home/gad/github/workspaces/x/new-fw",
      frameworkFiles: JSON.stringify([{ entry: badEntry, source: "/home/gad/github/workspaces/x/a.jar", sha256: "b".repeat(64) }]),
    }, { runId: `fw-bad-${badEntry.length}` });
    assert.equal(badFw.decision, "fail-closed-block", badEntry);
    assert.ok(badFw.reasons.includes("invalid-param:frameworkFiles") || badFw.reasons.includes("dotdot:frameworkFiles"), badFw.reasons.join());
  }
});

test("staging refuses an image whose system apps were built without a repair of this repository (AWAI-4687)", () => {
  for (const r of SOURCE_REPAIRS) {
    const patch = readFileSync(path.join(import.meta.dirname, "../patches", `${r.id}.patch`), "utf8");
    assert.ok(patch.split("\n").some((l) => l.startsWith("+") && l.includes(`Log.i(TAG, "${r.marker}")`)), r.id);
  }
  const dir = mkdtempSync(path.join(tmpdir(), "repair-"));
  const donor = path.join(dir, "donor");
  const app = (file: string, text: string) => execFileSync("python3", ["-I", "-c", "import sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],'w') as z: z.writestr('classes.dex','other'); z.writestr('classes2.dex',sys.argv[2])", file, text]);
  for (const d of ["META", "IMAGES"]) mkdirSync(path.join(donor, d), { recursive: true });
  writeFileSync(path.join(donor, "IMAGES/boot.img"), "boot");
  writeFileSync(path.join(donor, "META/misc_info.txt"), "x=1\n");
  const replacements = SOURCE_REPAIRS.map((r, i) => {
    const entry = r.entries[0]!, source = path.join(dir, `new-${i}.apk`);
    mkdirSync(path.join(donor, path.dirname(entry)), { recursive: true });
    app(path.join(donor, entry), "the code before the repair");
    app(source, r.marker);
    return { entry, source, sha256: createHash("sha256").update(readFileSync(source)).digest("hex") };
  });
  const stage = (name: string, more: object) => runStep(STAGE_TARGET_FILES_STEP, { previousTree: donor, previousBootSha256: hex("boot"), tree: path.join(dir, name), sourceRepairs: SOURCE_REPAIRS, ...more });
  const seen = (present: boolean) => SOURCE_REPAIRS.map((r) => ({ id: r.id, app: r.entries[0], present }));
  const old = stage("old", {});
  assert.equal(old.ok, false);
  assert.match(String(old.error), /built without a repair .*launcher3-taskbar.*, lineage-sdk-no-trust-welcome/);
  const half = stage("half", { replacements: [replacements[0]] });
  assert.match(String(half.error), /repository: lineage-sdk-no-trust-welcome /);
  const accepted = stage("accepted", { acceptMissingRepairs: true });
  assert.deepEqual([accepted.ok, accepted.sourceRepairs], [true, seen(false)]);
  const fixed = stage("fixed", { replacements });
  assert.deepEqual([fixed.ok, fixed.sourceRepairs], [true, seen(true)]);
  assert.equal(stage("neither-app", { previousTree: donor, sourceRepairs: [{ id: "x", marker: "y", entries: ["SYSTEM/app/None/None.apk"] }] }).ok, true);
});

test("staging refuses Hozon and Drive until an app check found a person's files again after the update (AWAI-4697)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keeps-")), donor = path.join(dir, "donor");
  for (const d of ["META", "IMAGES"]) mkdirSync(path.join(donor, d), { recursive: true });
  writeFileSync(path.join(donor, "IMAGES/boot.img"), "boot"); writeFileSync(path.join(donor, "META/misc_info.txt"), "x=1\n");
  const source = path.join(dir, "hozon.apk"); writeFileSync(source, "new hozon");
  const apk = { entry: "SYSTEM/product/app/AwaiStandardHozon/AwaiStandardHozon.apk", source, sha256: hex("new hozon") };
  let n = 0;
  const stage = (check?: object, sha?: string) => {
    const file = path.join(dir, `results-${++n}.json`), body = JSON.stringify({ apps: check ? [check] : [] }); writeFileSync(file, body);
    return runStep(STAGE_TARGET_FILES_STEP, { previousTree: donor, previousBootSha256: hex("boot"), tree: path.join(dir, `tree-${n}`), addApps: [apk], updateChecks: [{ source: file, sha256: sha ?? hex(body) }] });
  };
  const pass = { sha256: apk.sha256, complete: true, carriedOver: true, dataFoundAgain: true };
  for (const bad of [undefined, { ...pass, sha256: hex("other") }, { ...pass, carriedOver: undefined }, { ...pass, complete: false }])
    assert.match(String(stage(bad).error), /no passing app check over the published build .*AwaiStandardHozon/);
  assert.match(String(stage(pass, hex("other")).error), /updateChecks digest mismatch/);
  const good = stage(pass);
  assert.equal(good.ok, true, String(good.error));
});

test("stage-target-files allows replacing SYSTEM/product/app/AwaiHome/AwaiHome.apk and rejects invalid product paths", async () => {
  const c = ctx();
  const dir = mkdtempSync(path.join(tmpdir(), "home-rep-"));
  const donor = path.join(dir, "donor");
  mkdirSync(path.join(donor, "SYSTEM/product/app/AwaiHome"), { recursive: true });
  mkdirSync(path.join(donor, "META"), { recursive: true });
  mkdirSync(path.join(donor, "IMAGES"), { recursive: true });
  writeFileSync(path.join(donor, "IMAGES/boot.img"), "boot");
  writeFileSync(path.join(donor, "META/misc_info.txt"), "x=1\n");
  writeFileSync(path.join(donor, "SYSTEM/product/app/AwaiHome/AwaiHome.apk"), "old-home");
  const newHome = path.join(dir, "AwaiHome-v25-signed.apk");
  writeFileSync(newHome, "new-home-v25");
  // Home goes in only with a check of this very APK that saw no packet of it leave the device (AWAI-4999).
  let n = 0;
  const stage = (check?: object) => {
    const source = path.join(dir, `results-${++n}.json`), body = JSON.stringify({ apps: check ? [check] : [] }); writeFileSync(source, body);
    return runStep(STAGE_TARGET_FILES_STEP, {
      previousTree: donor, previousBootSha256: hex("boot"), tree: path.join(dir, "staged"), updateChecks: [{ source, sha256: hex(body) }],
      replacements: [{ entry: "SYSTEM/product/app/AwaiHome/AwaiHome.apk", source: newHome, sha256: hex("new-home-v25") }],
    });
  };
  const quiet = { id: "network.awai.home/contacts-nobody", sha256: hex("new-home-v25"), complete: true, webLog: [{ requests: [] }, { requests: [] }], network: { expected: "none", packetsLeft: 0 } };
  for (const bad of [undefined, { ...quiet, sha256: hex("other") }, { ...quiet, complete: false }, { ...quiet, id: "network.awai.home/other" }, { ...quiet, webLog: undefined },
    { ...quiet, network: { expected: "declared", packetsLeft: 0 } }, { ...quiet, network: { expected: "none", packetsLeft: 3 } }, { ...quiet, network: { expected: "none", packetsLeft: null } }])
    assert.match(String(stage(bad).error), /no passing app check network\.awai\.home\/contacts-nobody/, JSON.stringify(bad));
  const staged = stage(quiet);
  assert.equal(staged.ok, true, String(staged.error));
  assert.equal(readFileSync(path.join(dir, "staged/SYSTEM/product/app/AwaiHome/AwaiHome.apk"), "utf8"), "new-home-v25");

  const valOk = await validate(c, "stage-target-files", {
    previousTree: "/home/gad/github/workspaces/x/donor", previousBootSha256: "a".repeat(64),
    tree: "/home/gad/github/workspaces/x/new-home",
    replacements: JSON.stringify([{ entry: "SYSTEM/product/app/AwaiHome/AwaiHome.apk", source: "/home/gad/github/workspaces/x/AwaiHome-v25-signed.apk", sha256: "b".repeat(64) }]),
  }, { runId: "home-prod-ok" });
  assert.equal(valOk.decision, "allow-execute", valOk.reasons.join());

  const valBad = await validate(c, "stage-target-files", {
    previousTree: "/home/gad/github/workspaces/x/donor", previousBootSha256: "a".repeat(64),
    tree: "/home/gad/github/workspaces/x/new-home-bad",
    replacements: JSON.stringify([{ entry: "SYSTEM/product/etc/AwaiHome.apk", source: "/home/gad/github/workspaces/x/AwaiHome.apk", sha256: "b".repeat(64) }]),
  }, { runId: "home-prod-bad" });
  assert.equal(valBad.decision, "fail-closed-block");
  assert.ok(valBad.reasons.includes("invalid-param:replacements"), valBad.reasons.join());
});

test("cuttlefish-manimani-ipc-qa: inventory digests, Murakumo first, deny/back/approve, shell refused, AOSP test key re-sign", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cfmm-"));
  const host = path.join(dir, "host");
  mkdirSync(path.join(host, "bin"), { recursive: true });
  const log = path.join(dir, "adb.log");
  writeFileSync(path.join(host, "bin/launch_cvd"), "#!/usr/bin/env python3\n");
  writeFileSync(path.join(host, "bin/stop_cvd"), "#!/usr/bin/env python3\n");
  const ui = '<?xml version="1.0"?><hierarchy><node text="" content-desc="メッセージ" bounds="[100,900][700,960]"/>' +
    '<node text="" content-desc="送信" bounds="[720,900][780,960]"/><node text="営 からの生成" bounds="[600,300][1300,360]"/>' +
    '<node text="キャンセル" bounds="[900,700][1000,760]"/><node text="生成する" bounds="[1100,700][1300,760]"/></hierarchy>';
  writeFileSync(path.join(host, "bin/adb"), `#!/usr/bin/env python3
import os, sys
args = sys.argv[1:]
open(${JSON.stringify(log)}, "a").write(os.environ.get("ANDROID_ADB_SERVER_PORT", "") + " " + " ".join(args) + "\\n")
if args[:1] == ["-s"]: args = args[2:]
if args[:1] == ["exec-out"]: sys.stdout.buffer.write(b"\\x89PNG fake"); sys.exit(0)
if args[:1] == ["install"]: print("Success"); sys.exit(0)
if args[:1] != ["shell"]: sys.exit(0)
c = args[1]
if c.startswith("am start") or c.startswith("content call"): print("java.lang.SecurityException: Permission Denial"); sys.exit(0)
if c.startswith("dumpsys package network.itonami.app | grep -A40"): print("    android.permission.INTERNET"); sys.exit(0)
if c.startswith("dumpsys package network.itonami.app"): print("      network.awai.permission.LOCAL_INFERENCE: granted=true"); sys.exit(0)
if c == "id -u": print("2000"); sys.exit(0)
out = {"getprop sys.boot_completed": "1", "cat /data/local/tmp/awai-qa.xml": ${JSON.stringify(ui)}}.get(c, "")
print(out)
`);
  const signer = path.join(dir, "apksigner");
  writeFileSync(signer, `#!/usr/bin/env python3
import sys
a = sys.argv[1:]
if a[0] == "sign": open(a[a.index("--out") + 1], "w").write("resigned"); sys.exit(0)
print("Signer #1 certificate SHA-256 digest: " + "c8" * 32)
`);
  for (const b of ["bin/launch_cvd", "bin/stop_cvd", "bin/adb"]) chmodSync(path.join(host, b), 0o755);
  chmodSync(signer, 0o755);
  const apks = path.join(dir, "apks"); mkdirSync(apks);
  for (const m of ["AwaiStandardMurakumo", "AwaiStandardItonami", "AwaiHome"]) writeFileSync(path.join(apks, m + ".apk"), m);
  const shm = path.join(dir, "shm"); mkdirSync(shm);
  const net = fakeTaps(path.join(dir, "net"), 7);
  const sha = { murakumo: hex("AwaiStandardMurakumo"), itonami: hex("AwaiStandardItonami"), home: hex("AwaiHome") };
  const base = { hostPackage: host, images: dir, runTag: "m1", timeoutSec: 30, shmRoot: shm, baseInstanceNum: "7", flags: [], netRoot: net,
    apks, apkSha256: sha, testKeyDir: dir, apksigner: signer, setupRestart: false };
  // An APK that is not the inventoried one stops the run before anything is installed.
  const bad = runStep(CUTTLEFISH_MANIMANI_IPC_QA_STEP, { ...base, evidence: path.join(dir, "ev0"), apkSha256: { ...sha, itonami: hex("other") } });
  assert.equal(bad.error, "AwaiStandardItonami.apk does not match its inventory digest");
  assert.equal(bad.runtimeRemoved, true);
  assert.doesNotMatch(readFileSync(log, "utf8"), / install /);
  const r = runStep(CUTTLEFISH_MANIMANI_IPC_QA_STEP, { ...base, runTag: "m2", evidence: path.join(dir, "ev") });
  assert.equal(r.ok, true, JSON.stringify(r));
  const phases = r.phases as Array<Record<string, unknown>>;
  assert.deepEqual(phases.map((x) => [x.phase, x.confirmation]), [["09-home-deny", true], ["10-deny", true], ["11-back", true], ["12-approve", true], ["20-resigned", true]]);
  assert.equal(phases[0].homeDialog, false, "the fake UI has no Home review");
  const checks = r.checks as Record<string, Record<string, unknown>>;
  assert.equal(checks.resignedSigner as unknown, "c8".repeat(32));
  assert.equal(checks.verdicts.sameSignerConfirmation, true);
  assert.equal(checks.verdicts.shellRefused, true);
  assert.deepEqual(checks.internetRequested, { itonami: true, murakumo: false });
  assert.equal(checks.verdicts.resignedNoConfirmation, false);
  const calls = readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("15007 "));
  const installs = calls.filter((l) => / install /.test(l)).map((l) => path.basename(l.split(" ").pop() as string));
  assert.deepEqual(installs, ["AwaiStandardMurakumo.apk", "AwaiStandardItonami.apk", "AwaiHome.apk", "AwaiHome.apk", "itonami-aosp-testkey.apk"]);
  assert.equal((checks.headroom as unknown as Record<string, number>).minShmGiB, 6);
  assert.equal(checks.rootUid as unknown, "2000");
  assert.equal(checks.modelStaged as unknown, null, "no model given, nothing staged");
  const uninstall = calls.findIndex((l) => / uninstall network\.itonami\.app/.test(l));
  assert.ok(uninstall > 0 && uninstall < calls.findIndex((l) => /itonami-aosp-testkey\.apk/.test(l)));
  assert.ok(calls.some((l) => /shell input tap 1200 730/.test(l)), "生成する tapped");
  assert.ok(calls.some((l) => /shell input tap 950 730/.test(l)), "キャンセル tapped");
  assert.ok(calls.some((l) => /shell input keyevent KEYCODE_BACK/.test(l)));
  assert.ok(calls.some((l) => /shell input text hello$/.test(l)));
  assert.ok(!calls.some((l) => / reboot$/.test(l)), "no setup restart");
  const unroot = calls.findIndex((l) => / unroot$/.test(l));
  assert.ok(unroot > 0 && unroot < calls.findIndex((l) => /shell am start -W -n network\.awai\.murakumo/.test(l)));
  assert.equal(r.runtimeRemoved, true);
});

test("cuttlefish-preota-rc-qa: digest gate, 4 passes, shell refused, clock restored, runtime removed", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cfpre-"));
  const host = path.join(dir, "host");
  mkdirSync(path.join(host, "bin"), { recursive: true });
  const log = path.join(dir, "adb.log");
  writeFileSync(path.join(host, "bin/launch_cvd"), "#!/usr/bin/env python3\n");
  writeFileSync(path.join(host, "bin/stop_cvd"), "#!/usr/bin/env python3\n");
  const stateFile = path.join(dir, "ui-state.txt");
  writeFileSync(stateFile, "confirm=0\nhomeconfirm=0\nstore=0\ndialog=0\nuid=0\nepoch=1798115000\n");
  writeFileSync(path.join(host, "bin/adb"), `#!/usr/bin/env python3
import calendar, os, re, sys, time
args = sys.argv[1:]
open(${JSON.stringify(log)}, "a").write(os.environ.get("ANDROID_ADB_SERVER_PORT", "") + " " + " ".join(args) + "\\n")
if args[:1] == ["-s"]: args = args[2:]
st = dict(l.split("=", 1) for l in open(${JSON.stringify(stateFile)}).read().splitlines() if "=" in l)
def save():
    open(${JSON.stringify(stateFile)}, "w").write("\\n".join(f"{k}={v}" for k, v in st.items()) + "\\n")
if args[:1] == ["unroot"]:
    st["uid"] = "2000"; save(); sys.exit(0)
if args[:1] == ["root"]:
    st["uid"] = "0"; save(); sys.exit(0)
if args[:1] == ["exec-out"]: sys.stdout.buffer.write(b"\\x89PNG fake"); sys.exit(0)
if args[:1] == ["install"]:
    if "AwaiStore-v19-test.apk" in args[-1]:
        st["store"] = "19"; st["dialog"] = "0"; save()
    elif "AwaiStandardItonamiStore.apk" in args[-1]:
        st["store"] = "18"; st["dialog"] = "0"; save()
    print("Success"); sys.exit(0)
if args[:1] in (["uninstall"], ["push"]): print("Success"); sys.exit(0)
if args[:1] != ["shell"]: sys.exit(0)
c = args[1]
if c == "input tap 750 937":
    st["homeconfirm"] = "1"; save(); sys.exit(0)
if c == "input tap 500 730":
    st["homeconfirm"] = "0"; st["confirm"] = "1"; save(); sys.exit(0)
if c in ("input tap 950 730", "input tap 1200 730", "input keyevent KEYCODE_BACK"):
    st["homeconfirm"] = "0"; st["confirm"] = "0"; st["dialog"] = "0"; save(); sys.exit(0)
if c == "input tap 200 330":
    st["dialog"] = "1"; save(); sys.exit(0)
m = re.fullmatch(r"date -u (\\d\\d)(\\d\\d)(\\d\\d)(\\d\\d)(\\d{4})\\.(\\d\\d)", c)
if m:
    mo, d, H, M, Y, S = map(int, m.groups())
    st["epoch"] = str(calendar.timegm((Y, mo, d, H, M, S, 0, 0, 0))); save(); sys.exit(0)
if c.startswith("date -u -s @"):
    st["epoch"] = c.split("@", 1)[1].strip(); save(); sys.exit(0)
if c.startswith("date -u +%s"): print(st["epoch"]); sys.exit(0)
if c.startswith("am start -W -n network.awai.murakumo/.InferenceRequestActivity") or c.startswith("content call") or c.startswith("content query"): print("java.lang.SecurityException: Permission Denial"); sys.exit(0)
if c.startswith("cmd package resolve-activity --brief -a android.intent.action.VIEW"): print("network.awai.burauza/.MainActivity"); sys.exit(0)
if c.startswith("cmd package query-services"): print("    name=network.awai.kagitaba.KagitabaCredentialProviderService\\n    packageName=network.awai.kagitaba"); sys.exit(0)
if c.startswith("dumpsys package network.awai.murakumo.net | grep -A40"): print("    android.permission.INTERNET"); sys.exit(0)
if c.startswith("dumpsys package network.itonami.app") or c.startswith("dumpsys package network.awai.murakumo.net"): print("      network.awai.permission.LOCAL_INFERENCE: granted=true"); sys.exit(0)
if c == "id -u" or c.startswith("su 0 id -u"): print(st["uid"]); sys.exit(0)
if c.startswith("sha256sum"): print("${hex("gguf")}  /sdcard/Download/Qwen3-0.6B-Q8_0.gguf"); sys.exit(0)
if c.startswith("stat -c"): print("10123:10123"); sys.exit(0)
if c == "cat /data/local/tmp/awai-qa.xml":
    parts = [
        '<node text="あとで設定" bounds="[100,800][300,860]"/>',
        '<node text="Awai をひらく" enabled="false" bounds="[100,900][300,960]"/>',
        '<node text="" class="android.widget.EditText" package="network.awai.home" bounds="[822,915][1498,959]"/>',
        '<node text="" content-desc="送信" bounds="[720,900][780,974]"/>',
        '<node text="署名が一致しません" bounds="[100,100][500,140]"/>',
        '<node text="追加を停止しました" bounds="[100,200][500,240]"/>',
    ]
    if st.get("homeconfirm") == "1":
        parts += [
            '<node text="営の Manimani に渡しますか？" bounds="[400,200][800,260]"/>',
            '<node text="今回のみ" bounds="[400,700][600,760]"/>',
        ]
    elif st.get("confirm") == "1":
        parts += [
            '<node text="営 からの生成" bounds="[600,300][1300,360]"/>',
            '<node text="キャンセル" bounds="[900,700][1000,760]"/>',
            '<node text="生成する" bounds="[1100,700][1300,760]"/>',
        ]
    else:
        parts.append('<node text="回答" bounds="[100,400][300,440]"/>')
    if st.get("store") == "19":
        parts.append('<node text="署名付きカタログを確認" bounds="[100,300][300,360]"/>')
    if st.get("dialog") == "1":
        parts.append('<node text="カタログの取得を確認" bounds="[400,300][800,360]"/>')
    print('<?xml version="1.0"?><hierarchy>' + ''.join(parts) + '</hierarchy>')
    sys.exit(0)
print({"getprop sys.boot_completed": "1", "dumpsys activity activities | grep -E 'topResumedActivity|ResumedActivity:' | head -2": "topResumedActivity=ActivityRecord{1 u0 network.awai.burauza/.MainActivity}"}.get(c, ""))
`);
  const signer = path.join(dir, "apksigner");
  writeFileSync(signer, `#!/usr/bin/env python3
import os, sys
a = sys.argv[1:]
if a[0] == "sign":
    open(a[a.index("--out") + 1], "w").write("resigned")
    sys.exit(0)
name = os.path.basename(a[-1])
d = {"AwaiStandardBurauza-v1000-signed.apk": "3c60dcdb0ab81fa02591b410f28b73ae3b841e2d337380e450b58f30bc973bb2",
     "AwaiStandardKagitaba-v1000-signed.apk": "829764328c3acf28373e13014db6986a4c7d4e321f7cd5ee63f8d3788349be5c",
     "AwaiStandardItonami-v1005-signed.apk": "24cb740848c3fd946decb46f3d0b6b871b7d3ce097a30eb30f5ddcd5d81c67f4",
     "AwaiStandardMurakumo-v1001-signed.apk": "24cb740848c3fd946decb46f3d0b6b871b7d3ce097a30eb30f5ddcd5d81c67f4",
     "AwaiStandardMurakumoNet-v1000-signed.apk": "24cb740848c3fd946decb46f3d0b6b871b7d3ce097a30eb30f5ddcd5d81c67f4"}.get(name, "a4" * 32)
print("Signer #1 certificate SHA-256 digest: " + d)
`);
  for (const b of ["bin/launch_cvd", "bin/stop_cvd", "bin/adb"]) chmodSync(path.join(host, b), 0o755);
  chmodSync(signer, 0o755);
  const apks = path.join(dir, "apks"); mkdirSync(apks);
  const names = [
    "AwaiHome-v26-signed.apk", "AwaiHome-v26-testkey-unsigned.apk",
    "AwaiStandardBurauza-v1000-signed.apk", "AwaiStandardKagitaba-v1000-signed.apk",
    "AwaiStandardItonami-v1005-unsigned.apk", "AwaiStandardItonami-v1005-signed.apk",
    "AwaiStandardItonami-v1005-testkey-unsigned.apk",
    "AwaiStandardMurakumo-v1001-unsigned.apk", "AwaiStandardMurakumo-v1001-signed.apk",
    "AwaiStandardMurakumoNet-v1000-unsigned.apk", "AwaiStandardMurakumoNet-v1000-signed.apk",
    "AwaiStore-v19-test.apk", "awai-yotei.apk", "shirohan.apk",
  ];
  const apkDigests: Record<string, string> = {};
  for (const n of names) { writeFileSync(path.join(apks, n), n); apkDigests[n] = hex(n); }
  const storeRc147Apk = path.join(dir, "AwaiStandardItonamiStore.apk");
  writeFileSync(storeRc147Apk, "rc147");
  const gguf = path.join(dir, "qwen3.gguf");
  writeFileSync(gguf, "gguf");
  const shm = path.join(dir, "shm"); mkdirSync(shm);
  const net = fakeTaps(path.join(dir, "net"), 8);
  const base = {
    hostPackage: host, images: dir, runTag: "pre1", timeoutSec: 30, shmRoot: shm, baseInstanceNum: "8", flags: [], netRoot: net,
    apks, apkDigests, storeRc147Apk, storeRc147Sha256: hex("rc147"), gguf, ggufSha256: hex("gguf"),
    testKeyDir: dir, apksigner: signer, setupRestart: false,
  };
  const c = ctx();
  const valOk = await validate(c, "cuttlefish-preota-rc-qa", {
    hostPackage: "/home/gad/github/workspaces/h", images: "/home/gad/github/workspaces/i",
    evidence: "/home/gad/github/workspaces/e", apks: "/home/gad/github/workspaces/a",
    storeRc147Apk: "/home/gad/github/workspaces/s.apk", storeRc147Sha256: hex("rc147"),
    homeSignedSha256: hex("hs"), homeTestkeySha256: hex("ht"), burauzaSha256: hex("b"),
    kagitabaSha256: hex("k"), itonamiUnsignedSha256: hex("iu"), itonamiTestkeySha256: hex("it"),
    murakumoSha256: hex("m"), murakumoNetSha256: hex("mn"), storeTestSha256: hex("st"),
    yoteiSha256: hex("y"), shirohanSha256: hex("sh"),
    testKeyDir: "/home/gad/github/workspaces/tk", apksigner: "/home/gad/github/workspaces/as",
    runTag: "pre1", baseInstanceNum: "8",
  });
  assert.equal(valOk.decision, "allow-execute", valOk.reasons.join(","));
  const bad = runStep(CUTTLEFISH_PREOTA_RC_QA_STEP, { ...base, evidence: path.join(dir, "ev0"), storeRc147Sha256: hex("wrong") });
  assert.equal(bad.error, "storeRc147Apk does not match its expected digest");
  assert.equal(bad.runtimeRemoved, true);
  assert.doesNotMatch(readFileSync(log, "utf8"), / install /);
  const r = runStep(CUTTLEFISH_PREOTA_RC_QA_STEP, { ...base, runTag: "pre2", evidence: path.join(dir, "ev") });
  assert.equal(r.ok, true, JSON.stringify(r));
  const v = (r.checks as Record<string, Record<string, boolean>>).verdicts;
  for (const [k, val] of Object.entries(v)) assert.equal(val, true, k);
  assert.equal(r.runtimeRemoved, true);
  const calls = readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("15008 "));
  assert.ok(calls.filter((l) => /shell date -u \d{12}\.\d{2}/.test(l)).length >= 4, "clocks changed and restored");
  // Also exercise useSignedTrio=true (production-signed Murakumo/Itonami/MurakumoNet without testkey pre-resign).
  const signedDigests: Record<string, string> = {};
  for (const n of [
    "AwaiHome-v26-signed.apk", "AwaiStandardBurauza-v1000-signed.apk", "AwaiStandardKagitaba-v1000-signed.apk",
    "AwaiStandardItonami-v1005-signed.apk", "AwaiStandardMurakumo-v1001-signed.apk", "AwaiStandardMurakumoNet-v1000-signed.apk",
    "AwaiStore-v19-test.apk", "awai-yotei.apk", "shirohan.apk",
  ]) signedDigests[n] = apkDigests[n];
  const r2 = runStep(CUTTLEFISH_PREOTA_RC_QA_STEP, { ...base, runTag: "pre3", evidence: path.join(dir, "ev3"), useSignedTrio: true, apkDigests: signedDigests });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  const v2 = (r2.checks as Record<string, Record<string, boolean>>).verdicts;
  for (const [k, val] of Object.entries(v2)) assert.equal(val, true, "signedTrio:" + k);
  assert.equal(r2.runtimeRemoved, true);
});

test("build-record: ties manifest, patches, kernel configuration and app versions to the target-files digest (AWAI-3061)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "record-")), at = (name: string) => path.join(dir, name), pin = "1".repeat(40), moved = "2".repeat(40);
  execFileSync("python3", ["-I", "-c", `
import gzip, os, struct, sys, zipfile
d, pin = sys.argv[1:3]
config = gzip.compress(b"CONFIG_A=y\\nCONFIG_B=m\\n# CONFIG_C is not set\\n")
payload = gzip.compress(b"\\0" * 64 + b"Linux version 7.1.0-awai (x)" + b"\\0IKCFG_ST" + config + b"IKCFG_ED")
kernel = b"MZ\\0\\0zimg" + struct.pack("<II", 64, len(payload)) + bytes(8) + b"gzip" + bytes(36) + payload
manifest = '<manifest><default revision="main"/><project name="p" path="packages/apps/Updater" revision="%s"/><project name="q" path="frameworks/base" revision="%s"/></manifest>'
def build(name, number, app, rev, plain=False):
    with zipfile.ZipFile(os.path.join(d, name), "w") as z:
        z.writestr("SYSTEM/build.prop", "ro.build.version.incremental=" + number + "\\n"); z.writestr("SYSTEM/product/etc/build-manifest.xml", manifest % (pin, rev))
        z.writestr("BOOT/kernel", kernel[:64] if plain else kernel); z.writestr("SYSTEM/app/One/One.apk", app); z.writestr("IMAGES/system.img", app)
import lzma
packed = lzma.compress(gzip.decompress(payload), format=lzma.FORMAT_ALONE); setup = bytearray(1024); setup[0x1f1] = 1; setup[0x202:0x206] = b"HdrS"; struct.pack_into("<II", setup, 0x248, 16, len(packed))
with zipfile.ZipFile(os.path.join(d, "bz.zip"), "w") as z:
    for name, data in (("SYSTEM/build.prop", "ro.build.version.incremental=104"), ("SYSTEM/product/etc/build-manifest.xml", manifest % (pin, pin)), ("BOOT/kernel", bytes(setup) + bytes(16) + packed)): z.writestr(name, data)
build("full.zip", "100", "old", "2" * 40); build("new.zip", "101", "new", "2" * 40); build("loose.zip", "102", "new", "main"); build("plain.zip", "103", "new", "2" * 40, True)
for name, text in (("upper/packages/apps/Updater/a.txt", "one\\nTWO\\nthree\\n"), ("upper/packages/apps/Updater/b.txt", "x\\nADDED\\nother\\n"), ("adb/C.java", "k\\nsafe();\\n")):
    os.makedirs(os.path.dirname(os.path.join(d, name)), exist_ok=True); open(os.path.join(d, name), "w").write(text)
aapt = os.path.join(d, "aapt2"); open(aapt, "w").write("#!/usr/bin/env python3\\nimport sys\\nprint(\\"network.awai.one\\" if sys.argv[2] == \\"packagename\\" else \\"package: name='network.awai.one' versionCode='7' versionName='1.7'\\")\\n"); os.chmod(aapt, 0o755)
`, dir, pin]);
  const patch = (file: string, body: string) => `--- a/${file}\n+++ b/${file}\n@@ -1,2 +1,3 @@\n${body}`;
  const sha = (name: string) => createHash("sha256").update(readFileSync(at(name))).digest("hex");
  const run = (name: string, out: string, over = {}) => runStep(BUILD_RECORD_STEP, {
    targetFiles: at(name), targetSha256: sha(name), derivedFrom: [at("full.zip")], sourceUpper: at("upper"), source: at("lower"), componentSources: [{ dir: at("adb"), prefix: "services/adb/" }],
    aapt2: at("aapt2"), out: at(out), rev: pin, pinnedManifest: `<manifest><project name="p" path="packages/apps/Updater" revision="${pin}"/><project name="q" path="frameworks/base" revision="${pin}"/></manifest>`,
    patches: { "1.patch": patch("a.txt", " one\n-two\n+TWO\n three\n"), "2.patch": patch("b.txt", " x\n+ADDED\n y\n") + "@@ -9,1 +9,2 @@\n x\n+ADDED\n", "5.patch": patch("b.txt", " y\n+ADDED\n z\n"), "3.patch": patch("a.txt", " one\n+NEVER\n"), "4.patch": patch("services/adb/C.java", " k\n+safe();\n") }, ...over });
  const r = run("new.zip", "r.json");
  assert.equal(r.ok, true, JSON.stringify(r));
  const record = JSON.parse(readFileSync(at("r.json"), "utf8"));
  assert.deepEqual([record.build, record.targetFiles.sha256, record.kernel.release, record.kernel.configOptions], ["101", sha("new.zip"), "7.1.0-awai", 2]);
  assert.deepEqual(record.sourceManifest.differFromRepositoryPin, { "frameworks/base": { build: moved, pinned: pin } });
  assert.deepEqual([record.derivation[1].changed, record.derivation[0].base], [["SYSTEM/app/One/One.apk"], true]);
  assert.deepEqual(record.patches.map((p: { state: string }) => p.state), ["applied", "applied, changed again later", "not found", "applied", "not found"]);
  assert.deepEqual([record.apps[0].package, record.apps[0].versionCode, record.apps[0].sha256], ["network.awai.one", "7", createHash("sha256").update("new").digest("hex")]);
  assert.deepEqual([run("bz.zip", "r5.json").kernelRelease, run("bz.zip", "r6.json").kernelConfigSha256], ["7.1.0-awai", record.kernel.configSha256]);
  assert.match(String(run("loose.zip", "r2.json").error), /unpinned projects/);
  assert.equal(run("plain.zip", "r3.json").ok, false, "a kernel without a readable configuration is no record");
  assert.match(String(run("new.zip", "r4.json", { targetSha256: "0".repeat(64) }).error), /target-files digest/);
  assert.equal(existsSync(at("r4.json")), false);
});

test("image-apk-inventory: reads one slot's partitions from an LP super image and records each APK", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "inv-"));
  const bin = path.join(dir, "bin"); mkdirSync(bin);
  // A super image: geometry at 4096, metadata at 12288, product_a in two extents, system_ext_b ignored (other slot).
  execFileSync("python3", ["-I", "-c", `
import struct, sys
S = 512
img = bytearray(4 << 20)
struct.pack_into("<II32sIII", img, 4096, 0x616c4467, 52, b"", 65536, 2, 4096)
parts = [(b"product_a", [(2048, 4), (4096, 4)]), (b"system_ext_b", [(6144, 4)])]
ext, pe = [], []
for name, es in parts:
    pe.append(struct.pack("<36sIIII", name, 0, len(ext), len(es), 0))
    ext += [struct.pack("<QIQI", n, 0, start, 0) for start, n in es]
tables = b"".join(pe) + b"".join(ext)
h = 12288
struct.pack_into("<IHHI", img, h, 0x414c5030, 10, 2, 128)
struct.pack_into("<III", img, h + 80, 0, len(pe), 52)
struct.pack_into("<III", img, h + 92, 52 * len(pe), len(ext), 24)
img[h + 128:h + 128 + len(tables)] = tables
# product_a bytes: erofs magic at 1024 of the partition (first extent), then a marker in the second extent.
struct.pack_into("<I", img, 2048 * S + 1024, 0xE0F5E1E2)
img[4096 * S:4096 * S + 6] = b"SECOND"
open(sys.argv[1], "wb").write(img)
`, path.join(dir, "super.raw")]);
  writeFileSync(path.join(bin, "fsck.erofs"), `#!/usr/bin/env python3
import os, sys
dest = [x for x in sys.argv if x.startswith("--extract=")][0].split("=", 1)[1]
img = open(sys.argv[-1], "rb").read()
assert len(img) == 4096 and img[2048:2054] == b"SECOND", len(img)
for mod in ("AwaiStandardMurakumo", "Other"):
    os.makedirs(os.path.join(dest, "app", mod))
    open(os.path.join(dest, "app", mod, mod + ".apk"), "wb").write(mod.encode())
`);
  writeFileSync(path.join(bin, "aapt2"), `#!/usr/bin/env python3
import sys
print("package: name='network.awai.murakumo' versionCode='1001' versionName='1.0.1' platformBuildVersionName=''")
print("native-code: 'arm64-v8a' 'x86_64'")
`);
  writeFileSync(path.join(bin, "apksigner"), `#!/usr/bin/env python3
print("Signer #1 certificate SHA-256 digest: " + "ab" * 32)
`);
  for (const b of ["fsck.erofs", "aapt2", "apksigner"]) chmodSync(path.join(bin, b), 0o755);
  const base = { image: path.join(dir, "super.raw"), partitions: ["product"], slot: "a", moduleRe: "^AwaiStandard",
    aapt2: path.join(bin, "aapt2"), fsckErofs: path.join(bin, "fsck.erofs"), apksigner: path.join(bin, "apksigner") };
  const r = runStep(IMAGE_APK_INVENTORY_STEP, { ...base, out: path.join(dir, "out") });
  assert.equal(r.ok, true, JSON.stringify(r));
  const apps = r.apps as Array<Record<string, unknown>>;
  assert.equal(apps.length, 1);
  assert.deepEqual([apps[0].package, apps[0].versionCode, apps[0].nativeAbis, apps[0].signerSha256, apps[0].path, apps[0].sha256],
    ["network.awai.murakumo", "1001", ["arm64-v8a", "x86_64"], ["ab".repeat(32)], "/product/app/AwaiStandardMurakumo/AwaiStandardMurakumo.apk", hex("AwaiStandardMurakumo")]);
  assert.equal(existsSync(path.join(dir, "out/parts")), false);
  assert.ok(existsSync(path.join(dir, "out/inventory.json")));
  // Fail closed: the other slot only, a digest mismatch, an existing out directory.
  assert.match(String(runStep(IMAGE_APK_INVENTORY_STEP, { ...base, partitions: ["system_ext"], out: path.join(dir, "o2") }).error), /not in slot a: system_ext \(slot has product\)/);
  assert.equal(runStep(IMAGE_APK_INVENTORY_STEP, { ...base, imageSha256: "0".repeat(64), out: path.join(dir, "o3") }).error, "image digest mismatch");
  assert.equal(runStep(IMAGE_APK_INVENTORY_STEP, { ...base, out: path.join(dir, "out") }).error, "out directory already exists");
  // The Action: host paths only.
  const c = ctx();
  const ok = { image: "/home/gad/github/workspaces/x/super.raw.zst", out: "/home/gad/github/workspaces/x/inv", aapt2: "/home/gad/github/workspaces/x/aapt2",
    fsckErofs: "/home/gad/github/workspaces/x/fsck.erofs", apksigner: "/home/gad/github/workspaces/x/apksigner" };
  assert.equal((await validate(c, "image-apk-inventory", ok)).decision, "allow-execute");
  for (const bad of [{ image: "/etc/super" }, { partitions: "product;rm" }, { slot: "c" }]) {
    assert.equal((await validate(c, "image-apk-inventory", { ...ok, ...bad })).decision, "fail-closed-block", JSON.stringify(bad));
  }
});

test("source-build-overlay validates and collects AwaiFrameworkDefaultsOverlay and stage-target-files installs it", async () => {
  const brand = readdirSync(new URL("../framework-defaults-overlay/rro", import.meta.url)).sort();
  assert.deepEqual([...FRAMEWORK_DEFAULTS_RRO_MODULES].sort(), brand);
  const c = ctx();
  const base = {
    lowerSource: "/home/gad/awai-desktop-e0b6e768/src",
    layerRoot: "/home/gad/github/workspaces/x/layer-fw-defaults",
    lowerLayers: "/home/gad/github/workspaces/a/upper",
    hide: "vendor/motorola",
    binds: ".awai-qa-inputs=/home/gad/github/workspaces/a/inputs",
  };
  const val = await validate(c, "source-build-overlay", { ...base, targets: FRAMEWORK_DEFAULTS_RRO_TARGETS }, { runId: "ov-fw" });
  assert.equal(val.decision, "allow-execute", val.reasons.join());

  const dir = mkdtempSync(path.join(tmpdir(), "fw-defaults-rro-"));
  const src = path.join(dir, "src");
  mkdirSync(path.join(src, "build/soong"), { recursive: true });
  writeFileSync(path.join(src, "build/envsetup.sh"), "");
  writeFileSync(
    path.join(src, "build/soong/soong_ui.bash"),
    `#!/usr/bin/env python3
import os, pathlib, sys
for m in ${JSON.stringify(FRAMEWORK_DEFAULTS_RRO_MODULES)}:
    p = pathlib.Path(os.getcwd()) / ("out_awai_ab/target/product/Generic_x86_64/system/product/overlay/" + m + ".apk")
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(b"apk:" + m.encode())
`,
  );
  chmodSync(path.join(src, "build/soong/soong_ui.bash"), 0o755);

  const ovRes = runStep(SOURCE_BUILD_OVERLAY_STEP, {
    lowerSource: src, lowerLayers: [], layerRoot: path.join(dir, "l-fw"), hide: [], binds: [],
    product: "lineage_Generic_x86_64_awai_ab", variant: "user", jobs: 4, outDirName: "out_awai_ab",
    targets: FRAMEWORK_DEFAULTS_RRO_TARGETS, minFreeGiB: 0, stopBelowGiB: 0,
  });
  assert.equal(ovRes.ok, true, JSON.stringify(ovRes));
  const artifacts = ovRes.artifacts as Record<string, { sha256: string }>;
  assert.deepEqual(Object.keys(artifacts), FRAMEWORK_DEFAULTS_RRO_MODULES.map((m) => `${m}.apk`));
  assert.equal(artifacts["AwaiFrameworkDefaultsOverlay.apk"].sha256, hex("apk:AwaiFrameworkDefaultsOverlay"));

  const donor = path.join(dir, "donor");
  mkdirSync(path.join(donor, "SYSTEM/product/overlay"), { recursive: true });
  mkdirSync(path.join(donor, "META"), { recursive: true });
  mkdirSync(path.join(donor, "IMAGES"), { recursive: true });
  writeFileSync(path.join(donor, "IMAGES/boot.img"), "boot");
  writeFileSync(path.join(donor, "META/misc_info.txt"), "x=1\n");
  writeFileSync(path.join(donor, "META/filesystem_config.txt"), "");
  const ovApk = path.join(dir, "AwaiFrameworkDefaultsOverlay.apk");
  writeFileSync(ovApk, "apk:AwaiFrameworkDefaultsOverlay");
  const staged = runStep(STAGE_TARGET_FILES_STEP, {
    previousTree: donor, previousBootSha256: hex("boot"), tree: path.join(dir, "staged"),
    overlayFiles: [
      { entry: "SYSTEM/product/overlay/AwaiFrameworkDefaultsOverlay.apk", source: ovApk, sha256: hex("apk:AwaiFrameworkDefaultsOverlay") },
    ],
  });
  assert.equal(staged.ok, true, String(staged.error));
  assert.equal(
    readFileSync(path.join(dir, "staged/SYSTEM/product/overlay/AwaiFrameworkDefaultsOverlay.apk"), "utf8"),
    "apk:AwaiFrameworkDefaultsOverlay",
  );
});

test("AWAI-4683: stage-target-files addApps, DocumentsUI oat cleanup, LineageSetupWizard target, and cuttlefish-rc148-4bug-qa", () => {
  assert.equal(BUILD_ACTIONS["source-build-overlay"].params.targets.re.test(LINEAGE_SETUPWIZARD_TARGETS), true);
  assert.equal(typeof BUILD_HOST_PROGRAMS.CUTTLEFISH_RC148_4BUG_QA_STEP, "string");
  assert.ok(CUTTLEFISH_RC148_4BUG_QA_STEP.includes("network.awai.burauza"));
  assert.ok(BUILD_ACTIONS["cuttlefish-rc148-4bug-qa"].effect === "read-only");
  assert.ok("compose-fleet-factory" in BUILD_ACTIONS);
  const dir = mkdtempSync(path.join(tmpdir(), "awai-rc148-stage-"));
  const donor = path.join(dir, "donor");
  mkdirSync(path.join(donor, "META"), { recursive: true });
  mkdirSync(path.join(donor, "IMAGES"), { recursive: true });
  mkdirSync(path.join(donor, "SYSTEM/priv-app/DocumentsUI/oat/x86_64"), { recursive: true });
  writeFileSync(path.join(donor, "IMAGES/boot.img"), "boot");
  writeFileSync(path.join(donor, "META/misc_info.txt"), "x=1\n");
  writeFileSync(path.join(donor, "META/filesystem_config.txt"),
    "system/priv-app/DocumentsUI/oat/x86_64/DocumentsUI.odex 0 0 644 capabilities=0x0\n" +
    "system/priv-app/DocumentsUI/oat/x86_64/DocumentsUI.vdex 0 0 644 capabilities=0x0\n" +
    "system/priv-app/DocumentsUI/oat/x86_64 0 0 755 capabilities=0x0\n" +
    "system/priv-app/DocumentsUI/oat 0 0 755 capabilities=0x0\n");
  writeFileSync(path.join(donor, "META/apkcerts.txt"), "");
  writeFileSync(path.join(donor, "SYSTEM/priv-app/DocumentsUI/oat/x86_64/DocumentsUI.odex"), "old-odex");
  writeFileSync(path.join(donor, "SYSTEM/priv-app/DocumentsUI/oat/x86_64/DocumentsUI.vdex"), "old-vdex");
  const kagitaba = path.join(dir, "AwaiStandardKagitaba.apk");
  writeFileSync(kagitaba, "apk:kagitaba");
  const staged = runStep(STAGE_TARGET_FILES_STEP, {
    previousTree: donor, previousBootSha256: hex("boot"), tree: path.join(dir, "staged"),
    addApps: [{ entry: "SYSTEM/product/app/AwaiStandardKagitaba/AwaiStandardKagitaba.apk", source: kagitaba, sha256: hex("apk:kagitaba") }],
    removeEntries: [
      "SYSTEM/priv-app/DocumentsUI/oat/x86_64/DocumentsUI.odex",
      "SYSTEM/priv-app/DocumentsUI/oat/x86_64/DocumentsUI.vdex",
    ],
  });
  assert.equal(staged.ok, true, String(staged.error));
  assert.equal(readFileSync(path.join(dir, "staged/SYSTEM/product/app/AwaiStandardKagitaba/AwaiStandardKagitaba.apk"), "utf8"), "apk:kagitaba");
  assert.match(readFileSync(path.join(dir, "staged/META/filesystem_config.txt"), "utf8"), /system\/product\/app\/AwaiStandardKagitaba\/AwaiStandardKagitaba\.apk 0 0 644/);
  assert.match(readFileSync(path.join(dir, "staged/META/apkcerts.txt"), "utf8"), /name="AwaiStandardKagitaba\.apk" certificate="PRESIGNED"/);
  assert.doesNotMatch(readFileSync(path.join(dir, "staged/META/filesystem_config.txt"), "utf8"), /DocumentsUI\.odex/);
  assert.doesNotMatch(readFileSync(path.join(dir, "staged/META/filesystem_config.txt"), "utf8"), /DocumentsUI\/oat/);
});

test("AWAI-4694: source-build-overlay builds Launcher3QuickStep and LineageSettingsProvider only with their repairs, stage-target-files drops their stale oat", async () => {
  const targets = BUILD_ACTIONS["source-build-overlay"].params.targets.re;
  assert.equal(targets.test(LAUNCHER3_QUICKSTEP_TARGETS), true);
  assert.equal(targets.test(LINEAGE_SETTINGS_PROVIDER_TARGETS), true);
  assert.equal(targets.test("Launcher3QuickStep LineageSettingsProvider"), false);
  // Every repair that stage-target-files demands (AWAI-4687) is one these builds prove before staging.
  for (const rep of SOURCE_REPAIRS) {
    const name = rep.entries[0].split("/").at(-2) as keyof typeof SYSTEM_APP_TARGETS;
    assert.ok((SYSTEM_APP_TARGETS[name].dexMarkers as readonly string[]).includes(rep.marker), rep.id);
  }
  const c = ctx();
  for (const t of [LAUNCHER3_QUICKSTEP_TARGETS, LINEAGE_SETTINGS_PROVIDER_TARGETS]) {
    const val = await validate(c, "source-build-overlay", {
      lowerSource: "/home/gad/awai-desktop-e0b6e768/src", layerRoot: `/home/gad/github/workspaces/x/layer-${t.toLowerCase()}`, targets: t,
    }, { runId: `ov-${t.toLowerCase()}` });
    assert.equal(val.decision, "allow-execute", val.reasons.join());
  }
  for (const e of [...LAUNCHER3_OAT_REMOVE_ENTRIES, ...LINEAGE_SETTINGS_PROVIDER_OAT_REMOVE_ENTRIES]) assert.match(e, REMOVABLE_ENTRY);
  assert.doesNotMatch("SYSTEM/system_ext/priv-app/Launcher3QuickStep/Launcher3QuickStep.apk", REMOVABLE_ENTRY);
  assert.doesNotMatch("SYSTEM/system_ext/priv-app/Launcher3QuickStep/oat/x86_64/LineageSettingsProvider.odex", REMOVABLE_ENTRY);

  const build = (name: keyof typeof SYSTEM_APP_TARGETS, withPatches: boolean, dexText: string) => {
    const spec = SYSTEM_APP_TARGETS[name];
    const dir = mkdtempSync(path.join(tmpdir(), `sysapp-${name}-`));
    const src = path.join(dir, "src");
    mkdirSync(path.join(src, "build/soong"), { recursive: true });
    for (const [rel, marker] of Object.values(spec.sourceMarkers)) {
      const f = path.join(src, spec.sourceDir, rel);
      mkdirSync(path.dirname(f), { recursive: true });
      writeFileSync(f, (existsSync(f) ? readFileSync(f, "utf8") : "upstream\n") + (withPatches ? `${marker}\n` : ""));
    }
    writeFileSync(path.join(src, "build/soong/soong_ui.bash"), `#!/usr/bin/env python3
import os, sys, zipfile
assert sys.argv[3:] == [${JSON.stringify(name)}], sys.argv
out = os.path.join(os.environ["OUT_DIR"], "target/product/Generic_x86_64/system/system_ext/priv-app", ${JSON.stringify(name)})
os.makedirs(out, exist_ok=True)
with zipfile.ZipFile(os.path.join(out, ${JSON.stringify(name + ".apk")}), "w") as z:
    z.writestr("classes.dex", ${JSON.stringify(dexText)})
`);
    chmodSync(path.join(src, "build/soong/soong_ui.bash"), 0o755);
    return runStep(SOURCE_BUILD_OVERLAY_STEP, {
      lowerSource: src, lowerLayers: [], layerRoot: path.join(dir, "l"), hide: [], binds: [],
      product: "lineage_Generic_x86_64_awai_ab", variant: "user", jobs: 4, outDirName: "out_awai_ab",
      targets: name, minFreeGiB: 0, stopBelowGiB: 0,
    });
  };
  const good = build(LAUNCHER3_QUICKSTEP_TARGETS, true, "dex awai-taskbar: opening without Recents ItonamiTaskbar overlapsRailFreeform");
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.ok((good.artifacts as Record<string, { sha256: string }>)["Launcher3QuickStep.apk"].sha256.match(/^[0-9a-f]{64}$/));
  assert.equal(Object.values(good.appChecks as Record<string, boolean>).every(Boolean), true);
  // RC 148's launcher: built from an unpatched tree, no Itonami rail in its dex.
  const stale = build(LAUNCHER3_QUICKSTEP_TARGETS, false, "dex upstream");
  assert.equal(stale.ok, false);
  assert.match(String(stale.error), /Launcher3QuickStep lacks required patches: .*singleAppWithoutRecents/);
  assert.match(String(stale.error), /dex:ItonamiTaskbar/);
  const noRail = build(LAUNCHER3_QUICKSTEP_TARGETS, true, "dex awai-taskbar: opening without Recents ItonamiTaskbar");
  assert.equal(noRail.ok, false);
  assert.match(String(noRail.error), /dex:overlapsRailFreeform/);
  const lsp = build(LINEAGE_SETTINGS_PROVIDER_TARGETS, true, "dex awai: no upstream Trust welcome");
  assert.equal(lsp.ok, true, JSON.stringify(lsp));
  assert.ok((lsp.artifacts as Record<string, { sha256: string }>)["LineageSettingsProvider.apk"]);
  const lspStale = build(LINEAGE_SETTINGS_PROVIDER_TARGETS, false, "dex upstream");
  assert.equal(lspStale.ok, false);
  assert.match(String(lspStale.error), /LineageSettingsProvider lacks required patches: .*dex:awai: no upstream Trust welcome.*noTrustWelcome|noTrustWelcome/);

  // RC 149: both rebuilt apps replace RC 148's, their old precompiled code goes, and the AWAI-4687 repair gate passes.
  const dir = mkdtempSync(path.join(tmpdir(), "awai-rc149-sysapps-stage-"));
  const donor = path.join(dir, "donor");
  mkdirSync(path.join(donor, "META"), { recursive: true });
  mkdirSync(path.join(donor, "IMAGES"), { recursive: true });
  writeFileSync(path.join(donor, "IMAGES/boot.img"), "boot");
  writeFileSync(path.join(donor, "META/misc_info.txt"), "x=1\n");
  let fsLines = "", apkcerts = "";
  const replacements: { entry: string; source: string; sha256: string }[] = [];
  const dexApk = (file: string, text: string) => execFileSync("python3", ["-c", "import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'w') as z: z.writestr('classes.dex', sys.argv[2])", file, text]);
  for (const [name, marker] of [[LAUNCHER3_QUICKSTEP_TARGETS, "awai-taskbar: opening without Recents"], [LINEAGE_SETTINGS_PROVIDER_TARGETS, "awai: no upstream Trust welcome"]]) {
    const app = `SYSTEM/system_ext/priv-app/${name}`;
    mkdirSync(path.join(donor, app, "oat/x86_64"), { recursive: true });
    dexApk(path.join(donor, app, `${name}.apk`), "rc148 upstream");
    writeFileSync(path.join(donor, app, `oat/x86_64/${name}.odex`), "old-odex");
    writeFileSync(path.join(donor, app, `oat/x86_64/${name}.vdex`), "old-vdex");
    const low = app.replace(/^SYSTEM/, "system");
    fsLines += `${low}/${name}.apk 0 0 644 capabilities=0x0\n${low}/oat/x86_64/${name}.odex 0 0 644 capabilities=0x0\n` +
      `${low}/oat/x86_64/${name}.vdex 0 0 644 capabilities=0x0\n${low}/oat/x86_64 0 0 755 capabilities=0x0\n${low}/oat 0 0 755 capabilities=0x0\n`;
    apkcerts += `name="${name}.apk" certificate="build/make/target/product/security/platform.x509.pem" private_key="build/make/target/product/security/platform.pk8"\n`;
    const rebuilt = path.join(dir, `${name}.apk`);
    dexApk(rebuilt, `rc149 ${marker}`);
    replacements.push({ entry: `${app}/${name}.apk`, source: rebuilt, sha256: createHash("sha256").update(readFileSync(rebuilt)).digest("hex") });
  }
  writeFileSync(path.join(donor, "META/filesystem_config.txt"), fsLines);
  writeFileSync(path.join(donor, "META/apkcerts.txt"), apkcerts);
  const removeEntries = [...LAUNCHER3_OAT_REMOVE_ENTRIES, ...LINEAGE_SETTINGS_PROVIDER_OAT_REMOVE_ENTRIES];
  // Without the rebuilt apps the repair gate of #1488 refuses the tree.
  const refused = runStep(STAGE_TARGET_FILES_STEP, { previousTree: donor, previousBootSha256: hex("boot"), tree: path.join(dir, "refused"), sourceRepairs: SOURCE_REPAIRS, removeEntries });
  assert.equal(refused.ok, false);
  assert.match(String(refused.error), /launcher3-taskbar-single-app-without-recents, lineage-sdk-no-trust-welcome/);
  const staged = runStep(STAGE_TARGET_FILES_STEP, { previousTree: donor, previousBootSha256: hex("boot"), tree: path.join(dir, "staged"), sourceRepairs: SOURCE_REPAIRS, replacements, removeEntries });
  assert.equal(staged.ok, true, String(staged.error));
  assert.deepEqual((staged.sourceRepairs as { present: boolean }[]).map((r) => r.present), [true, true]);
  const fsCfg = readFileSync(path.join(dir, "staged/META/filesystem_config.txt"), "utf8");
  for (const name of [LAUNCHER3_QUICKSTEP_TARGETS, LINEAGE_SETTINGS_PROVIDER_TARGETS]) {
    assert.equal(existsSync(path.join(dir, "staged/SYSTEM/system_ext/priv-app", name, "oat")), false, name);
    assert.match(fsCfg, new RegExp(`${name}/${name}\\.apk 0 0 644`));
    assert.doesNotMatch(fsCfg, new RegExp(`${name}/oat`));
  }
  // The platform signer of the release step still signs LineageSettingsProvider: staging keeps its apkcerts line.
  assert.match(readFileSync(path.join(dir, "staged/META/apkcerts.txt"), "utf8"), /name="LineageSettingsProvider\.apk" certificate="build\/make\/target\/product\/security\/platform\.x509\.pem"/);
});

test("cuttlefish-store-yotei-qa: digest gate, rootable clock expiry v18/v19, Yotei banner check, runtime removed", () => {
  assert.equal(typeof BUILD_HOST_PROGRAMS.CUTTLEFISH_STORE_YOTEI_QA_STEP, "string");
  assert.equal(BUILD_ACTIONS["cuttlefish-store-yotei-qa"].effect, "read-only");
  const dir = mkdtempSync(path.join(tmpdir(), "cf-sy-qa-"));
  const host = path.join(dir, "host"), bin = path.join(host, "bin"), images = path.join(dir, "images"), ev = path.join(dir, "ev");
  const keys = path.join(dir, "keys"), shm = path.join(dir, "shm"), net = path.join(dir, "net");
  for (const d of [bin, images, keys, shm, path.join(net, "cvd-mtap-08"), path.join(net, "cvd-etap-08"), path.join(net, "cvd-wtap-08")]) {
    mkdirSync(d, { recursive: true });
  }
  for (const k of ["mtap", "etap", "wtap"]) writeFileSync(path.join(net, `cvd-${k}-08/carrier`), "0\n");
  writeFileSync(path.join(keys, "testkey.pk8"), "pk8");
  writeFileSync(path.join(keys, "testkey.x509.pem"), "pem");
  const yoteiApk = path.join(dir, "awai-yotei-fixed.apk");
  const burauzaApk = path.join(dir, "AwaiStandardBurauza-v1000-signed.apk");
  const v18Apk = path.join(dir, "AwaiStandardItonamiStore.apk");
  const v19Apk = path.join(dir, "AwaiStandardItonamiStore-v19-unsigned.apk");
  writeFileSync(yoteiApk, "yotei");
  writeFileSync(burauzaApk, "burauza");
  writeFileSync(v18Apk, "store18");
  writeFileSync(v19Apk, "store19");
  const launch = path.join(bin, "launch_cvd"), stop = path.join(bin, "stop_cvd"), adb = path.join(bin, "adb"), apksigner = path.join(bin, "apksigner");
  writeFileSync(launch, "#!/usr/bin/env python3\nimport sys\nsys.exit(0)\n");
  writeFileSync(stop, "#!/usr/bin/env python3\nimport sys\nsys.exit(0)\n");
  writeFileSync(apksigner, "#!/usr/bin/env python3\nimport pathlib, sys\nif 'sign' in sys.argv:\n pathlib.Path(sys.argv[sys.argv.index('--out')+1]).write_bytes(b'signed-v19')\n");
  const fakeXml = (txt: string) => `<hierarchy><node text="${txt}" content-desc="" bounds="[100,100][300,200]"/></hierarchy>`;
  const stateFile = path.join(dir, "state.json");
  writeFileSync(stateFile, JSON.stringify({ epoch: 1798120000, pkg: "yotei", expired: false }));
  writeFileSync(adb, `#!/usr/bin/env python3
import json, pathlib, sys
args = sys.argv[1:]
sf = pathlib.Path(${JSON.stringify(stateFile)})
st = json.loads(sf.read_text())
if "shell" in args:
    cmd = " ".join(args[args.index("shell")+1:])
    if "sys.boot_completed" in cmd: print("1")
    elif cmd.startswith("id -u"): print("0")
    elif cmd.startswith("date +%s"): print(str(st["epoch"]))
    elif "122800002026.00" in cmd: st["epoch"] = 1798416000; st["expired"] = True; sf.write_text(json.dumps(st))
    elif "020100002027.00" in cmd: st["epoch"] = 1801440000; st["expired"] = True; sf.write_text(json.dumps(st))
    elif "date -u @" in cmd: st["epoch"] = 1798120000; st["expired"] = False; sf.write_text(json.dumps(st))
    elif "am start" in cmd and "yotei" in cmd: st["pkg"] = "yotei"; sf.write_text(json.dumps(st)); print("Status: ok")
    elif "resolve-activity" in cmd and "auth.awai.network" in cmd: print("network.awai.burauza/.MainActivity")
    elif "am start" in cmd and "auth.awai.network" in cmd: st["pkg"] = "burauza"; sf.write_text(json.dumps(st)); print("Status: ok")
    elif "am start" in cmd and "store" in cmd: st["pkg"] = "store"; sf.write_text(json.dumps(st)); print("Status: ok")
    elif "topResumedActivity" in cmd:
        if st["pkg"] == "yotei": print("topResumedActivity=ActivityRecord{1 u0 network.awai.yotei/.MainActivity t9}")
        elif st["pkg"] == "burauza": print("topResumedActivity=ActivityRecord{3 u0 network.awai.burauza/.MainActivity t11}")
        else: print("topResumedActivity=ActivityRecord{2 u0 network.awai.store/.StoreActivity t10}")
    elif "cat /data/local/tmp/awai-qa.xml" in cmd:
        if st["pkg"] == "yotei": print(${JSON.stringify(fakeXml("予定一覧 (0)"))})
        elif st["pkg"] == "burauza": print(${JSON.stringify(fakeXml("https://auth.awai.network/ ERR_NAME_NOT_RESOLVED"))})
        elif st["expired"]: print(${JSON.stringify(fakeXml("追加を停止しました オンラインカタログを確認"))})
        else: print(${JSON.stringify(fakeXml("itonami Store"))})
    elif "logcat -d -b crash" in cmd: print("")
elif "exec-out" in args:
    sys.stdout.buffer.write(b"\\x89PNG")
elif "install" in args:
    print("Success")
`);
  for (const f of [launch, stop, adb, apksigner]) chmodSync(f, 0o755);
  const res = runStep(CUTTLEFISH_STORE_YOTEI_QA_STEP, {
    hostPackage: host, images, evidence: ev, runTag: "sy-test-1", timeoutSec: 60,
    baseInstanceNum: "8", setupRestart: false,
    yoteiApk, yoteiSha256: hex("yotei"),
    burauzaApk, burauzaSha256: hex("burauza"),
    storeRc147Apk: v18Apk, storeRc147Sha256: hex("store18"),
    storeV19UnsignedApk: v19Apk, storeV19UnsignedSha256: hex("store19"),
    testKeyDir: keys, apksigner, shmRoot: shm, netRoot: net, flags: ["--gpu_mode=guest_swiftshader"],
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.runtimeRemoved, true);
  const v = (res.checks as { verdicts: Record<string, boolean> }).verdicts;
  for (const [k, val] of Object.entries(v)) assert.equal(val, true, `verdict ${k} should be true`);
});

test("cuttlefish-manimani-ipc-qa: only the pinned Murakumo GGUF may be staged, with headroom thresholds passed through", async () => {
  const c = ctx();
  const g = "/home/gad/github/workspaces/x";
  const base = {
    hostPackage: `${g}/host`, images: `${g}/images`, evidence: `${g}/ev`, apks: `${g}/apks`,
    murakumoSha256: "a".repeat(64), itonamiSha256: "b".repeat(64), homeSha256: "c".repeat(64),
    testKeyDir: `${g}/testkey`, apksigner: `${g}/apksigner`, runTag: "s2b", baseInstanceNum: "7", model: `${g}/model.gguf`,
  };
  const ok = await validate(c, "cuttlefish-manimani-ipc-qa", { ...base, modelSha256: MURAKUMO_PIN.sha256 }, { runId: "mm-pin-ok" });
  assert.equal(ok.decision, "allow-execute", ok.reasons.join());
  const other = await validate(c, "cuttlefish-manimani-ipc-qa", { ...base, modelSha256: "d".repeat(64) }, { runId: "mm-pin-bad" });
  assert.equal(other.decision, "fail-closed-block");
  assert.ok(other.reasons.includes("invalid-param:modelSha256"), other.reasons.join());
  const input = BUILD_ACTIONS["cuttlefish-manimani-ipc-qa"].impl as { input: (p: Record<string, string>) => Record<string, unknown> };
  const given = input.input({ ...base, modelSha256: MURAKUMO_PIN.sha256, minShmGiB: "6", minMemGiB: "8", timeoutSec: "900", gpuMode: "gfxstream_guest_angle" });
  assert.deepEqual([given.modelId, given.modelBytes, given.minShmGiB, given.minMemGiB], [MURAKUMO_PIN.id, MURAKUMO_PIN.bytes, 6, 8]);
  const none = input.input({ ...base, model: "", minShmGiB: "6", minMemGiB: "8", timeoutSec: "900", gpuMode: "gfxstream_guest_angle" });
  assert.equal(none.model, undefined);
});

test("cuttlefish-storage-check: refuses wrong APKs, a wrong role and an instance in use before it starts a device", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cfstore-"));
  const host = path.join(dir, "host");
  mkdirSync(path.join(host, "bin"), { recursive: true });
  // A device that boots and shows nothing: the check must fail and say which part, never pass on an empty screen.
  for (const b of ["launch_cvd", "stop_cvd"]) writeFileSync(path.join(host, "bin", b), "#!/usr/bin/env python3\n");
  writeFileSync(path.join(host, "bin/adb"), "#!/usr/bin/env python3\nimport sys\nif 'getprop sys.boot_completed' in sys.argv: print('1')\n");
  for (const b of ["launch_cvd", "stop_cvd", "adb"]) chmodSync(path.join(host, "bin", b), 0o755);
  const shm = path.join(dir, "shm"), carry = path.join(dir, "carry"); mkdirSync(shm); mkdirSync(carry);
  const apks: Record<string, string> = {};
  for (const n of ["drive", "memo", "probe", "foreign"]) { const f = path.join(dir, n + ".apk"); writeFileSync(f, n); apks[n + "Apk"] = f; apks[n + "Sha256"] = hex(n); }
  const base = { hostPackage: host, images: dir, timeoutSec: 30, shmRoot: shm, baseInstanceNum: "8", flags: ["--daemon"], netRoot: fakeTaps(path.join(dir, "net"), 8), setupRestart: false, carry, ...apks };
  const run = (tag: string, input: Record<string, unknown>) => runStep(CUTTLEFISH_STORAGE_CHECK_STEP, { ...base, role: "write", runTag: tag, evidence: path.join(dir, tag), ...input });
  assert.match(String(run("s1", { memoSha256: hex("other") }).error), /memo APK does not match/);
  assert.match(String(run("s2", { role: "wipe" }).error), /role is write, restore, sync-write, sync-restore or bot/);
  const empty = run("s3", {});
  assert.equal(empty.ok, false);
  assert.match(String(empty.error), /not on screen: 新しいメモ/);
  assert.equal(empty.runtimeRemoved, true);
  const version = "00000000-0000-4000-8000-000000000001", versions = { serverVersion: version };
  assert.match(String(run("s4", { role: "sync-write" }).error), /needs serverVersion/);
  writeFileSync(path.join(carry, "account-key"), "not a key");
  assert.match(String(run("s5", { role: "sync-write", ...versions }).error), /carry has no account key/);
  writeFileSync(path.join(carry, "account-key"), Array(14).fill("0000").join("-"));
  assert.match(String(run("s6", { role: "sync-write", ...versions }).error), /plan-1\.json/);
  const itonamiApk = path.join(dir, "itonami.apk"); writeFileSync(itonamiApk, "itonami");
  assert.match(String(run("s7", { role: "bot", itonamiApk, itonamiSha256: hex("other") }).error), /itonami APK does not match/);
  assert.match(String(run("s8", { role: "bot", itonamiApk, itonamiSha256: hex("itonami") }).error), /not on screen: オートメーション/);
  const c = ctx(), W = "/home/gad/github/workspaces/x/";
  const ok = { hostPackage: W + "host", images: W + "images", evidence: W + "ev", role: "restore", carry: W + "carry", runTag: "s1", baseInstanceNum: "4",
    ...Object.fromEntries(["drive", "memo", "probe", "foreign"].flatMap((n) => [[n + "Apk", W + n + ".apk"], [n + "Sha256", hex(n)]])) };
  assert.equal((await validate(c, "cuttlefish-storage-check", ok)).decision, "allow-execute");
  for (const bad of [{ baseInstanceNum: "1" }, { role: "wipe" }, { carry: "/tmp/x" }, { role: "sync-write", serverVersion: "latest" }]) {
    assert.equal((await validate(c, "cuttlefish-storage-check", { ...ok, ...bad })).decision, "fail-closed-block", JSON.stringify(bad));
  }
});
