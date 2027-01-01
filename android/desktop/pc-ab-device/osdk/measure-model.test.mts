import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { cli, realPort } from "./device-procedures.mts";
import { Journal, osdkMirror } from "./fleet-ops.mts";
import { Ended, FOLDER, installedAs, measure, median, notThisMachine, NotTakenAway, othersOf, planOf, PROGRAM, SLOWED, stateOf, stopFor, thisRun, withWatts, wrongWith, type How, type Machine, type Phase, type Plan, type Program, type Run, type Table } from "./measure-model.mts";

const here = mkdtempSync(join(tmpdir(), "measure-model-")), MODEL = "a model"; after(() => rmSync(here, { recursive: true }));
writeFileSync(join(here, "model.gguf"), MODEL);
const program = (name: string, role: Program["role"], gpu = false): Omit<Program, "files"> => { const engine = join(here, name); mkdirSync(engine, { recursive: true }); writeFileSync(join(engine, PROGRAM), `engine ${name}`); return { name, engine, commit: "a".repeat(40), role, gpu }; };
const IMAGE = program("image", "in-the-image"), FAST = program("fast", "later"), GPU = program("gpu", "trial", true), PLAN = await planOf({ model: join(here, "model.gguf"), threads: 8, longMinutes: 0, idleMinutes: 0, heatSensor: true, programs: [IMAGE] });
const COOL = `Thermal Status: 0
Cached temperatures:
	Temperature{mValue=99.0, mType=0, mName=cpu, mStatus=0}
HAL Ready: true
Current temperatures from HAL:
	Temperature{mValue=0.0, mType=0, mName=x, mStatus=0}
	Temperature{mValue=61.5, mType=0, mName=cpu, mStatus=0}
	Temperature{mValue=90.0, mType=2, mName=battery, mStatus=0}
Current cooling devices from HAL:
MemAvailable:    4194304 kB
VmRSS:\t  1048576 kB
load 1.5
`, NO_SENSOR = COOL.replace(/\tTemperature.*\n/g, "");
const OTHER = "  77   1:02.50 linker64 /product/app/Hataraku/lib/x86_64/libawai_llama_server.so -m /x.gguf\n", REAL: Run = { id: "run.1", class: "device", deviceId: "pc-1", serialSha256: "0".repeat(64), planSha256: "1".repeat(64) };

/** A machine that answers as adb would, with an engine that answers as llama.cpp does. */
function pretend(o: { state?: () => string; others?: () => string; disk?: number; digest?: string; left?: string; /** The programs that end at once, by their number. */ dies?: number[]; hardware?: string; guest?: string; /** What is put there: another text than the one that was sent. */ arrives?: string; more?: string; watch?: string; /** The list of processes cannot be read. */ noList?: boolean; busy?: boolean; /** It was started again: its own processes are gone, and the folder is not. */ restarted?: () => boolean; installed?: string; /** The name another program gives in its answers. */ says?: string; forward?: string; gone?: (c: string) => boolean } = {}) {
  const words: string[] = [], sent = new Map<string, string>(); let up = false, child: ChildProcess | undefined, started = 0, name = "", key = "", watched = false, port = 0;
  const server = createServer((q, r) => {
    if (q.url === "/health") { r.writeHead(up || o.says ? 200 : 503).end(); return; }
    if (!o.says && q.headers.authorization !== `Bearer ${key}`) { r.writeHead(401).end(); return; }
    const d = (x: object): string => `data: ${JSON.stringify({ model: o.says ?? name, ...x })}\n\n`;
    r.write(d({ choices: [{ delta: { content: "a" } }] }));
    setTimeout(() => r.end(`${d({ choices: [{ delta: { content: "b" } }] })}${d({ choices: [], usage: { completion_tokens: 128, prompt_tokens: 31 } })}data: [DONE]\n\n`), 20);
  });
  const machine: Machine = {
    async adb(w) {
      const c = w.join(" "); words.push(c); if (o.gone?.(c)) throw new Error("adb shell: device offline");
      if (w[0] === "push" && c.includes(PROGRAM)) { sent.clear(); for (const f of w.slice(1, -1)) sent.set(basename(f), readFileSync(f, "utf8")); return ""; }
      if (w[0] === "forward") return w[1] === "--remove" ? "" : o.forward ?? `${port}\n`;
      if (c.includes("getprop ro.product.model")) return `PC\nprint\n${o.hardware ?? "cutf_cvm"}\nmodel name : CPU 1\n8\n${o.guest ?? "0"}\n/dev/x 100 1 ${(o.disk ?? 50_000) * 1024} 1% /data\n`;
      if (c.includes("dumpsys")) return `${(o.state ?? (() => COOL))()}--- processes\n${o.noList ? "" : `  PID     TIME+ ARGS\n${o.others?.() ?? ""}  5   0:00.10 ${FOLDER}/engine/${PROGRAM} -m x\n`}`;
      if (c.includes("pm path")) return o.installed ?? "";
      if (c.includes("echo files")) return `${[...sent].map(([f, t]) => `${createHash("sha256").update(o.arrives ?? t).digest("hex")}  ${f}\n`).join("")}files\n${[...sent.keys(), ...(o.more ? [o.more] : [])].join("\n")}\n`;
      if (c.includes("sha256sum")) return `${o.digest ?? createHash("sha256").update(MODEL).digest("hex")}  x\n`;
      if (c.includes("echo watching") && o.restarted?.()) return ""; if (c.includes("echo watching")) { const is = o.busy || watched; watched = true; return o.watch ?? (is ? "watching\n" : ""); }
      if (c.includes("echo looked")) return `${o.left ?? ""}looked\n`;
      return "";
    },
    hold(w) { const c = w.join(" "); words.push(`hold ${c}`); name = /--alias (\S+)/.exec(c)![1]!; key = /LLAMA_API_KEY=(\S+)/.exec(c)![1]!; const dies = o.dies?.includes(started++) ?? false; up = !dies; child?.kill(); child = spawn(process.execPath, ["-e", dies ? "" : "setInterval(() => {}, 1000)"]); return child; },
  };
  const run = async (more: Partial<Plan> = {}, how: How = {}): Promise<any> => {
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok)); port = (server.address() as AddressInfo).port;
    try { return await measure(machine, { ...PLAN, ...more }, { restMs: 0, awayMs: 0, ...how }); } finally { server.closeAllConnections(); await new Promise((ok) => server.close(ok)); child?.kill(); }
  };
  /** Everything was put away, and nothing was done to the machine after that. One look says what else runs there. */
  const clean = (): void => { const last = words.findLastIndex((c) => c.includes(`rm -rf ${FOLDER}`)); assert.ok(last > words.findLastIndex((c) => c.startsWith("push") || c.startsWith("hold"))); const rest = words.slice(last + 1).filter((c) => !c.includes("dumpsys")); assert.ok(rest.every((c) => c.startsWith("forward --remove tcp:")), rest.join()); assert.equal(words.filter((c) => c.startsWith("forward tcp:0")).length, words.filter((c) => c.startsWith("forward --remove")).length); };
  return { run, words, clean };
}

