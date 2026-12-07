import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { validateDevnetCaPem } from "../scripts/devnet-trust.mjs";

const OPENSSL = existsSync("/opt/homebrew/opt/openssl@3/bin/openssl")
  ? "/opt/homebrew/opt/openssl@3/bin/openssl"
  : "openssl";
const scriptPath = fileURLToPath(new URL("../scripts/devnet-trust.mjs", import.meta.url));

function makeCert(dir, name, subj, { isCa = true } = {}) {
  const key = path.join(dir, `${name}.key`);
  const cert = path.join(dir, `${name}.pem`);
  execFileSync(OPENSSL, [
    "genpkey", "-algorithm", "EC",
    "-pkeyopt", "ec_paramgen_curve:P-256",
    "-pkeyopt", "ec_param_enc:named_curve",
    "-out", key,
  ], { stdio: "ignore" });
  const args = [
    "req", "-new", "-x509", "-key", key, "-days", "2", "-sha256",
    "-subj", subj, "-out", cert,
    "-addext", isCa ? "basicConstraints=critical,CA:TRUE" : "basicConstraints=critical,CA:FALSE",
  ];
  if (isCa) args.push("-addext", "keyUsage=critical,keyCertSign");
  execFileSync(OPENSSL, args, { stdio: "ignore" });
  return { cert, pem: readFileSync(cert, "utf8") };
}

test("devnet-trust accepts Awai devnet support and compute CAs and refuses all other CNs fail-closed", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "awai-devnet-trust-test-"));
  try {
    const support = makeCert(dir, "support", "/CN=Awai devnet support CA 1733595000");
    const supportBare = makeCert(dir, "support-bare", "/CN=Awai devnet support CA");
    const compute = makeCert(dir, "compute", "/CN=Awai devnet compute CA 1733595000");
    const computeBare = makeCert(dir, "compute-bare", "/CN=Awai devnet compute CA");
    assert.equal(validateDevnetCaPem(support.pem).ca, true);
    assert.equal(validateDevnetCaPem(supportBare.pem).ca, true);
    assert.equal(validateDevnetCaPem(compute.pem).ca, true);
    assert.equal(validateDevnetCaPem(computeBare.pem).ca, true);

    const rejectedCases = [
      ["evil", "/CN=Evil CA", { isCa: true }],
      ["empty-cn", "/O=Awai", { isCa: true }],
      ["other-devnet", "/CN=Awai devnet other CA 1733595000", { isCa: true }],
      ["prefix-spoof", "/CN=Not Awai devnet support CA", { isCa: true }],
      ["suffix-spoof", "/CN=Awai devnet support CA evil", { isCa: true }],
      ["extra-org", "/O=Evil/CN=Awai devnet support CA", { isCa: true }],
      ["non-ca-leaf", "/CN=Awai devnet support CA 1733595000", { isCa: false }],
    ];
    for (const [label, subj, opts] of rejectedCases) {
      const bad = makeCert(dir, label, subj, opts);
      assert.throws(() => validateDevnetCaPem(bad.pem), /not an Awai devnet support\/compute CA/, label);
      const cli = spawnSync(process.execPath, [scriptPath, "install", bad.cert], { encoding: "utf8" });
      assert.notEqual(cli.status, 0, `CLI must fail closed for ${label}`);
      assert.match(cli.stderr, /not an Awai devnet support\/compute CA/, `CLI error for ${label}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
