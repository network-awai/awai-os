// AWAI-4361 follow-ups: S67-D1 (the wallpaper result survives a recreated Appearance screen) and NEW-71-1 (dark setup logo).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const file = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const home = "../../home/src/network/awai/home/";

test("a wallpaper result reaches the screen that is there when it arrives", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wallpaper-apply-"));
  try {
    execFileSync("javac", ["--release", "17", "-encoding", "UTF-8", "-d", dir, file(home + "WallpaperApply.java"), file("java/WallpaperApplyCases.java")]);
    assert.equal(execFileSync("java", ["-cp", dir, "network.awai.home.WallpaperApplyCases"], { encoding: "utf8" }).trim(), "OK");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the Appearance screen hands its wallpaper request to the next instance", () => {
  const java = fs.readFileSync(file(home + "AppearanceActivity.java"), "utf8");
  assert.match(java, /Object onRetainNonConfigurationInstance\(\)\{return wallpaper;\}/);
  assert.match(java, /getLastNonConfigurationInstance\(\)/);
  assert.match(java, /runOnUiThread\(\(\)->request\.finish\(key\)\)/);
});

test("the setup logo has no soft white edge on a dark page", () => {
  const css = fs.readFileSync(file("../agent-home.css"), "utf8");
  const dark = css.match(/@media \(prefers-color-scheme:dark\) \{ \.ah-setup-mark \{([^}]*)\}/)?.[1] ?? "";
  const stops = [...dark.matchAll(/mask-image:radial-gradient\(closest-side circle at 50% 50%,#000 (\d+)%,transparent (\d+)%\)/g)];
  assert.equal(stops.length, 2, "the standard and the -webkit- mask");
  for (const [, solid, clear] of stops) assert.ok(Number(clear) - Number(solid) <= 2, `the edge fades over ${solid}% to ${clear}%`);
});