test("reads heat and memory, and what is not there is not 0", () => {
  assert.deepEqual(stateOf(COOL), { heat: 0, hottestC: 61.5, freeMemoryMb: 4096, engineMemoryMb: 1024, load: 1.5 }, "an old value of 99 degrees is not taken");
  assert.equal(stateOf(NO_SENSOR).heat, "unmeasured", "no sensor is not a cool machine"); assert.equal(stateOf(COOL.replace(/Current temperatures[\s\S]*?Current cooling/, "Current cooling")).heat, "unmeasured");
  assert.deepEqual(stateOf(""), { heat: "unmeasured", hottestC: "unmeasured", freeMemoryMb: "unmeasured", engineMemoryMb: "unmeasured", load: "unmeasured" });
  assert.equal(median([]), "unmeasured"); assert.equal(median([3, 1, 2]), 2); assert.equal(median([4, 1, 2, 3]), 2.5);
});

test("ends for heat and for too little memory", () => {
  const s = stateOf(COOL); assert.equal(stopFor(s), null);
  assert.match(stopFor({ ...s, heat: 3 })!, /too hot/); assert.equal(stopFor({ ...s, heat: 2 }), null);
  assert.match(stopFor({ ...s, freeMemoryMb: 1023 })!, /1023 MB of memory/); assert.equal(stopFor({ ...s, freeMemoryMb: 1024 }), null); assert.match(stopFor({ ...s, freeMemoryMb: "unmeasured" })!, /cannot be read/);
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
  const programs = (await planOf({ ...PLAN, model: PLAN.model.file, programs: [IMAGE, FAST, GPU] })).programs, lib = (n: string): string => `${createHash("sha256").update(n).digest("hex")}  /product/app/X/lib/x86_64/${PROGRAM}\n`, m = pretend({ hardware: "hawk", installed: `app network.awai.hataraku\n${lib("engine image")}` }), t = await m.run({ programs }, { run: REAL });
  assert.deepEqual(t.programs.map((p: { name: string }) => p.name), ["image", "fast", "gpu"]); assert.ok(t.programs.every((p: { tokensPerSec: number }) => p.tokensPerSec > 0));
  assert.equal(t.machine.virtual, false); assert.deepEqual(t.run, { id: "run.1", deviceId: "pc-1", planSha256: "1".repeat(64) }); assert.match(t.programs[0].forSales, /^only with its settings beside it \(4 questions share 16384 tokens, 8 threads, no graphics\)/); assert.deepEqual(t.programs[1].onTheMachine.other, [PROGRAM]); for (const p of t.programs.slice(1)) assert.match(p.forSales, /^only after the image contains/);
  assert.equal(m.words.filter((c) => c.includes("model.gguf") && c.startsWith("push")).length, 1); assert.equal(m.words.filter((c) => c.startsWith("push") && c.includes(PROGRAM)).length, 3);
  const holds = m.words.filter((c) => c.startsWith("hold")); assert.match(holds[1]!, /--device none/); assert.match(holds[2]!, /-ngl 99/);
  for (const [n, h] of holds.entries()) if (n) assert.ok(m.words.slice(m.words.indexOf(holds[n - 1]!), m.words.lastIndexOf(h)).some((c) => c.includes("kill -9 $p")), "the one before has ended"); m.clean();
});

