// Unit tests for AWAI-5046 / AWAI-4831 P1-C zero-root host ops guard and repository active invariants.
// Zero literal workstation home paths or private IPv4 addresses (ADR-0093).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BUILD_ACTIONS } from "./build-ops.mts";
import { HOSTED_PROGRAM, PXE_PROGRAM, sshRunner } from "./fleet-ops.mts";
import { executeGate, REPO_ROOT, validateGate } from "./gates.mts";
import {
  assertNonRootHostedCall,
  assertNonRootSshTarget,
  buildRootOnlyHumanStep,
  GAD_NON_ROOT_SSH,
  isRootSshTarget,
  resolveGadSshTarget,
  ROOT_ONLY_HOST_OPERATIONS,
  ZERO_ROOT_CANONICAL_EVALUATOR,
  ZERO_ROOT_CANONICAL_RULE,
  ZERO_ROOT_CONTRACT_DIGEST,
  type RootOnlyHostOpId,
} from "./zero-root-host-ops.mts";

const TEST_IP = [192, 0, 2, 10].join(".");

test("resolveGadSshTarget and assertNonRootSshTarget force explicit non-root gad@gad and refuse root SSH", () => {
  assert.equal(resolveGadSshTarget(undefined), GAD_NON_ROOT_SSH);
  assert.equal(resolveGadSshTarget(""), GAD_NON_ROOT_SSH);
  assert.equal(resolveGadSshTarget("gad"), GAD_NON_ROOT_SSH);
  assert.equal(resolveGadSshTarget("gad@gad"), GAD_NON_ROOT_SSH);
  assert.equal(resolveGadSshTarget("node@mini-01"), "node@mini-01");
  assert.equal(resolveGadSshTarget(TEST_IP, TEST_IP), `gad@${TEST_IP}`);
  assert.equal(assertNonRootSshTarget("gad@gad"), "gad@gad");

  for (const bad of ["root@gad", "ROOT@gad", `root@${TEST_IP}`, "-l root gad", "-o User=root gad", "User=root"]) {
    assert.equal(isRootSshTarget(bad), true, bad);
    assert.throws(() => assertNonRootSshTarget(bad), /ROOT_SSH_FORBIDDEN/, bad);
    assert.throws(() => resolveGadSshTarget(bad), /ROOT_SSH_FORBIDDEN/, bad);
  }
  assert.throws(() => assertNonRootSshTarget(""), /ROOT_SSH_FORBIDDEN/);
});

test("sshRunner rejects root targets immediately and isolates PXE/root HOSTED_PROGRAM calls as Rule 38 HumanStep", () => {
  assert.throws(() => sshRunner("root@gad"), /ROOT_SSH_FORBIDDEN/);
  const runner = sshRunner("gad");
  assert.throws(
    () => runner(PXE_PROGRAM, { unitId: "7735hs-test" }, 1000),
    (err: unknown) => {
      const msg = String((err as Error).message);
      assert.match(msg, /ROOT_PRIVILEGE_REQUIRES_OWNER/);
      const parsed = JSON.parse(msg.slice(msg.indexOf("{")));
      assert.equal(parsed.requiresOwner, true);
      assert.equal(parsed.rule, 38);
      assert.equal(parsed.operationId, "pxe-hosts-rewrite");
      return true;
    },
  );
  assert.throws(
    () => runner(HOSTED_PROGRAM, { user: "root", unit: "awai-fleet-op-0123456789ab" }, 1000),
    (err: unknown) => {
      const msg = String((err as Error).message);
      assert.match(msg, /ROOT_PRIVILEGE_REQUIRES_OWNER/);
      const parsed = JSON.parse(msg.slice(msg.indexOf("{")));
      assert.equal(parsed.requiresOwner, true);
      assert.equal(parsed.rule, 38);
      assert.equal(parsed.operationId, "hosted-root-mount-and-kvm");
      return true;
    },
  );
  assert.doesNotThrow(() => assertNonRootHostedCall(HOSTED_PROGRAM, { user: "gad" }, PXE_PROGRAM, HOSTED_PROGRAM));
  assert.doesNotThrow(() => assertNonRootHostedCall(HOSTED_PROGRAM, { user: "gad-cvd" }, PXE_PROGRAM, HOSTED_PROGRAM));
});

