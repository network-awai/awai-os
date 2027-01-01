#!/usr/bin/env node
/**
 * Measures one model on one machine in one visit, with one or more programs that run it (AWAI-4962): time to load, time to the
 * first word, words a second, how many can ask at once, memory and heat, and how the speed holds over a while. It needs no app: it
 * puts the programs and the model into one folder of the shell, and takes that folder away again, also when it is stopped or fails.
 * The measuring ends after 30 minutes at the latest, and the cleaning comes after that. If the computer that measures disappears,
 * the machine cleans itself 32 minutes after the start, as long as it is not switched off in between.
 *
 *   node measure-model.mts plan --model <file.gguf> --program "<name>|<folder of build-engine.mts>|<commit>|<role>[|gpu]" ... --out <plan.json> [--threads 8] [--long 10] [--idle 1] [--no-heat-sensor]
 *   node measure-model.mts run --plan <plan.json> --adb "<command that runs adb>" --out <table.json>
 *   node measure-model.mts watts --table <table.json> --readings <meter.csv> --meter-ahead-ms <n> --out <table.json>
 *
 * The plan names every file by its SHA-256, and nothing else is measured. A role is `in-the-image` (what a customer gets today),
 * `later` or `trial`. The programs run in the order of the plan, so the most important one comes first: the time may run out.
 * At most one is the one of the image. A plan without it gives no number for what a customer gets today.
 *
 * `run` is for a virtual device only and refuses every other one. A real machine is reached only through the Action
 * `measure-model` of `device-procedures.mts`, which starts this file with the number of its run. Its --approval names the owner's
 * answer and the time that was agreed. Numbers of a virtual device show that the measuring works; they say nothing about a machine
 * that is sold.
 *
 * Before the visit a person presses "Stop everything" in the AI app of the machine, and starts it again afterwards. This file stops
 * nothing itself. It looks for another AI program in every phase, and says so beside the numbers.
 *
 * A warm machine is normal: the table says how long each phase was at 90 degrees or more, and at 95, where the processor slows itself
 * down. The visit ends when a sensor says 98 or more in three looks in a row (one in five seconds), or when Android says that the
 * machine is too hot. Whatever ends it, the finished phases keep their numbers, and the one that
 * was cut is named, with its heat and without a number of speed. Programs that had not begun are in the table as "not started".
 *
 * Every phase has its start and end in UTC. `watts` puts the readings of a power meter beside them (lines "<UTC time>,<watts>", at
 * least one in ten seconds). --meter-ahead-ms says how far the clock of the meter is ahead of this computer's. Without a meter, power
 * stays "unmeasured".
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Journal } from "./fleet-ops.mts";

export const PROGRAM = "libawai_llama_server.so", FOLDER = "/data/local/tmp/awai-4962", PORT = 18962, MAX_MINUTES = 30;
/** Four questions at once, with the same room for each. */
export const AT_ONCE = 4, CONTEXT = 4096, ANSWER = 128;
/** What a program needs before its long phase, and what taking everything away needs. */
const SHORT_MINUTES = 5, AWAY_MINUTES = 3;
export const STOPS = { heat: 3 /* "severe" of Android */, /** The visit ends when a sensor says this in {@link missed} looks in a row, or before that with the level of Android. */ hotC: 98, /** AMD names this as the highest temperature of the Ryzen 7 7735HS, and it slows itself down there: https://www.amd.com/en/products/processors/laptop/ryzen/7000-series/amd-ryzen-7-7735hs.html. A small PC may stay at it under full load. That is what a customer gets too, so the number counts and has a note. */ slowC: 95, /** Warm, and normal. */ warmC: 90, /** Looks in a row that end the visit: no answer of the sensor or of the machine, or too hot. */ missed: 3, freeMemoryMb: 1024, freeDiskMb: 4096, /** Beside the model itself. */ contextMb: 2048, /** The long phase of a machine that cannot say how hot it is. */ blindMinutes: 3 } as const;
export type Unmeasured = "unmeasured";
export interface State { readonly heat: number | Unmeasured; readonly hottestC: number | Unmeasured; readonly freeMemoryMb: number | Unmeasured; readonly engineMemoryMb: number | Unmeasured; /** How many processes wanted to run in the last minute. */ readonly load: number | Unmeasured }
/** A process of another AI program, with the processor time it has used so far. */
export interface Other { readonly pid: number; readonly name: string; readonly cpuSec: number; /** It runs a model, and is not only an app that could. */ readonly engine: boolean }
export interface Answer { readonly firstMs: number; readonly promptTokens: number | Unmeasured; readonly tokens: number; readonly perSec: number; readonly seconds: number }
/** It says what a sensor saw and what AMD writes about it. Nobody measured the clock of the processor. */
export const SLOWED = "slowed down by heat (it reached 95 degrees; the clock was not measured)";
export interface Phase { readonly name: string; readonly from: string; readonly to: string; readonly watts: number | Unmeasured; /** The hottest, the fullest and the busiest moment of the phase. */ readonly state: State; /** What else could answer questions, and the processor time it took in this phase. */ readonly others?: readonly { readonly name: string; readonly engine: boolean; readonly cpuSec: number }[] | Unmeasured; /** How often somebody looked, and how often a sensor gave the heat. */ readonly looks?: { readonly all: number; readonly heat: number }; /** Seconds with 90 degrees or more, and with 95. The highest temperature is in `state`. */ readonly secondsFrom90?: number | Unmeasured; readonly secondsFrom95?: number | Unmeasured; readonly note?: typeof SLOWED; /** From the start of the program to its first answer to "are you there". */ readonly loadMs?: number; readonly answers?: readonly Answer[]; readonly perSecTogether?: number; readonly perMinute?: readonly number[] }

const round = (n: number, d = 1): number => Number(n.toFixed(d));
export const median = (l: readonly number[]): number | Unmeasured => { const s = [...l].sort((a, b) => a - b), i = s.length >> 1; return !s.length ? "unmeasured" : s.length % 2 ? s[i]! : (s[i - 1]! + s[i]!) / 2; };
const num = (s: string | undefined, by = 1): number | Unmeasured => (s === undefined || !Number.isFinite(Number(s)) ? "unmeasured" : round(Number(s) / by));