test("a trial that does not run leaves the numbers of the others", async () => {
  const programs = (await planOf({ ...PLAN, model: PLAN.model.file, programs: [IMAGE, GPU] })).programs, m = pretend({ dies: [1] }), t = await m.run({ programs });
  assert.ok(t.programs[0].tokensPerSec > 0); assert.match(t.programs[1].failed, /does not start/); assert.equal(t.programs[1].tokensPerSec, "unmeasured"); assert.equal(t.programs[1].cut.name, "load"); assert.match(t.programs[1].forSales, /^no: /); assert.equal(t.programs[1].jobsPerHour, "unmeasured"); assert.equal(t.ended, null); m.clean();
});

test("a machine that gets hot in the second program keeps the numbers of the first", async () => {
  const programs = (await planOf({ ...PLAN, model: PLAN.model.file, programs: [IMAGE, FAST] })).programs; let m: ReturnType<typeof pretend>;
  m = pretend({ state: () => (m.words.filter((c) => c.startsWith("hold")).length > 1 ? COOL.replace("Status: 0", "Status: 4") : COOL) }); const t = await m.run({ programs });
  assert.match(t.ended, /too hot/); assert.deepEqual(t.programs.map((p: { name: string; cut?: { name: string } }) => [p.name, p.cut?.name]), [["image", undefined], ["fast", "load"]]); assert.ok(t.programs[0].tokensPerSec > 0); m.clean();
});

test("a plan names every file, and another file is not measured", async () => {
  assert.deepEqual(await wrongWith(PLAN), []);
  const [p] = PLAN.programs as [Program], no = async (x: Partial<Plan>): Promise<string> => (await wrongWith({ ...PLAN, ...x })).join("; ");
  assert.match(await no({ programs: [{ ...p, files: { [PROGRAM]: "0".repeat(64) } }] }), /is another file/); assert.match(await no({ programs: [{ ...p, files: { ...p.files, "libmore.so": "0" } }] }), /other files than in the plan/);
  assert.match(await no({ model: { ...PLAN.model, sha256: "0" } }), /the model is another file/); assert.match(await no({ programs: [{ ...p, commit: "main" }] }), /commit is not 40 letters/);
  assert.match(await no({ programs: [p, { ...p, name: "b" }] }), /only one program can be the one of the image/); assert.match(await no({ threads: 0, longMinutes: 60 }), /threads; longMinutes/);
  assert.match(await no({ heatSensor: false, longMinutes: 4 }), /at most 3 minutes/); assert.equal(await no({ heatSensor: false, longMinutes: 3 }), "");
});
test("the fast program can come first or alone, and is never taken for the one of the image", async () => {
  const fast = (await planOf({ ...PLAN, model: join(here, "model.gguf"), programs: [FAST, IMAGE] })).programs; assert.deepEqual(await wrongWith({ ...PLAN, programs: fast }), []); assert.deepEqual(await wrongWith({ ...PLAN, programs: [fast[0]!] }), []);
  const sales = async (programs: Plan["programs"]): Promise<[string, string][]> => (await pretend({ hardware: "hawk", installed: `app network.awai.hataraku\n${createHash("sha256").update("engine image").digest("hex")}  lib/x86_64/${PROGRAM}\n` }).run({ programs }, { run: REAL })).programs.map((x: { name: string; forSales: string }) => [x.name, x.forSales]);
  const both = await sales(fast); assert.deepEqual(both.map(([n]) => n), ["fast", "image"]); assert.match(both[0]![1], /^only after the image contains this program/); assert.match(both[1]![1], /^only with its settings beside it/);
  assert.match((await sales([fast[0]!]))[0]![1], /^only after the image contains this program/);
});

test("the readings of a power meter go to their phases, and too few are not a measurement", () => {
  const at = (s: number): string => new Date(Date.UTC(2027, 0, 8, 1, 0, s)).toISOString(), phase = (name: string, from: number, to: number, more: Partial<Phase> = {}): Phase => ({ name, from: at(from), to: at(to), watts: "unmeasured", state: stateOf(""), ...more });
  const t = withWatts({ phases: [phase("idle", 0, 9)], programs: [{ jobsPerHour: 600, phases: [phase("load", 10, 11), phase("8 minutes", 20, 29, { perMinute: [1] })] }, { failed: "x", phases: [] }] } as unknown as Table, ["time,watts", ...Array.from({ length: 30 }, (_, s) => `${at(s)},${s < 10 ? 8 : 60}`), "nonsense"].join("\n"), 0);
  assert.equal(t.phases[0]!.watts, 8); assert.equal(t.programs[0]!.phases[0]!.watts, "unmeasured"); assert.equal(t.programs[0]!.phases[1]!.watts, 60); assert.equal(t.programs[0]!.jobsPerKwh, 10_000); assert.equal(t.programs[1]!.jobsPerKwh, "unmeasured"); assert.equal((t.power as { readings: number }).readings, 30);
});

