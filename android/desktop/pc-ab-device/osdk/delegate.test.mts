import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { evaluate, validate, type Delegation } from "./delegate.mts";

const D: Delegation = JSON.parse(readFileSync(new URL("./delegation.json", import.meta.url), "utf8"));
const rc = D.policies.find(p => p.policyId === "rc-pilot-ota-609cbf")!;
const disk = D.policies.find(p => p.policyId === "gad-disk-reclaim")!;
const goodRc = { unit: "609cbf", channel: "pilot", changeScope: "app-apk", sourceOnMain: true, suiteCoversSource: true,
  suiteFailures: 0, bootImagesUnchanged: true, rollbackIndexUnchanged: true, stagedImagesVerify: true,
  previousReadbackGreen: true, fallbackSlotGood: true, signaturesFitWindow: true, diskAdmitted: true,
  pilotRcsLast24h: 2, openStopFacts: 0 };

test("delegation.json validates", () => assert.deepEqual(validate(D), []));

test("an RC with every guard holding is allowed", () => assert.equal(evaluate(rc, goodRc).allowed, true));

test("RC 128's run would have been refused by the signing window guard", () => {
  const v = evaluate(rc, { ...goodRc, signaturesFitWindow: false });
  assert.equal(v.allowed, false);
  assert.deepEqual(v.failed.map(f => f.id), ["signing-window"]);
});

test("a missing fact fails closed, a framework change or another unit is out of scope", () => {
  const { suiteFailures, ...noSuite } = goodRc;
  assert.deepEqual(evaluate(rc, noSuite).unknown, ["suiteFailures"]);
  assert.equal(evaluate(rc, { ...goodRc, changeScope: "framework-jar" }).allowed, false);
  assert.equal(evaluate(rc, { ...goodRc, unit: "other" }).allowed, false);
  assert.equal(evaluate(rc, { ...goodRc, channel: "stable" }).allowed, false);
});

test("a suspended policy allows nothing", () => {
  assert.equal(evaluate({ ...rc, status: "suspended" }, goodRc).allowed, false);
});

test("disk: own regenerable file passes; another session's file or a live artifact does not", () => {
  const ok = { ownedByAgentRcTask: true, proofKind: "regenerable", proofAgeMin: 5, holders: 0, neededLinksOutside: 0,
    backingRefs: 0, pxeRefs: 0, liveReleaseArtifact: false, reclaimNeeded: true };
  assert.equal(evaluate(disk, ok).allowed, true);
  assert.equal(evaluate(disk, { ...ok, ownedByAgentRcTask: false }).allowed, false);
  assert.equal(evaluate(disk, { ...ok, liveReleaseArtifact: true }).allowed, false);
  // the rc117-raw miss: a qcow2 backing reference blocks the deletion
  assert.deepEqual(evaluate(disk, { ...ok, backingRefs: 2 }).failed.map(f => f.id), ["backing"]);
  assert.equal(evaluate(disk, { ...ok, proofKind: "none" }).allowed, false);
});

test("signer-limit: a raise for an allowed RC run passes; above the ceiling, with slack or an unexplained signature it does not", () => {
  const p = D.policies.find(x => x.policyId === "signer-limit")!;
  const ok = { requestedLimit: 17, rcAllowedExceptWindow: true, limitSlack: 0, ledgerChainOk: true, unexplainedSignatures: 0, stopFile: false, raisesLast24h: 0 };
  assert.equal(evaluate(p, ok).allowed, true);
  assert.equal(evaluate(p, { ...ok, requestedLimit: 101 }).allowed, false);
  assert.equal(evaluate(p, { ...ok, limitSlack: 5 }).allowed, false);
  assert.equal(evaluate(p, { ...ok, unexplainedSignatures: 1 }).allowed, false);
  assert.equal(evaluate(p, { ...ok, rcAllowedExceptWindow: false }).allowed, false);
});
