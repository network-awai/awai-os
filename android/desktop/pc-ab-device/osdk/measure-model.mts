#!/usr/bin/env node
/**
 * Measures one model on one machine in one visit of less than 30 minutes, with one or more programs that run it (AWAI-4962): time
 * to load, time to the first word, words a second, how many can ask at once, memory and heat, and how the speed holds over a while.
 * It needs no app: it puts the programs and the model into one folder of the shell, and takes that folder away again, also when it
 * is stopped or fails. If the computer that measures disappears, the machine does the same by itself after 32 minutes.
 *
 *   node measure-model.mts plan --model <file.gguf> --program "<name>|<folder of build-engine.mts>|<commit>|<role>[|gpu]" ... --out <plan.json> [--threads 8] [--long 10] [--idle 1]
 *   node measure-model.mts run --plan <plan.json> --adb "<command that runs adb>" --out <table.json>
 *   node measure-model.mts watts --table <table.json> --readings <meter.csv> --out <table.json>
 *
 * The plan names every file by its SHA-256, and nothing else is measured. A role is `in-the-image` (what a customer gets today),
 * `later` or `trial`. The first program has to be the one of the image, so that it is there even when the time runs out.
 *
 * `run` is for a virtual device only and refuses every other one. A real machine is reached only through the Action
 * `measure-model` of `device-procedures.mts`, which starts this file with the number of its run. Numbers of a virtual device
 * show that the measuring works; they say nothing about a machine that is sold.
 *
 * Every phase has its start and end in UTC. `watts` puts the readings of a power meter beside them (lines "<UTC time>,<watts>").
 * Without a meter, power stays "unmeasured".
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Journal } from "./fleet-ops.mts";

export const PROGRAM = "libawai_llama_server.so", FOLDER = "/data/local/tmp/awai-4962", PORT = 18962, MAX_MINUTES = 30;
/** Four questions at once, with the same room for each. */
export const AT_ONCE = 4, CONTEXT = 4096, ANSWER = 128;
/** What a program needs before its long phase, and what taking everything away needs. */
const SHORT_MINUTES = 5, AWAY_MINUTES = 3;
export const STOPS = { heat: 3 /* "severe" of Android */, freeMemoryMb: 1024, freeDiskMb: 4096 } as const;
export type Unmeasured = "unmeasured";
export interface State { readonly heat: number | Unmeasured; readonly hottestC: number | Unmeasured; readonly freeMemoryMb: number | Unmeasured; readonly engineMemoryMb: number | Unmeasured }
export interface Answer { readonly firstMs: number; readonly promptTokens: number | Unmeasured; readonly tokens: number; readonly perSec: number; readonly seconds: number }
export interface Phase { readonly name: string; readonly from: string; readonly to: string; readonly watts: number | Unmeasured; readonly state: State; readonly answers?: readonly Answer[]; readonly perSecTogether?: number; readonly perMinute?: readonly number[] }

const round = (n: number, d = 1): number => Number(n.toFixed(d));
export const median = (l: readonly number[]): number | Unmeasured => { const s = [...l].sort((a, b) => a - b), i = s.length >> 1; return !s.length ? "unmeasured" : s.length % 2 ? s[i]! : (s[i - 1]! + s[i]!) / 2; };
const num = (s: string | undefined, by = 1): number | Unmeasured => (s === undefined || !Number.isFinite(Number(s)) ? "unmeasured" : round(Number(s) / by));

