import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { REPO_ROOT, checkAll, readRegistry } from "./adr-state.mts";
import {
  abiOf,
  applyAdrTransition,
  checkAdrRegistry,
  evaluateRunnerDevice,
  loadOwnerGates,
  pinMismatches,
  readPin,
  sha256Hex,
  staleAdrContent,
  type AdrStateRegistry,
  type OwnerGates,
} from "./owner-gates-runtime.mts";

const TRANSITIONS: OwnerGates["ADR_TRANSITIONS"] = {
  "propose-adr": { from: null, to: "proposed" },
  "accept-adr": { from: "proposed", to: "accepted" },
  "reject-adr": { from: "proposed", to: "rejected" },
  "supersede-adr": { from: "accepted", to: "superseded" },
};

/** Records what the runtime hands the evaluators and answers with a fixed decision. */
function fakeGates(decision: "agent-autonomous-execute" | "fail-closed-block" | "requires-owner-gate") {
  const calls: Array<{ fn: string; input: Record<string, unknown> }> = [];
  const result = (fn: string, input: Record<string, unknown>) => {
    calls.push({ fn, input });
    return { rule: fn, decision, requiresOwner: decision === "requires-owner-gate", reasons: [decision], digest: sha256Hex(JSON.stringify(input)) };
  };
  const og: OwnerGates = {
    OWNER_GATES_VERSION: "fake",
    ADR_TRANSITIONS: TRANSITIONS,
    evaluateOwnedDeviceVerification: (i) => result("device", i),
    evaluateAdrTransition: (i) => result("adr", i),
    evaluateAdrRegistry: (i) => result("identity", i),
    evaluateExternalUserRecruitment: (i) => result("recruitment", i),
  };
  return { og, calls };
}

/** A runner device input whose inventory matches what was observed (serial sha256, ABI, image). */
function device(imageId: string, observedAt: string) {
  const image = imageId.startsWith("sha256:") ? imageId.slice(7) : "";
  return {
    operation: "runtime-verification" as const, deviceRegistryId: "gad", imageTag: "awai-local-noble:9a04f13b", imageId, toolchainOk: true,
    stopConditionsDefined: true, onLabLan: true, observedAt,
    inventory: { inventoryId: "gad", accessChannel: "lab-lan" as const, serialSha256: "5".repeat(64), abi: "x86_64", imageSha256: image || "a".repeat(64), inventoriedAt: "2026-12-16T03:00:00.000Z" },
    observed: { serialSha256: "5".repeat(64), abi: "x86_64" },
  };
}

const REG: AdrStateRegistry = {
  schema: "awai-adr-state.v1",
  repo: "network-awai/awai-os",
  adrs: [{ adrId: "ADR-20261129", file: "docs/adr/20261129-x.md", linearKey: "AWAI-1", topics: [], requiresL1DeviceEvidence: false, state: null, contentSha256: null, history: [] }],
};

// Real evaluators when a west-manifest checkout matching the pin is present (the runner host);
// the sandboxed CI plane has none, so those tests are skipped there and the wiring is covered by fakes.
let real: OwnerGates | null = null;
try {
  real = await loadOwnerGates();
} catch {
  real = null;
}

test("pin: every entry is a sha256 of an .mts file, owner-gates-policy.mts included", () => {
  const pin = readPin();
  assert.match(pin.commit, /^[0-9a-f]{40}$/);
  assert.ok(pin.files["owner-gates-policy.mts"]);
  for (const v of Object.values(pin.files)) assert.match(v, /^[0-9a-f]{64}$/);
});

test("pin: a missing or changed file is reported and blocks loading", async () => {
  const dir = mkdtempSync(join(tmpdir(), "og-pin-"));
  writeFileSync(join(dir, "owner-gates-policy.mts"), "export const x = 1;\n");
  const pin = { schema: "awai-owner-gates-pin.v1" as const, source: "s", commit: "0".repeat(40), path: "p", files: { "owner-gates-policy.mts": sha256Hex("export const x = 1;\n"), "other.mts": "1".repeat(64) } };
  assert.deepEqual(pinMismatches(dir, pin), ["other.mts: missing"]);
  writeFileSync(join(dir, "other.mts"), "changed\n");
  assert.equal(pinMismatches(dir, pin).length, 1);
  await assert.rejects(loadOwnerGates(dir, pin), /does not match pin/);
});

test("device runner: registry entry, image and probe are passed to the evaluator; nothing personal", () => {
  const { og, calls } = fakeGates("agent-autonomous-execute");
  const base = { ...device(`sha256:${"a".repeat(64)}`, "2026-12-16T05:00:00.000Z") };
  evaluateRunnerDevice(og, base);
  const i = calls[0]!.input;
  assert.equal(i.deviceClass, "gad-baremetal-kvm");
  assert.equal(i.registeredOwnedDevice, true);
  assert.equal(i.compatibilityVerified, true);
  assert.equal(i.imageSha256, "a".repeat(64));
  assert.equal(i.personalDataRecorded, false);
  assert.equal(i.secretsLogged, false);
  evaluateRunnerDevice(og, { ...base, imageTag: "other:1" });
  assert.equal(calls[1]!.input.compatibilityVerified, false);
  evaluateRunnerDevice(og, { ...base, deviceRegistryId: "unknown-box" });
  assert.equal(calls[2]!.input.registeredOwnedDevice, false);
  evaluateRunnerDevice(og, { ...base, imageId: "" });
  assert.equal(calls[3]!.input.imageSha256, "");
  const access = calls[0]!.input.deviceAccess as Record<string, any>;
  assert.equal(access.channel, "lab-lan");
  assert.equal(access.onLabLan, true);
  assert.equal(access.observed.serialSha256, "5".repeat(64));
  assert.equal(access.observed.imageSha256, "a".repeat(64));
  assert.equal(abiOf("x86_64"), "x86_64");
  assert.equal(abiOf("aarch64"), "arm64-v8a");
});

