import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { cli, realPort } from "./device-procedures.mts";
import { Journal, osdkMirror } from "./fleet-ops.mts";
import { FOLDER, measure, median, NotTakenAway, notThisRun, planOf, PORT, PROGRAM, stateOf, stopFor, withWatts, wrongWith, type How, type Machine, type Phase, type Plan, type Program, type Table } from "./measure-model.mts";

const here = mkdtempSync(join(tmpdir(), "measure-model-")), MODEL = "a model"; after(() => rmSync(here, { recursive: true }));
writeFileSync(join(here, "model.gguf"), MODEL);
const program = (name: string, role: Program["role"], gpu = false): Omit<Program, "files"> => { const engine = join(here, name); mkdirSync(engine, { recursive: true }); writeFileSync(join(engine, PROGRAM), `engine ${name}`); return { name, engine, commit: "a".repeat(40), role, gpu }; };
const IMAGE = program("image", "in-the-image"), FAST = program("fast", "later"), GPU = program("gpu", "trial", true), PLAN = await planOf({ model: join(here, "model.gguf"), threads: 8, longMinutes: 0, idleMinutes: 0, programs: [IMAGE] });
const COOL = "Thermal Status: 0\nTemperature{mValue=0.0, mType=0, mName=x, mStatus=0}\nTemperature{mValue=61.5, mType=0, mName=cpu, mStatus=0}\nTemperature{mValue=90.0, mType=2, mName=battery, mStatus=0}\nMemAvailable:    4194304 kB\nVmRSS:\t  1048576 kB\n";

/** A machine that answers as adb would, with an engine that answers as llama.cpp does. */
function pretend(o: { state?: () => string; disk?: number; digest?: string; left?: string; /** The programs that end at once, by their number. */ dies?: number[]; hardware?: string } = {}) {
  const words: string[] = []; let up = false, child: ChildProcess | undefined, started = 0;
  const server = createServer((q, r) => {
    if (q.url === "/health") { r.writeHead(up ? 200 : 503).end(); return; }
    r.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "a" } }] })}\n\n`);
    setTimeout(() => r.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "b" } }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { completion_tokens: 128, prompt_tokens: 31 } })}\n\ndata: [DONE]\n\n`), 20);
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
    hold(w) { words.push(`hold ${w.join(" ")}`); const dies = o.dies?.includes(started++) ?? false; up = !dies; child?.kill(); child = spawn(process.execPath, ["-e", dies ? "" : "setInterval(() => {}, 1000)"]); return child; },
  };
  const run = async (more: Partial<Plan> = {}, how: How = {}): Promise<any> => {
    await new Promise<void>((ok) => server.listen(PORT, "127.0.0.1", ok));
    try { return await measure(machine, { ...PLAN, ...more }, { restMs: 0, ...how }); } finally { server.closeAllConnections(); await new Promise((ok) => server.close(ok)); child?.kill(); }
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
  const m = pretend(), t = await m.run(), [p] = t.programs;
  assert.equal(t.ended, null); assert.equal(t.machine.virtual, true); assert.match(p.forSales, /^no: a virtual device/); assert.equal(p.jobsPerHour, "unmeasured"); assert.equal(p.jobsPerKwh, "unmeasured");
  assert.ok(p.tokensPerSec > 0 && p.firstWordMs >= 0 && p.loadMs >= 0); assert.equal(p.engineMemoryMb, 1024); assert.equal(p.hottestC, 61.5);
  assert.deepEqual(t.phases.map((x: Phase) => x.name), ["idle"]); assert.deepEqual(p.phases.map((x: Phase) => x.name), ["load", "one at a time", "2 at once", "4 at once"]);
  for (const x of [...t.phases, ...p.phases]) assert.ok(x.from <= x.to && x.watts === "unmeasured"); m.clean();
  // What the coordinator asked for beside every number.
  assert.deepEqual([p.commit, p.promptTokens, t.settings, t.model.sha256], ["a".repeat(40), 31, { threads: 8, questionsAtOnce: 4, contextTokensEach: 4096, answerTokens: 128 }, createHash("sha256").update(MODEL).digest("hex")]);
  // Only this machine itself can reach the engine.
  assert.match(m.words.find((c) => c.startsWith("hold"))!, /--host 127\.0\.0\.1 .* -c 16384 -t 8 --device none /);
});