test("readings that do not cover a phase from start to end are not its power, and the clock of the meter is put right", () => {
  const from = Date.UTC(2027, 0, 8, 1, 0, 0), at = (s: number): string => new Date(from + s * 1000).toISOString(), table = { phases: [{ name: "idle", from: at(0), to: at(480), watts: "unmeasured", state: stateOf("") }], programs: [] } as unknown as Table, watts = (seconds: number[], ahead = 0): unknown => withWatts(table, seconds.map((s) => `${at(s)},50`).join("\n"), ahead).phases[0]!.watts, every = (n: number): number[] => Array.from({ length: Math.floor(480 / n) + 1 }, (_, i) => i * n);
  assert.equal(watts([0, 1, 2]), "unmeasured"); assert.equal(watts(every(10)), 50);
  // Many readings in one moment count for that moment only.
  assert.equal(withWatts(table, [...every(10).map((s) => `${at(s)},50`), ...Array.from({ length: 500 }, (_, i) => `${at(200.001 + i / 1000)},200`)].join("\n"), 0).phases[0]!.watts, 53.1);
  assert.equal(watts(every(11)), "unmeasured"); assert.equal(watts(every(5).filter((s) => s < 200 || s > 215)), "unmeasured");
  assert.equal(watts(every(10).map((s) => s + 3600)), "unmeasured"); assert.equal(watts(every(10).map((s) => s + 3600), 3_600_000), 50);
});

test("a hot machine ends it, and everything is taken away", async () => {
  let looks = 0; const m = pretend({ state: () => (++looks > 5 ? COOL.replace("Status: 0", "Status: 3") : COOL) });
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
  const seen: unknown[] = [], writer = { journal: new Journal(history), mirror: osdkMirror }, real = realPort(root), script = realPort();
  const port = { ...real, sha256File: (p: string) => (p.endsWith(".mts") ? script : real).sha256File(p), run: (s: { cmd: string; args: string[] }) => { const at = (k: string): string => s.args[s.args.indexOf(k) + 1]!; const of = (x: { serial?: string; plan?: string; late?: number }): unknown => { const r = thisRun(at("--history"), at("--run"), x.serial ?? at("--serial"), x.plan ?? sha, Date.now() + (x.late ?? 0)); return typeof r === "string" ? r : r.class; }; seen.push(of({}), of({ serial: "127.0.0.1:1" }), of({ plan: "0" }), of({ late: 61_000 }), of({ late: -60_000 })); return { ok: true, status: 0, stdout: "", stderr: "" }; } };
  const call = (...a: string[]): Promise<any> => cli([...a, "--history", history], { writer, port }), want = ["--procedure", "measure-model", "--serial", serial, "--plan", ".agent-output/plan.json", "--out", ".agent-output/t.json"];
  assert.deepEqual((await call("validate", ...want, "--plan-sha256", "0".repeat(64))).reasons, ["artifact-sha256-mismatch:.agent-output/plan.json"]);
  const v = await call("validate", ...want, "--plan-sha256", sha); assert.deepEqual(v.reasons, []); assert.match(String(thisRun(history, v.runId, serial, sha)), /validated/); assert.deepEqual(Object.keys(v.scripts).map((x) => basename(x)), ["measure-model.mts", "measure-model-procedure.mts", "fleet-ops.mts"]);
  assert.equal((await call("execute", "--run", v.runId, "--receipt", v.receipt, "--approval", "AWAI-4962")).state, "done"); assert.deepEqual(seen, ["local-vm", "the run is for another machine", "the run is for another plan", "the run did not start just now", "the run did not start just now"]); assert.match(String(thisRun(history, v.runId, serial, sha)), /done/);
  assert.ok((await call("validate", "--procedure", "measure-model", "--serial", "192.0.2.9:5555", "--plan", ".agent-output/plan.json", "--out", ".agent-output/t.json", "--plan-sha256", sha)).reasons.includes("device-target-needs-registered-device"));
});

/** A history with one run of the Action that is executing, as device-procedures.mts leaves it when it is killed. */
const broken = (id: string, target: object, at = new Date().toISOString()): string => { const history = join(here, `history-${id}`), j = new Journal(history), sha = createHash("sha256").update(readFileSync(join(here, "plan.json"))).digest("hex"); j.append("register-device", { deviceId: "pc-1", serialSha256: createHash("sha256").update("SERIAL1").digest("hex") }, "x"); j.append("record-device-action-run", { runId: id, actionName: "procedure:measure-model", mode: "VALIDATE_AND_EXECUTE", state: "executing", updatedAt: at, parametersJson: JSON.stringify({ target, params: { "plan-sha256": sha } }) }, "x"); return history; };
const visit = (history: string, id: string, serial: string) => start("run", "--plan", join(here, "plan.json"), "--serial", serial, "--run", id, "--history", history, "--out", join(here, "t.json"));
/** An adb that says who the machine is, and nothing else. */
const says = (hardware: string, serial: string): void => writeFileSync(join(here, "adb"), `#!/bin/sh\ncase "$*" in *"getprop ro.hardware; getprop ro.serialno"*) echo ${hardware}; echo ${serial};; *) echo "$*" >> ${join(here, "adb.log")}; exit 1;; esac\n`, { mode: 0o755 });

