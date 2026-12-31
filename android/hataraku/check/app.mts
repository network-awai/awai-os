/**
 * Checks the app on a virtual device: what only Android can show (AWAI-4961). The rules of the loop are checked without it
 * by test/loop.mts. A virtual device only: it switches the device off hard, fills its disk and sets a PIN.
 *
 * Root for adb has to be switched on in the developer options once.
 *
 *   node android/hataraku/check/app.mts --apex <checkout of network-awai-apex> --adb "<command that runs adb>" --power "<command that cuts it>" --keys <folder of the desk> [--only text] [--out record.json]
 *
 * The desk is a new one each time, so the app starts without the agreement of the last time.
 * The app is a --debug build with the network.json of that folder, and its model file is in place. The mailbox and the desk run
 * here, the money is test units on Anvil. The device reaches the mailbox through `adb reverse` to port 18961 of adb's host.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values: a } = parseArgs({ options: { apex: { type: "string" }, adb: { type: "string" }, keys: { type: "string" }, power: { type: "string" }, only: { type: "string" }, out: { type: "string" } } });
const apex = resolve(a.apex!), { Desk, buy } = await import(join(apex, "ontology/lib/agent-server-desk.mts")), { anvilChain, readKeys } = await import(join(apex, "ontology/scripts/agent-server-desk.mts")), { LOOP_POLICY } = await import(join(apex, "ontology/otehon/ai-server-loop.mts"));
const { createMailbox, MAX_BODY } = await import("../../../deploy/awai-mailbox/mailbox.mts"), { serve } = await import("../../../deploy/topic-node/http.mts");
const PORT = 18961, APP = "network.awai.hataraku", DATA = `/data/user_de/0/${APP}/files`, PIN = "4961", wait = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));
const adb = (...x: string[]): string => { const [p, ...r] = a.adb!.split(" "), o = spawnSync(p!, [...r, ...x], { encoding: "utf8", timeout: 60_000 }); return o.stdout + (o.status ? o.stderr : ""); };
/** Runs a script as root on the device. It goes in as a file, so nothing on the way changes its quotes. */
const sh = (script: string): Promise<string> => new Promise((ok) => { const [p, ...r] = a.adb!.split(" "), c = spawn(p!, [...r, "shell", "sh"]); let o = ""; c.stdout.on("data", (d) => { o += d; }); c.stderr.on("data", (d) => { o += d; }); const t = setTimeout(() => c.kill(), 60_000); c.on("close", () => { clearTimeout(t); ok(o); }); c.stdin.on("error", () => undefined); c.stdin.end(`${script}\nexit\n`); });
type Report = any;
const report = async (...command: string[]): Promise<Report> => { const o = await sh(`dumpsys activity service ${APP}/.ServerService ${command.join(" ")}`), l = o.split("\n").map((x) => x.trim()).find((x) => x.startsWith("{")); return l ? JSON.parse(l) : null; };
const until = async <T>(what: string, f: () => Promise<T> | T, sec: number): Promise<NonNullable<T>> => { let last: unknown; for (const end = Date.now() + sec * 1000; Date.now() < end; await wait(700)) { try { const v = await f(); if (v) return v as NonNullable<T>; } catch (e) { last = e; } } throw new Error(`waited in vain for: ${what} ${last ?? ""} ${JSON.stringify(await report())}`); };
const ask = (port = 18900, extra = ""): Promise<string> => sh(`curl -s -m 60 -w ' %{http_code}' ${extra} http://127.0.0.1:${port}/v1/chat/completions -d '{"messages":[{"role":"user","content":"What is the capital of Japan? One word."}],"max_tokens":16,"temperature":0,"chat_template_kwargs":{"enable_thinking":false}}'`);

// It sets a PIN, fills the disk and cuts the power. That must never reach a computer somebody uses.
const hardware = adb("shell", "getprop", "ro.hardware").trim();
if (hardware !== "cutf_cvm") throw new Error(`this check is for a virtual device (Cuttlefish) only, and --adb leads to "${hardware}"`);

