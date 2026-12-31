#!/usr/bin/env node
/**
 * Measures one model on one machine in less than 30 minutes, for the table of AWAI-4962: time to load, time to the first word,
 * words a second, how many can ask at once, memory and heat, and how the speed holds over a while. It needs no app: it puts the
 * engine and the model into one folder of the shell, and takes that folder away again, also when it is stopped or fails. If the
 * computer that measures disappears, the machine does the same by itself after 32 minutes.
 *
 *   node measure-model.mts --adb "<command that runs adb>" --engine <folder of build-engine.mts> --model <file.gguf> --out <table.json> [--long 10] [--idle 2] [--threads 8] [--gpu]
 *
 * This command is for a virtual device only and refuses every other one. A real machine is reached only through an Action of
 * `device-ops.mts`, which hands its own adb to {@link measure}. Numbers of a virtual device show that the measuring works; they say
 * nothing about a machine that is sold.
 *
 * Every phase has its start and end in UTC, so that the readings of a power meter can be put beside it. Without a meter, power stays "unmeasured".
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";

export const PROGRAM = "libawai_llama_server.so", FOLDER = "/data/local/tmp/awai-4962", PORT = 18962, MAX_MINUTES = 30;
export const STOPS = { heat: 3 /* "severe" of Android */, freeMemoryMb: 1024, freeDiskMb: 4096 } as const;
export type Unmeasured = "unmeasured";
export interface State { readonly heat: number | Unmeasured; readonly hottestC: number | Unmeasured; readonly freeMemoryMb: number | Unmeasured; readonly engineMemoryMb: number | Unmeasured }
export interface Answer { readonly firstMs: number; readonly tokens: number; readonly perSec: number; readonly seconds: number }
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
export interface Wanted { /** The folder with {@link PROGRAM} and its libraries. */ readonly engine: string; readonly model: string; readonly longMinutes: number; readonly idleMinutes: number; readonly threads: number; readonly gpu: boolean; /** Ends the measuring, and everything is taken away as always. */ readonly signal?: AbortSignal; readonly log?: (line: string) => void }

const LONG = "Write a long story about a fisherman in ten chapters of ten long sentences each. Do not shorten it.";
/** One question as a stream, so that the first word has a time of its own. */
async function ask(tokens: number, signal: AbortSignal, what = LONG): Promise<Answer> {
  const from = performance.now();
  const r = await fetch(`http://127.0.0.1:${PORT}/v1/chat/completions`, { method: "POST", signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]), body: JSON.stringify({ messages: [{ role: "user", content: what }], max_tokens: tokens, temperature: 0, stream: true, stream_options: { include_usage: true }, cache_prompt: false, ignore_eos: true, chat_template_kwargs: { enable_thinking: false } }) });
  if (!r.ok) throw new Error(`the engine said ${r.status}`);
  let first = -1, last = -1, n = 0, rest = "";
  const text = new TextDecoder();
  for await (const part of r.body!) {
    rest += text.decode(part, { stream: true });
    const lines = rest.split("\n"); rest = lines.pop()!;
    for (const l of lines) {
      if (!l.startsWith("data: {")) continue;
      const d = JSON.parse(l.slice(6)) as { choices?: { delta?: { content?: string } }[]; usage?: { completion_tokens: number } };
      if (d.choices?.[0]?.delta?.content) { last = performance.now(); if (first < 0) first = last; }
      if (d.usage) n = d.usage.completion_tokens;
    }
  }
  if (first < 0 || n < 2) throw new Error("no answer");
  // The first word comes with the reading of the question, so the speed counts from there on.
  return { firstMs: Math.round(first - from), tokens: n, perSec: round((n - 1) / ((last - first) / 1000)), seconds: round((last - from) / 1000, 2) };
}
const sha256 = (f: string): Promise<string> => new Promise((ok, no) => { const h = createHash("sha256"); createReadStream(f).on("data", (d) => h.update(d)).on("error", no).on("end", () => ok(h.digest("hex"))); });

