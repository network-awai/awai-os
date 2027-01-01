import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { BUILD_ACTIONS, SOURCE_BUILD_OVERLAY_STEP, STAGE_BUILD_CANDIDATE_STEP } from "./build-ops.mts";
import { computeInputsDigest, computeTotals } from "./shipping-agent-ops-decisions.mts";
import { quietHomes } from "./vm-arm64-actions.mts";
import { AWAI_4098_PRODUCT_DECISION, AWAI_4887_NAME_DECISION } from "./vm-arm64-product-decision.mts";

const spec = BUILD_ACTIONS["prepare-source-layer"];
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
function repo(dir: string, text: string): string {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q"); writeFileSync(path.join(dir, "f"), text); git(dir, "add", "-A"); git(dir, "commit", "-qm", "x");
  return git(dir, "rev-parse", "HEAD");
}

test("prepare-source-layer resets changed projects in its own tree, hides unmanaged ones, empties the unbuildable and adds the kernel pins", (t) => {
  assert.ok(spec.impl.kind === "hosted");
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "vm-arm64-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const lower = path.join(base, "lower");
  const a = repo(path.join(lower, "device/a"), "pinned\n");
  // A project with a downloaded Git LFS file, on a host without git-lfs.
  const lfs = path.join(lower, "device/lfs");
  const apk = "webview\n";
  const b = repo(lfs, `version https://git-lfs.github.com/spec/v1\noid sha256:${createHash("sha256").update(apk).digest("hex")}\nsize ${apk.length}\n`);
  writeFileSync(path.join(lfs, "f"), apk);
  const phone = repo(path.join(lower, "vendor/phone"), "Android.bp\n");
  const extra = repo(path.join(base, "remote/arm"), "arm\n");
  git(path.join(base, "remote/arm"), "config", "uploadpack.allowAnySHA1InWant", "true");
  writeFileSync(path.join(lower, "device/a/f"), "PC patch\n");
  mkdirSync(path.join(lower, "device/other")); writeFileSync(path.join(lower, "device/other/x"), "x");
  const run = (name: string, revision: string) => {
    const work = path.join(base, name);
    mkdirSync(work);
    const xml = (p: string) => `<manifest><remote name="r" fetch="${base}/remote"/>${p}</manifest>`;
    writeFileSync(path.join(work, "in.json"), JSON.stringify({
      testMode: true, workdir: work, lowerSource: lower, root: path.join(work, "root"), disk: "awai-1-t", sizeGiB: 250, imageDir: base, emptied: ["vendor/phone", "vendor/not-in-this-manifest"], boardInputs: "X := 1\n",
      pinnedManifest: xml(`<project name="a" path="device/a" remote="r" revision="${revision}"/><project name="lfs" path="device/lfs" remote="r" revision="${b}"/><project name="phone" path="vendor/phone" remote="r" revision="${phone}"/><project name="mac" path="prebuilts/mac" remote="r" revision="${"1".repeat(40)}" groups="pdk,notdefault,platform-darwin"/>`),
      extraManifest: xml(`<project name="arm" path="device/arm" remote="r" revision="${extra}"/>`),
    }));
    const p = spawnSync("python3", ["-I", "-", path.join(work, "in.json"), path.join(work, "out.json")], { input: (spec.impl as { step: string }).step, encoding: "utf8" });
    assert.equal(p.status, 0, p.stderr);
    return { work, out: JSON.parse(readFileSync(path.join(work, "out.json"), "utf8")) };
  };

  const { work, out } = run("ok", a);
  assert.equal(out.ok, true, out.error);
  assert.deepEqual([out.reset, out.hidden, out.added, out.notOnThisHost], [["device/a"], ["device/other"], ["device/arm"], ["prebuilts/mac"]]);
  assert.equal(readFileSync(path.join(work, "root/source/device/a/f"), "utf8"), "pinned\n");
  assert.equal(readFileSync(path.join(work, "root/source/device/arm/f"), "utf8"), "arm\n");
  assert.equal(readFileSync(path.join(work, "root/source/device/lfs/f"), "utf8"), apk);
  assert.deepEqual(readdirSync(path.join(work, "root/source/vendor/phone")), [".git"]);
  assert.equal(readFileSync(path.join(work, "root/inputs/board.mk"), "utf8"), "X := 1\n");
  assert.match(readFileSync(path.join(work, "root/build-inputs/qa-avb.pem"), "utf8"), /PRIVATE KEY/);
  // The shared checkout is as it was.
  assert.equal(readFileSync(path.join(lower, "device/a/f"), "utf8"), "PC patch\n");
  assert.equal(readFileSync(path.join(lower, "device/other/x"), "utf8"), "x");

  const wrong = run("wrong", "0".repeat(40)).out;
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /not at their pinned revision/);
});

