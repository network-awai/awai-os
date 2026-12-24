import assert from "node:assert/strict";
import { test } from "node:test";

import { b2FileUrl, manifestOf, publishPlan } from "./awai-repo-ci-b2.mts";

const sha = "0123456789abcdef0123456789abcdef01234567", hash = "a".repeat(64), repo = "cloud-itonami/app-x";
const artifact = { path: "app/out/app-debug.apk", bytes: 9, sha256: hash, stored: `/home/gad/awai-ci-artifacts/${hash}/app-debug.apk`, readbackSha256: hash };
const receipt = (patch: object = {}) => JSON.stringify({ repo, sha, context: "awai-vm/apk", state: "success", receiptDigest: "d".repeat(64), artifacts: [artifact], ...patch });

test("the newest successful run that kept files is published, under its commit and hash", () => {
  const ledger = [receipt({ receiptDigest: "c".repeat(64) }), "half a li", receipt(), receipt({ state: "failure" }), receipt({ context: "awai-vm/ui" }), receipt({ artifacts: undefined })].join("\n");
  const { plan } = publishPlan(ledger, repo, sha, "apk");
  assert.equal(plan.receiptDigest, "d".repeat(64));
  assert.equal(plan.files[0]!.key, `${repo}/${sha}/apk/${hash}/app-debug.apk`);
  const m = JSON.parse(manifestOf(repo, sha, "apk", plan));
  assert.deepEqual([m.files[0].sha256, m.receiptDigest], [hash, plan.receiptDigest]);
  assert.equal(JSON.stringify(m).includes("/home/gad"), false);
});

test("no run, or a receipt that does not name a kept file, is refused", () => {
  assert.throws(() => publishPlan(receipt({ state: "failure" }), repo, sha, "apk"), /kept a file/);
  for (const bad of [{ stored: "/etc/passwd" }, { readbackSha256: "b".repeat(64) }, { sha256: "x" }, { stored: `/x/${hash}/a b` }]) {
    assert.throws(() => publishPlan(receipt({ artifacts: [{ ...artifact, ...bad }] }), repo, sha, "apk"), /is not a kept file/);
  }
});

test("the link carries no token", () => {
  assert.equal(b2FileUrl("https://f003.backblazeb2.com/file/tatara-apk-artifacts/x?Authorization=secret", "a/b c.apk"), "https://f003.backblazeb2.com/file/tatara-apk-artifacts/a/b%20c.apk");
  assert.throws(() => b2FileUrl("https://example.com/file/x", "a"));
});