export async function measure(m: Machine, w: Wanted): Promise<Record<string, unknown>> {
  const log = w.log ?? (() => {}), began = Date.now(), sh = (c: string, ms = 30_000): Promise<string> => m.adb(["shell", c], ms), stop = new AbortController(), phases: Phase[] = [];
  const left = (): number => MAX_MINUTES * 60_000 - (Date.now() - began), timer = setTimeout(() => stop.abort(new Error(`more than ${MAX_MINUTES} minutes`)), MAX_MINUTES * 60_000);
  const told = (): void => stop.abort(w.signal!.reason); if (w.signal?.aborted) told(); else w.signal?.addEventListener("abort", told, { once: true });
  const look = async (): Promise<State> => stateOf(await sh(`dumpsys thermalservice; cat /proc/meminfo; ${OURS("pid")}; [ -n "$p" ] && cat /proc/$p/status; true`));
  const guard = async (): Promise<State> => { const s = await look(), why = stopFor(s) ?? (stop.signal.aborted ? (stop.signal.reason as Error).message : null); if (why) { stop.abort(new Error(why)); throw new Error(why); } return s; };
  const phase = async (name: string, run: () => Promise<Partial<Phase>>): Promise<void> => { log(name); await guard(); const from = new Date().toISOString(), more = await run(), to = new Date().toISOString(); phases.push({ name, from, to, watts: "unmeasured", state: await guard(), ...more }); };
  const together = (l: readonly Answer[], seconds: number): number => round(l.reduce((n, a) => n + a.tokens, 0) / seconds);
  const parts = readdirSync(w.engine).filter((f) => f.endsWith(".so")).sort(), size = statSync(w.model).size, needMb = Math.ceil((size + parts.reduce((n, f) => n + statSync(join(w.engine, f)).size, 0)) / 2 ** 20) + STOPS.freeDiskMb;
  if (!parts.includes(PROGRAM)) throw new Error(`${PROGRAM} is not in ${w.engine}`);
  let engine: ChildProcess | undefined;
  try {
    const about = await sh("getprop ro.product.model; getprop ro.build.fingerprint; getprop ro.hardware; grep -m1 'model name' /proc/cpuinfo; nproc; df -k /data/local/tmp | tail -1"), [product, fingerprint, hardware, cpu, cores, disk] = about.trim().split("\n"), freeMb = Number(disk!.trim().split(/\s+/)[3]) / 1024;
    if (!(freeMb >= needMb)) throw new Error(`${needMb} MB of storage are needed, ${Math.round(freeMb)} MB are free`);
    await guard();
    log("put the engine and the model there");
    await sh(`${TAKE_AWAY}; mkdir -p ${FOLDER}/engine; ${WATCH}`, 60_000); await m.adb(["push", ...parts.map((f) => join(w.engine, f)), `${FOLDER}/engine/`], 120_000); await m.adb(["push", w.model, `${FOLDER}/model.gguf`], Math.min(left(), 15 * 60_000));
    const [there, here] = [(await sh(`sha256sum ${FOLDER}/model.gguf`, 300_000)).split(" ")[0], await sha256(w.model)];
    if (there !== here) throw new Error("the model did not arrive as it was sent");
    await phase("idle", async () => { await wait(w.idleMinutes * 60_000, undefined, { signal: stop.signal }); return {}; });
    let loadMs = -1;
    await phase("load", async () => {
      const from = performance.now();
      engine = m.hold(["shell", `chmod 700 ${FOLDER}/engine/${PROGRAM}; echo $$ > ${FOLDER}/pid; LD_LIBRARY_PATH=${FOLDER}/engine exec ${FOLDER}/engine/${PROGRAM} -m ${FOLDER}/model.gguf --host 127.0.0.1 --port ${PORT} --parallel 4 -c 16384 -t ${w.threads} ${w.gpu ? "-ngl 99" : "--device none"} --cache-ram 0 --no-ui --offline --jinja > ${FOLDER}/log 2>&1`]);
      await m.adb(["forward", `tcp:${PORT}`, `tcp:${PORT}`]);
      for (;;) { if (stop.signal.aborted || engine.exitCode !== null || performance.now() - from > 300_000) throw new Error(`the engine does not start: ${(await sh(`tail -c 400 ${FOLDER}/log`)).trim()}`); if (await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false)) break; await wait(200); }
      loadMs = Math.round(performance.now() - from); await ask(8, stop.signal); return {};
    });
    await phase("one at a time", async () => { const answers = []; for (let i = 0; i < 5; i++) answers.push(await ask(128, stop.signal)); return { answers }; });
    for (const n of [2, 4]) await phase(`${n} at once`, async () => { const from = performance.now(), answers = await Promise.all(Array.from({ length: n }, () => ask(128, stop.signal))); return { answers, perSecTogether: together(answers, (performance.now() - from) / 1000) }; });
    // The minutes that are planned, but never into the last three: taking everything away needs time too.
    const long = Math.min(w.longMinutes, Math.floor(left() / 60_000) - 3);
    if (long >= 1) await phase(`${long} minutes without a pause`, async () => {
      const answers: Answer[] = [], perMinute: number[] = [], end = Date.now() + long * 60_000;
      for (let minute = Date.now(), n = answers.length; Date.now() < end; ) { answers.push(await ask(128, stop.signal)); if (Date.now() - minute >= 60_000) { perMinute.push(median(answers.slice(n).map((a) => a.perSec)) as number); log(`  ${perMinute.at(-1)} tokens a second`); minute = Date.now(); n = answers.length; await guard(); } }
      return { answers, perMinute, perSecTogether: together(answers, (Date.now() - end) / 1000 + long * 60) };
    });
    const single = phases.find((p) => p.name === "one at a time")!.answers!, endless = phases.find((p) => p.perMinute), steady = endless?.perMinute ?? [], most = (of: (s: State) => number | Unmeasured): number | Unmeasured => { const l = phases.map((p) => of(p.state)).filter((n) => n !== "unmeasured"); return l.length ? Math.max(...l) : "unmeasured"; };
    return {
      schemaVersion: "awai.model-measurement.v1", at: new Date(began).toISOString(), minutes: round((Date.now() - began) / 60_000),
      machine: { product, fingerprint, cpu: cpu?.split(":")[1]?.trim() ?? "unmeasured", cores: num(cores), virtual: hardware === "cutf_cvm" }, countsForSales: false,
      model: { file: basename(w.model), bytes: size, sha256: here }, engine: { files: Object.fromEntries(await Promise.all(parts.map(async (f) => [f, await sha256(join(w.engine, f))]))), threads: w.threads, gpu: w.gpu },
      loadMs, firstWordMs: median(single.map((a) => a.firstMs)), tokensPerSec: median(single.map((a) => a.perSec)),
      atOnce: Object.fromEntries(phases.filter((p) => p.perSecTogether && !p.perMinute).map((p) => [p.name, p.perSecTogether])), steady: { first: steady[0] ?? "unmeasured", last: steady.at(-1) ?? "unmeasured" },
      // A job here is one short question with an answer of 128 tokens, one after the other.
      jobsPerHour: endless ? Math.floor((endless.perSecTogether! * 3600) / 128) : "unmeasured", engineMemoryMb: most((s) => s.engineMemoryMb), hottestC: most((s) => s.hottestC), heat: most((s) => s.heat),
      watts: "unmeasured", phases,
    };
  } catch (e) {
    const why = stop.signal.aborted ? new Error(`stopped: ${(stop.signal.reason as Error).message}`) : e as Error; log(why.message); throw why;
  } finally {
    clearTimeout(timer); log("take everything away");
    const gone = await sh(TAKE_AWAY, 120_000).catch((e: Error) => e.message); engine?.kill();
    await m.adb(["forward", "--remove", `tcp:${PORT}`]).catch(() => {});
    // Whoever asks for the measuring has to know that something is still there, more than anything else.
    if (gone.trim() !== "looked") throw new Error(`NOT taken away from the machine: ${gone.trim()}`);
  }
}