/** A phase that did not come to its end: what was seen until then. It has no number of speed. */
export type Cut = Omit<Phase, "watts" | "loadMs" | "answers" | "perSecTogether" | "perMinute">;

/** Reads what the shell printed. What is not there is "unmeasured" and never 0. */
export function stateOf(text: string): State {
  // Only what the sensors say now: Android also prints old values. Only a processor (0), graphics (1), the case (3) or the chip (13), and a value of 0 is a sensor that says nothing.
  const now = /Current temperatures from HAL:([\s\S]*?)(?:\n\S|$)/.exec(text)?.[1] ?? "", heats = [...now.matchAll(/Temperature\{mValue=([\d.]+), mType=(\d+)/g)].filter((m) => Number(m[1]) > 0 && ["0", "1", "3", "13"].includes(m[2]!)).map((m) => Number(m[1]));
  // Without a sensor Android says "0" too, which looks like a cool machine.
  return { heat: heats.length ? num(/Thermal Status: (\d+)/.exec(text)?.[1]) : "unmeasured", hottestC: heats.length ? Math.max(...heats) : "unmeasured", freeMemoryMb: num(/MemAvailable:\s+(\d+)/.exec(text)?.[1], 1024), engineMemoryMb: num(/VmRSS:\s+(\d+)/.exec(text)?.[1], 1024), load: num(/^load ([\d.]+)/m.exec(text)?.[1]) };
}
const AI_APPS = /\bnetwork\.awai\.(?:hataraku|murakumo|inference)[\w.]*/;
/** Other AI programs in the list of `ps -A -o PID,TIME+,ARGS`, or null when that is no list of processes. */
export const othersOf = (text: string): Other[] | null => !/^\s*\d+\s+[\d:.]+\s+\S/m.test(text) ? null : text.split("\n").flatMap((l) => {
  const m = /^\s*(\d+)\s+((?:\d+:)*\d+(?:\.\d+)?)\s+(\S.*)$/.exec(l); if (!m || m[3]!.includes(FOLDER)) return [];
  const words = m[3]!.trim().split(/\s+/), engine = words.slice(0, 2).find((w) => /(?:^|\/)lib(?:awai_)?llama[\w-]*\.so$|(?:^|\/)llama-server$/.test(w)), app = AI_APPS.exec(words[0]!)?.[0]; if (!engine && !app) return [];
  return [{ pid: Number(m[1]), name: engine ? basename(engine) : app!, cpuSec: m[2]!.split(":").reduce((n, x) => n * 60 + Number(x), 0), engine: Boolean(engine) }];
});
/** Puts the number of our engine into `p`, or nothing. It wrote the number down itself; the app of the same machine may run a program of the same name, and a number may have gone to somebody else since. */
const OURS = (file: string): string => `p=$(cat ${FOLDER}/${file} 2>/dev/null); grep -q "${FOLDER}" "/proc/$p/cmdline" 2>/dev/null || p=`;
const TAKE_ENGINE = `${OURS("pid")}; [ -n "$p" ] && kill -9 $p && sleep 1; e=$p`;
/** Prints "looked", and before it whatever is still there. The watch has a group of its own, so that its sleep ends with it. */
const TAKE_AWAY = `${OURS("watch")}; [ -n "$p" ] && kill -9 -$p; ${TAKE_ENGINE}; rm -rf ${FOLDER}; [ -n "$e" ] && [ -d /proc/$e ] && echo "process $e"; ls -d ${FOLDER} 2>/dev/null; echo looked`;
const WATCH = `setsid sh -c 'echo $$ > ${FOLDER}/watch; sleep ${(MAX_MINUTES + 2) * 60}; ${TAKE_ENGINE}; rm -rf ${FOLDER}' > /dev/null 2>&1 < /dev/null &`;
/** Prints "watching" when the machine will clean itself. */
const WATCHING = `${OURS("watch")}; [ -n "$p" ] && echo watching; true`;
/** Why the measuring has to end now, or null. */
export function stopFor(s: State): string | null {
  if (s.heat !== "unmeasured" && s.heat >= STOPS.heat) return `Android says the machine is too hot (${s.heat})`;
  if (s.freeMemoryMb === "unmeasured") return "the free memory cannot be read";
  if (s.freeMemoryMb < STOPS.freeMemoryMb) return `only ${s.freeMemoryMb} MB of memory are free`;
  return null;
}
interface Look { readonly at: number; readonly state: State; readonly others: Other[] | null }
/** Each look counts until the next one. */
const warmFor = (l: readonly Look[], from: number): number | Unmeasured => (l.length < 2 /* one look is no time */ || l.every((s) => s.state.hottestC === "unmeasured") ? "unmeasured" : round(l.slice(0, -1).reduce((n, s, i) => n + (s.state.hottestC !== "unmeasured" && s.state.hottestC >= from ? l[i + 1]!.at - s.at : 0), 0) / 1000));
const most = (l: readonly (number | Unmeasured)[], best: (...n: number[]) => number = Math.max): number | Unmeasured => { const n = l.filter((x) => x !== "unmeasured"); return n.length ? best(...n) : "unmeasured"; };
const worst = (l: readonly State[]): State => ({ heat: most(l.map((s) => s.heat)), hottestC: most(l.map((s) => s.hottestC)), freeMemoryMb: most(l.map((s) => s.freeMemoryMb), Math.min), engineMemoryMb: most(l.map((s) => s.engineMemoryMb)), load: most(l.map((s) => s.load)) });

export interface Machine {
  /** Runs adb with these words. Rejects when adb fails. */
  adb(words: readonly string[], timeoutMs?: number): Promise<string>;
  /** Runs adb and leaves it running: the engine lives as long as this does. */
  hold(words: readonly string[]): ChildProcess;
}
export const ROLES = ["in-the-image", "later", "trial"] as const;
export interface Program { readonly name: string; /** The folder with {@link PROGRAM} and its libraries. */ readonly engine: string; /** What it was built from. */ readonly commit: string; readonly role: (typeof ROLES)[number]; readonly gpu: boolean; /** SHA-256 of every library in the folder. */ readonly files: Readonly<Record<string, string>> }
export interface Plan { readonly schemaVersion: "awai.model-measurement-plan.v2"; readonly model: { readonly file: string; readonly sha256: string }; readonly threads: number; readonly longMinutes: number; readonly idleMinutes: number; /** False for a real machine that cannot say how hot it is: its long phase is short then. */ readonly heatSensor: boolean; readonly programs: readonly Program[] }
/** The run of the Action, for a real machine or a virtual one. */
export interface Run { readonly id: string; readonly class: "device" | "local-vm"; readonly deviceId: string | null; readonly serialSha256: string | null; readonly planSha256: string }
export interface How { /** Ends the measuring, and everything is taken away as always. */ readonly signal?: AbortSignal; readonly log?: (line: string) => void; /** The machine rests that long before the next program. */ readonly restMs?: number; /** Heat, memory and other programs are looked at that often. */ readonly lookMs?: number; /** How long it tries to take everything away when the machine does not answer. */ readonly awayMs?: number; readonly run?: Run }
export type Table = Record<string, unknown> & { readonly phases: readonly Phase[]; readonly programs: readonly (Record<string, unknown> & { readonly phases: readonly Phase[] })[] };
/** No program gave a number. What was seen until then is here all the same. */
export class Ended extends Error { readonly table: Table; constructor(what: string, table: Table) { super(what); this.table = table; } }
/** Something is still on the machine. */
export class NotTakenAway extends Ended { constructor(what: string, table: Table) { super(`NOT taken away from the machine: ${what}`, table); } }

const libraries = (folder: string): string[] => readdirSync(folder).filter((f) => f.endsWith(".so")).sort();
export async function planOf(p: Omit<Plan, "schemaVersion" | "model" | "programs"> & { readonly model: string; readonly programs: readonly Omit<Program, "files">[] }): Promise<Plan> {
  const programs: Program[] = []; for (const x of p.programs) programs.push({ ...x, engine: resolve(x.engine), files: Object.fromEntries(await Promise.all(libraries(x.engine).map(async (f) => [f, await sha256(join(x.engine, f))]))) });
  return { schemaVersion: "awai.model-measurement-plan.v2", model: { file: resolve(p.model), sha256: await sha256(p.model) }, threads: p.threads, longMinutes: p.longMinutes, idleMinutes: p.idleMinutes, heatSensor: p.heatSensor, programs };
}
/** What is wrong with a plan, or with the files it names. */
export async function wrongWith(p: Plan): Promise<string[]> {
  const no: string[] = [], n = (x: unknown, from: number, to: number): boolean => typeof x === "number" && x >= from && x <= to;
  if (p.schemaVersion !== "awai.model-measurement-plan.v2") return ["this is not a plan"];
  if (!n(p.threads, 1, 256) || !Number.isInteger(p.threads)) no.push("threads"); if (!n(p.longMinutes, 0, 20)) no.push("longMinutes"); if (!n(p.idleMinutes, 0, 10)) no.push("idleMinutes");
  if (typeof p.heatSensor !== "boolean") no.push("heatSensor"); else if (!p.heatSensor && !n(p.longMinutes, 0, STOPS.blindMinutes)) no.push(`without a heat sensor the long phase has at most ${STOPS.blindMinutes} minutes`);
  if (!n(p.programs.length, 1, 3)) no.push("one to three programs"); if (p.programs.filter((x) => x.role === "in-the-image").length > 1) no.push("only one program can be the one of the image");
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
/** The program that was started: where it is reached from here, the key it asks for, and the name it gives in every answer. Nobody else knows that name. */
interface Ours { readonly port: number; readonly key: string; readonly name: string }
/** One question as a stream, so that the first word has a time of its own. */
async function ask(o: Ours, tokens: number, signal: AbortSignal, what = LONG): Promise<Answer> {
  const from = performance.now();
  const r = await fetch(`http://127.0.0.1:${o.port}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${o.key}` }, signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]), body: JSON.stringify({ messages: [{ role: "user", content: what }], max_tokens: tokens, temperature: 0, stream: true, stream_options: { include_usage: true }, cache_prompt: false, ignore_eos: true, chat_template_kwargs: { enable_thinking: false } }) });
  if (!r.ok) throw new Error(`the engine said ${r.status}`);
  let first = -1, last = -1, n = 0, prompt: number | Unmeasured = "unmeasured", rest = "";
  const text = new TextDecoder();
  for await (const part of r.body!) {
    rest += text.decode(part, { stream: true });
    const lines = rest.split("\n"); rest = lines.pop()!;
    for (const l of lines) {
      if (!l.startsWith("data: {")) continue;
      const d = JSON.parse(l.slice(6)) as { model?: string; choices?: { delta?: { content?: string } }[]; usage?: { completion_tokens: number; prompt_tokens?: number } };
      if (d.model !== o.name) throw new Error("another program answers, and not the one that was started");
      if (d.choices?.[0]?.delta?.content) { last = performance.now(); if (first < 0) first = last; }
      if (d.usage) { n = d.usage.completion_tokens; prompt = d.usage.prompt_tokens ?? "unmeasured"; }
    }
  }
  if (first < 0 || n < 2) throw new Error("no answer");
  // The first word comes with the reading of the question, so the speed counts from there on.
  return { firstMs: Math.round(first - from), promptTokens: prompt, tokens: n, perSec: round((n - 1) / ((last - first) / 1000)), seconds: round((last - from) / 1000, 2) };
}
const sha256 = (f: string): Promise<string> => new Promise((ok, no) => { const h = createHash("sha256"); createReadStream(f).on("data", (d) => h.update(d)).on("error", no).on("end", () => ok(h.digest("hex"))); });
/** Lines of `sha256sum`: file name to digest. */
const sums = (text: string): Record<string, string> => Object.fromEntries([...text.matchAll(/^([0-9a-f]{64})\s+\*?(\S+)$/gm)].map((m) => [basename(m[2]!), m[1]!]));
/** The libraries of the AI apps of this machine, wherever Android keeps them: beside the app, or only inside it. */
const INSTALLED = `for a in network.awai.hataraku network.awai.murakumo; do f=$(pm path $a 2>/dev/null | head -1 | cut -d: -f2); [ -n "$f" ] || continue; echo "app $a"; d=$(dirname "$f"); ls "$d"/lib/*/*.so >/dev/null 2>&1 && sha256sum "$d"/lib/*/*.so; for l in $(unzip -l "$f" 'lib/x86_64/*.so' 2>/dev/null | grep -o 'lib/x86_64/[A-Za-z0-9_.+-]*\\.so'); do echo "$(unzip -p "$f" "$l" | sha256sum | cut -d' ' -f1)  $l"; done; done; true`;
/** The libraries that calculate. The program looks for them by itself, so one more can change the speed. */
const CALCULATES = /^lib(?:ggml|llama|awai_llama)[\w.+-]*\.so$/;
/** The app has both and takes the fast one when the CPU can run it (AWAI-5074). A program has only one, under the name of the plain one. */
const PLAIN = "libggml-cpu.so", FAST = "libggml-cpu-fast.so";
/** What an app of the machine has of the libraries of a program, what is different, what it does not have, and which it has beside them. */
export function installedAs(files: Readonly<Record<string, string>>, text: string): { readonly app: string; readonly same: readonly string[]; readonly other: readonly string[]; readonly notThere: readonly string[]; readonly more: readonly string[] } | null {
  const apps = text.split(/^app /m).slice(1).map((t) => { const all = sums(t), fast = all[FAST] !== undefined && files[PLAIN] === all[FAST], has: Record<string, string> = fast ? { ...all, [PLAIN]: all[FAST]! } : all, names = Object.keys(files).sort(); return { app: t.split("\n")[0]!.trim(), same: names.filter((f) => has[f] === files[f]), other: names.filter((f) => has[f] && has[f] !== files[f]), notThere: names.filter((f) => !has[f]), more: Object.keys(has).filter((f) => CALCULATES.test(f) && !files[f] && !(fast && f === FAST)).sort() }; });
  return apps.sort((a, b) => b.same.length - a.same.length)[0] ?? null;
}