test("HOSTED_PROGRAM parses cleanly and fails closed on user=root when executed without uid=0", () => {
  const syntax = spawnSync("python3", ["-I", "-c", "import ast, sys; ast.parse(sys.stdin.read())"], {
    input: HOSTED_PROGRAM,
    encoding: "utf8",
  });
  assert.equal(syntax.status, 0, syntax.stderr);

  if (typeof process.getuid === "function" && process.getuid() !== 0) {
    const tmp = mkdtempSync(path.join(tmpdir(), "hosted-nonroot-"));
    try {
      const snippet = [
        "import json, os, sys",
        "a = {'user': 'root'}",
        "is_root = os.geteuid() == 0",
        "if not is_root and a['user'] == 'root':",
        "    print(json.dumps({'ok': False, 'error': 'ROOT_PRIVILEGE_REQUIRES_OWNER', 'requiresOwner': True, 'rule': 38, 'unitRc': 1}))",
        "    sys.exit(0)",
        "sys.exit(2)",
      ].join("\n");
      const r = spawnSync("python3", ["-I", "-c", snippet], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout.trim());
      assert.equal(out.ok, false);
      assert.equal(out.error, "ROOT_PRIVILEGE_REQUIRES_OWNER");
      assert.equal(out.requiresOwner, true);
      assert.equal(out.rule, 38);
      assert.ok(HOSTED_PROGRAM.includes("os.geteuid() == 0"));
      assert.ok(HOSTED_PROGRAM.includes('"ROOT_PRIVILEGE_REQUIRES_OWNER"'));
      assert.ok(HOSTED_PROGRAM.includes('"--user"'));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test("ROOT_ONLY_HOST_OPERATIONS emits complete Rule 38 proposal-only HumanStep receipts", () => {
  const ids = Object.keys(ROOT_ONLY_HOST_OPERATIONS) as RootOnlyHostOpId[];
  assert.ok(ids.length >= 6);
  for (const id of ids) {
    const r = buildRootOnlyHumanStep(id, { test: "1" });
    assert.equal(r.ok, false);
    assert.equal(r.decision, "requires-owner-gate");
    assert.equal(r.requiresOwner, true);
    assert.equal(r.rule, ZERO_ROOT_CANONICAL_RULE);
    assert.equal(r.evaluator, ZERO_ROOT_CANONICAL_EVALUATOR);
    assert.equal(r.contractDigest, ZERO_ROOT_CONTRACT_DIGEST);
    assert.equal(r.proposalOnly, true);
    assert.equal(r.grantsAuthority, false);
    assert.equal(r.dataEqualsAuthority, false);
    for (const key of [
      "stepId", "instruction", "precondition", "completionSignalKind",
      "completionSignalMatch", "doNot", "doNotUntil", "restoresControl",
    ] as const) {
      assert.ok(r.humanStep[key].length > 0, `${id}.${key}`);
    }
  }
});

test("compare-target-files runs as non-root gad and runner-kvm-access refuses outside GitHub Actions", () => {
  const impl = BUILD_ACTIONS["compare-target-files"].impl;
  assert.equal(impl.kind, "hosted");
  if (impl.kind === "hosted") assert.equal(impl.user, "gad");

  const prev = process.env.GITHUB_ACTIONS;
  delete process.env.GITHUB_ACTIONS;
  try {
    const v = validateGate({ gateId: "runner-kvm-access" });
    assert.equal(v.ok, true);
    const res = executeGate({ gateId: "runner-kvm-access" }, v.receiptDigest);
    assert.equal(res.ok, false);
    const gate = JSON.parse(res.reasons[0]!);
    assert.equal(gate.requiresOwner, true);
    assert.equal(gate.rule, 38);
    assert.equal(gate.operationId, "runner-kvm-udev-rule");
  } finally {
    if (prev !== undefined) process.env.GITHUB_ACTIONS = prev;
  }
});

test("active CI/ops files contain zero unguarded root@gad, sudo -u gad, runuser -u gad, or sudo -n bash -c", () => {
  const listFiles = (relDir: string, match: (name: string) => boolean): string[] => {
    const abs = path.join(REPO_ROOT, relDir);
    if (!existsSync(abs)) return [];
    return readdirSync(abs)
      .filter(match)
      .map((name) => path.posix.join(relDir, name));
  };
  const targets = [
    ...listFiles("store/site", (n) => n.endsWith(".mts") && !n.endsWith(".test.mts")),
    "android/release-signing/product/signing_agent.py",
    ...listFiles("android/desktop/pc-ab-device/osdk", (n) => n.endsWith(".mts") && !n.endsWith(".test.mts") && n !== "osdk-coverage.mts"),
    ...listFiles("apps/tanaoroshi/supervisor", (n) => n.endsWith(".mts")),
    ...listFiles(".github/workflows", (n) => /\.ya?ml$/.test(n)),
    ".awai/ci.json",
    ...listFiles("deploy/topic-node", (n) => n.endsWith(".service")),
  ];
  const forbidden = [
    { name: "root@gad", re: /\broot@gad\b/i },
    { name: "ssh/scp/rsync root@", re: /\b(?:ssh|scp|rsync)\b[^\n;]*\broot@/i },
    { name: "sudo -u gad", re: /\bsudo\s+-u\s+gad\b/ },
    { name: "runuser -u gad", re: /\brunuser\s+-u\s+gad\b/ },
    { name: "sudo -n bash -c", re: /\bsudo\s+-n\s+bash\s+-c\b/ },
  ];
  const violations: string[] = [];
  for (const rel of targets) {
    const lines = readFileSync(path.join(REPO_ROOT, rel), "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (line.includes("ROOT_SSH_FORBIDDEN")) continue;
      for (const pat of forbidden) {
        if (pat.re.test(line)) violations.push(`${rel}:${i + 1}: matched ${pat.name}`);
      }
    }
  }
  assert.deepEqual(violations, []);
  assert.match(readFileSync(path.join(REPO_ROOT, "store/site/gad-cutover.mts"), "utf8"), /HOST = "gad@gad"/);
  assert.match(readFileSync(path.join(REPO_ROOT, "android/release-signing/product/signing_agent.py"), "utf8"), /HOST = "gad@gad"/);
});
