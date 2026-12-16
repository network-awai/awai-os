import assert from "node:assert/strict";
import { test } from "node:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const BEGIN = (t: string) => `-----BEGIN ${t}` + "-----";
import { hashFile, manifestTsv, objectKey, PRIVATE_BLOCK, releasable, SECRET_NAME, walk, type Entry } from "../supervisor/offload.mts";

test("key material is held by name", () => {
  for (const p of ["a/release.keystore", "id_ed25519", "x/signing.p12", "b/.env.local", "c/client-secret.json", "k.pk8"]) assert.ok(SECRET_NAME.test(p), p);
  for (const p of ["a/release.apk", "cert.pem", "notes/keys.md", "report.json"]) assert.ok(!SECRET_NAME.test(p), p);
});

test("a PEM private-key block with a body is key material, a bare header string is not", () => {
  assert.ok(PRIVATE_BLOCK.test(`${BEGIN("PRIVATE" + " KEY")}\n${"A".repeat(64)}\n`));
  assert.ok(PRIVATE_BLOCK.test(`${BEGIN("EC PRIVATE" + " KEY")}\n${"q".repeat(64)}`));
  assert.ok(!PRIVATE_BLOCK.test(`const h = "${BEGIN("PRIVATE" + " KEY")}";`));
  assert.ok(!PRIVATE_BLOCK.test(`${BEGIN("CERTIFICATE")}\n${"A".repeat(64)}`));
});

test("hashFile finds a key block that spans read chunks", async () => {
  const d = mkdtempSync(join(tmpdir(), "offload-")), f = join(d, "big.bin");
  writeFileSync(f, Buffer.concat([Buffer.alloc((64 << 10) - 10, 0x20), Buffer.from(`${BEGIN("RSA PRIVATE" + " KEY")}\n${"B".repeat(80)}\n`)]));
  const h = await hashFile(f);
  assert.equal(h.privateKey, true);
  assert.equal(h.sha256.length, 64); assert.equal(h.sha1.length, 40);
  rmSync(d, { recursive: true });
});

test("walk keeps unreadable directories as one entry instead of failing", () => {
  const d = mkdtempSync(join(tmpdir(), "offload-"));
  mkdirSync(join(d, "a/locked"), { recursive: true }); writeFileSync(join(d, "a/locked/x"), "x"); writeFileSync(join(d, "b"), "b");
  symlinkSync("b", join(d, "l")); chmodSync(join(d, "a/locked"), 0);
  try { assert.deepEqual(walk(d).map((p) => p.slice(d.length + 1)), process.getuid?.() === 0 ? ["a/locked/x", "b", "l"] : ["a/locked", "b", "l"]); }
  finally { chmodSync(join(d, "a/locked"), 0o755); rmSync(d, { recursive: true }); }
});

const e = (over: Partial<Entry>): Entry => ({ kind: "file", path: "/r/a", size: 3, mtimeMs: 1000.4, sha256: "ab".repeat(32), sha1: "c".repeat(40), ...over });

test("objects are content-addressed and the manifest names them", () => {
  assert.equal(objectKey("ab".repeat(32)), `cas/sha256/ab/${"ab".repeat(32)}`);
  const tsv = manifestTsv("/r", [e({}), e({ kind: "secret", path: "/r/k.keystore", why: "key-material name" }), e({ kind: "symlink", path: "/r/l", target: "a" })]);
  const rows = tsv.trim().split("\n").map((l) => l.split("\t"));
  assert.deepEqual(rows[0], ["kind", "sha256", "size", "mtime_ms", "path", "object"]);
  assert.equal(rows[1][5], objectKey("ab".repeat(32)));
  assert.equal(rows[2][5], "held: key-material name");
  assert.equal(rows[3][5], "-> a");
});

test("release deletes only verified, unchanged files, never key material or links", () => {
  const es = [e({ path: "/r/ok" }), e({ path: "/r/changed" }), e({ path: "/r/gone" }), e({ path: "/r/unverified", sha256: "cd".repeat(32) }),
    e({ kind: "secret", path: "/r/k.keystore" }), e({ kind: "symlink", path: "/r/l" })];
  const now = (p: string) => p === "/r/gone" ? null : p === "/r/changed" ? { size: 4, mtimeMs: 1000.4 } : { size: 3, mtimeMs: 1000.2 };
  assert.deepEqual(releasable(es, new Set(["ab".repeat(32)]), now).map((x) => x.path), ["/r/ok"]);
});