export async function measure(m: Machine, w: Plan, how: How = {}): Promise<Table> {
  const log = how.log ?? (() => {}), began = Date.now(), sh = (c: string, ms = 30_000): Promise<string> => m.adb(["shell", c], ms), stop = new AbortController(), lookMs = how.lookMs ?? 5000;
  const left = (): number => MAX_MINUTES * 60_000 - (Date.now() - began), timer = setTimeout(() => stop.abort(new Error(`more than ${MAX_MINUTES} minutes`)), MAX_MINUTES * 60_000);
  const told = (): void => stop.abort(how.signal!.reason); if (how.signal?.aborted) told(); else how.signal?.addEventListener("abort", told, { once: true });
  const PS = "ps -A -o PID,TIME+,ARGS", look = async (): Promise<Look> => { const t = await sh(`dumpsys thermalservice; cat /proc/meminfo; echo "load $(cut -d' ' -f1 /proc/loadavg)"; ${OURS("pid")}; [ -n "$p" ] && cat /proc/$p/status; echo "--- processes"; ${PS}`), i = t.indexOf("--- processes"); return { at: Date.now(), state: stateOf(i < 0 ? t : t.slice(0, i)), others: i < 0 ? null : othersOf(t.slice(i)) }; };
  /** Everything that was seen, one look after the other. */
  const seen: Look[] = []; let noHeat = 0, hot = 0, hotAt = 0;
  const guard = async (): Promise<void> => { const s = await look(); seen.push(s); noHeat = s.state.heat === "unmeasured" ? noHeat + 1 : 0;
    // Two looks lie close together where one phase ends and the next begins. A hot moment there counts once.
    if (s.state.hottestC !== "unmeasured" && s.state.hottestC < STOPS.hotC) hot = 0; else if (s.state.hottestC !== "unmeasured" && (!hot || s.at - hotAt >= lookMs * 0.8)) { hot++; hotAt = s.at; }
    const why = stopFor(s.state) ?? (hot >= STOPS.missed ? `a sensor said ${STOPS.hotC} degrees or more in ${hot} looks in a row, now ${s.state.hottestC}` : null) ?? (!virtual && w.heatSensor && noHeat >= STOPS.missed ? "the machine does not say any more how hot it is" : null) ?? (stop.signal.aborted ? (stop.signal.reason as Error).message : null); if (why) { stop.abort(new Error(why)); throw new Error(why); } };
  /** Looks all the time, so that heat in the middle of a phase ends it at once, and a machine that is gone too. */
  const over = new AbortController(), watching = async (): Promise<void> => { for (let missed = 0; !over.signal.aborted && !stop.signal.aborted; ) { try { await wait(lookMs, undefined, { signal: over.signal }); } catch { return; } try { await guard(); missed = 0; } catch (e) { if (!stop.signal.aborted && ++missed >= STOPS.missed) stop.abort(new Error(`the machine does not answer: ${(e as Error).message}`)); } } };
  let engine: ChildProcess | undefined; const ended_ = (): boolean => Boolean(engine) && (engine!.exitCode !== null || engine!.signalCode !== null);
  /** The phase that runs now. When it does not come to its end, it is the one that was cut. */
  let doing: { readonly name: string; readonly at: number; from: string } | null = null;
  /** What was seen from look number `at` until now. */
  const saw = (name: string, at: number, from: string, to = new Date().toISOString()): Cut => {
    const l = seen.slice(at), state = worst(l.map((s) => s.state)), before = new Map((l[0]?.others ?? []).map((o) => [o.pid, o.cpuSec])), latest = new Map(l.flatMap((s) => s.others ?? []).map((o) => [o.pid, o]));
    return { name, from, to, state, ...(state.hottestC !== "unmeasured" && state.hottestC >= STOPS.slowC ? { note: SLOWED } : {}), looks: { all: l.length, heat: l.filter((s) => s.state.heat !== "unmeasured").length }, secondsFrom90: warmFor(l, STOPS.warmC), secondsFrom95: warmFor(l, STOPS.slowC), others: !l.length || l.some((s) => !s.others) ? "unmeasured" : [...latest.values()].map((o) => ({ name: o.name, engine: o.engine, cpuSec: round(o.cpuSec - (before.get(o.pid) ?? 0), 2) })) };
  };
  const cutNow = (): Cut | null => { const d = doing; doing = null; return d && saw(d.name, d.at, d.from); };
  const into = (phases: Phase[], alive = false) => async (name: string, run: () => Promise<Partial<Phase>>): Promise<void> => {
    log(`  ${name}`); const at = seen.length, d = doing = { name, at, from: new Date().toISOString() }; await guard(); d.from = new Date().toISOString(); const more = await run(), to = new Date().toISOString();
    if (alive && ended_()) throw new Error("the program that was started has ended"); await guard();
    doing = null; phases.push({ ...saw(name, at, d.from, to), watts: "unmeasured", ...more });
  };
  const together = (l: readonly Answer[], seconds: number): number => round(l.reduce((n, a) => n + a.tokens, 0) / seconds);
  const paths = (x: Program): string[] => Object.keys(x.files).sort().map((f) => join(x.engine, f)), size = statSync(w.model.file).size, needMb = Math.ceil((size + Math.max(...w.programs.map((x) => paths(x).reduce((n, f) => n + statSync(f).size, 0)))) / 2 ** 20) + STOPS.freeDiskMb;
  const all: Phase[] = [], programs: (Record<string, unknown> & { phases: Phase[] })[] = []; let machine: Record<string, unknown> = {}, virtual = true, ended: string | null = null, first: Error | null = null, cutBefore: Cut | null = null, installed = "", cleansItselfAt: string | null = null, leftBehind: Record<string, unknown> | null = null, before: Other[] | null = null, after: Other[] | null = null, mine: string | null = null;

  const closed = async (): Promise<void> => { const at = mine; mine = null; if (at) await m.adb(["forward", "--remove", at]).catch(() => {}); };
  const one = async (x: Program, later: number, phases: Phase[]): Promise<void> => {
    const phase = into(phases, true), o = { key: randomBytes(16).toString("hex"), name: `visit-${randomBytes(8).toString("hex")}` };
    // A machine that was started again has forgotten that it has to clean itself.
    if (!(await sh(WATCHING)).includes("watching")) { const e = new Error("the machine was started again"); stop.abort(e); throw e; }
    await sh(`${TAKE_ENGINE}; rm -rf ${FOLDER}/engine; mkdir -p ${FOLDER}/engine`); await m.adb(["push", ...paths(x), `${FOLDER}/engine/`], 120_000);
    // What arrived is what runs. The files here may have changed since the plan was checked.
    const there = await sh(`cd ${FOLDER}/engine && sha256sum * && echo files && ls -A`, 120_000), arrived = sums(there), names = (there.split(/^files$/m)[1] ?? "").trim().split(/\s+/).sort();
    if (names.join() !== Object.keys(x.files).sort().join() || names.some((f) => arrived[f] !== x.files[f])) throw new Error("the program that arrived is not the one of the plan");
    const room = Math.ceil(size / 2 ** 20) + STOPS.contextMb + STOPS.freeMemoryMb, free = (await look()).state.freeMemoryMb; if (free === "unmeasured" || free < room) throw new Error(`${room} MB of memory are needed, ${free} MB are free`);
    let ours: Ours = { ...o, port: -1 };
    await phase("load", async () => {
      const from = performance.now(); engine = m.hold(["shell", `chmod 700 ${FOLDER}/engine/${PROGRAM}; echo $$ > ${FOLDER}/pid; LD_LIBRARY_PATH=${FOLDER}/engine LLAMA_API_KEY=${o.key} exec ${FOLDER}/engine/${PROGRAM} -m ${FOLDER}/model.gguf --alias ${o.name} --host 127.0.0.1 --port ${PORT} --parallel ${AT_ONCE} -c ${AT_ONCE * CONTEXT} -t ${w.threads} ${x.gpu ? "-ngl 99" : "--device none"} --cache-ram 0 --no-ui --offline --jinja > ${FOLDER}/log 2>&1`]);
      // A port that is free here. A fixed one could take the place of somebody else's, or be taken.
      const port = Number((await m.adb(["forward", "tcp:0", `tcp:${PORT}`])).trim()); if (!Number.isInteger(port) || port < 1024 || port > 65_535) throw new Error("adb gave no port"); mine = `tcp:${port}`; ours = { ...o, port };
      for (;;) { if (stop.signal.aborted || ended_() || performance.now() - from > 300_000) throw new Error(`the engine does not start: ${(await sh(`tail -c 400 ${FOLDER}/log`)).trim()}`); if (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false)) break; await wait(200); }
      const loadMs = Math.round(performance.now() - from); if (ended_()) throw new Error("the program that was started has ended, and another one answers"); await ask(ours, 8, stop.signal); return { loadMs };
    });
    await phase("one at a time", async () => { const answers = []; for (let i = 0; i < 5; i++) answers.push(await ask(ours, ANSWER, stop.signal)); return { answers }; });
    for (const n of [2, AT_ONCE]) await phase(`${n} at once`, async () => { const from = performance.now(), answers = await Promise.all(Array.from({ length: n }, () => ask(ours, ANSWER, stop.signal))); return { answers, perSecTogether: together(answers, (performance.now() - from) / 1000) }; });
    // The minutes that are planned, but the programs that follow need theirs, and taking everything away needs time too.
    const long = Math.min(w.longMinutes, Math.floor((left() / 60_000 - AWAY_MINUTES - later * SHORT_MINUTES) / (later + 1)));
    if (long >= 1) await phase(`${long} minutes without a pause`, async () => {
      const answers: Answer[] = [], perMinute: number[] = [], end = Date.now() + long * 60_000;
      for (let minute = Date.now(), n = answers.length; Date.now() < end; ) { answers.push(await ask(ours, ANSWER, stop.signal)); if (Date.now() - minute >= 60_000) { perMinute.push(round(median(answers.slice(n).map((a) => a.perSec)) as number)); log(`    ${perMinute.at(-1)} tokens a second`); minute = Date.now(); n = answers.length; } }
      return { answers, perMinute, perSecTogether: together(answers, (Date.now() - end) / 1000 + long * 60) };
    });
  };
  /** What the finished phases say about the speed, and what all of them say about the heat, also the one that was cut. */
  const numbers = (x: Program, phases: Phase[], cut: Cut | null, failed?: string): Record<string, unknown> & { phases: Phase[] } => {
    const single = phases.find((p) => p.name === "one at a time")?.answers ?? [], endless = phases.find((p) => p.perMinute), steady = endless?.perMinute ?? [], both: readonly Cut[] = cut ? [...phases, cut] : phases, s = worst(both.map((p) => p.state)), sum = (of: (p: Cut) => number | Unmeasured | undefined): number | Unmeasured => most(both.map((p) => of(p) ?? "unmeasured"), (...n) => round(n.reduce((a, b) => a + b, 0)));
    return {
      ...about(x, phases, cut, failed), ...(failed === undefined ? {} : { failed, cut }), promptTokens: single[0]?.promptTokens ?? "unmeasured", loadMs: phases.find((p) => p.loadMs !== undefined)?.loadMs ?? "unmeasured", loadedFrom: "memory: the file was sent just before, so this is not the time after switching on", firstWordMs: median(single.map((a) => a.firstMs)), tokensPerSec: median(single.map((a) => a.perSec)),
      atOnce: Object.fromEntries(phases.filter((p) => p.perSecTogether && !p.perMinute).map((p) => [p.name, p.perSecTogether])), steady: { first: steady[0] ?? "unmeasured", last: steady.at(-1) ?? "unmeasured" },
      // A job here is one short question with an answer of 128 tokens, one after the other.
      jobsPerHour: endless ? Math.floor((endless.perSecTogether! * 3600) / ANSWER) : "unmeasured", jobsPerKwh: "unmeasured", engineMemoryMb: s.engineMemoryMb, hottestC: s.hottestC, secondsFrom90: sum((p) => p.secondsFrom90), secondsFrom95: sum((p) => p.secondsFrom95), slowedDownByHeat: both.filter((p) => p.note).map((p) => p.name), heat: s.heat, phases,
    };
  };
  const forSales = (x: Program, phases: readonly Phase[], cut: Cut | null, failed: string | undefined, as: ReturnType<typeof installedAs>): string => {
    const why = failed === undefined ? "" : `. It ended early: ${failed}${cut ? `. Without a number: ${cut.name}` : ""}`;
    if (!phases.length) return `no: nothing was measured${why}`; if (virtual) return "no: a virtual device"; if (!phases.some((p) => p.name === "one at a time")) return `no: no speed was measured${why}`; if (phases.some((p) => p.others === "unmeasured")) return "no: nobody could see whether another AI program was running";
    if (phases.some((p) => Array.isArray(p.others) && p.others.some((o) => o.engine || o.cpuSec > 1))) return "no: another AI program was running";
    const slow = phases.filter((p) => p.note).map((p) => p.name), notes = `${slow.length ? `. ${SLOWED}: ${slow.join(", ")}` : ""}${why}`;
    if (x.role !== "in-the-image") return `only after the image contains this program${notes}`;
    if (!as) return "no: this machine has no AI app with files that can be read"; const no = [...as.other.map((n) => `another ${n}`), ...as.notThere.map((n) => `no ${n}`), ...as.more.map((n) => `also ${n}`)]; if (no.length) return `no: the app of this machine has ${no.join(", ")}`;
    return `only with its settings beside it (${AT_ONCE} questions share ${AT_ONCE * CONTEXT} tokens, ${w.threads} threads, ${x.gpu ? "graphics" : "no graphics"}); the app may use others${notes}`;
  };
  const about = (x: Program, phases: readonly Phase[] = [], cut: Cut | null = null, failed?: string): Record<string, unknown> => { const as = installedAs(x.files, installed); return { name: x.name, commit: x.commit, role: x.role, gpu: x.gpu, files: x.files, onTheMachine: as ?? "no AI app with files that can be read", forSales: forSales(x, phases, cut, failed, as) }; };
  const names = (l: readonly Other[]): string[] => l.map((o) => o.name);
  const table = (): Table => ({
    schemaVersion: "awai.model-measurement.v4", run: how.run ? { id: how.run.id, deviceId: how.run.deviceId, planSha256: how.run.planSha256 } : null, at: new Date(began).toISOString(), minutes: round((Date.now() - began) / 60_000), /** The phase before the programs that was cut. */ cut: cutBefore, /** From the first look to the last, also while files were sent. */ wholeVisit: { state: worst(seen.map((s) => s.state)), secondsFrom90: warmFor(seen, STOPS.warmC), secondsFrom95: warmFor(seen, STOPS.slowC) }, planned: { idleMinutes: w.idleMinutes, longMinutes: w.longMinutes, heatSensor: w.heatSensor }, ended, leftBehind, machine,
    otherPrograms: { before: before ? names(before) : "unmeasured", after: after ? names(after) : "unmeasured", ended: before && after ? names(before.filter((b) => !after!.some((x) => x.pid === b.pid))) : "unmeasured" },
    model: { file: basename(w.model.file), bytes: size, sha256: w.model.sha256 }, settings: { threads: w.threads, questionsAtOnce: AT_ONCE, contextTokensEach: CONTEXT, answerTokens: ANSWER }, phases: all, programs,
  });

  let watch: Promise<void> | undefined, touched = false;
  try {
    const [product, fingerprint, hardware, cpu, cores, guest, disk] = (await sh("getprop ro.product.model; getprop ro.build.fingerprint; getprop ro.hardware; echo $(grep -m1 'model name' /proc/cpuinfo); nproc; grep -c -w hypervisor /proc/cpuinfo; df -k /data/local/tmp | tail -1")).trim().split("\n"), freeMb = Number(disk!.trim().split(/\s+/)[3]) / 1024;
    // Only a registered machine is a real one, and not when its processor says that it is a guest.
    virtual = how.run?.class !== "device" || hardware === "cutf_cvm" || guest!.trim() !== "0"; machine = { product, fingerprint, cpu: cpu?.split(":")[1]?.trim() || "unmeasured", cores: num(cores), virtual };
    if (!(freeMb >= needMb)) throw new Error(`${needMb} MB of storage are needed, ${Math.round(freeMb)} MB are free`);
    if ((await sh(WATCHING)).includes("watching")) throw new Error("another visit is measuring this machine");
    await guard(); before = seen[0]!.others; if (before?.length) log(`other AI programs are running: ${names(before).join(", ")}`);
    if (!virtual && w.heatSensor && seen[0]!.state.heat === "unmeasured") throw new Error("this machine does not say how hot it is. A plan with --no-heat-sensor has a shorter long phase");
    installed = await sh(INSTALLED, 120_000).catch(() => "");
    if (stop.signal.aborted) throw stop.signal.reason;
    log("put the model there"); touched = true;
    await sh(`${TAKE_AWAY}; mkdir -p ${FOLDER}; ${WATCH}`, 60_000); const cleans = Date.now() + (MAX_MINUTES + 2) * 60_000; if (!(await sh(`sleep 1; ${WATCHING}`)).includes("watching")) throw new Error("the machine would not clean itself"); cleansItselfAt = new Date(cleans).toISOString();
    watch = watching(); await m.adb(["push", w.model.file, `${FOLDER}/model.gguf`], Math.min(left(), 15 * 60_000));
    if ((await sh(`sha256sum ${FOLDER}/model.gguf`, 300_000)).split(" ")[0] !== w.model.sha256) throw new Error("the model did not arrive as it was sent");
    await into(all)("idle", async () => { await wait(w.idleMinutes * 60_000, undefined, { signal: stop.signal }); return {}; });
    for (const [i, x] of w.programs.entries()) {
      log(x.name);
      if (i && left() < (SHORT_MINUTES + AWAY_MINUTES) * 60_000) { programs.push(numbers(x, [], null, "not started: no time was left")); continue; }
      if (i) await wait(how.restMs ?? 30_000, undefined, { signal: stop.signal });
      // One program that does not run, a trial with the GPU for example, must not take the numbers of the others with it.
      const phases: Phase[] = []; doing = null;
      try { await one(x, w.programs.length - 1 - i, phases).finally(closed); programs.push(numbers(x, phases, null)); } catch (e) {
        const why = stop.signal.aborted ? (stop.signal.reason as Error).message : (e as Error).message, cut = cutNow(); programs.push(numbers(x, phases, cut, why));
        if (stop.signal.aborted) throw e; first ??= e as Error; log(`  ${why}`);
      }
    }
  } catch (e) { first = stop.signal.aborted ? new Error(`stopped: ${(stop.signal.reason as Error).message}`) : e as Error; ended = first.message; log(ended); cutBefore = cutNow(); for (const x of w.programs.slice(programs.length)) programs.push(numbers(x, [], null, `not started: ${ended}`)); } finally {
    clearTimeout(timer); over.abort(); await watch;
    if (touched) {
      log("take everything away"); const from = Date.now(); let gone = "";
      // A line that is gone may come back. Until then the model lies there.
      for (;;) { gone = await sh(TAKE_AWAY, 120_000).catch((e: Error) => e.message); if (gone.trim() === "looked" || Date.now() - from >= (how.awayMs ?? 120_000)) break; await wait(Math.min(5000, (how.awayMs ?? 120_000) / 10)); }
      engine?.kill();
      after = await look().then((s) => s.others, () => null);
      // Whoever asks for the measuring has to know that something is still there, more than anything else.
      if (gone.trim() !== "looked") leftBehind = { what: gone.trim(), since: new Date().toISOString(), cleansItselfAt, but: "not when the machine is switched off or started again before that; then the folder stays. While it sleeps, the time may stand still", folder: FOLDER };
    }
    log("If somebody stopped the AI of this machine for the visit, it has to be started again by hand now.");
    if (leftBehind) throw new NotTakenAway(String(leftBehind.what), table());
  }
  if (first && !programs.some((p) => p.phases.length)) throw new Ended(first.message, table());
  return table();
}