test("the arm64 A/B product is allowlisted, takes only its own feed, and carries no PC option", () => {
  const build = BUILD_ACTIONS["source-build-overlay"].params;
  assert.match("lineage_Generic_arm64_awai_ab", build.product.re);
  assert.doesNotMatch("lineage_virtio_arm64only", build.product.re);
  const stage = (over: object) => {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), "vm-arm64-stage-")));
    writeFileSync(path.join(base, "in.json"), JSON.stringify({ testMode: true, workdir: base, source: base, config: `${base}/c.mk`, mode: "stage", treeB64: "", ...over }));
    spawnSync("python3", ["-I", "-", path.join(base, "in.json"), path.join(base, "out.json")], { input: STAGE_BUILD_CANDIDATE_STEP.replace("unpack_tree(repo)", "None"), encoding: "utf8" });
    const out = JSON.parse(readFileSync(path.join(base, "out.json"), "utf8"));
    rmSync(base, { recursive: true, force: true });
    return out;
  };
  const pilot = "https://ota.awai.network/v1/pc/pilot/{device}/builds.json", vm = "https://ota.awai.network/v1/vm-arm64/{device}/builds.json";
  assert.match(stage({ arch: "arm64", updaterFeed: pilot }).error, /vm-arm64 feed/);
  assert.match(stage({ updaterFeed: vm }).error, /only the pilot feed/);
  assert.equal(stage({ arch: "arm64", updaterFeed: vm }).error, undefined);
});

for (const d of [AWAI_4098_PRODUCT_DECISION, AWAI_4887_NAME_DECISION]) test(`the decision ${d.input.decisionId} recomputes to its recorded totals, digest and single winner`, () => {
  const totals = computeTotals(d.input);
  assert.equal(computeInputsDigest(d.input), d.expectedInputsDigest);
  assert.deepEqual(totals, d.expectedTotals);
  const [first, second] = Object.entries(totals).sort((a, b) => b[1] - a[1]);
  assert.equal(first[0], d.expectedWinner);
  assert.ok(first[1] > second[1]);
});

test("vm-arm64-run takes only a VM directory of this task and image files, and passes the steps on as they are", () => {
  const run = BUILD_ACTIONS["vm-arm64-run"];
  assert.ok(run.impl.kind === "local");
  assert.deepEqual(run.impl.argv({ command: "start", dir: "/Volumes/Extreme SSD/awai-4098/vm", memory: "4096", steps: "[]", system: "/a/disk.img", firmware: "/a/code.fd", variables: "/a/vars.fd" }),
    ["start", "/Volumes/Extreme SSD/awai-4098/vm", "[]", "--memory", "4096", "--system", "/a/disk.img", "--firmware", "/a/code.fd", "--variables", "/a/vars.fd"]);
  assert.match("/Volumes/Extreme SSD/awai-4098/vm", run.params.dir.re);
  for (const dir of ["/Volumes/Extreme SSD/other/vm", "/opt/awai-4098", "/tmp/awai-4098", "/Volumes/Extreme SSD/awai-1/vm"]) assert.doesNotMatch(dir, run.params.dir.re);
  for (const file of ["/a/disk.qcow2", "a/disk.img", "/a/disk.img\n"]) assert.doesNotMatch(file, run.params.system.re);
});

