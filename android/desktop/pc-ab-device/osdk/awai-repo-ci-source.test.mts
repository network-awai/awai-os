import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { alone, fetchOnGad, placesOf, sendCommit, unpackCommand, type SourcePlaces } from "./awai-repo-ci-source.mts";

const bash = (script: string) => execFileSync("bash", ["-c", script], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

test("a commit is sent once, the next one sends only its changes, and it unpacks as committed", { skip: process.platform !== "linux" && "mv -T is GNU" }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rci-src-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const work = join(dir, "origin"), git = (...a: string[]) => execFileSync("git", ["-C", work, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" }).trim();
  mkdirSync(work);
  git("init", "-q");
  git("config", "uploadpack.allowAnySHA1InWant", "true");
  const commit = (name: string, text: string) => (writeFileSync(join(work, name), text), git("add", "-A"), git("commit", "-q", "-m", name), git("rev-parse", "HEAD"));
  const noise = Array.from({ length: 60_000 }, () => Math.random().toString(36)).join("");
  const first = commit("large", noise), second = commit("small", "x");
  const p: SourcePlaces = { origin: `file://${work}`, cache: join(dir, "cache.git"), remote: `file://${dir}/gad/r.git`, remoteDir: `${dir}/gad/r.git`, there: async (s) => bash(s) };

  assert.equal(await sendCommit(first, p), "sent");
  assert.equal(await sendCommit(first, p), "had");
  const packed = () => Number(bash(`du -sk ${p.remoteDir}/objects | cut -f1`));
  const before = packed();
  assert.equal(await sendCommit(second, p), "sent");
  assert.ok(before > 300 && packed() - before < 100, `${before} KiB, then ${packed()} KiB`);

  const out = join(dir, "out");
  mkdirSync(out);
  bash(unpackCommand(p.remoteDir, second, out));
  assert.deepEqual([readFileSync(join(out, "large"), "utf8") === noise, readFileSync(join(out, "small"), "utf8"), readdirSync(out).length], [true, "x", 2]);
  assert.throws(() => bash(unpackCommand(p.remoteDir, "f".repeat(40), out)));
  await assert.rejects(sendCommit("e".repeat(40), p));
  assert.equal(existsSync(`${p.cache}.lock`), false);

  // a public repository: gad fetches it itself
  const pub = { ...p, remoteDir: `${dir}/gad/public.git` };
  assert.equal(await fetchOnGad(first, pub), "had");
  const size = () => Number(bash(`du -sk ${pub.remoteDir}/objects | cut -f1`)), was = size();
  assert.equal(await fetchOnGad(second, pub), "had");
  assert.ok(was > 300 && size() - was < 100, `${was} KiB, then ${size()} KiB`);
  await fetchOnGad(second, { ...pub, origin: "file:///nowhere" }); // it has the commit, so it asks nobody
  await assert.rejects(fetchOnGad("e".repeat(40), pub));
  await assert.rejects(fetchOnGad("main", pub));
});

test("two processes do not send the same repository at once; the lock of an ended process is taken over", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rci-lock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lock = join(dir, "x", "r.lock"), order: string[] = [];
  const job = (n: string) => alone(lock, async () => {
    order.push(`${n} in`);
    await new Promise((ok) => setTimeout(ok, 30));
    order.push(`${n} out`);
  });
  await Promise.all([job("a"), job("b")]);
  assert.deepEqual(order.map((o) => o.split(" ")[1]), ["in", "out", "in", "out"]);
  const ended = Number(execFileSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" }));
  writeFileSync(lock, String(ended));
  assert.equal(await alone(lock, async () => 1, 5000), 1);
  writeFileSync(lock, String(process.pid));
  await assert.rejects(alone(lock, async () => 1, 100), /is held/);
});

test("only a plain repository name becomes a path", async () => {
  assert.equal(placesOf("cloud-itonami/itonami").remoteDir, "/home/gad/.local/state/itonami-vm/awai-repo-ci-src/cloud-itonami/itonami.git");
  for (const bad of ["../x", "a/../b", "a", "a/b/c", "-a/b", "a/'b"]) assert.throws(() => placesOf(bad));
  await assert.rejects(sendCommit("main", placesOf("a/b")));
});