/** Reads what the shell printed. What is not there is "unmeasured" and never 0. */
export function stateOf(text: string): State {
  // Only sensors that Android calls CPU (0), GPU (1), skin (3) or SoC. A value of 0 is a sensor that says nothing.
  const heats = [...text.matchAll(/Temperature\{mValue=([\d.]+), mType=(\d+)/g)].filter((m) => Number(m[1]) > 0 && ["0", "1", "3"].includes(m[2]!)).map((m) => Number(m[1]));
  return { heat: num(/Thermal Status: (\d+)/.exec(text)?.[1]), hottestC: heats.length ? Math.max(...heats) : "unmeasured", freeMemoryMb: num(/MemAvailable:\s+(\d+)/.exec(text)?.[1], 1024), engineMemoryMb: num(/VmRSS:\s+(\d+)/.exec(text)?.[1], 1024) };
}
/** Puts the number of our engine into `p`, or nothing. It wrote the number down itself; the app of the same machine may run a program of the same name, and a number may have gone to somebody else since. */
const OURS = (file: string): string => `p=$(cat ${FOLDER}/${file} 2>/dev/null); grep -q "${FOLDER}" "/proc/$p/cmdline" 2>/dev/null || p=`;
const TAKE_ENGINE = `${OURS("pid")}; [ -n "$p" ] && kill -9 $p && sleep 1; e=$p`;
/** Prints "looked", and before it whatever is still there. The watch has a group of its own, so that its sleep ends with it. */
const TAKE_AWAY = `${OURS("watch")}; [ -n "$p" ] && kill -9 -$p; ${TAKE_ENGINE}; rm -rf ${FOLDER}; [ -n "$e" ] && [ -d /proc/$e ] && echo "process $e"; ls -d ${FOLDER} 2>/dev/null; echo looked`;
const WATCH = `setsid sh -c 'echo $$ > ${FOLDER}/watch; sleep ${(MAX_MINUTES + 2) * 60}; ${TAKE_ENGINE}; rm -rf ${FOLDER}' > /dev/null 2>&1 < /dev/null &`;
/** Why the measuring has to end now, or null. */
export function stopFor(s: State): string | null {
  if (s.heat !== "unmeasured" && s.heat >= STOPS.heat) return `Android says the machine is too hot (${s.heat})`;
  if (s.freeMemoryMb !== "unmeasured" && s.freeMemoryMb < STOPS.freeMemoryMb) return `only ${s.freeMemoryMb} MB of memory are free`;
  return null;
}

export interface Machine {
  /** Runs adb with these words. Rejects when adb fails. */
  adb(words: readonly string[], timeoutMs?: number): Promise<string>;
  /** Runs adb and leaves it running: the engine lives as long as this does. */
  hold(words: readonly string[]): ChildProcess;
}
export const ROLES = ["in-the-image", "later", "trial"] as const;
export interface Program { readonly name: string; /** The folder with {@link PROGRAM} and its libraries. */ readonly engine: string; /** What it was built from. */ readonly commit: string; readonly role: (typeof ROLES)[number]; readonly gpu: boolean; /** SHA-256 of every library in the folder. */ readonly files: Readonly<Record<string, string>> }
export interface Plan { readonly schemaVersion: "awai.model-measurement-plan.v1"; readonly model: { readonly file: string; readonly sha256: string }; readonly threads: number; readonly longMinutes: number; readonly idleMinutes: number; readonly programs: readonly Program[] }
export interface How { /** Ends the measuring, and everything is taken away as always. */ readonly signal?: AbortSignal; readonly log?: (line: string) => void; /** The machine rests that long before the next program. */ readonly restMs?: number }
export type Table = Record<string, unknown> & { readonly phases: readonly Phase[]; readonly programs: readonly (Record<string, unknown> & { readonly phases: readonly Phase[] })[] };
/** Something is still on the machine. What was measured is here all the same. */
export class NotTakenAway extends Error { readonly table: Table; constructor(what: string, table: Table) { super(`NOT taken away from the machine: ${what}`); this.table = table; } }

const libraries = (folder: string): string[] => readdirSync(folder).filter((f) => f.endsWith(".so")).sort();
export async function planOf(p: Omit<Plan, "schemaVersion" | "model" | "programs"> & { readonly model: string; readonly programs: readonly Omit<Program, "files">[] }): Promise<Plan> {
  const programs: Program[] = []; for (const x of p.programs) programs.push({ ...x, engine: resolve(x.engine), files: Object.fromEntries(await Promise.all(libraries(x.engine).map(async (f) => [f, await sha256(join(x.engine, f))]))) });
  return { schemaVersion: "awai.model-measurement-plan.v1", model: { file: resolve(p.model), sha256: await sha256(p.model) }, threads: p.threads, longMinutes: p.longMinutes, idleMinutes: p.idleMinutes, programs };
}
/** What is wrong with a plan, or with the files it names. */
export async function wrongWith(p: Plan): Promise<string[]> {
  const no: string[] = [], n = (x: unknown, from: number, to: number): boolean => typeof x === "number" && x >= from && x <= to;
  if (p.schemaVersion !== "awai.model-measurement-plan.v1") return ["this is not a plan"];
  if (!n(p.threads, 1, 256) || !Number.isInteger(p.threads)) no.push("threads"); if (!n(p.longMinutes, 0, 20)) no.push("longMinutes"); if (!n(p.idleMinutes, 0, 10)) no.push("idleMinutes");
  if (!n(p.programs.length, 1, 3)) no.push("one to three programs"); if (p.programs[0]?.role !== "in-the-image" || p.programs.filter((x) => x.role === "in-the-image").length !== 1) no.push("the first program, and only that one, has to be the one of the image");
  if (new Set(p.programs.map((x) => x.name)).size !== p.programs.length) no.push("two programs have the same name");
  for (const x of p.programs) {
    if (!/^[\w .+-]{1,40}$/.test(x.name)) no.push(`name: ${x.name}`); if (!/^[0-9a-f]{40}$/.test(x.commit)) no.push(`${x.name}: the commit is not 40 letters`); if (!ROLES.includes(x.role)) no.push(`${x.name}: role`);
    const there = libraries(x.engine); if (!there.includes(PROGRAM)) no.push(`${x.name}: ${PROGRAM} is not there`); if (there.join() !== Object.keys(x.files).sort().join()) no.push(`${x.name}: other files than in the plan`);
    for (const f of there) if (!/^[\w.+-]+$/.test(f) || await sha256(join(x.engine, f)) !== x.files[f]) no.push(`${x.name}: ${f} is another file`);
  }
  if (await sha256(p.model.file) !== p.model.sha256) no.push("the model is another file");
  return no;
}

const LONG = "Write a long story about a fisherman in ten chapters of ten long sentences each. Do not shorten it.";
/** One question as a stream, so that the first word has a time of its own. */
async function ask(tokens: number, signal: AbortSignal, what = LONG): Promise<Answer> {
  const from = performance.now();
  const r = await fetch(`http://127.0.0.1:${PORT}/v1/chat/completions`, { method: "POST", signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]), body: JSON.stringify({ messages: [{ role: "user", content: what }], max_tokens: tokens, temperature: 0, stream: true, stream_options: { include_usage: true }, cache_prompt: false, ignore_eos: true, chat_template_kwargs: { enable_thinking: false } }) });
  if (!r.ok) throw new Error(`the engine said ${r.status}`);
  let first = -1, last = -1, n = 0, prompt: number | Unmeasured = "unmeasured", rest = "";
  const text = new TextDecoder();
  for await (const part of r.body!) {
    rest += text.decode(part, { stream: true });
    const lines = rest.split("\n"); rest = lines.pop()!;
    for (const l of lines) {
      if (!l.startsWith("data: {")) continue;
      const d = JSON.parse(l.slice(6)) as { choices?: { delta?: { content?: string } }[]; usage?: { completion_tokens: number; prompt_tokens?: number } };
      if (d.choices?.[0]?.delta?.content) { last = performance.now(); if (first < 0) first = last; }
      if (d.usage) { n = d.usage.completion_tokens; prompt = d.usage.prompt_tokens ?? "unmeasured"; }
    }
  }
  if (first < 0 || n < 2) throw new Error("no answer");
  // The first word comes with the reading of the question, so the speed counts from there on.
  return { firstMs: Math.round(first - from), promptTokens: prompt, tokens: n, perSec: round((n - 1) / ((last - first) / 1000)), seconds: round((last - from) / 1000, 2) };
}
const sha256 = (f: string): Promise<string> => new Promise((ok, no) => { const h = createHash("sha256"); createReadStream(f).on("data", (d) => h.update(d)).on("error", no).on("end", () => ok(h.digest("hex"))); });