/** Puts the readings of a power meter into the phases they were taken in. They have to cover the phase from its start to its end, or it was not measured. Each one counts for the time until the next. */
export function withWatts(t: Table, readings: string, meterAheadMs: number): Table {
  const GAP = 10_000, l = readings.split(/\r?\n/).map((x) => /^\s*(\d{4}-\d\d-\d\dT[\d:.]+Z)\s*,\s*(\d+(?:\.\d+)?)\s*$/.exec(x)).filter((x) => x !== null).map((x) => ({ at: Date.parse(x[1]!) - meterAheadMs, watts: Number(x[2]) })).sort((a, b) => a.at - b.at);
  const fill = (p: Phase): Phase => { const from = Date.parse(p.from), to = Date.parse(p.to), in_ = l.filter((x) => x.at >= from && x.at <= to), times = [from, ...in_.map((x) => x.at), to]; return { ...p, watts: in_.length < 3 || times.some((x, i) => i > 0 && x - times[i - 1]! > GAP) ? "unmeasured" : round(in_.reduce((n, x, i) => n + x.watts * ((in_[i + 1]?.at ?? to) - (i ? x.at : from)), 0) / (to - from)) }; };
  return { ...t, power: { readings: l.length, sha256: createHash("sha256").update(readings).digest("hex"), meterAheadMs }, phases: t.phases.map(fill), programs: t.programs.map((g) => { const phases = g.phases.map(fill), w = phases.find((p) => p.perMinute)?.watts; return { ...g, phases, jobsPerKwh: typeof w === "number" && w > 0 && typeof g.jobsPerHour === "number" ? Math.floor(g.jobsPerHour / (w / 1000)) : "unmeasured" }; }) };
}

