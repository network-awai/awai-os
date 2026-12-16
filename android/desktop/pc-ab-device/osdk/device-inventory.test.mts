import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { acceptance, check, objects, usable, type Doc } from "./device-inventory.mts";

const doc = () => JSON.parse(readFileSync(new URL("./device-inventory.json", import.meta.url), "utf8")) as Doc;
const g05 = (d: Doc) => d.devices.find((x) => x.deviceId === "moto-g05-lamul")!;

test("the recorded inventory is complete and only the moto g05 is a real arm64 acceptance target", () => {
  assert.deepEqual(check(doc()), []);
  const real = usable(doc()).filter((d) => d.kind === "android" && d.abi === "arm64-v8a");
  assert.deepEqual(real.map((d) => d.deviceId), ["moto-g05-lamul"]);
});

test("a device without an image hash, a serial hash or reachability is never eligible", () => {
  for (const change of [{ imageSha256: "" }, { serialSha256: "" }, { reachable: false }, { pageSize: 0 }]) {
    const d = doc();
    Object.assign(g05(d), change);
    assert.equal(acceptance(g05(d)), "not-eligible");
  }
});

test("hosts, the KVM and unidentified addresses are never acceptance targets", () => {
  for (const d of objects(doc())) if (!d.kind.startsWith("android")) assert.equal(d.acceptance, "not-eligible");
});

test("a raw serial or an address outside the owned networks is reported", () => {
  const d = doc();
  g05(d).serialSha256 = "ZY32MCL7RD";
  g05(d).address = "8.8.8.8";
  assert.match(check(d).join("\n"), /serial must be stored as sha256[\s\S]*outside the owned networks/);
});