export async function measure(m: Machine, w: Plan, how: How = {}): Promise<Table> {
  const log = how.log ?? (() => {}), began = Date.now(), sh = (c: string, ms = 30_000): Promise<string> => m.adb(["shell", c], ms), stop = new AbortController();
  const left = (): number => MAX_MINUTES * 60_000 - (Date.now() - began), timer = setTimeout(() => stop.abort(new Error(`more than ${MAX_MINUTES} minutes`)), MAX_MINUTES * 60_000);
  const told = (): void => stop.abort(how.signal!.reason); if (how.signal?.aborted) told(); else how.signal?.addEventListener("abort", told, { once: true });
  const look = async (): Promise<State> => stateOf(await sh(`dumpsys thermalservice; cat /proc/meminfo; ${OURS("pid")}; [ -n "$p" ] && cat /proc/$p/status; true`));
  const guard = async (): Promise<State> => { const s = await look(), why = stopFor(s) ?? (stop.signal.aborted ? (stop.signal.reason as Error).message : null); if (why) { stop.abort(new Error(why)); throw new Error(why); } return s; };
  const into = (phases: Phase[]) => async (name: string, run: () => Promise<Partial<Phase>>): Promise<void> => { log(`  ${name}`); await guard(); const from = new Date().toISOString(), more = await run(), to = new Date().toISOString(); phases.push({ name, from, to, watts: "unmeasured", state: await guard(), ...more }); };
  const together = (l: readonly Answer[], seconds: number): number => round(l.reduce((n, a) => n + a.tokens, 0) / seconds);
  const paths = (x: Program): string[] => Object.keys(x.files).sort().map((f) => join(x.engine, f)), size = statSync(w.model.file).size, needMb = Math.ceil((size + Math.max(...w.programs.map((x) => paths(x).reduce((n, f) => n + statSync(f).size, 0)))) / 2 ** 20) + STOPS.freeDiskMb;
  const all: Phase[] = [], programs: (Record<string, unknown> & { phases: Phase[] })[] = []; let engine: ChildProcess | undefined, machine: Record<string, unknown> = {}, virtual = true, ended: string | null = null, first: Error | null = null;

  const one = async (x: Program, later: number): Promise<Record<string, unknown> & { phases: Phase[] }> => {
    const phases: Phase[] = [], phase = into(phases);
    await sh(`${TAKE_ENGINE}; rm -rf ${FOLDER}/engine; mkdir -p ${FOLDER}/engine`); await m.adb(["push", ...paths(x), `${FOLDER}/engine/`], 120_000);
    let loadMs = -1;
    await phase("load", async () => {
      const from = performance.now(), mine = engine = m.hold(["shell", `chmod 700 ${FOLDER}/engine/${PROGRAM}; echo $$ > ${FOLDER}/pid; LD_LIBRARY_PATH=${FOLDER}/engine exec ${FOLDER}/engine/${PROGRAM} -m ${FOLDER}/model.gguf --host 127.0.0.1 --port ${PORT} --parallel ${AT_ONCE} -c ${AT_ONCE * CONTEXT} -t ${w.threads} ${x.gpu ? "-ngl 99" : "--device none"} --cache-ram 0 --no-ui --offline --jinja > ${FOLDER}/log 2>&1`]);
      await m.adb(["forward", `tcp:${PORT}`, `tcp:${PORT}`]);
      for (;;) { if (stop.signal.aborted || mine.exitCode !== null || performance.now() - from > 300_000) throw new Error(`the engine does not start: ${(await sh(`tail -c 400 ${FOLDER}/log`)).trim()}`); if (await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false)) break; await wait(200); }
      loadMs = Math.round(performance.now() - from); await ask(8, stop.signal); return {};
    });
    await phase("one at a time", async () => { const answers = []; for (let i = 0; i < 5; i++) answers.push(await ask(ANSWER, stop.signal)); return { answers }; });
    for (const n of [2, AT_ONCE]) await phase(`${n} at once`, async () => { const from = performance.now(), answers = await Promise.all(Array.from({ length: n }, () => ask(ANSWER, stop.signal))); return { answers, perSecTogether: together(answers, (performance.now() - from) / 1000) }; });
    // The minutes that are planned, but the programs that follow need theirs, and taking everything away needs time too.
    const long = Math.min(w.longMinutes, Math.floor((left() / 60_000 - AWAY_MINUTES - later * SHORT_MINUTES) / (later + 1)));
    if (long >= 1) await phase(`${long} minutes without a pause`, async () => {
      const answers: Answer[] = [], perMinute: number[] = [], end = Date.now() + long * 60_000;
      for (let minute = Date.now(), n = answers.length; Date.now() < end; ) { answers.push(await ask(ANSWER, stop.signal)); if (Date.now() - minute >= 60_000) { perMinute.push(round(median(answers.slice(n).map((a) => a.perSec)) as number)); log(`    ${perMinute.at(-1)} tokens a second`); minute = Date.now(); n = answers.length; await guard(); } }
      return { answers, perMinute, perSecTogether: together(answers, (Date.now() - end) / 1000 + long * 60) };
    });
    const single = phases.find((p) => p.name === "one at a time")!.answers!, endless = phases.find((p) => p.perMinute), steady = endless?.perMinute ?? [], most = (of: (s: State) => number | Unmeasured): number | Unmeasured => { const l = phases.map((p) => of(p.state)).filter((n) => n !== "unmeasured"); return l.length ? Math.max(...l) : "unmeasured"; };
    return {
      ...about(x), promptTokens: single[0]!.promptTokens, loadMs, firstWordMs: median(single.map((a) => a.firstMs)), tokensPerSec: median(single.map((a) => a.perSec)),
      atOnce: Object.fromEntries(phases.filter((p) => p.perSecTogether && !p.perMinute).map((p) => [p.name, p.perSecTogether])), steady: { first: steady[0] ?? "unmeasured", last: steady.at(-1) ?? "unmeasured" },
      // A job here is one short question with an answer of 128 tokens, one after the other.
      jobsPerHour: endless ? Math.floor((endless.perSecTogether! * 3600) / ANSWER) : "unmeasured", jobsPerKwh: "unmeasured", engineMemoryMb: most((s) => s.engineMemoryMb), hottestC: most((s) => s.hottestC), heat: most((s) => s.heat), phases,
    };
  };
  const about = (x: Program): Record<string, unknown> => ({ name: x.name, commit: x.commit, role: x.role, gpu: x.gpu, files: x.files, forSales: virtual ? "no: a virtual device" : x.role === "in-the-image" ? "yes, once the image is the one the customer gets" : "only after the image contains this program" });
  const table = (): Table => ({
    schemaVersion: "awai.model-measurement.v2", at: new Date(began).toISOString(), minutes: round((Date.now() - began) / 60_000), ended, machine,
    model: { file: basename(w.model.file), bytes: size, sha256: w.model.sha256 }, settings: { threads: w.threads, questionsAtOnce: AT_ONCE, contextTokensEach: CONTEXT, answerTokens: ANSWER }, phases: all, programs,
  });

  try {
    const [product, fingerprint, hardware, cpu, cores, disk] = (await sh("getprop ro.product.model; getprop ro.build.fingerprint; getprop ro.hardware; grep -m1 'model name' /proc/cpuinfo; nproc; df -k /data/local/tmp | tail -1")).trim().split("\n"), freeMb = Number(disk!.trim().split(/\s+/)[3]) / 1024;
    virtual = hardware === "cutf_cvm"; machine = { product, fingerprint, cpu: cpu?.split(":")[1]?.trim() ?? "unmeasured", cores: num(cores), virtual };
    if (!(freeMb >= needMb)) throw new Error(`${needMb} MB of storage are needed, ${Math.round(freeMb)} MB are free`);
    await guard();
    log("put the model there");
    await sh(`${TAKE_AWAY}; mkdir -p ${FOLDER}; ${WATCH}`, 60_000); await m.adb(["push", w.model.file, `${FOLDER}/model.gguf`], Math.min(left(), 15 * 60_000));
    if ((await sh(`sha256sum ${FOLDER}/model.gguf`, 300_000)).split(" ")[0] !== w.model.sha256) throw new Error("the model did not arrive as it was sent");
    await into(all)("idle", async () => { await wait(w.idleMinutes * 60_000, undefined, { signal: stop.signal }); return {}; });
    for (const [i, x] of w.programs.entries()) {
      log(x.name);
      if (i && left() < (SHORT_MINUTES + AWAY_MINUTES) * 60_000) { programs.push({ ...about(x), failed: "no time was left", phases: [] }); continue; }
      if (i) await wait(how.restMs ?? 30_000, undefined, { signal: stop.signal });
      // One program that does not run, a trial with the GPU for example, must not take the numbers of the others with it.
      try { programs.push(await one(x, w.programs.length - 1 - i)); } catch (e) { if (stop.signal.aborted) throw e; first ??= e as Error; log(`  ${(e as Error).message}`); programs.push({ ...about(x), failed: (e as Error).message, phases: [] }); }
    }
  } catch (e) { first = stop.signal.aborted ? new Error(`stopped: ${(stop.signal.reason as Error).message}`) : e as Error; ended = first.message; log(ended); } finally {
    clearTimeout(timer); log("take everything away");
    const gone = await sh(TAKE_AWAY, 120_000).catch((e: Error) => e.message); engine?.kill();
    await m.adb(["forward", "--remove", `tcp:${PORT}`]).catch(() => {});
    // Whoever asks for the measuring has to know that something is still there, more than anything else.
    if (gone.trim() !== "looked") throw new NotTakenAway(gone.trim(), table());
  }
  if (first && !programs.some((p) => p.phases.length)) throw first;
  return table();
}