test("a run that broke off opens nothing later, and no run starts twice", () => {
  const vm = { class: "local-vm", serial: "127.0.0.1:6520" }; says("cutf_cvm", "VM");
  assert.match(visit(broken("old", vm, new Date(Date.now() - 3_600_000).toISOString()), "old", vm.serial).stderr, /refused: the run did not start just now/);
  const h = broken("twice", vm); assert.doesNotMatch(visit(h, "twice", vm.serial).stderr, /refused/); assert.match(visit(h, "twice", vm.serial).stderr, /refused: this run was started before/);
});

test("the machine that answers has to be the one of the run, before anything is sent", () => {
  rmSync(join(here, "adb.log"), { force: true }); const pc = { class: "device", deviceId: "pc-1", serial: "192.0.2.9:5555" }, vm = { class: "local-vm", serial: "127.0.0.1:6520" };
  says("hawk", "SERIAL1"); assert.match(visit(broken("tunnel", vm), "tunnel", vm.serial).stderr, /refused: this is for a virtual device only, and the machine says "hawk"/);
  says("ranchu", "Q"); assert.match(visit(broken("qemu", vm), "qemu", vm.serial).stderr, /refused: this is for a virtual device only/);
  says("hawk", "SERIAL2"); assert.match(visit(broken("moved", pc), "moved", pc.serial).stderr, /refused: another machine answers at this address/);
  assert.match(visit(broken("unknown", { ...pc, deviceId: "pc-2" }), "unknown", pc.serial).stderr, /refused: the machine is not registered with its serial number/); assert.throws(() => readFileSync(join(here, "adb.log")), /ENOENT/, "nothing else was said to any of them");
  says("hawk", "SERIAL1"); assert.doesNotMatch(visit(broken("right", pc), "right", pc.serial).stderr, /refused/); assert.equal(notThisMachine(REAL, "hawk", "x"), "another machine answers at this address");
});

test("a program that changed after the plan was checked does not start", async () => {
  for (const o of [{ arrives: "another program" }, { more: "libmore.so" }]) { const m = pretend(o); await assert.rejects(m.run(), /the program that arrived is not the one of the plan/); assert.ok(!m.words.some((c) => c.startsWith("hold"))); m.clean(); }
});

test("only the program that was started can answer", async () => {
  // Something else has the port: our program ends, and the other one is healthy and answers.
  const taken = pretend({ dies: [0], says: "qwen" }); await assert.rejects(taken.run(), /does not start|has ended|another program answers/); taken.clean();
  const late = pretend({ says: "qwen" }); await assert.rejects(late.run(), /another program answers/); late.clean();
  const none = pretend({ forward: "" }); await assert.rejects(none.run(), /adb gave no port/); assert.ok(!none.words.some((c) => c.startsWith("forward --remove")));
});

test("another AI program is named beside the numbers, and nothing stops it", async () => {
  assert.equal(othersOf(""), null, "no list is not an empty list"); assert.equal(othersOf("  PID     TIME+ ARGS\n"), null); assert.deepEqual(othersOf(OTHER), [{ pid: 77, name: PROGRAM, cpuSec: 62.5, engine: true }]); assert.deepEqual(othersOf(`  9   0:00.10 network.awai.murakumo\n  8  0:01.00 ${FOLDER}/engine/${PROGRAM} -m x\n  7  0:01.00 com.android.systemui\n`), [{ pid: 9, name: "network.awai.murakumo", cpuSec: 0.1, engine: false }]);
  const m = pretend({ others: () => OTHER, hardware: "hawk" }), t = await m.run({}, { run: REAL }); assert.equal(t.programs[0].forSales, "no: another AI program was running"); assert.deepEqual(t.otherPrograms, { before: [PROGRAM], after: [PROGRAM], ended: [] }); assert.deepEqual(t.programs[0].phases[1].others, [{ name: PROGRAM, engine: true, cpuSec: 0 }]); assert.ok(!m.words.some((c) => /kill -9 77|force-stop/.test(c)));
  let there = true; const gone = pretend({ others: () => (there ? OTHER : "") }), log: string[] = []; setTimeout(() => { there = false; }, 60); const u = await gone.run({ idleMinutes: 0.005 }, { log: (l) => log.push(l) }); assert.deepEqual(u.otherPrograms.ended, [PROGRAM]); assert.match(log.at(-1)!, /has to be started again by hand/);
});

test("a real machine that cannot say how hot it is needs a plan that says so", async () => {
  const m = pretend({ hardware: "hawk", state: () => NO_SENSOR }); await assert.rejects(m.run({}, { run: REAL }), /does not say how hot it is/); assert.ok(!m.words.some((c) => c.startsWith("push")));
  const t = await pretend({ hardware: "hawk", state: () => NO_SENSOR }).run({ heatSensor: false }, { run: REAL }); assert.equal(t.programs[0].heat, "unmeasured"); assert.equal(t.programs[0].hottestC, "unmeasured");
});

