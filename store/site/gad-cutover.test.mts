import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ACTIVATE, STOP_TIMER, envFile } from "./gad-cutover.mts";

test("the token only appears in the env file sent on stdin", () => {
  const token = "x".repeat(40);
  assert.match(envFile(token), /^CLOUDFLARE_API_TOKEN=x{40}$/m);
  assert.ok(!ACTIVATE.includes("CLOUDFLARE_API_TOKEN"));
  for (const bad of ["", "short", `${token}\nAWAI_STORE_PUBLISH=0`, `${token} `]) assert.throws(() => envFile(bad), /not a Cloudflare/);
});

test("both remote programs parse as POSIX shell, and a failed publish stops before the timer", () => {
  for (const script of [ACTIVATE, STOP_TIMER]) assert.equal(spawnSync("sh", ["-n"], { input: script }).status, 0);
  assert.ok(ACTIVATE.startsWith("set -eu\n"));
  assert.ok(ACTIVATE.indexOf("exit \\$code") < ACTIVATE.indexOf("enable --now"));
});

test("without a terminal nothing is sent", () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL("./gad-cutover.mts", import.meta.url)), "activate"], { input: "x".repeat(40), encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /run this on a terminal/);
});
