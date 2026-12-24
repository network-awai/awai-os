import assert from "node:assert/strict";
import test from "node:test";
import { apkProblems } from "../../../../scripts/ci/draft-apks.mts";

const badging = (abis: string) => `package: name='network.itonami.paymentdrafts' versionCode='2000' versionName='0.2.0' x\nnative-code: ${abis}\n`;

test("a draft app's APK needs its ID, its version and code for arm64 and x86_64", () => {
  const id = "network.itonami.paymentdrafts";
  assert.deepEqual(apkProblems(badging("'arm64-v8a' 'x86_64'"), id, "0.2.0"), []);
  assert.deepEqual(apkProblems(badging("'arm64-v8a'"), id, "0.2.0"), ["no native code for x86_64"]);
  assert.equal(apkProblems(badging("'arm64-v8a' 'x86_64'"), id, "0.3.0").length, 1);
  assert.equal(apkProblems(badging("'arm64-v8a' 'x86_64'"), "network.itonami.securitiesdrafts", "0.2.0").length, 1);
});
