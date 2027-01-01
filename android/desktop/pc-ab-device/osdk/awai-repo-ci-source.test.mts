import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { alone, command, fetchOnGad, placesOf, progressMiB, sendCommit, sourceThenSlot, unpackCommand, type SourcePlaces } from "./awai-repo-ci-source.mts";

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

const quiet = { outdatedBy: () => null, say: () => {}, everyMs: 10 };
const pause = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

test("a slow upload takes no slot, and says that it is on its way (AWAI-5172)", async () => {
  const order: string[] = [], said: Array<[number, number | null]> = [];
  let arrive!: () => void;
  const run = sourceThenSlot(
    async (t) => {
      t.onMiB!(12);
      await new Promise<void>((ok) => (arrive = ok));
      order.push("arrived");
      return "src";
    },
    async () => (order.push("asked"), "lease"),
    { ...quiet, say: (minutes, mib) => void said.push([minutes, mib]) },
  );
  await pause(100);
  assert.deepEqual(order, []);
  assert.deepEqual(said.slice(0, 2), [[1, 12], [2, 12]]);
  arrive();
  assert.deepEqual(await run, { source: "src", got: "lease" });
  assert.deepEqual(order, ["arrived", "asked"]);
});

test("a failed upload takes no slot and says why (AWAI-5172)", async () => {
  let asked = 0;
  const r = await sourceThenSlot(async () => Promise.reject(new Error("git push failed (128): the link broke")), async () => ++asked, quiet);
  assert.deepEqual([r, asked], [{ failed: "git push failed (128): the link broke" }, 0]);
});

test("a newer commit ends the upload and what it started (AWAI-5172)", async () => {
  let asked = 0, n = 0;
  const began = Date.now();
  let ended: Promise<unknown>;
  const r = await sourceThenSlot(
    // the shell waits for a child of its own, which holds its pipes: both must go, or "close" comes late
    (t) => (ended = command("bash", ["-c", "sleep 30; true"], 60_000, t)),
    async () => ++asked,
    { ...quiet, everyMs: 40, outdatedBy: () => (++n > 1 ? "f".repeat(40) : null) },
  );
  assert.deepEqual([r, asked], [{ outdated: "f".repeat(40) }, 0]);
  await assert.rejects(ended!);
  assert.ok(Date.now() - began < 10_000);
});

test("a newer head is asked for every fifth minute, the line is said every minute (AWAI-5172)", async () => {
  const asked: number[] = [];
  let minutes = 0, arrive!: () => void;
  const run = sourceThenSlot(
    () => new Promise<string>((ok) => (arrive = () => ok("src"))),
    async () => "lease",
    { everyMs: 5, say: (m) => { minutes = m; if (m === 12) arrive(); }, outdatedBy: () => (asked.push(minutes + 1), null) },
  );
  await run;
  assert.deepEqual(asked, [5, 10]);
});

test("a command that keeps saying something runs longer than the quiet limit (AWAI-5172)", async () => {
  assert.equal(await command("bash", ["-c", "for i in 1 2 3 4 5 6 7 8 9 10; do echo moving >&2; sleep 0.2; done; echo done"], 60_000, { idleMs: 1000 }), "done\n");
});

test("a silent command is ended with its children, and the error says why and how much was sent (AWAI-5172)", async () => {
  const began = Date.now();
  // the child holds the pipes, so the error comes only once it is gone too
  await assert.rejects(command("bash", ["-c", "echo 'x, 12.00 MiB | 1 KiB/s' >&2; sleep 30; true"], 60_000, { idleMs: 500 }), /ended: nothing moved for 0\.5 seconds; 12 MiB sent/);
  await assert.rejects(command("bash", ["-c", "while :; do echo moving >&2; sleep 0.1; done"], 1000, { idleMs: 60_000 }), /ended: longer than 1 seconds; no size reported/);
  assert.ok(Date.now() - began < 10_000);
});

test("the size on its way is read from git's progress", () => {
  assert.equal(progressMiB("Writing objects:  45% (1/2), 12.50 MiB | 500.00 KiB/s\rWriting objects:  90% (2/2), 1.50 GiB | 1.00 MiB/s"), 1536);
  assert.equal(progressMiB("Writing objects: 100% (3/3), 300 bytes | 300.00 KiB/s, done."), null);
});