if (import.meta.main) {
  const { values: a } = parseArgs({ options: { adb: { type: "string" }, engine: { type: "string" }, model: { type: "string" }, out: { type: "string" }, long: { type: "string", default: "10" }, idle: { type: "string", default: "2" }, threads: { type: "string", default: "8" }, gpu: { type: "boolean", default: false } } });
  if (!a.adb || !a.engine || !a.model || !a.out) throw new Error("--adb, --engine, --model and --out are needed");
  const [program, ...first] = a.adb.split(" ");
  const m: Machine = {
    adb: (words, timeout = 30_000) => new Promise((ok, no) => { const c = execFile(program!, [...first, ...words], { encoding: "utf8", timeout, maxBuffer: 1 << 26 }, (e, out, err) => (e ? no(new Error(`adb ${words[0]}: ${err.trim().slice(-300) || e.message}`)) : ok(out))); c.stdin?.end(); }),
    hold: (words) => spawn(program!, [...first, ...words], { stdio: "ignore" }),
  };
  const hardware = (await m.adb(["shell", "getprop ro.hardware"])).trim();
  if (hardware !== "cutf_cvm") throw new Error(`this command is for a virtual device only, and --adb leads to "${hardware}". A real machine is measured through an Action of device-ops.mts`);
  const by = new AbortController(); for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, () => by.abort(new Error(s)));
  const t = await measure(m, { signal: by.signal, engine: a.engine, model: a.model, longMinutes: Number(a.long), idleMinutes: Number(a.idle), threads: Number(a.threads), gpu: a.gpu, log: (l) => console.log(new Date().toISOString().slice(11, 19), l) });
  writeFileSync(a.out, `${JSON.stringify(t, null, 2)}\n`);
  const { phases: _p, ...short } = t; console.log(JSON.stringify(short, null, 2));
}