test("a machine that is a guest is virtual, whatever its name is", async () => { const t = await pretend({ hardware: "hawk", guest: "16" }).run({}, { run: REAL }); assert.equal(t.machine.virtual, true); assert.match(t.programs[0].forSales, /^no: a virtual device/); });

test("the numbers of the program in the image need the files of the image", () => {
  const files = { "a.so": "1".repeat(64), "b.so": "2".repeat(64) }, text = `app network.awai.hataraku\n${"3".repeat(64)}  /data/app/x/lib/x86_64/a.so\napp network.awai.murakumo\n${"1".repeat(64)}  lib/x86_64/a.so\n`;
  assert.deepEqual(installedAs(files, text), { app: "network.awai.murakumo", same: ["a.so"], other: [], notThere: ["b.so"], more: [] }); assert.equal(installedAs(files, ""), null);
});

test("an app with two CPU libraries: the program with the fast one is what it runs, the plain one alone is not", () => {
  const [plain, fast] = ["1".repeat(64), "2".repeat(64)], both = `app network.awai.murakumo\n${plain}  lib/x86_64/libggml-cpu.so\n${fast}  lib/x86_64/libggml-cpu-fast.so\n`, as = (sum: string) => installedAs({ "libggml-cpu.so": sum }, both)!, none = { same: [], other: [], notThere: [], more: [] };
  assert.deepEqual(as(fast), { ...none, app: "network.awai.murakumo", same: ["libggml-cpu.so"] });
  assert.deepEqual(as(plain), { ...none, app: "network.awai.murakumo", same: ["libggml-cpu.so"], more: ["libggml-cpu-fast.so"] });
  assert.deepEqual(as("3".repeat(64)), { ...none, app: "network.awai.murakumo", other: ["libggml-cpu.so"], more: ["libggml-cpu-fast.so"] });
});

test("heat in the middle of a phase ends it at once, and the hottest moment is kept", async () => {
  let hot = false; const m = pretend({ state: () => (hot ? COOL.replace("Status: 0", "Status: 3").replace("61.5", "95.5") : COOL) }), from = Date.now(); setTimeout(() => { hot = true; }, 100);
  await assert.rejects(m.run({ idleMinutes: 5 }, { lookMs: 20 }), /too hot/); assert.ok(Date.now() - from < 5000); m.clean();
  let n = 0; const warm = pretend({ state: () => (++n === 6 ? COOL.replace("61.5", "80.5") : COOL) }), t = await warm.run({ idleMinutes: 0.005 }, { lookMs: 20 }); assert.equal(Math.max(...[...t.phases, ...t.programs[0].phases].map((p: Phase) => p.state.hottestC as number)), 80.5);
});

test("too little memory for the model: it is not loaded", async () => { const m = pretend({ state: () => COOL.replace("4194304", "3000000") }); await assert.rejects(m.run(), /MB of memory are needed/); assert.ok(!m.words.some((c) => c.startsWith("hold"))); m.clean(); });
test("the machine has to promise to clean itself before the model is sent", async () => { const m = pretend({ watch: "" }); await assert.rejects(m.run(), /would not clean itself/); assert.ok(!m.words.some((c) => c.startsWith("push"))); m.clean(); });
test("one visit at a time: the second one leaves the folder of the first alone", async () => { const m = pretend({ busy: true }); await assert.rejects(m.run(), /another visit is measuring/); assert.ok(!m.words.some((c) => c.includes("rm -rf"))); });

test("a machine that is gone, or was started again: the table says what is left there and until when", async () => {
  let gone = false; const m = pretend({ gone: () => gone }); setTimeout(() => { gone = true; }, 100);
  await assert.rejects(m.run({ idleMinutes: 5 }, { lookMs: 10, awayMs: 50 }), (e) => { assert.ok(e instanceof NotTakenAway); const l = e.table.leftBehind as Record<string, string>; assert.match(String(e.table.ended), /does not answer/); assert.match(l.what!, /device offline/); assert.ok(Date.parse(l.cleansItselfAt!) > Date.now() + 25 * 60_000); assert.match(l.but!, /switched off or started again/); return true; });
  // The line comes back while it tries.
  let tries = 0; const back = pretend({ gone: (c) => c.includes("echo looked") && !c.includes("mkdir") && ++tries < 3 }), t = await back.run({}, { awayMs: 100 }); assert.equal(t.leftBehind, null); assert.equal(tries, 3);
});

test("a machine that was started again gets no further program, and its folder is taken away", async () => {
  let started = 0; const m = pretend({ dies: [0], restarted: () => started > 0 }), hold = m.words; await assert.rejects(m.run({ programs: (await planOf({ ...PLAN, model: join(here, "model.gguf"), programs: [IMAGE, FAST] })).programs }, { log: (l) => { if (l.includes("does not start") || l.includes("has ended")) started = 1; } }), /the machine was started again/); assert.equal(hold.filter((c) => c.startsWith("hold")).length, 1); m.clean();
});