test("ADR transition: applied only on agent-autonomous-execute, with digest and content hash", () => {
  const ok = applyAdrTransition(fakeGates("agent-autonomous-execute").og, REG, { action: "propose-adr", adrId: "ADR-20261129", content: "text", observedAt: "2026-12-16T05:00:00.000Z", ref: "r" });
  assert.equal(ok.applied, true);
  const e = ok.registry.adrs[0]!;
  assert.equal(e.state, "proposed");
  assert.equal(e.contentSha256, sha256Hex("text"));
  assert.equal(e.history[0]!.decisionDigest, ok.digest);
  assert.deepEqual(checkAdrRegistry(fakeGates("agent-autonomous-execute").og, ok.registry), []);
  for (const d of ["fail-closed-block", "requires-owner-gate"] as const) {
    const no = applyAdrTransition(fakeGates(d).og, REG, { action: "propose-adr", adrId: "ADR-20261129", content: "text", observedAt: "2026-12-16T05:00:00.000Z", ref: "r" });
    assert.equal(no.applied, false);
    assert.equal(no.registry, REG);
  }
});

test("ADR registry check: a state without history, a skipped step or an edited file is reported", () => {
  const { og } = fakeGates("agent-autonomous-execute");
  const jumped: AdrStateRegistry = { ...REG, adrs: [{ ...REG.adrs[0]!, state: "accepted" }] };
  assert.ok(checkAdrRegistry(og, jumped).some((p) => p.includes("differs from its history")));
  const skipped: AdrStateRegistry = { ...REG, adrs: [{ ...REG.adrs[0]!, state: "accepted", contentSha256: "c".repeat(64), history: [{ action: "accept-adr", from: "proposed", to: "accepted", contentSha256: "c".repeat(64), decision: "agent-autonomous-execute", decisionDigest: "d".repeat(64), observedAt: "x", ref: "r" }] }] };
  assert.ok(checkAdrRegistry(og, skipped).some((p) => p.includes("not a legal step")));
  const decided: AdrStateRegistry = { ...REG, adrs: [{ ...REG.adrs[0]!, contentSha256: sha256Hex("old") }] };
  assert.deepEqual(staleAdrContent(decided, () => Buffer.from("new")), ["ADR-20261129"]);
  assert.deepEqual(staleAdrContent(decided, () => Buffer.from("old")), []);
});

test("committed docs/adr/adr-state.json follows its history and matches the ADR files", () => {
  const reg = readRegistry();
  assert.deepEqual(checkAdrRegistry(fakeGates("agent-autonomous-execute").og, reg), []);
  assert.deepEqual(staleAdrContent(reg, (f) => readFileSync(join(REPO_ROOT, f))), []);
});

test("real evaluators: committed registry passes; owner-reserved topics and missing L1 evidence are not applied", { skip: real === null && "no west-manifest checkout matching the pin" }, () => {
  const og = real!;
  const reg = readRegistry();
  assert.deepEqual(checkAll(og, reg).problems, []);
  const now = new Date().toISOString();
  const reserved: AdrStateRegistry = { ...REG, adrs: [{ ...REG.adrs[0]!, topics: ["external-contract"] }] };
  const proposed = applyAdrTransition(og, reserved, { action: "propose-adr", adrId: "ADR-20261129", content: "t", observedAt: now, ref: "r" });
  assert.equal(proposed.applied, true);
  const accept = applyAdrTransition(og, proposed.registry, { action: "accept-adr", adrId: "ADR-20261129", content: "t", observedAt: now, ref: "r", unresolvedRuleConflicts: 0 });
  assert.equal(accept.decision, "requires-owner-gate");
  assert.equal(accept.applied, false);
  const l1: AdrStateRegistry = { ...REG, adrs: [{ ...REG.adrs[0]!, requiresL1DeviceEvidence: true }] };
  const p2 = applyAdrTransition(og, l1, { action: "propose-adr", adrId: "ADR-20261129", content: "t", observedAt: now, ref: "r" });
  assert.equal(applyAdrTransition(og, p2.registry, { action: "accept-adr", adrId: "ADR-20261129", content: "t", observedAt: now, ref: "r", unresolvedRuleConflicts: 0 }).decision, "fail-closed-block");
  const ok = device(`sha256:${"a".repeat(64)}`, now);
  assert.equal(evaluateRunnerDevice(og, ok).decision, "agent-autonomous-execute");
  assert.equal(evaluateRunnerDevice(og, { ...ok, imageId: "" }).decision, "fail-closed-block");
  // Another image than the inventoried one, another machine, no inventory, or off the Lab LAN: fail closed.
  assert.equal(evaluateRunnerDevice(og, { ...ok, imageId: `sha256:${"b".repeat(64)}` }).decision, "fail-closed-block");
  assert.equal(evaluateRunnerDevice(og, { ...ok, observed: { ...ok.observed, serialSha256: "6".repeat(64) } }).decision, "fail-closed-block");
  assert.equal(evaluateRunnerDevice(og, { ...ok, inventory: null }).decision, "fail-closed-block");
  assert.equal(evaluateRunnerDevice(og, { ...ok, onLabLan: false }).decision, "fail-closed-block");
});
