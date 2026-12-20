import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { executeGate, GATES, REPO_ROOT, validateGate, type Gate } from "./gates.mts";

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "gates-"));
  mkdirSync(path.join(root, "t"), { recursive: true });
  writeFileSync(path.join(root, "t/ok.mts"), "process.exit(Number(process.argv[2] ?? 0));\n");
  writeFileSync(path.join(root, "t/a.test.mts"), "");
  writeFileSync(path.join(root, "t/b.test.mts"), "");
  writeFileSync(path.join(root, "t/gen.json"), "{}\n");
  writeFileSync(path.join(root, "t/echo-stdin.mts"), "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.exit(s==='y\\n'?0:3));\n");
  const gates: Gate[] = [
    { id: "fixed", kind: "ci", runsOn: "awai-ci", description: "", programs: ["t/ok.mts"], steps: [{ argv: ["node", "t/ok.mts"] }] },
    { id: "verifier", kind: "verifier", runsOn: "gad", passthrough: true, description: "", programs: ["t/ok.mts"], steps: [{ argv: ["node", "t/ok.mts"] }] },
    { id: "glob", kind: "ci", runsOn: "awai-ci", description: "", programs: [], steps: [{ argv: ["node", "--version", "t/*.test.mts"] }] },
    { id: "param", kind: "ci", runsOn: "gad", description: "", programs: [], params: { out: "^/[a-z/]+$" }, steps: [{ argv: ["node", "t/ok.mts", "{out}"] }] },
    { id: "drift", kind: "ci", runsOn: "awai-ci", description: "", programs: [], steps: [{ drift: "t/gen.json", argv: ["node", "-e", "require('fs').writeFileSync('t/gen.json','changed')"] }] },
    { id: "stdin", kind: "ci", runsOn: "awai-ci", description: "", programs: [], steps: [{ argv: ["node", "t/echo-stdin.mts"], stdin: "y\n" }] },
    { id: "payload", kind: "payload", runsOn: "device-initrd", description: "", programs: ["t/ok.mts"], steps: [] },
  ];
  return { root, gates, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("VALIDATE_ONLY digests the programs and is deterministic", () => {
  const f = fixture();
  try {
    const a = validateGate({ gateId: "fixed" }, f.root, f.gates), b = validateGate({ gateId: "fixed" }, f.root, f.gates);
    assert.equal(a.ok, true);
    assert.equal(a.phase, "VALIDATE_ONLY");
    assert.equal(a.receiptDigest, b.receiptDigest);
    assert.match(a.programDigests["t/ok.mts"], /^[0-9a-f]{64}$/);
    writeFileSync(path.join(f.root, "t/ok.mts"), "process.exit(0); // changed\n");
    assert.notEqual(validateGate({ gateId: "fixed" }, f.root, f.gates).receiptDigest, a.receiptDigest, "a changed program changes the receipt");
  } finally { f.done(); }
});

test("VALIDATE_AND_EXECUTE needs the matching receipt", () => {
  const f = fixture();
  try {
    const v = validateGate({ gateId: "verifier", args: ["0"] }, f.root, f.gates);
    assert.equal(executeGate({ gateId: "verifier", args: ["0"] }, "0".repeat(64), f.root, f.gates).ok, false);
    assert.equal(executeGate({ gateId: "verifier", args: ["1"] }, v.receiptDigest, f.root, f.gates).ok, false, "other arguments, other receipt");
    const r = executeGate({ gateId: "verifier", args: ["0"] }, v.receiptDigest, f.root, f.gates);
    assert.equal(r.ok, true);
    assert.equal(r.phase, "VALIDATE_AND_EXECUTE");
    const fail = validateGate({ gateId: "verifier", args: ["4"] }, f.root, f.gates);
    const rf = executeGate({ gateId: "verifier", args: ["4"] }, fail.receiptDigest, f.root, f.gates);
    assert.deepEqual([rf.ok, rf.exitCode, rf.failedStep], [false, 4, 0]);
  } finally { f.done(); }
});

test("fixed gates refuse arguments; parameters must match; payloads never run on the host", () => {
  const f = fixture();
  try {
    assert.equal(validateGate({ gateId: "fixed", args: ["x"] }, f.root, f.gates).ok, false);
    assert.equal(validateGate({ gateId: "param" }, f.root, f.gates).ok, false, "missing parameter");
    assert.equal(validateGate({ gateId: "param", params: { out: "rel; rm" } }, f.root, f.gates).ok, false);
    const p = validateGate({ gateId: "param", params: { out: "/tmp/x" } }, f.root, f.gates);
    assert.deepEqual(p.steps[0].argv, ["node", "t/ok.mts", "/tmp/x"]);
    assert.equal(validateGate({ gateId: "nope" }, f.root, f.gates).ok, false);
    const pl = validateGate({ gateId: "payload" }, f.root, f.gates);
    assert.equal(pl.ok, false);
    assert.match(pl.programDigests["t/ok.mts"], /^[0-9a-f]{64}$/, "payload digest still reported");
  } finally { f.done(); }
});

test("globs expand in sorted order; drift and stdin steps", () => {
  const f = fixture();
  try {
    assert.deepEqual(validateGate({ gateId: "glob" }, f.root, f.gates).steps[0].argv, ["node", "--version", "t/a.test.mts", "t/b.test.mts"]);
    const d = validateGate({ gateId: "drift" }, f.root, f.gates);
    const r = executeGate({ gateId: "drift" }, d.receiptDigest, f.root, f.gates);
    assert.equal(r.ok, false);
    assert.match(r.reasons[0], /gen\.json changed/);
    const s = validateGate({ gateId: "stdin" }, f.root, f.gates);
    assert.equal(executeGate({ gateId: "stdin" }, s.receiptDigest, f.root, f.gates).ok, true);
  } finally { f.done(); }
});

test("every registered gate validates against this repository", () => {
  for (const g of GATES) {
    const v = validateGate({ gateId: g.id, params: Object.fromEntries(Object.keys(g.params ?? {}).map(k => [k, "/tmp/x"])) });
    if (g.kind === "payload") assert.equal(v.reasons.length, 1, `${g.id}: ${v.reasons}`);
    else assert.equal(v.ok, true, `${g.id}: ${v.reasons}`);
  }
});

test("every .awai/ci.json step that names a gate names a registered ci gate", () => {
  const spec = JSON.parse(readFileSync(path.join(REPO_ROOT, ".awai/ci.json"), "utf8")) as { jobs: { steps: { id: string; run: string }[] }[] };
  const ids = new Set(GATES.filter(g => g.kind === "ci").map(g => g.id));
  for (const s of spec.jobs.flatMap(j => j.steps)) {
    const m = s.run.match(/gates\.mts ci (\S+)/);
    if (m) assert.ok(ids.has(m[1]), `${s.id} -> ${m[1]}`);
  }
});

test("a guarded gate gives its program a run row and the guard environment; the program refuses outside the run", () => {
  const f = fixture();
  try {
    const guard = path.join(REPO_ROOT, "android/desktop/pc-ab-device/osdk/run-guard.mts");
    writeFileSync(path.join(f.root, "t/kit.sh"), `set -euo pipefail\n"\${AWAI_OSDK_NODE:-node}" "${guard}" check --program t/kit.sh --file "$0" -- "$@" || exit 64\n[ "$1" = ok ]\n`);
    const gates: Gate[] = [...f.gates, { id: "kit", kind: "action", runsOn: "gad", passthrough: true, guarded: true, description: "", programs: ["t/kit.sh"], steps: [{ argv: ["bash", "t/kit.sh"] }] }];
    const v = validateGate({ gateId: "kit", args: ["ok"] }, f.root, gates);
    assert.deepEqual([executeGate({ gateId: "kit", args: ["ok"] }, v.receiptDigest, f.root, gates).exitCode], [0]);
    // Without the guarded flag the same program refuses: no run row, no receipt in its environment.
    const bare = gates.map(g => (g.id === "kit" ? { ...g, guarded: false } : g));
    const r = executeGate({ gateId: "kit", args: ["ok"] }, validateGate({ gateId: "kit", args: ["ok"] }, f.root, bare).receiptDigest, f.root, bare);
    assert.deepEqual([r.ok, r.exitCode], [false, 64]);
  } finally { f.done(); }
});

test("each step of a guarded gate is bound to its own program (one run row per step)", () => {
  const f = fixture();
  try {
    const guard = path.join(REPO_ROOT, "android/desktop/pc-ab-device/osdk/run-guard.mts");
    for (const n of ["one", "two"]) writeFileSync(path.join(f.root, `t/${n}.sh`), `"\${AWAI_OSDK_NODE:-node}" "${guard}" check --program t/${n}.sh --file "$0" -- "$@" || exit 64\n`);
    const gates: Gate[] = [...f.gates, { id: "two-steps", kind: "ci", runsOn: "awai-ci", guarded: true, description: "", programs: ["t/one.sh", "t/two.sh"], steps: [{ argv: ["bash", "t/one.sh"] }, { argv: ["bash", "t/two.sh"] }] }];
    const v = validateGate({ gateId: "two-steps" }, f.root, gates);
    const r = executeGate({ gateId: "two-steps" }, v.receiptDigest, f.root, gates);
    assert.deepEqual([r.ok, r.exitCode], [true, 0], r.reasons.join(","));
  } finally { f.done(); }
});

test("nested guards require a pinned child, unambiguous argv and a matching plan", () => {
  const child = "android/desktop/pc-ab-device/osdk/run-guard.mts";
  const gate: Gate = {
    id: "nested", kind: "ci", runsOn: "awai-ci", guarded: true,
    programs: [child], description: "Test nested guard receipt",
    steps: [{ argv: [process.execPath, "-e", "process.stdout.write('invoked')"], guardedChild: child }],
  };
  const req = { gateId: gate.id };
  const plan = validateGate(req, REPO_ROOT, [gate]);
  assert.ok(plan.ok);
  for (const invalid of [{ ...gate, programs: [] }, { ...gate, guarded: false },
    { ...gate, steps: [{ argv: [process.execPath, child], guardedChild: child }] }]) {
    assert.equal(validateGate(req, REPO_ROOT, [invalid]).ok, false);
  }
  const capture = {stdout:"",stderr:"",timeout:10000};
  assert.equal(executeGate(req,"invalid",REPO_ROOT,[gate],undefined,capture).ok,false);
  assert.equal(capture.stdout,"");
  assert.ok(executeGate(req,plan.receiptDigest,REPO_ROOT,[gate],undefined,capture).ok);
  assert.equal(capture.stdout,"invoked");
});