test("a heat sensor that goes away ends the visit to a real machine, and one that answers now and then is counted", async () => {
  let looks = 0; const m = pretend({ hardware: "hawk", state: () => (++looks > 1 ? NO_SENSOR : COOL) }); await assert.rejects(m.run({ idleMinutes: 5 }, { run: REAL, lookMs: 10 }), /does not say any more how hot it is/); assert.ok(looks < 8, String(looks)); assert.ok(!m.words.some((c) => c.startsWith("hold"))); m.clean();
  let n = 0; const some = pretend({ hardware: "hawk", state: () => (++n % 2 ? COOL : NO_SENSOR) }), t = await some.run({}, { run: REAL }), l = [...t.phases, ...t.programs[0].phases].map((p: Phase) => p.looks!); assert.ok(l.some((x) => x.heat < x.all), JSON.stringify(l)); some.clean();
});

test("no list of processes: nobody can say that no other AI program was running", async () => {
  const t = await pretend({ hardware: "hawk", noList: true }).run({}, { run: REAL }); assert.equal(t.programs[0].forSales, "no: nobody could see whether another AI program was running"); assert.deepEqual(t.otherPrograms, { before: "unmeasured", after: "unmeasured", ended: "unmeasured" }); assert.equal(t.programs[0].phases[0].others, "unmeasured");
});

test("for sales only when the app has exactly these libraries", async () => {
  const sum = (t: string): string => createHash("sha256").update(t).digest("hex"), sales = async (libs: string): Promise<string> => (await pretend({ hardware: "hawk", installed: `app network.awai.hataraku\n${libs}` }).run({}, { run: REAL })).programs[0].forSales, own = `${sum("engine image")}  lib/x86_64/${PROGRAM}\n`;
  assert.match(await sales(own), /^only with its settings/); assert.match(await sales(`${own}${sum("x")}  lib/x86_64/libmore.so\n`), /^only with/, "a library that does not calculate");
  assert.match(await sales(`${sum("x")}  lib/x86_64/libomp.so\n`), /^no: the app of this machine has no libawai_llama_server\.so/); assert.match(await sales(`${own}${sum("x")}  lib/x86_64/libggml-cpu-zen4.so\n`), /^no: .*also libggml-cpu-zen4\.so/); assert.match(await sales(`${sum("x")}  lib/x86_64/${PROGRAM}\n`), /^no: .*another libawai/); assert.match(await sales("").then((x) => x), /^no: /);
});

test("every way that was opened to the machine is closed, also when a program fails", async () => {
  const m = pretend({ dies: [0] }), t = await m.run({ programs: (await planOf({ ...PLAN, model: join(here, "model.gguf"), programs: [IMAGE, FAST] })).programs }); assert.match(t.programs[0].failed, /does not start|has ended/); assert.equal(m.words.filter((c) => c.startsWith("forward tcp:0")).length, 2); assert.equal(m.words.filter((c) => c.startsWith("forward --remove")).length, 2); m.clean();
});

const at = (c: number): string => COOL.replace("61.5", String(c));
test("98 degrees in three looks in a row end the visit, and one hot moment does not", async () => {
  let n = 0; const hot = pretend({ state: () => (++n > 2 ? at(98) : COOL) }); await assert.rejects(hot.run({ idleMinutes: 5 }, { lookMs: 10 }), (e) => { assert.ok(e instanceof Ended); assert.match(e.message, /a sensor said 98 degrees or more in 3 looks in a row, now 98/); const { cut, wholeVisit: whole, programs: [p] } = e.table as any; assert.equal(cut.name, "idle", "the table is there although no program ran"); assert.equal(cut.state.hottestC, 98); assert.equal(typeof cut.secondsFrom95, "number"); assert.equal(whole.state.hottestC, 98); assert.match(p.failed, /^not started: stopped: a sensor said 98/); assert.match(p.forSales, /^no: nothing was measured/); return true; }); assert.ok(hot.words.filter((c) => c.includes("dumpsys")).length >= 6, "two cool looks, three hot ones, and the one after it"); hot.clean();
  let k = 0; const moment = pretend({ state: () => (++k % 3 ? at(99) : at(97.9)) }), t = await moment.run({ idleMinutes: 0.005 }, { lookMs: 20 }); assert.equal(t.ended, null); assert.equal(t.programs[0].hottestC, 99);
  // All looks are hot here, and all lie within less than the time of one regular look.
  assert.equal((await pretend({ state: () => at(99) }).run()).ended, null);
});

