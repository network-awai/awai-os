import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { byRun, check, differences, facts, objects, rank, use, type Doc, type Facts } from "./emulators.mts";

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
  const d = doc(), of = (id: string) => d.environments.find((x) => x.envId === id)!;
  assert.deepEqual(rank(d, "ui").slice(0, 2).map((x) => x.envId), ["cuttlefish", "android-emulator"]);
  assert.equal(rank(d, "ui").find((x) => x.envId === "redroid")!.out, true);
  of("cuttlefish").values.android17 = "unknown";
  assert.equal(rank(d, "ui")[0].envId, "android-emulator");
  of("android-emulator").values.android17 = "no";
  assert.equal(rank(d, "ui").find((x) => x.envId === "android-emulator")!.out, true);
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
  assert.equal(o.filter((x) => x.action === "record-test-environment").length, 10);
  assert.equal(o.filter((x) => x.action === "record-vm-run").length, doc().runs.length);
  assert.equal(o.find((x) => x.action === "record-test-environment" && x.params.environmentId === "cuttlefish")!.params.uiPlace, "1");
  assert.match(o.find((x) => x.params.environmentId === "redroid")!.params.uiPlace as string, /^out: android17/);
});

test("runs: the smoothest started run comes first, and a run needs its numbers or its reason", () => {
  assert.match(byRun(doc())[0].runId, /^cf-crosvm-gpu/);
  assert.equal(byRun(doc()).some((r) => !r.ok), false);
  const d = doc();
  d.runs.find((r) => r.ok)!.frameMs50 = undefined;
  d.runs.find((r) => !r.ok)!.note = "";
  assert.match(check(d).join("\n"), /no frameMs50[\s\S]*failed without a reason/);
});

test("policy: the UI checks use Cuttlefish, and an undecided or failing environment is reported", () => {
  assert.equal(use(doc(), "ui").environmentId, "cuttlefish");
  assert.throws(() => use(doc(), "pc-image"), /no environment is decided/);
  const d = doc();
  d.policies[0].environmentId = "redroid";
  assert.match(check(d).join("\n"), /redroid fails android17/);
  d.policies[0].environmentId = "nope";
  assert.match(check(d).join("\n"), /unknown environment nope/);
  assert.equal(objects(doc()).filter((x) => x.action === "record-test-policy").length, 1);
});