test("pc-vm-run takes a VM directory of a task on gad only, and names every input by its digest", () => {
  const run = BUILD_ACTIONS["pc-vm-run"], sha = "a".repeat(64);
  assert.ok(run.impl.kind === "local");
  assert.deepEqual(run.impl.argv({ command: "disk", dir: "/w", memory: "6144", network: "none", steps: "[]", base: "/b.raw", targetFiles: "/t.zip", targetFilesSha256: sha, loader: "/l.efi", loaderSha256: sha, hostTools: "/h" }),
    ["disk", "/w", "[]", "--memory", "6144", "--network", "none", "--base", "/b.raw", "--target-files", "/t.zip", "--sha256", sha, "--loader", "/l.efi", "--loader-sha256", sha, "--tools", "/h"]);
  assert.deepEqual(run.impl.argv({ command: "start", dir: "/w", memory: "6144", network: "recorded", clock: "2027-02-01T03:00:00", steps: "[]" }).slice(3), ["--memory", "6144", "--network", "recorded", "--clock", "2027-02-01T03:00:00"]);
  assert.ok(["none", "recorded", "linking"].every((mode) => run.params.network.re.test(mode)) && !run.params.network.re.test("open"));
  const source = readFileSync(new URL("../pc_vm.py", import.meta.url), "utf8");
  assert.match(source, /"linking": CONNECTIVITY \+ "\+relay\.awai\.network"\}/, "a VM reaches no further host");
  assert.ok(run.params.allow.re.test("auth.awai.network") && !run.params.allow.required && run.params.allow.default === undefined, "closed unless a run asks for it");
  for (const host of ["awai.network", "relay.awai.network", "auth.awai.network+example.com", "authxawai.network"]) assert.doesNotMatch(host, run.params.allow.re);
  assert.deepEqual(run.impl.argv({ command: "start", dir: "/w", memory: "6144", network: "recorded", allow: "auth.awai.network", steps: "[]" }).slice(3), ["--memory", "6144", "--network", "recorded", "--allow", "auth.awai.network"]);
  const claude = path.join("/home", "gad", "github/workspaces/claude");
  assert.match(`${claude}/awai-4953/disk/vm-base`, run.params.dir.re);
  for (const dir of [`${claude}/other/vm`, "/tmp/awai-4953/vm", `${claude}/awai-4953/disk`]) assert.doesNotMatch(dir, run.params.dir.re);
});

test("app-layer holds the named APKs of the image's own apps and the two lists with their digests", () => {
  const { impl, params } = BUILD_ACTIONS["app-layer"];
  assert.ok(impl.kind === "hosted");
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "app-layer-"))), apk = path.join(dir, "drive.apk"), layer = path.join(dir, "layer");
  writeFileSync(apk, "signed again");
  const app = { module: "AwaiStandardDrive", source: apk, sha256: createHash("sha256").update("signed again").digest("hex"), signerSha256: "5".repeat(64) };
  const base = path.join(dir, "base"), rel = "device/mainline/generic/awai-standard-apps", old = "1".repeat(64), other = "2".repeat(64);
  const entry = (name: string, sha256: string, signerSha256: string) => ({ id: name, sha256, signerSha256, path: `${rel}/${name}.apk` });
  mkdirSync(path.join(base, rel), { recursive: true });
  writeFileSync(path.join(base, rel, "SHA256SUMS"), `${other}  AwaiHome.apk\n${old}  AwaiStandardDrive.apk\n`);
  writeFileSync(path.join(base, rel, "receipt.json"), JSON.stringify({ apps: [entry("AwaiStandardGaka", other, other), entry("AwaiStandardDrive", old, old)] }));
  const run = (apks: object[], more: object = {}) => {
    const input = impl.input({ target: "vm-arm64", layer, base, apks: JSON.stringify(apks) });
    writeFileSync(path.join(dir, "in.json"), JSON.stringify({ testMode: true, workdir: dir, ...input, ...more }));
    spawnSync("python3", ["-I", "-", path.join(dir, "in.json"), path.join(dir, "out.json")], { input: impl.step, encoding: "utf8" });
    return JSON.parse(readFileSync(path.join(dir, "out.json"), "utf8"));
  };
  assert.match(run([{ ...app, sha256: "0".repeat(64) }]).error, /SHA-256 mismatch/);
  assert.match(run([{ ...app, module: "Settings" }]).error, /no app of this image/);
  assert.match(run([app, app]).error, /named twice/);
  assert.match(run([]).error, /no app named/);
  assert.match(run([{ ...app, signerSha256: "" }]).error, /no signer certificate/);
  assert.match(run([{ ...app, module: "AwaiStandardDougaka" }]).error, /does not name this app once/);
  const { files } = run([app]), text = (name: string) => readFileSync(path.join(layer, rel, name), "utf8");
  assert.deepEqual(Object.keys(files), ["AwaiStandardDrive.apk", "SHA256SUMS", "receipt.json"].map((n) => `${rel}/${n}`));
  assert.equal(text("SHA256SUMS"), `${other}  AwaiHome.apk\n${app.sha256}  AwaiStandardDrive.apk\n`);
  assert.deepEqual(JSON.parse(text("receipt.json")).apps, [entry("AwaiStandardGaka", other, other), entry("AwaiStandardDrive", app.sha256, app.signerSha256)]);
  assert.equal(files[`${rel}/SHA256SUMS`], createHash("sha256").update(text("SHA256SUMS")).digest("hex"));
  assert.equal(readFileSync(path.join(layer, "device/mainline/generic/awai-standard-apps/AwaiStandardDrive.apk"), "utf8"), "signed again");
  assert.match(run([app]).error, /already exists/);
  assert.doesNotMatch("[]", params.apks.re);
  // A new version keeps the entry and changes its version code; a new app gets the text that stage-standard-apps.py writes.
  rmSync(layer, { recursive: true });
  const entries = (...modules: string[]) => modules.map((m) => `android_app_import {\n    name: "${m}",\n    apk: "${m}.apk",\n    preprocessed: true,\n    product_specific: true,\n    dex_preopt: { enabled: false },\n}\n\n`).join("");
  writeFileSync(path.join(base, rel, "Android.bp"), entries("AwaiHome", "AwaiStandardDrive"));
  writeFileSync(path.join(base, rel, "product.mk"), "# checks\nPRODUCT_PACKAGES += AwaiHome AwaiStandardDrive\n");
  const fresh = { ...app, id: "yomiage", package: "network.awai.yomiage", module: "AwaiStandardYomiage", versionCode: 3 };
  for (const wrong of [{ ...fresh, package: "network.awai.home" }, { ...fresh, id: "talkback" }, { ...fresh, versionCode: undefined }]) assert.match(run([wrong]).error, /not those of products.json/);
  assert.match(run([{ ...app, id: "drive", package: "network.awai.drive", versionCode: 2 }]).error, /has this app already/);
  assert.match(run([{ ...app, versionCode: "2" }]).error, /no version code/);
  assert.equal(run([{ ...app, versionCode: 1001 }, fresh]).ok, true);
  assert.equal(text("Android.bp"), entries("AwaiHome", "AwaiStandardDrive", "AwaiStandardYomiage"));
  assert.equal(text("product.mk"), "# checks\nPRODUCT_PACKAGES += AwaiHome AwaiStandardDrive AwaiStandardYomiage\n");
  assert.equal(text("SHA256SUMS"), `${other}  AwaiHome.apk\n${app.sha256}  AwaiStandardDrive.apk\n${app.sha256}  AwaiStandardYomiage.apk\n`);
  const listed = JSON.parse(text("receipt.json")).apps;
  assert.equal(listed[1].versionCode, 1001);
  assert.deepEqual(listed[2], { id: "yomiage", package: "network.awai.yomiage", versionCode: 3, sha256: app.sha256, signerSha256: app.signerSha256, path: `${rel}/AwaiStandardYomiage.apk` });
  // A new Home has its own entry, and goes in only when it was seen on a device to contact nobody.
  rmSync(layer, { recursive: true });
  writeFileSync(path.join(base, rel, "receipt.json"), JSON.stringify({ home: entry("AwaiHome", other, other), apps: [entry("AwaiStandardDrive", old, old)] }));
  const home = { ...app, module: "AwaiHome", versionCode: 51 };
  assert.match(run([home]).error, /no passing app check network.awai.home/);
  assert.equal(run([home], { quietHomes: [app.sha256] }).ok, true);
  assert.equal(text("SHA256SUMS"), `${app.sha256}  AwaiHome.apk\n${old}  AwaiStandardDrive.apk\n`);
  assert.deepEqual(JSON.parse(text("receipt.json")), { home: { ...entry("AwaiHome", app.sha256, app.signerSha256), versionCode: 51 }, apps: [entry("AwaiStandardDrive", old, old)] });
  rmSync(dir, { recursive: true, force: true });
});

