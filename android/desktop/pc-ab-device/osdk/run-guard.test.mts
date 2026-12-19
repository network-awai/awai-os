// Tests for run-guard.mts (item 1336): a guarded program runs only inside its executing Action.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { GUARD_EXIT, REPO_ROOT, guardBinding, guardEnv, guardProblems, journalRuns } from "./run-guard.mts";
import { specById } from "./script-actions.mts";

const hex = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const RECEIPT = "a".repeat(64);
const T0 = Date.parse("2026-12-19T09:00:00.000Z");
const PROGRAM = "android/desktop/x/job.sh";
const SHA = "b".repeat(64);

/** A build-ops style journal (params) or a sign-publish style one (object, binding under facts). */
function journal(style: "params" | "object", fields: Record<string, unknown> = {}, binding = { program: PROGRAM, programSha256: SHA, argv: ["one", "two"] }) {
  const rec = { runId: "r1", mode: "VALIDATE_ONLY", state: "validated", validateReceiptDigest: RECEIPT, at: new Date(T0).toISOString(), ...(style === "params" ? { guard: binding } : { facts: { guard: binding } }) };
  const done = { runId: "r1", mode: "VALIDATE_AND_EXECUTE", state: "executing", ...fields };
  const line = (action: string, o: Record<string, unknown>) => JSON.stringify(style === "params" ? { seq: 1, action, params: o } : { n: 1, previous: "0", action, object: o });
  const [a, b] = style === "params" ? ["record-build-action-run", "complete-build-action-run"] : ["record-sign-publish-run", "complete-sign-publish-run"];
  return `${line(a, rec)}\n${line(b, done)}\n`;
}
const check = (journalText: string | undefined, over: Partial<Parameters<typeof guardProblems>[0]> = {}) =>
  guardProblems({ receipt: RECEIPT, journalText, program: PROGRAM, fileSha256: SHA, argv: ["one", "two"], now: T0 + 60_000, ...over });

test("runs only inside the executing run that binds this program, its SHA-256 and argv", () => {
  for (const style of ["params", "object"] as const) assert.deepEqual(check(journal(style)), [], style);
});

test("refuses: no receipt, unknown receipt, not executing, stale, other program, other bytes, other argv", () => {
  assert.deepEqual(check(journal("params"), { receipt: undefined }), ["AWAI_OSDK_RUN_RECEIPT-missing"]);
  assert.deepEqual(check(undefined), ["AWAI_OSDK_RUN_JOURNAL-unreadable"]);
  assert.deepEqual(check(journal("params"), { receipt: "c".repeat(64) }), ["receipt-not-in-journal"]);
  assert.ok(check(journal("params", { state: "done" })).includes("run-not-executing:done"), "a finished run cannot be replayed");
  assert.ok(check(journal("params"), { now: T0 + 31 * 60_000 }).includes("receipt-not-fresh"));
  assert.ok(check(journal("params"), { program: "android/desktop/x/other.sh" }).some((r) => r.startsWith("program-mismatch")));
  assert.ok(check(journal("params"), { fileSha256: "d".repeat(64) }).includes("program-sha256-mismatch"));
  assert.ok(check(journal("params"), { argv: ["one"] }).includes("argv-mismatch"));
  const unbound = journal("params").split("\n").map((l) => (l ? JSON.stringify((({ guard: _g, ...rest }) => ({ ...JSON.parse(l), params: rest }))(JSON.parse(l).params)) : l)).join("\n");
  assert.ok(check(unbound).includes("run-has-no-guard-binding"));
});

test("journalRuns merges record and complete lines and skips other actions", () => {
  const runs = journalRuns(`${journal("object")}{"n":3,"previous":"x","action":"record-signed-artifact","object":{"runId":"r1","state":"zzz"}}\nnot json\n`);
  assert.equal(runs.get("r1")?.state, "executing");
});

test("a guarded shell program exits 64 when started directly and runs inside its Action", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "run-guard-"));
  const guard = fileURLToPath(new URL("./run-guard.mts", import.meta.url));
  const script = path.join(dir, "job.sh");
  writeFileSync(script, `#!/usr/bin/env bash\nset -euo pipefail\n"\${AWAI_OSDK_NODE:-node}" "${guard}" check --program ${PROGRAM} --file "$0" -- "$@" || exit 64\necho ran "$@"\n`);
  const sha = hex(readFileSync(script));
  const direct = spawnSync("bash", [script, "one", "two"], { encoding: "utf8", env: { ...process.env, AWAI_OSDK_NODE: process.execPath } });
  assert.equal(direct.status, GUARD_EXIT);
  const jfile = path.join(dir, "actions.jsonl");
  const rec = { runId: "r1", mode: "VALIDATE_ONLY", state: "validated", validateReceiptDigest: RECEIPT, at: new Date().toISOString(), guard: { program: PROGRAM, programSha256: sha, argv: ["one", "two"] } };
  writeFileSync(jfile, `${JSON.stringify({ action: "record-build-action-run", params: rec })}\n${JSON.stringify({ action: "complete-build-action-run", params: { runId: "r1", mode: "VALIDATE_AND_EXECUTE", state: "executing" } })}\n`);
  const inside = spawnSync("bash", [script, "one", "two"], { encoding: "utf8", env: { ...process.env, ...guardEnv(RECEIPT, jfile) } });
  assert.equal(inside.status, 0, inside.stderr);
  assert.equal(inside.stdout.trim(), "ran one two");
  const otherArgs = spawnSync("bash", [script, "one", "three"], { encoding: "utf8", env: { ...process.env, ...guardEnv(RECEIPT, jfile) } });
  assert.equal(otherArgs.status, GUARD_EXIT);
});

test("vm-chain-609d34.sh is a guarded spec and carries the guard; its binding hashes the repository file", () => {
  const spec = specById("vm-chain-609d34");
  assert.equal(spec?.guarded, true);
  const text = readFileSync(path.join(REPO_ROOT, spec!.script), "utf8");
  assert.match(text, /run-guard\.mts" check \\\n\s+--program android\/desktop\/pc-ab-device\/uefi-keys\/vm-chain-609d34\.sh --file "\$0" -- "\$@" \|\| exit 64/);
  assert.deepEqual(guardBinding(spec!.script, []), { program: spec!.script, programSha256: hex(readFileSync(path.join(REPO_ROOT, spec!.script))), argv: [] });
});