/** Puts the readings of a power meter into the phases they were taken in. Fewer than three readings are not a measurement. */
export function withWatts(t: Table, readings: string): Table {
  const l = readings.split(/\r?\n/).map((x) => /^\s*(\d{4}-\d\d-\d\dT[\d:.]+Z)\s*,\s*(\d+(?:\.\d+)?)\s*$/.exec(x)).filter((x) => x !== null).map((x) => ({ at: Date.parse(x[1]!), watts: Number(x[2]) }));
  const fill = (p: Phase): Phase => { const in_ = l.filter((x) => x.at >= Date.parse(p.from) && x.at <= Date.parse(p.to)); return { ...p, watts: in_.length < 3 ? "unmeasured" : round(in_.reduce((n, x) => n + x.watts, 0) / in_.length) }; };
  return { ...t, phases: t.phases.map(fill), programs: t.programs.map((g) => { const phases = g.phases.map(fill), w = phases.find((p) => p.perMinute)?.watts; return { ...g, phases, jobsPerKwh: typeof w === "number" && w > 0 && typeof g.jobsPerHour === "number" ? Math.floor(g.jobsPerHour / (w / 1000)) : "unmeasured" }; }) };
}

/** Why this run may not reach a machine: it has to be the one that the Action `measure-model` is executing right now, for this plan. */
export function notThisRun(history: string, run: string, serial: string, planSha256: string): string | null {
  const r = new Journal(history).objects().get("DeviceActionRun")?.get(run); if (!r) return "there is no such run";
  if (r.actionName !== "procedure:measure-model" || r.state !== "executing" || r.mode !== "VALIDATE_AND_EXECUTE") return `the run is ${String(r.actionName)}, ${String(r.state)}`;
  const { target, params } = JSON.parse(String(r.parametersJson)) as { target?: { serial?: string }; params?: Record<string, string> };
  return target?.serial !== serial ? "the run is for another machine" : params?.["plan-sha256"] !== planSha256 ? "the run is for another plan" : null;
}

