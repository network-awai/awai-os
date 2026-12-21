// AWAI-4358: React Setup uses display-size WebP copies of the shared wallpaper and logo, so its first frame paints them.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const src = fs.readFileSync(new URL("../src/AgentSetup.tsx", import.meta.url), "utf8");
const assets = new URL("../../client/assets/", import.meta.url);

test("AgentSetup uses the small WebP wallpaper and logo", () => {
  assert.match(src, /setup-wallpaper-bg\.webp/);
  assert.match(src, /setup-logo-384\.webp/);
  assert.doesNotMatch(src, /awai-original-source-wallpaper\.png/);
  assert.doesNotMatch(src, /setup-logo\.png/);
});

test("the WebP copies exist, are WebP, and stay small", () => {
  for (const [name, max] of [["setup-wallpaper-bg.webp", 100_000], ["setup-logo-384.webp", 40_000]] as const) {
    const bytes = fs.readFileSync(new URL(name, assets));
    assert.equal(bytes.subarray(0, 4).toString("latin1"), "RIFF", name);
    assert.equal(bytes.subarray(8, 12).toString("latin1"), "WEBP", name);
    assert.ok(bytes.length <= max, `${name} is ${bytes.length} bytes, budget ${max}`);
  }
});

test("the shared originals stay for native and boot-animation users", () => {
  for (const name of ["awai-original-source-wallpaper.png", "setup-logo.png"]) assert.ok(fs.existsSync(new URL(name, assets)), name);
});
