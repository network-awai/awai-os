import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { check, differences, facts, objects, rank, type Doc, type Facts } from "./emulators.mts";

const doc = () => JSON.parse(readFileSync(new URL("./emulators.json", import.meta.url), "utf8")) as Doc;
const PC: Facts = { android: "17", webview: "157", abi: "x86_64", size: "1920x1080", density: "160" };

test("the recorded comparison has ten environments and no gaps", () => {
  assert.deepEqual(check(doc()), []);
  assert.equal(doc().environments.length, 10);
});

test("a missing value or an unknown criterion is reported", () => {
  const d = doc();
  delete d.environments[0].values.android17;
  d.roles.ui.hard.push("nope");
  assert.match(check(d).join("\n"), /unknown criterion nope[\s\S]*no value for android17/);
});

test("rank drops a hard no, and puts a known yes before an unknown", () => {
  const ui = rank(doc(), "ui");
  assert.equal(ui[0].envId, "android-emulator");
  assert.equal(ui.find((x) => x.envId === "redroid")!.out, true);
  assert.ok(ui.findIndex((x) => x.envId === "cuttlefish") > 0);
  const d = doc();
  d.environments.find((x) => x.envId === "android-emulator")!.values.android17 = "no";
  assert.notEqual(rank(d, "ui")[0].envId, "android-emulator");
  assert.throws(() => rank(doc(), "nope"));
});

test("an arm64 environment never ranks for the PC image", () => {
  assert.deepEqual(rank(doc(), "pc-image").find((x) => x.envId === "android-emulator")!.failed.includes("x86_64"), true);
});

test("facts are read from adb output, and only real differences count", () => {
  const sh = (c: string) => ({ "getprop ro.build.version.release": "17\n", "dumpsys webviewupdate": "  Current WebView package (name, version): (com.android.webview, 157.0.8103.78)\n", "getprop ro.product.cpu.abi": "x86_64\n", "wm size": "Physical size: 1920x1080\nOverride size: 640x800\n", "wm density": "Physical density: 160\n" })[c] ?? "";
  assert.deepEqual(facts(sh), PC);
  assert.deepEqual(differences(PC, PC), []);
  assert.deepEqual(differences({ ...PC, android: "15", webview: "124" }, PC), ["android", "webview"]);
});

test("a fact that cannot be read is an error, not a match", () => {
  assert.throws(() => differences({ ...PC, webview: "" }, PC), /webview could not be read/);
});

test("every environment becomes one OSDK action", () => {
  const o = objects(doc());
  assert.equal(o.length, 10);
  assert.equal(o[0].params.uiPlace, "1");
  assert.match(o.find((x) => x.params.environmentId === "redroid")!.params.uiPlace, /^out: android17/);
});