if (import.meta.main) {
  const { values: a, positionals: [what] } = parseArgs({ allowPositionals: true, options: { adb: { type: "string" }, plan: { type: "string" }, model: { type: "string" }, program: { type: "string", multiple: true }, out: { type: "string" }, table: { type: "string" }, readings: { type: "string" }, serial: { type: "string" }, run: { type: "string" }, history: { type: "string" }, long: { type: "string", default: "10" }, idle: { type: "string", default: "1" }, threads: { type: "string", default: "8" } } });
  const need = (k: "adb" | "plan" | "model" | "out" | "table" | "readings" | "history"): string => { if (!a[k]) throw new Error(`--${k} is needed`); return a[k]; }, write = (t: object): void => writeFileSync(need("out"), `${JSON.stringify(t, null, 2)}\n`);
  if (what === "plan") {
    const p = await planOf({ model: need("model"), threads: Number(a.threads), longMinutes: Number(a.long), idleMinutes: Number(a.idle), programs: (a.program ?? []).map((l) => { const [name = "", engine = "", commit = "", role = "", gpu] = l.split("|"); return { name, engine, commit, role: role as Program["role"], gpu: gpu === "gpu" }; }) }), no = await wrongWith(p);
    if (no.length) throw new Error(no.join("; ")); write(p); console.log(createHash("sha256").update(readFileSync(a.out!)).digest("hex"));
  } else if (what === "watts") write(withWatts(JSON.parse(readFileSync(need("table"), "utf8")) as Table, readFileSync(need("readings"), "utf8")));
  else if (what === "run") {
    const bytes = readFileSync(need("plan")), plan = JSON.parse(bytes.toString()) as Plan; need("out");
    if (a.serial) { const no = notThisRun(need("history"), a.run ?? "", a.serial, createHash("sha256").update(bytes).digest("hex")); if (no) throw new Error(`refused: ${no}`); }
    const [program, ...first] = a.serial ? [process.env.AWAI_ADB ?? "adb", "-s", a.serial] : need("adb").split(" ");
    const m: Machine = {
      adb: (words, timeout = 30_000) => new Promise((ok, no) => { const c = execFile(program!, [...first, ...words], { encoding: "utf8", timeout, maxBuffer: 1 << 26 }, (e, out, err) => (e ? no(new Error(`adb ${words[0]}: ${err.trim().slice(-300) || e.message}`)) : ok(out))); c.stdin?.end(); }),
      hold: (words) => spawn(program!, [...first, ...words], { stdio: "ignore" }),
    };
    const hardware = (await m.adb(["shell", "getprop ro.hardware"])).trim();
    if (!a.serial && hardware !== "cutf_cvm") throw new Error(`this command is for a virtual device only, and --adb leads to "${hardware}". A real machine is measured through the Action measure-model of device-procedures.mts`);
    const no = await wrongWith(plan); if (no.length) throw new Error(no.join("; "));
    const by = new AbortController(); for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, () => by.abort(new Error(s)));
    const t = await measure(m, plan, { signal: by.signal, log: (l) => console.log(new Date().toISOString().slice(11, 19), l) }).catch((e: unknown) => { if (e instanceof NotTakenAway) write(e.table); throw e; });
    write(t); console.log(JSON.stringify({ ...t, phases: undefined, programs: t.programs.map((p) => ({ ...p, files: undefined, phases: undefined })) }, null, 2));
    // A trial that does not run is a result too.
    if (t.ended !== null || t.programs.some((p) => p.failed && p.role !== "trial")) process.exitCode = 1;
  } else throw new Error("plan, run or watts");
}