test("only a Home with a passing network check counts as one that contacts nobody", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "quiet-homes-")), good = { id: "network.awai.home/contacts-nobody", sha256: "a", complete: true, webLog: [{}], network: { expected: "none", packetsLeft: 0 } };
  writeFileSync(path.join(dir, "a.json"), JSON.stringify({ apps: [good, { ...good, sha256: "b", complete: false }, { ...good, sha256: "c", webLog: [] }, { ...good, sha256: "d", network: { expected: "none", packetsLeft: null } }, { ...good, sha256: "e", id: "other" }] }));
  assert.deepEqual(quietHomes(pathToFileURL(dir + "/")), ["a"]);
  assert.deepEqual(quietHomes(pathToFileURL(dir + "/none/")), []);
  rmSync(dir, { recursive: true, force: true });
});

test("the kernel is given neutral names exactly where the build puts its merged tree", () => {
  const at = SOURCE_BUILD_OVERLAY_STEP.match(/^BUILD_PATH = "(.*)"$/m)![1];
  const board = readFileSync(path.join(import.meta.dirname, "../../mainline-generic/ab/board-inputs.mk"), "utf8");
  assert.ok(board.includes(`ifeq ($(abspath .),${at})\nTARGET_KERNEL_ADDITIONAL_FLAGS += KBUILD_BUILD_USER=awai KBUILD_BUILD_HOST=build\nendif`));
});