test("several programs in one visit: the model goes there once, and each program for itself", async () => {
  const programs = (await planOf({ ...PLAN, model: PLAN.model.file, programs: [IMAGE, FAST, GPU] })).programs, m = pretend({ hardware: "hawk" }), t = await m.run({ programs });
  assert.deepEqual(t.programs.map((p: { name: string }) => p.name), ["image", "fast", "gpu"]); assert.ok(t.programs.every((p: { tokensPerSec: number }) => p.tokensPerSec > 0));
  assert.match(t.programs[0].forSales, /^yes, once/); for (const p of t.programs.slice(1)) assert.match(p.forSales, /^only after the image contains/);
  assert.equal(m.words.filter((c) => c.includes("model.gguf") && c.startsWith("push")).length, 1); assert.equal(m.words.filter((c) => c.startsWith("push") && c.includes(PROGRAM)).length, 3);
  const holds = m.words.filter((c) => c.startsWith("hold")); assert.match(holds[1]!, /--device none/); assert.match(holds[2]!, /-ngl 99/);
  for (const [n, h] of holds.entries()) if (n) assert.ok(m.words.slice(m.words.indexOf(holds[n - 1]!), m.words.lastIndexOf(h)).some((c) => c.includes("kill -9 $p")), "the one before has ended"); m.clean();
});

test("a trial that does not run leaves the numbers of the others", async () => {
  const programs = (await planOf({ ...PLAN, model: PLAN.model.file, programs: [IMAGE, GPU] })).programs, m = pretend({ dies: [1] }), t = await m.run({ programs });
  assert.ok(t.programs[0].tokensPerSec > 0); assert.match(t.programs[1].failed, /does not start/); assert.equal(t.programs[1].tokensPerSec, undefined); assert.equal(t.ended, null); m.clean();
});

test("a machine that gets hot in the second program keeps the numbers of the first", async () => {
  const programs = (await planOf({ ...PLAN, model: PLAN.model.file, programs: [IMAGE, FAST] })).programs; let m: ReturnType<typeof pretend>;
  m = pretend({ state: () => (m.words.filter((c) => c.startsWith("hold")).length > 1 ? COOL.replace("Status: 0", "Status: 4") : COOL) }); const t = await m.run({ programs });
  assert.match(t.ended, /too hot/); assert.deepEqual(t.programs.map((p: { name: string }) => p.name), ["image"]); m.clean();
});

test("a plan names every file, and another file is not measured", async () => {
  assert.deepEqual(await wrongWith(PLAN), []);
  const [p] = PLAN.programs as [Program], no = async (x: Partial<Plan>): Promise<string> => (await wrongWith({ ...PLAN, ...x })).join("; ");
  assert.match(await no({ programs: [{ ...p, files: { [PROGRAM]: "0".repeat(64) } }] }), /is another file/); assert.match(await no({ programs: [{ ...p, files: { ...p.files, "libmore.so": "0" } }] }), /other files than in the plan/);
  assert.match(await no({ model: { ...PLAN.model, sha256: "0" } }), /the model is another file/); assert.match(await no({ programs: [{ ...p, commit: "main" }] }), /commit is not 40 letters/);
  assert.match(await no({ programs: [{ ...p, role: "trial" }] }), /has to be the one of the image/); assert.match(await no({ programs: [p, { ...p, name: "b" }] }), /only that one/); assert.match(await no({ threads: 0, longMinutes: 60 }), /threads; longMinutes/);
});

test("the readings of a power meter go to their phases, and too few are not a measurement", () => {
  const at = (s: number): string => new Date(Date.UTC(2027, 0, 8, 1, 0, s)).toISOString(), phase = (name: string, from: number, to: number, more: Partial<Phase> = {}): Phase => ({ name, from: at(from), to: at(to), watts: "unmeasured", state: stateOf(""), ...more });
  const t = withWatts({ phases: [phase("idle", 0, 9)], programs: [{ jobsPerHour: 600, phases: [phase("load", 10, 11), phase("8 minutes", 20, 29, { perMinute: [1] })] }, { failed: "x", phases: [] }] } as unknown as Table, ["time,watts", ...Array.from({ length: 30 }, (_, s) => `${at(s)},${s < 10 ? 8 : 60}`), "nonsense"].join("\n"));
  assert.equal(t.phases[0]!.watts, 8); assert.equal(t.programs[0]!.phases[0]!.watts, "unmeasured"); assert.equal(t.programs[0]!.phases[1]!.watts, 60); assert.equal(t.programs[0]!.jobsPerKwh, 10_000); assert.equal(t.programs[1]!.jobsPerKwh, "unmeasured");
});

test("a hot machine ends it, and everything is taken away", async () => {
  let looks = 0; const m = pretend({ state: () => (++looks > 4 ? COOL.replace("Status: 0", "Status: 3") : COOL) });
  await assert.rejects(m.run(), /stopped: Android says the machine is too hot/); m.clean();
});

test("whoever stops it in the middle gets a clean machine", async () => {
  const m = pretend(), by = new AbortController(); setTimeout(() => by.abort(new Error("SIGINT")), 200);
  await assert.rejects(m.run({ idleMinutes: 5 }, { signal: by.signal }), /stopped: SIGINT/); m.clean();
});

