import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ACTIVATE, HOST, STOP_TIMER, UPLOADED, envFile } from "./gad-cutover.mts";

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

test("activation publishes the site that was uploaded for the published pointer", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const pointer = JSON.parse(JSON.parse(read("../latest/pointer-envelope.json")).raw);
  assert.equal(UPLOADED.pointerSequence, pointer.sequence);
  assert.ok(UPLOADED.now >= pointer.issuedAt && UPLOADED.now < pointer.expiresAt);
  assert.ok(ACTIVATE.includes(`AWAI_STORE_NOW=${UPLOADED.now} `));
  assert.ok(ACTIVATE.indexOf("checkout --quiet --detach FETCH_HEAD") < ACTIVATE.indexOf("AWAI_STORE_NOW="));
  assert.ok(read("../../docs/otehon/store-site-dns-cutover-runbook.md").includes(UPLOADED.rootCid));
});

test("cutover runs directly as non-root gad@gad on the user systemd plane without sudo or chown", () => {
  assert.equal(HOST, "gad@gad");
  assert.ok(!ACTIVATE.includes("sudo"));
  assert.ok(!ACTIVATE.includes("chown"));
  assert.ok(!STOP_TIMER.includes("sudo"));
  assert.ok(ACTIVATE.includes("systemctl --user enable --now"));
  assert.ok(STOP_TIMER.includes("systemctl --user disable --now"));
});