/** The run of the Action `measure-model` that is executing right now for this machine and this plan. Anything else is refused: a run that broke off stays "executing" for ever. */
export function thisRun(history: string, id: string, serial: string, planSha256: string, now = Date.now()): Run | string {
  const all = new Journal(history).objects(), r = all.get("DeviceActionRun")?.get(id); if (!r) return "there is no such run";
  if (r.actionName !== "procedure:measure-model" || r.state !== "executing" || r.mode !== "VALIDATE_AND_EXECUTE") return `the run is ${String(r.actionName)}, ${String(r.state)}`;
  const age = now - Date.parse(String(r.updatedAt)); if (!(age >= 0 && age <= 60_000)) return "the run did not start just now";
  const { target, params } = JSON.parse(String(r.parametersJson)) as { target?: { class?: string; serial?: string; deviceId?: string }; params?: Record<string, string> };
  if (target?.serial !== serial) return "the run is for another machine"; if (params?.["plan-sha256"] !== planSha256) return "the run is for another plan";
  if (target.class === "local-vm") return { id, class: "local-vm", deviceId: null, serialSha256: null, planSha256 };
  const s = target.class === "device" && target.deviceId ? String(all.get("Device")?.get(target.deviceId)?.serialSha256 ?? "") : ""; if (!/^[0-9a-f]{64}$/.test(s)) return "the machine is not registered with its serial number";
  return { id, class: "device", deviceId: target.deviceId!, serialSha256: s, planSha256 };
}
/** Why the machine that answers is not the one of the run, or null. */
export function notThisMachine(run: Run | null, hardware: string, serialNumber: string): string | null {
  if (run?.class === "device") return createHash("sha256").update(serialNumber).digest("hex") === run.serialSha256 ? null : "another machine answers at this address";
  return hardware === "cutf_cvm" ? null : `this is for a virtual device only, and the machine says "${hardware}". A real machine is measured through the Action measure-model of device-procedures.mts, as a registered device`;
}