test("a stop that came before the start puts nothing there", async () => {
  const m = pretend(); await assert.rejects(m.run({}, { signal: AbortSignal.abort(new Error("SIGTERM")) }), /stopped: SIGTERM/); assert.ok(!m.words.some((c) => c.startsWith("push") || c.startsWith("hold")));
});

test("too little storage: nothing is put there", async () => {
  const m = pretend({ disk: 4000 }); await assert.rejects(m.run(), /MB of storage are needed/); assert.ok(!m.words.some((c) => c.startsWith("push")));
});

test("a model that arrived broken is not measured", async () => { const m = pretend({ digest: "0" }); await assert.rejects(m.run(), /did not arrive/); assert.ok(!m.words.some((c) => c.startsWith("hold"))); m.clean(); });
test("an engine that ends at once is an error", async () => { const m = pretend({ dies: [0] }); await assert.rejects(m.run(), /does not start/); m.clean(); });
test("something that is still there is an error, not a line in a log", async () => { await assert.rejects(pretend({ left: `${FOLDER}\n` }).run(), (e) => e instanceof NotTakenAway && /NOT taken away from the machine: \/data\/local\/tmp\/awai-4962/.test(e.message) && (e.table.programs[0]!.tokensPerSec as number) > 0); });

const COMMAND = join(import.meta.dirname, "measure-model.mts"), start = (...a: string[]) => spawnSync(process.execPath, [COMMAND, ...a], { encoding: "utf8", env: { ...process.env, AWAI_ADB: join(here, "adb") } });
test("the command refuses a machine that is not virtual, and a run that nobody validated", () => {
  const adb = join(here, "adb"); writeFileSync(adb, "#!/bin/sh\necho hawk\n", { mode: 0o755 });
  const made = start("plan", "--model", join(here, "model.gguf"), "--program", `image|${IMAGE.engine}|${IMAGE.commit}|in-the-image`, "--out", join(here, "plan.json")); assert.equal(made.status, 0, made.stderr); assert.equal(made.stdout.trim(), createHash("sha256").update(readFileSync(join(here, "plan.json"))).digest("hex"));
  const r = start("run", "--plan", join(here, "plan.json"), "--adb", adb, "--out", join(here, "t.json")); assert.equal(r.status, 1); assert.match(r.stderr, /for a virtual device only/);
  const s = start("run", "--plan", join(here, "plan.json"), "--serial", "192.0.2.9:5555", "--run", "x", "--history", join(here, "history"), "--out", join(here, "t.json")); assert.equal(s.status, 1); assert.match(s.stderr, /refused: there is no such run/);
});

test("the Action binds the plan, and the command starts only for the run that is executing", async () => {
  const root = join(here, "root"), history = join(here, "history"), serial = "127.0.0.1:6520", sha = createHash("sha256").update(readFileSync(join(here, "plan.json"))).digest("hex"); mkdirSync(join(root, ".agent-output"), { recursive: true }); writeFileSync(join(root, ".agent-output/plan.json"), readFileSync(join(here, "plan.json")));
  const seen: (string | null)[] = [], writer = { journal: new Journal(history), mirror: osdkMirror }, real = realPort(root), script = realPort();
  const port = { ...real, sha256File: (p: string) => (p.endsWith(".mts") ? script : real).sha256File(p), run: (s: { cmd: string; args: string[] }) => { const at = (k: string): string => s.args[s.args.indexOf(k) + 1]!; seen.push(notThisRun(at("--history"), at("--run"), at("--serial"), sha), notThisRun(at("--history"), at("--run"), "127.0.0.1:1", sha), notThisRun(at("--history"), at("--run"), serial, "0")); return { ok: true, status: 0, stdout: "", stderr: "" }; } };
  const call = (...a: string[]): Promise<any> => cli([...a, "--history", history], { writer, port }), want = ["--procedure", "measure-model", "--serial", serial, "--plan", ".agent-output/plan.json", "--out", ".agent-output/t.json"];
  assert.deepEqual((await call("validate", ...want, "--plan-sha256", "0".repeat(64))).reasons, ["artifact-sha256-mismatch:.agent-output/plan.json"]);
  const v = await call("validate", ...want, "--plan-sha256", sha); assert.deepEqual(v.reasons, []); assert.match(notThisRun(history, v.runId, serial, sha)!, /validated/);
  assert.equal((await call("execute", "--run", v.runId, "--receipt", v.receipt, "--approval", "AWAI-4962")).state, "done"); assert.deepEqual(seen, [null, "the run is for another machine", "the run is for another plan"]); assert.match(notThisRun(history, v.runId, serial, sha)!, /done/);
  assert.ok((await call("validate", "--procedure", "measure-model", "--serial", "192.0.2.9:5555", "--plan", ".agent-output/plan.json", "--out", ".agent-output/t.json", "--plan-sha256", sha)).reasons.includes("device-target-needs-registered-device"));
});