const { origin, loop, keys } = readKeys(a.keys!), chain = await anvilChain(), stop = new AbortController(), mailbox = createMailbox(), http = serve(mailbox, { port: PORT, maxBody: MAX_BODY + 1 });
const desk = new Desk(origin, loop, keys, chain, LOOP_POLICY), notes: Record<string, unknown> = {};
const line = (on: boolean): void => { adb("reverse", ...(on ? [`tcp:${PORT}`, `tcp:${PORT}`] : ["--remove", `tcp:${PORT}`])); };
const booted = (): Promise<unknown> => until("the device after its start", async () => (await sh("getprop sys.boot_completed")).trim() === "1", 120);
/** The power goes in the middle of everything, and comes back. */
const cut = async (): Promise<void> => {
  const id = async (): Promise<string> => (await sh("cat /proc/sys/kernel/random/boot_id")).trim(), was = await id(), [p, ...r] = a.power!.split(" ");
  assert.equal(spawnSync(p!, r, { stdio: "ignore", timeout: 90_000 }).status, 0, "the power cut");
  await until("a new start", async () => { const n = await id(); return /^[0-9a-f-]{36}$/.test(n) && n !== was; }, 120);
  adb("root"); await until("root", async () => (await sh("id -u")).trim() === "0", 30);
};
const unlock = (): Promise<string> => sh(`input keyevent KEYCODE_WAKEUP; sleep 1; wm dismiss-keyguard; sleep 1; input text ${PIN}; input keyevent KEYCODE_ENTER; sleep 2`);
/** Locks and opens again, because the owner's key works for 30 seconds after that only. */
const present = (): Promise<string> => sh(`input keyevent KEYCODE_SLEEP; sleep 1; input keyevent KEYCODE_WAKEUP; sleep 1; wm dismiss-keyguard; sleep 1; input text ${PIN}; input keyevent KEYCODE_ENTER; sleep 1`);
const serving = (r: Report): boolean => Boolean(r && !r.lending.against.length && r.lending.line && desk.ledger.state.units[r.lending.unit]?.status === "serving" && desk.machines.get(r.lending.unit)?.offer);
const lend = async (): Promise<string> => { let r = await report(); if (!serving(r)) { if (["new", "stopped"].includes(r.lending.run)) { await present(); r = await report("agree"); assert.equal(r.error, null, r.error); } r = await until("the machine to take jobs", async () => { const x = await report(); return serving(x) && x; }, 90); } return r.lending.unit; };
const job = (unit: string, tokens = 48, more: object = {}): Promise<any> => buy(desk, unit, [{ role: "user", content: "Write a long story about a fisherman in ten chapters of ten long sentences each. Do not shorten it." }], { maxTokens: tokens, timeoutSec: 240, ...more });

