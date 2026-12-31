import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Audit, REPO_ROOT, realSys, validate } from "./sign-publish.mts";

test("store.build updates the Store that a product image ships, with a higher version", async () => {
  const dir = mkdtempSync(join(tmpdir(), "store-base-")), ctx = { sys: realSys, audit: new Audit(mkdtempSync(join(tmpdir(), "store-base-"))), repo: REPO_ROOT }, file = join(dir, "Store.apk");
  writeFileSync(file, "substitute");
  for (const name of ["7735hs", "vm-arm64"]) {
    const lock = JSON.parse(readFileSync(join(REPO_ROOT, `android/desktop/mainline-standard-apps/lock-${name}.json`), "utf8"));
    const base = lock.apps.find((a: { package: string }) => a.package === "network.awai.store");
    const check = async (version: number, sha: string) => (await validate(ctx, "script", { spec: "store.build", build: "1796450143", args: JSON.stringify(["--version", String(version),
      "--out", join(dir, "update"), "--unsigned-store-update", file, "--store-base-sha256", sha, "--store-base-signer-sha256", base.signerSha256]) })).reasons;
    assert.deepEqual(await check(base.versionCode + 1, base.sha256), ["sha256-mismatch:--unsigned-store-update"]);
    assert.ok((await check(base.versionCode, base.sha256)).includes("store-version-not-newer"));
    assert.ok((await check(base.versionCode + 1, "0".repeat(64))).includes("script-help-unreadable"));
  }
});
