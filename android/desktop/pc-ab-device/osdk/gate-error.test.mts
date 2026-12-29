import assert from "node:assert/strict";
import test from "node:test";
import { gateFailure } from "./gate-error.mts";

test("a gate that crashed is not reported as a refusal", () => {
  assert.deepEqual(gateFailure({ stdout: "[DENY] no\nmore", message: "m" }), ["GATE_REFUSED", "[DENY] no"]);
  assert.deepEqual(gateFailure({ stdout: "", stderr: "x\nError: Could not read the process table\n at", message: "m" }), ["GATE_FAILED", "Error: Could not read the process table"]);
  assert.deepEqual(gateFailure({ message: "timed out\nx" }), ["GATE_FAILED", "timed out"]);
});
