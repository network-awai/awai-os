import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { FOLDER, measure, median, PORT, PROGRAM, stateOf, stopFor, type Machine, type Wanted } from "./measure-model.mts";

const here = mkdtempSync(join(tmpdir(), "measure-model-")), MODEL = "a model"; after(() => rmSync(here, { recursive: true }));
writeFileSync(join(here, PROGRAM), "engine"); writeFileSync(join(here, "model.gguf"), MODEL);
const COOL = "Thermal Status: 0\nTemperature{mValue=0.0, mType=0, mName=x, mStatus=0}\nTemperature{mValue=61.5, mType=0, mName=cpu, mStatus=0}\nTemperature{mValue=90.0, mType=2, mName=battery, mStatus=0}\nMemAvailable:    4194304 kB\nVmRSS:\t  1048576 kB\n";

/** A machine that answers as adb would, with an engine that answers as llama.cpp does. */
function pretend(o: { state?: () => string; disk?: number; digest?: string; left?: string; dies?: boolean; hardware?: string } = {}) {
  const words: string[] = []; let up = false, child: ChildProcess | undefined;
  const server = createServer((q, r) => {
    if (q.url === "/health") { r.writeHead(up ? 200 : 503).end(); return; }
    r.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "a" } }] })}\n\n`);
    setTimeout(() => r.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "b" } }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { completion_tokens: 128 } })}\n\ndata: [DONE]\n\n`), 20);
  });
  const machine: Machine = {
    async adb(w) {
      const c = w.join(" "); words.push(c);
      if (c.includes("getprop ro.product.model")) return `PC\nprint\n${o.hardware ?? "cutf_cvm"}\nmodel name : CPU 1\n8\n/dev/x 100 1 ${(o.disk ?? 50_000) * 1024} 1% /data\n`;
      if (c.includes("dumpsys")) return (o.state ?? (() => COOL))();
      if (c.includes("sha256sum")) return `${o.digest ?? createHash("sha256").update(MODEL).digest("hex")}  x\n`;
      if (c.includes("echo looked")) return `${o.left ?? ""}looked\n`;
      return "";
    },
    hold(w) { words.push(`hold ${w.join(" ")}`); up = !o.dies; child = spawn(process.execPath, ["-e", o.dies ? "" : "setInterval(() => {}, 1000)"]); return child; },
  };
  const run = async (more: Partial<Wanted> = {}): Promise<Record<string, any>> => {
    await new Promise<void>((ok) => server.listen(PORT, "127.0.0.1", ok));
    try { return await measure(machine, { engine: here, model: join(here, "model.gguf"), longMinutes: 0, idleMinutes: 0, threads: 8, gpu: false, ...more }); } finally { server.closeAllConnections(); await new Promise((ok) => server.close(ok)); child?.kill(); }
  };
  /** Everything was put away, and nothing was done to the machine after that. */
  const clean = (): void => { const last = words.findLastIndex((c) => c.includes(`rm -rf ${FOLDER}`)); assert.ok(last > words.findLastIndex((c) => c.startsWith("push") || c.startsWith("hold"))); assert.deepEqual(words.slice(last + 1), [`forward --remove tcp:${PORT}`]); };
  return { run, words, clean };
}

test("reads heat and memory, and what is not there is not 0", () => {
  assert.deepEqual(stateOf(COOL), { heat: 0, hottestC: 61.5, freeMemoryMb: 4096, engineMemoryMb: 1024 });
  assert.deepEqual(stateOf(""), { heat: "unmeasured", hottestC: "unmeasured", freeMemoryMb: "unmeasured", engineMemoryMb: "unmeasured" });
  assert.equal(median([]), "unmeasured"); assert.equal(median([3, 1, 2]), 2); assert.equal(median([4, 1, 2, 3]), 2.5);
});

test("ends for heat and for too little memory", () => {
  const s = stateOf(COOL); assert.equal(stopFor(s), null);
  assert.match(stopFor({ ...s, heat: 3 })!, /too hot/); assert.equal(stopFor({ ...s, heat: 2 }), null);
  assert.match(stopFor({ ...s, freeMemoryMb: 1023 })!, /1023 MB of memory/); assert.equal(stopFor({ ...s, freeMemoryMb: 1024 }), null);
});

test("fills the table, says what was not measured and takes everything away", async () => {
  const m = pretend(), t = await m.run();
  assert.equal(t.countsForSales, false); assert.equal(t.machine.virtual, true); assert.equal(t.watts, "unmeasured"); assert.equal(t.jobsPerHour, "unmeasured");
  assert.ok(t.tokensPerSec > 0 && t.firstWordMs >= 0 && t.loadMs >= 0); assert.equal(t.engineMemoryMb, 1024); assert.equal(t.hottestC, 61.5);
  assert.deepEqual(t.phases.map((p: { name: string }) => p.name), ["idle", "load", "one at a time", "2 at once", "4 at once"]);
  for (const p of t.phases) assert.ok(p.from <= p.to && p.watts === "unmeasured"); m.clean();
  // Only this machine itself can reach the engine.
  assert.match(m.words.find((c) => c.startsWith("hold"))!, /--host 127\.0\.0\.1 /);
});

test("a hot machine ends it, and everything is taken away", async () => {
  let looks = 0; const m = pretend({ state: () => (++looks > 4 ? COOL.replace("Status: 0", "Status: 3") : COOL) });
  await assert.rejects(m.run(), /stopped: Android says the machine is too hot/); m.clean();
});

test("whoever stops it in the middle gets a clean machine", async () => {
  const m = pretend(), by = new AbortController(); setTimeout(() => by.abort(new Error("SIGINT")), 200);
  await assert.rejects(m.run({ idleMinutes: 5, signal: by.signal }), /stopped: SIGINT/); m.clean();
});

test("a stop that came before the start puts nothing there", async () => {
  const m = pretend(); await assert.rejects(m.run({ signal: AbortSignal.abort(new Error("SIGTERM")) }), /stopped: SIGTERM/); assert.ok(!m.words.some((c) => c.startsWith("push") || c.startsWith("hold")));
});

test("too little storage: nothing is put there", async () => {
  const m = pretend({ disk: 4000 }); await assert.rejects(m.run(), /MB of storage are needed/); assert.ok(!m.words.some((c) => c.startsWith("push")));
});

test("a model that arrived broken is not measured", async () => { const m = pretend({ digest: "0" }); await assert.rejects(m.run(), /did not arrive/); assert.ok(!m.words.some((c) => c.startsWith("hold"))); m.clean(); });
test("an engine that ends at once is an error", async () => { const m = pretend({ dies: true }); await assert.rejects(m.run(), /does not start/); m.clean(); });
test("something that is still there is an error, not a line in a log", async () => { await assert.rejects(pretend({ left: `${FOLDER}\n` }).run(), /NOT taken away from the machine: \/data\/local\/tmp\/awai-4962/); });

test("the command refuses a machine that is not virtual", () => {
  const adb = join(here, "adb"); writeFileSync(adb, "#!/bin/sh\necho hawk\n", { mode: 0o755 });
  const r = spawnSync(process.execPath, [join(import.meta.dirname, "measure-model.mts"), "--adb", adb, "--engine", here, "--model", join(here, "model.gguf"), "--out", join(here, "t.json")], { encoding: "utf8" });
  assert.equal(r.status, 1); assert.match(r.stderr, /for a virtual device only/);
});