const tests: Record<string, () => Promise<void>> = {
  "after the power comes on, its own programs are answered without a press and before the lock is opened": async () => {
    await cut();
    const r = await until("the first answer", async () => { const x = await report(); return x?.own.engine?.ready && x; }, 180), o = await ask();
    assert.match(o, /Tokyo.* 200$/s); assert.equal((await sh("am get-started-user-state 0")).trim(), "RUNNING_LOCKED", "the lock is still closed");
    notes.ownAfterPowerOn = { firstAnswerMs: r.own.engine.firstAnswerMs, gpuLayers: r.own.engine.gpuLayers, cpu: r.cpu };
    await booted(); await unlock();
  },
  "the door is on 127.0.0.1 only, and refuses web pages": async () => {
    const open = (await sh("cat /proc/net/tcp /proc/net/tcp6 | grep -i ':49D4 ' | grep ' 0A '")).trim().split("\n");
    assert.equal(open.length, 1); assert.match(open[0]!, /(0100007F|0000000000000000FFFF00000100007F):49D4 /);
    assert.match(await ask(18900, "-H 'Origin: https://example.com'"), / 403$/);
    assert.match(await ask(18900, "-H 'Host: example.com:18900'"), / 403$/);
  },
  "nobody can agree for the owner without opening the screen lock": async () => {
    if (!["new", "stopped"].includes((await report()).lending.run)) assert.equal((await report("withdraw")).error, null);
    await sh("input keyevent KEYCODE_SLEEP"); await wait(32_000);
    const r = await report("agree"); assert.match(r.error, /UserNotAuthenticated/); assert.ok(["new", "stopped"].includes(r.lending.run));
  },
  "a paid job, and the owner's own question goes first": async () => {
    const unit = await lend(), before = (await report()).lending.tally?.jobs ?? 0, d = await job(unit);
    assert.deepEqual(d.settled, []); assert.ok(d.evidence.tokensOut > 0); assert.equal((await report()).lending.tally.jobs, before + 1);
    const long = job(unit, 900); await until("the job to run", async () => (await report()).lending.working === 1, 60); await wait(1500);
    const from = Date.now(), mine = await ask(); assert.match(mine, /Tokyo.* 200$/s); notes.ownWhileAJobRuns = { ms: Date.now() - from };
    assert.equal((await report()).lending.working, 1, "the job waits and is not lost"); assert.deepEqual((await long).settled, []);
    notes.job = { evidence: d.evidence, seconds: d.seconds };
    await until("the payout", () => desk.ledger.state.units[unit]!.balance === 0, 60);
  },
  "the power goes in the middle of a job": async () => {
    const unit = await lend(), d = job(unit, 900); await until("the job to run", async () => (await report()).lending.working === 1, 60);
    await cut(); await until("the line again", async () => { line(true); return (await report())?.lending.line; }, 150);
    assert.deepEqual((await d).settled, []); assert.equal(desk.log.filter((l: any) => l.record === "receipt" && !l.reasons.length).length, new Set(desk.log.filter((l: any) => l.record === "receipt" && !l.reasons.length).map((l: any) => l.job ?? l)).size);
    await booted(); await unlock();
  },
  "the line is cut in the middle of a job": async () => {
    const unit = await lend(), d = job(unit, 300); await until("the job to run", async () => (await report()).lending.working === 1, 60);
    line(false); await sh("sleep 20"); line(true); assert.deepEqual((await d).settled, []);
  },
  "a wrong model file and none": async () => {
    await lend(); const f = `${DATA}/models/Qwen3-0.6B-Q8_0.gguf`;
    await sh(`mv ${f} ${DATA}/kept; echo wrong > ${f}; chown $(stat -c %u ${DATA}) ${f}`);
    await until("the wrong file to be seen", async () => (await report()).model.problem === "wrong-model-file", 60);
    let r = await report(); assert.ok(r.lending.against.includes("wrong-model-file")); assert.match(await ask(), /wrong-model-file.* 503$/s);
    await sh(`rm ${f}`); await until("no file to be seen", async () => (await report()).model.problem === "no-model-file", 60); assert.match(await ask(), /no-model-file.* 503$/s);
    await sh(`mv ${DATA}/kept ${f}`); r = await until("the good file", async () => { const x = await report(); return x.own.engine?.ready && serving(x) && x; }, 120);
  },
  "the disk is full": async () => {
    await lend(); await sh(`n=$(df -k /data | tail -1 | awk '{print $4}'); fallocate -l $((n - 20000))k /data/local/tmp/awai-4961-fill`); // in kilobytes: this shell counts in 32 bits
    try {
      const left = Number((await sh("df -k /data | tail -1 | awk '{print $4}'")).trim()); assert.ok(left < 60_000, `the disk was not filled: ${left} kB left`);
      const r = await report(); assert.ok(r.lending.against.includes("disk-full"), JSON.stringify(r.lending.against)); assert.match(await ask(), /Tokyo.* 200$/s, "own use needs no disk");
    }
    finally { await sh("rm -f /data/local/tmp/awai-4961-fill"); }
    await until("room again", async () => serving(await report()), 60);
  },
  "everything is stopped in the middle of a job while the disk takes nothing at all": async () => {
    const unit = await lend(), fill = "/data/local/tmp/awai-4961-fill", d = job(unit, 900, { timeoutSec: 60 }).then(() => "done", (e: Error) => e.message);
    await until("the job to run", async () => (await report()).lending.working === 1, 60);
    try {
      await sh(`n=$(df -k /data | tail -1 | awk '{print $4}'); fallocate -l $((n - 4000))k ${fill}; dd if=/dev/zero of=${fill}.2 bs=4096 2>/dev/null; true`);
      const r = await report("stop"); assert.equal(r.own.on, false); assert.equal(r.lending.run, "paused"); notes.stopOnAFullDisk = { stored: (await sh(`cat ${DATA}/state.json`)).includes('"run":"paused"') };
      await until("the door to close", async () => / 000$/.test(await ask()), 10); await until("the engines to end", async () => (await sh("pidof libawai_llama_server.so")).trim() === "", 10);
    } finally { await sh(`rm -f ${fill} ${fill}.2`); }
    await until("the stop on the disk", async () => { const s = await sh(`cat ${DATA}/state.json`); return s.includes('"run":"paused"') && s.includes('"own":"off"'); }, 30); assert.notEqual(await d, "done");
    await sh(`am start-foreground-service -n ${APP}/.ServerService; sleep 1`); await report("own", "on"); await sh(`am start-foreground-service -n ${APP}/.ServerService`); await until("own use again", async () => (await report())?.own.engine?.ready, 90); await report("withdraw");
  },
  "the owner takes the agreement back in the middle of a job": async () => {
    const unit = await lend(), d = job(unit, 900, { timeoutSec: 60 }).then(() => "done", (e: Error) => e.message); await until("the job to run", async () => (await report()).lending.working === 1, 60);
    const r = await report("withdraw"); assert.equal(r.error, null); assert.equal(r.lending.run, "stopped"); assert.notEqual(await d, "done");
    await until("the desk to know", () => desk.ledger.state.units[unit]!.status !== "serving", 60);
    await until("the engine for jobs to end", async () => (await report()).lending.engine === null, 30); assert.match(await ask(), /Tokyo.* 200$/s, "own use goes on");
  },
  "off stays off after the next start": async () => {
    await report("stop"); await until("the service to end", async () => (await report()) === null, 30); await cut(); await booted(); await wait(8000);
    assert.equal(await report(), null); assert.match(await ask(), / 000$/);
    await sh(`am start-foreground-service -n ${APP}/.ServerService; sleep 1`); await report("own", "on"); await until("own use again", async () => { await sh(`am start-foreground-service -n ${APP}/.ServerService`); return (await report())?.own.engine?.ready; }, 90);
  },
};