if (import.meta.main) {
  const { values: a, positionals: [what] } = parseArgs({ allowPositionals: true, options: { adb: { type: "string" }, plan: { type: "string" }, model: { type: "string" }, program: { type: "string", multiple: true }, out: { type: "string" }, table: { type: "string" }, readings: { type: "string" }, "meter-ahead-ms": { type: "string" }, serial: { type: "string" }, run: { type: "string" }, history: { type: "string" }, long: { type: "string", default: "10" }, idle: { type: "string", default: "1" }, threads: { type: "string", default: "8" }, "no-heat-sensor": { type: "boolean", default: false } } });
  const need = (k: "adb" | "plan" | "model" | "out" | "table" | "readings" | "meter-ahead-ms" | "history"): string => { if (!a[k]) throw new Error(`--${k} is needed`); return a[k]; }, write = (t: object): void => writeFileSync(need("out"), `${JSON.stringify(t, null, 2)}\n`);
  if (what === "plan") {
    const p = await planOf({ model: need("model"), threads: Number(a.threads), longMinutes: Number(a.long), idleMinutes: Number(a.idle), heatSensor: !a["no-heat-sensor"], programs: (a.program ?? []).map((l) => { const [name = "", engine = "", commit = "", role = "", gpu] = l.split("|"); return { name, engine, commit, role: role as Program["role"], gpu: gpu === "gpu" }; }) }), no = await wrongWith(p);
    if (no.length) throw new Error(no.join("; ")); write(p); console.log(createHash("sha256").update(readFileSync(a.out!)).digest("hex"));
  } else if (what === "watts") {
    const ahead = Number(need("meter-ahead-ms")); if (!Number.isInteger(ahead)) throw new Error("--meter-ahead-ms is a whole number, 0 when the meter uses the clock of this computer");
    write(withWatts(JSON.parse(readFileSync(need("table"), "utf8")) as Table, readFileSync(need("readings"), "utf8"), ahead));
  } else if (what === "run") {
    const bytes = readFileSync(need("plan")), plan = JSON.parse(bytes.toString()) as Plan; need("out"); let run: Run | null = null;
    if (a.serial) {
      const r = thisRun(need("history"), a.run ?? "", a.serial, createHash("sha256").update(bytes).digest("hex")); if (typeof r === "string") throw new Error(`refused: ${r}`); run = r;
      try { writeFileSync(join(need("history"), `${run.id}.started`), new Date().toISOString(), { flag: "wx" }); } catch { throw new Error("refused: this run was started before"); }
    }
    const [program, ...first] = a.serial ? [process.env.AWAI_ADB ?? "adb", "-s", a.serial] : need("adb").split(" ");
    const m: Machine = {
      adb: (words, timeout = 30_000) => new Promise((ok, no) => { const c = execFile(program!, [...first, ...words], { encoding: "utf8", timeout, maxBuffer: 1 << 26 }, (e, out, err) => (e ? no(new Error(`adb ${words[0]}: ${err.trim().slice(-300) || e.message}`)) : ok(out))); c.stdin?.end(); }),
      hold: (words) => spawn(program!, [...first, ...words], { stdio: "ignore" }),
    };
    const [hardware = "", number = ""] = (await m.adb(["shell", "getprop ro.hardware; getprop ro.serialno"])).split("\n").map((l) => l.trim()), other = notThisMachine(run, hardware, number); if (other) throw new Error(`refused: ${other}`);
    const no = await wrongWith(plan); if (no.length) throw new Error(no.join("; "));
    const by = new AbortController(); for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, () => by.abort(new Error(s)));
    const t = await measure(m, plan, { signal: by.signal, run: run ?? undefined, log: (l) => console.log(new Date().toISOString().slice(11, 19), l) }).catch((e: unknown) => { if (e instanceof Ended) write(e.table); throw e; });
    write(t); console.log(JSON.stringify({ ...t, phases: undefined, programs: t.programs.map((p) => ({ ...p, files: undefined, phases: undefined })) }, null, 2));
    // A trial that does not run is a result too.
    if (t.ended !== null || t.programs.some((p) => p.failed && p.role !== "trial")) process.exitCode = 1;
  } else throw new Error("plan, run or watts");
}
