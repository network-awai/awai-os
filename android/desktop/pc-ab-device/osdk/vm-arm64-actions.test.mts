import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { BUILD_ACTIONS, SOURCE_BUILD_OVERLAY_STEP } from "./build-ops.mts";

const spec = BUILD_ACTIONS["prepare-vm-arm64-source"];
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
function repo(dir: string, text: string): string {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q"); writeFileSync(path.join(dir, "f"), text); git(dir, "add", "-A"); git(dir, "commit", "-qm", "x");
  return git(dir, "rev-parse", "HEAD");
}

test("prepare-vm-arm64-source resets changed projects in its own tree, hides unmanaged ones and adds the arm64 pins", (t) => {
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
  const extra = repo(path.join(base, "remote/arm"), "arm\n");
  git(path.join(base, "remote/arm"), "config", "uploadpack.allowAnySHA1InWant", "true");
  writeFileSync(path.join(lower, "device/a/f"), "PC patch\n");
  mkdirSync(path.join(lower, "device/other")); writeFileSync(path.join(lower, "device/other/x"), "x");
  const run = (name: string, revision: string) => {
    const work = path.join(base, name);
    mkdirSync(work);
    const xml = (p: string) => `<manifest><remote name="r" fetch="${base}/remote"/>${p}</manifest>`;
    writeFileSync(path.join(work, "in.json"), JSON.stringify({
      testMode: true, workdir: work, lowerSource: lower, root: path.join(work, "root"), sizeGiB: 250, imageDir: base,
      pinnedManifest: xml(`<project name="a" path="device/a" remote="r" revision="${revision}"/><project name="lfs" path="device/lfs" remote="r" revision="${b}"/><project name="mac" path="prebuilts/mac" remote="r" revision="${"1".repeat(40)}" groups="pdk,notdefault,platform-darwin"/>`),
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
  // The shared checkout is as it was.
  assert.equal(readFileSync(path.join(lower, "device/a/f"), "utf8"), "PC patch\n");
  assert.equal(readFileSync(path.join(lower, "device/other/x"), "utf8"), "x");

  const wrong = run("wrong", "0".repeat(40)).out;
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /not at their pinned revision/);
});

test("source-build-overlay makes the arm64 system disk with the build number, and only for the arm64 product", (t) => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "vm-arm64-build-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const src = path.join(base, "src");
  mkdirSync(path.join(src, "build/soong"), { recursive: true });
  writeFileSync(path.join(src, "build/soong/soong_ui.bash"), `#!/usr/bin/env python3
import os, sys
assert sys.argv[-1] == "diskimage-vda" and os.environ["BUILD_NUMBER"] == "1796450001", sys.argv
p = os.path.join(os.environ["OUT_DIR"], "target/product/virtio_arm64only"); d = os.path.join(p, "obj/PACKAGING/target_files_intermediates"); os.makedirs(d)
open(os.path.join(d, os.environ["TARGET_PRODUCT"] + "-target_files.zip"), "w").write("tf")
open(os.path.join(p, "disk-vda.img"), "w").write("disk")
`, { mode: 0o755 });
  const input = { testMode: true, lowerSource: src, lowerLayers: [], hide: [], binds: [], product: "lineage_virtio_arm64only", variant: "user", jobs: 4, outDirName: "out",
    targets: "target-files-package otatools diskimage-vda", buildNumber: "1796450001", minFreeGiB: 0, stopBelowGiB: 0 };
  const run = (name: string, over: object) => {
    const work = path.join(base, name); mkdirSync(work);
    writeFileSync(path.join(work, "in.json"), JSON.stringify({ ...input, workdir: work, layerRoot: path.join(work, "layer"), ...over }));
    const p = spawnSync("python3", ["-I", "-", path.join(work, "in.json"), path.join(work, "out.json")], { input: SOURCE_BUILD_OVERLAY_STEP, encoding: "utf8" });
    assert.equal(p.status, 0, p.stderr);
    return JSON.parse(readFileSync(path.join(work, "out.json"), "utf8"));
  };
  const out = run("ok", {});
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(out.diskImages, { "out/target/product/virtio_arm64only/disk-vda.img": { sha256: createHash("sha256").update("disk").digest("hex"), bytes: 4 } });
  assert.match(run("pc", { product: "lineage_Generic_x86_64_awai_ab" }).error, /diskimage-vda is for lineage_virtio_arm64only/);
});