test("a processor that stays at 95 degrees gives its numbers, with a note", async () => {
  const own = `app network.awai.hataraku\n${createHash("sha256").update("engine image").digest("hex")}  lib/x86_64/${PROGRAM}\n`, t = await pretend({ hardware: "hawk", installed: own, state: () => at(95) }).run({ idleMinutes: 0.005 }, { run: REAL, lookMs: 20 }), p = t.programs[0];
  assert.equal(t.ended, null); assert.ok(p.tokensPerSec > 0); assert.ok(p.secondsFrom95 > 0 && p.secondsFrom95 <= p.secondsFrom90); assert.deepEqual(p.slowedDownByHeat, ["load", "one at a time", "2 at once", "4 at once"]); assert.ok([...t.phases, ...p.phases].every((x: Phase) => x.note === SLOWED));
  assert.match(p.forSales, /^only with its settings beside it .*slowed down by heat \(it reached 95 degrees; the clock was not measured\): load, one at a time/);
  const warm = await pretend({ state: () => at(92) }).run({ idleMinutes: 0.005 }, { lookMs: 20 }); assert.ok(warm.phases[0].secondsFrom90 >= 0.2, String(warm.phases[0].secondsFrom90)); assert.equal(warm.phases[0].secondsFrom95, 0); assert.equal(warm.phases[0].note, undefined); assert.deepEqual(warm.programs[0].slowedDownByHeat, []);
  const cool = await pretend().run(); assert.equal(cool.phases[0].secondsFrom90, 0); assert.equal(cool.programs[0].secondsFrom90, 0); assert.equal((await pretend({ state: () => NO_SENSOR }).run()).phases[0].secondsFrom95, "unmeasured");
});

test("a visit that ends early keeps the finished phases, and names the one that was cut", async () => {
  // Android says "too hot" in the long phase.
  let hot = false; const own = `app network.awai.hataraku\n${createHash("sha256").update("engine image").digest("hex")}  lib/x86_64/${PROGRAM}\n`, m = pretend({ hardware: "hawk", installed: own, state: () => (hot ? COOL.replace("Status: 0", "Status: 3") : COOL) }), t = await m.run({ longMinutes: 1 }, { run: REAL, lookMs: 20, log: (l) => { if (l.includes("without a pause")) setTimeout(() => { hot = true; }, 50); } }), [p] = t.programs;
  assert.match(t.ended, /too hot/); assert.equal(p.cut.name, "1 minutes without a pause"); assert.match(p.failed, /too hot/); assert.deepEqual(p.phases.map((x: Phase) => x.name), ["load", "one at a time", "2 at once", "4 at once"]); assert.ok(p.tokensPerSec > 0 && p.loadMs >= 0 && p.atOnce["4 at once"] > 0); assert.equal(p.jobsPerHour, "unmeasured"); assert.match(p.forSales, /It ended early: .*too hot.*Without a number: 1 minutes without a pause$/); m.clean();
  // The person stops it in the middle of a phase.
  const by = new AbortController(), s = pretend(), u = await s.run({ longMinutes: 1 }, { signal: by.signal, log: (l) => { if (l.includes("2 at once")) by.abort(new Error("SIGINT")); } }); assert.match(u.ended, /SIGINT/); assert.equal(u.programs[0].cut.name, "2 at once"); assert.ok(u.programs[0].tokensPerSec > 0); s.clean();
});

test("a program that was cut because of the heat says how hot it was, and the next one says that it did not start", async () => {
  // Cool until the long phase, and 99 degrees in it.
  let hot = false; const two = (await planOf({ ...PLAN, model: join(here, "model.gguf"), programs: [IMAGE, FAST] })).programs, own = `app network.awai.hataraku\n${createHash("sha256").update("engine image").digest("hex")}  lib/x86_64/${PROGRAM}\n`, m = pretend({ hardware: "hawk", installed: own, state: () => (hot ? at(99) : COOL) }), t = await m.run({ longMinutes: 1, programs: two }, { run: REAL, lookMs: 80, log: (l) => { if (l.includes("without a pause")) hot = true; } }), [p, next] = t.programs;
  assert.match(t.ended, /98 degrees or more in 3 looks in a row, now 99/); assert.equal(p.cut.state.hottestC, 99); assert.ok(p.cut.secondsFrom95 > 0); assert.equal(p.cut.note, SLOWED); assert.equal(p.cut.answers, undefined);
  assert.equal(p.hottestC, 99); assert.ok(p.secondsFrom90 >= p.secondsFrom95 && p.secondsFrom95 > 0); assert.deepEqual(p.slowedDownByHeat, ["1 minutes without a pause"]); assert.ok(p.phases.every((x: Phase) => x.state.hottestC === 61.5)); assert.ok(p.tokensPerSec > 0); assert.equal(p.jobsPerHour, "unmeasured"); assert.equal(t.wholeVisit.state.hottestC, 99); assert.equal(t.cut, null);
  assert.match(p.forSales, /It ended early: a sensor said 98 degrees or more/); assert.equal(next.name, "fast"); assert.match(next.failed, /^not started: /); assert.deepEqual(next.phases, []); assert.equal(next.tokensPerSec, "unmeasured"); m.clean();
  // Cut in the first questions: the time to load is there, and no speed.
  const by = new AbortController(), s = pretend({ hardware: "hawk", installed: own }), [u] = (await s.run({}, { run: REAL, signal: by.signal, log: (l) => { if (l.includes("one at a time")) by.abort(new Error("SIGINT")); } })).programs; assert.ok(u.loadMs >= 0); assert.match(u.forSales, /^no: no speed was measured\. It ended early: SIGINT\. Without a number: one at a time$/); s.clean();
});