let failed = 0; const results: { test: string; ok: boolean; seconds: number }[] = [];
try {
  desk.start(stop.signal); adb("root"); line(true); await sh(`logcat -c; locksettings verify --old ${PIN} || locksettings set-pin ${PIN}; sync; am force-stop ${APP}; rm -f ${DATA}/state.json; am start-foreground-service -n ${APP}/.ServerService`); await until("the app", async () => (await report())?.own, 30);
  for (const [name, f] of Object.entries(tests)) {
    if (a.only && !name.includes(a.only)) continue;
    const from = Date.now(); let ok = true; line(true);
    try { await f(); } catch (e) { ok = false; failed++; console.log((e as Error).stack?.slice(0, 1800), JSON.stringify(desk.log.slice(-6))); }
    const crash = (await sh("logcat -d -s AndroidRuntime | grep -A3 FATAL | head -8; logcat -c")).trim();
    if (crash.includes(APP)) { if (ok) failed++; ok = false; console.log("the app crashed:", crash); }
    if (!ok) { await booted(); await unlock(); }
    results.push({ test: name, ok, seconds: Math.round((Date.now() - from) / 1000) }); console.log(ok ? "ok  " : "FAIL", name, `${results.at(-1)!.seconds}s`);
  }
  assert.deepEqual(await desk.differences(), [], "the chain and the books");
} finally { stop.abort(); chain.stop(); (http as any).closeAllConnections?.(); http.close(); }
console.log(JSON.stringify(notes, null, 2));
if (a.out) writeFileSync(a.out, `${JSON.stringify({ schema: "awai.hataraku.device-check.v1", at: new Date().toISOString(), device: "Cuttlefish, API 37", virtualOnly: true, results, notes }, null, 2)}\n`);
console.log(`${results.length} checks, ${failed} failed`); process.exit(failed ? 1 : 0);
