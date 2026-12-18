import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { loadOwnerGates, sha256Hex, type OwnerGates } from "./owner-gates-runtime.mts";
import { admitParticipantRecord, decideRecruitment, methodDigest, recruitmentInput, type RecruitmentMethod } from "./recruitment.mts";

const METHOD = JSON.parse(readFileSync(new URL("./recruitment/kotoba-foundation-starter.json", import.meta.url), "utf8")) as RecruitmentMethod;
const AT = "2026-12-16T05:00:00.000Z";
const NOW = new Date("2026-12-16T05:05:00.000Z");

function fake(decision: "agent-autonomous-execute" | "fail-closed-block" | "requires-owner-gate") {
  const calls: Record<string, unknown>[] = [];
  const r = (i: Record<string, unknown>) => {
    calls.push(i);
    return { rule: "external-user-recruitment", decision, requiresOwner: decision === "requires-owner-gate", reasons: [decision], digest: sha256Hex(JSON.stringify(i)) };
  };
  const og = { evaluateExternalUserRecruitment: r } as unknown as OwnerGates;
  return { og, calls };
}

let real: OwnerGates | null = null;
try {
  real = await loadOwnerGates();
} catch {
  real = null;
}

test("the runtime hands the evaluator the method, the post and the method digest", () => {
  const { og, calls } = fake("agent-autonomous-execute");
  const d = decideRecruitment(og, METHOD, "publish-recruitment-post", { execute: true, observedAt: AT, postText: "Try the Kotoba first run.", now: NOW });
  assert.equal(d.phase, "VALIDATE_AND_EXECUTE");
  assert.equal(calls[0]!.operation, "publish-recruitment-post");
  assert.equal(calls[0]!.methodDefinitionDigest, methodDigest(METHOD));
  assert.equal(calls[0]!.channel, "owned-org-github-discussion");
  assert.deepEqual(recruitmentInput(METHOD, "define-method", AT).recordFields, METHOD.recordFields);
});

test("execution is refused unless the evaluator returns agent-autonomous-execute", () => {
  for (const decision of ["fail-closed-block", "requires-owner-gate"] as const) {
    const d = decideRecruitment(fake(decision).og, METHOD, "publish-recruitment-post", { execute: true, observedAt: AT, postText: "x", now: NOW });
    assert.equal(d.phase, "VALIDATE_ONLY");
    assert.equal(d.executable, false);
  }
  const plan = decideRecruitment(fake("agent-autonomous-execute").og, METHOD, "define-method", { execute: false, observedAt: AT, now: NOW });
  assert.equal(plan.phase, "VALIDATE_ONLY");
});

test("method digest is content-addressed and key-order independent", () => {
  const reordered = JSON.parse(JSON.stringify({ ...METHOD, channel: METHOD.channel })) as RecruitmentMethod;
  assert.equal(methodDigest(reordered), methodDigest(METHOD));
  assert.notEqual(methodDigest({ ...METHOD, channel: "owned-site-page" }), methodDigest(METHOD));
});

test("real evaluators: the committed method and a plain post pass; PII, contact data and individual contact do not", { skip: real === null }, () => {
  const og = real!;
  assert.equal(decideRecruitment(og, METHOD, "define-method", { execute: true, observedAt: AT, now: NOW }).executable, true);
  const ok = decideRecruitment(og, METHOD, "publish-recruitment-post", { execute: true, observedAt: AT, now: NOW,
    postText: "Help us test the Kotoba first-run starter. Opt in through this discussion; you can withdraw at any time." });
  assert.equal(ok.phase, "VALIDATE_AND_EXECUTE", ok.gate.reasons.join("; "));
  const contact = decideRecruitment(og, METHOD, "publish-recruitment-post", { execute: true, observedAt: AT, now: NOW, postText: "Mail tester@example.com" });
  assert.equal(contact.executable, false);
  const superlative = decideRecruitment(og, METHOD, "publish-recruitment-post", { execute: true, observedAt: AT, now: NOW, postText: "The fastest compiler in the world." });
  assert.equal(superlative.executable, false);
  assert.equal(decideRecruitment(og, METHOD, "contact-individual", { execute: true, observedAt: AT, now: NOW }).gate.requiresOwner, true);
  assert.equal(decideRecruitment(og, METHOD, "paid-promotion", { execute: true, observedAt: AT, now: NOW }).executable, false);
  assert.equal(decideRecruitment(og, { ...METHOD, channel: "cold-email" }, "define-method", { execute: true, observedAt: AT, now: NOW }).executable, false);
  assert.equal(decideRecruitment(og, { ...METHOD, externalSendDestinations: ["tracker.example"] }, "define-method", { execute: true, observedAt: AT, now: NOW }).executable, false);
  assert.equal(admitParticipantRecord(og, METHOD, { participantPseudonymId: "p1", cohort: "c1" }, { observedAt: AT, now: NOW }).admitted, true);
  assert.equal(admitParticipantRecord(og, METHOD, { participantPseudonymId: "p1", email: "x" }, { observedAt: AT, now: NOW }).admitted, false);
});
