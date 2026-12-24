import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { privateKeyFindings } from "./private-key-scan.mts";

function repo(t: TestContext, files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "key-scan-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  assert.equal(spawnSync("git", ["-C", dir, "init", "-q"]).status, 0);
  assert.equal(spawnSync("git", ["-C", dir, "add", "-A"]).status, 0);
  return dir;
}
// Built here, so that this file itself holds no key header.
const header = (type: string) => `-----BEGIN ${type}${"PRIVATE"} KEY-----`;
const kinds = (t: TestContext, files: Record<string, string>) => privateKeyFindings(repo(t, files)).map((f) => `${f.path}: ${f.kind}`);

test("this repository tracks no private key", () => {
  const top = spawnSync("git", ["-C", import.meta.dirname, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim();
  assert.deepEqual(privateKeyFindings(top), []);
});

test("a key file is found by its name, in any folder and case", (t) => {
  const names = ["a.key", "archive/x/b.P12", "c.pfx", "d.jks", "e.keystore", "f.pk8"];
  assert.deepEqual(kinds(t, Object.fromEntries(names.map((n) => [n, "x"]))).sort(), names.map((n) => `${n}: key file`).sort());
});

test("key material is found under any name", (t) => {
  const pem = generateKeyPairSync("ec", { namedCurve: "P-256", privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const body = randomBytes(120).toString("base64");
  const age = "AGE-SECRET-KEY-1" + "Q".repeat(58);
  assert.deepEqual(kinds(t, { "notes.txt": pem.privateKey }), ["notes.txt: PEM private key"]);
  assert.deepEqual(kinds(t, { "conf.json": JSON.stringify({ k: pem.privateKey }) }), ["conf.json: PEM private key"]);
  assert.deepEqual(kinds(t, { "id": `${header("OPENSSH ")}\n${body}\n` }), ["id: PEM private key"]);
  assert.deepEqual(kinds(t, { "old.pem": `${header("RSA ")}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n\n${body}\n` }), ["old.pem: PEM private key"]);
  assert.deepEqual(kinds(t, { "age.txt": `# made for a test\n${age}\n` }), ["age.txt: age identity"]);
  assert.deepEqual(kinds(t, { "sign.txt": `untrusted comment: minisign encrypted secret key\n${body}\n` }), ["sign.txt: minisign secret key"]);
});

test("public keys, and code that only names a header, pass", (t) => {
  const { publicKey } = generateKeyPairSync("ed25519", { privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  assert.deepEqual(kinds(t, { "release.pub": publicKey, "gate.mts": `if (text.includes("${header("OPENSSH ")}")) hold("AGE-SECRET-KEY-1");` }), []);
});

test("a staged key is found before the commit, and an unreadable tree is an error", (t) => {
  const dir = repo(t, { "README.md": "x" });
  assert.deepEqual(privateKeyFindings(dir), []);
  writeFileSync(join(dir, "new.key"), "x");
  spawnSync("git", ["-C", dir, "add", "new.key"]);
  assert.deepEqual(privateKeyFindings(dir), [{ path: "new.key", kind: "key file" }]);
  assert.throws(() => privateKeyFindings(repo(t, {})), /nothing was checked/);
  assert.throws(() => privateKeyFindings(join(dir, "missing")), /failed/);
});
