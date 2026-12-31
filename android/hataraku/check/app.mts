/**
 * Checks the app on a virtual device: what only Android can show (AWAI-4961). The rules of the loop are checked without it
 * by test/loop.mts. A virtual device only: it switches the device off hard, fills its disk and sets a PIN.
 *
 * Root for adb has to be switched on in the developer options once.
 *
 *   node android/hataraku/check/app.mts --apex <checkout of network-awai-apex> --adb "<command that runs adb>" --power "<command that cuts it>" --keys <folder of the desk> [--only text] [--out record.json] [--pictures folder] [--near "<command that runs curl on a computer in the network of the device>"]
 *
 * The desk is a new one each time, so the app starts without the agreement of the last time.
 * The app is a --debug build with the network.json of that folder, and its model file is in place. The mailbox and the desk run
 * here, the money is test units on Anvil. The device reaches the mailbox through `adb reverse` to port 18961 of adb's host.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect, type AddressInfo, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { connector } from "../connect/connect.mts";

const { values: a } = parseArgs({ options: { apex: { type: "string" }, adb: { type: "string" }, keys: { type: "string" }, power: { type: "string" }, only: { type: "string" }, out: { type: "string" }, pictures: { type: "string" }, near: { type: "string", default: "curl" } } });
const apex = resolve(a.apex!), { Desk, buy } = await import(join(apex, "ontology/lib/agent-server-desk.mts")), { anvilChain, readKeys } = await import(join(apex, "ontology/scripts/agent-server-desk.mts")), { LOOP_POLICY } = await import(join(apex, "ontology/otehon/ai-server-loop.mts"));
const { createMailbox, MAX_BODY } = await import("../../../deploy/awai-mailbox/mailbox.mts"), { serve } = await import("../../../deploy/topic-node/http.mts");
const PORT = 18961, APP = "network.awai.hataraku", DATA = `/data/user_de/0/${APP}/files`, PIN = "4961", wait = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));
const adb = (...x: string[]): string => { const [p, ...r] = a.adb!.split(" "), o = spawnSync(p!, [...r, ...x], { encoding: "utf8", timeout: 60_000 }); return o.stdout + (o.status ? o.stderr : ""); };
/** Runs a script as root on the device. It goes in as a file, so nothing on the way changes its quotes. */
const sh = (script: string): Promise<string> => new Promise((ok) => { const [p, ...r] = a.adb!.split(" "), c = spawn(p!, [...r, "shell", "sh"]); let o = ""; c.stdout.on("data", (d) => { o += d; }); c.stderr.on("data", (d) => { o += d; }); const t = setTimeout(() => c.kill(), 60_000); c.on("close", () => { clearTimeout(t); ok(o); }); c.stdin.on("error", () => undefined); c.stdin.end(`${script}\nexit\n`); });
type Report = any;
const report = async (...command: string[]): Promise<Report> => { const o = await sh(`dumpsys activity service ${APP}/.ServerService ${command.join(" ")}`), l = o.split("\n").map((x) => x.trim()).find((x) => x.startsWith("{")); if (!l && !/No services match/.test(o)) console.log(`no report after "${command.join(" ")}": ${o.slice(0, 300)}`); return l ? JSON.parse(l) : null; };
const until = async <T>(what: string, f: () => Promise<T> | T, sec: number): Promise<NonNullable<T>> => { let last: unknown; for (const end = Date.now() + sec * 1000; Date.now() < end; await wait(700)) { try { const v = await f(); if (v) return v as NonNullable<T>; } catch (e) { last = e; } } throw new Error(`waited in vain for: ${what} ${last ?? ""} ${JSON.stringify(await report())}`); };
/** Own use from off to on. A service with nothing to do ends itself at once, so the order may come too late for it on a busy host. */
const ownOn = (): Promise<Report> => until("own use to be switched on", async () => { await sh(`am start-foreground-service -n ${APP}/.ServerService; sleep 0.5`); return report("own", "on"); }, 30);
const ask = (port = 18900, extra = ""): Promise<string> => sh(`curl -s -m 60 -w ' %{http_code}' ${extra} http://127.0.0.1:${port}/v1/chat/completions -d '{"messages":[{"role":"user","content":"What is the capital of Japan? One word."}],"max_tokens":16,"temperature":0,"chat_template_kwargs":{"enable_thinking":false}}'`);

// It sets a PIN, fills the disk and cuts the power. That must never reach a computer somebody uses.
const hardware = adb("shell", "getprop", "ro.hardware").trim();
if (hardware !== "cutf_cvm") throw new Error(`this check is for a virtual device (Cuttlefish) only, and --adb leads to "${hardware}"`);

class NotChecked extends Error {}
/** The image brings the model along, and not only the app that was installed later. */
const modelInImage = /\.gguf/.test(await sh("ls /product/etc/hataraku/models 2>&1"));
const { origin, loop, keys } = readKeys(a.keys!), notes: Record<string, unknown> = {};
/** A mailbox, a chain and a desk that have never seen this machine. */
const office = async (): Promise<{ desk: any; close(): Promise<void> }> => {
  const chain = await anvilChain(), stop = new AbortController(), http: any = serve(createMailbox(), { port: PORT, maxBody: MAX_BODY + 1 }), desk = new Desk(origin, loop, keys, chain, LOOP_POLICY);
  desk.start(stop.signal);
  return { desk, close: async () => { stop.abort(); chain.stop(); const ended = new Promise((ok) => http.once("close", ok)); http.closeAllConnections(); http.close(); await ended; } };
};
let room = await office(), desk = room.desk;
const line = (on: boolean): void => { adb("reverse", ...(on ? [`tcp:${PORT}`, `tcp:${PORT}`] : ["--remove", `tcp:${PORT}`])); };
const booted = (): Promise<unknown> => until("the device after its start", async () => (await sh("getprop sys.boot_completed")).trim() === "1", 120);
/** The power goes in the middle of everything, and comes back. */
const cut = async (): Promise<void> => {
  const id = async (): Promise<string> => (await sh("cat /proc/sys/kernel/random/boot_id")).trim(), was = await id(), [p, ...r] = a.power!.split(" ");
  assert.equal(spawnSync(p!, r, { stdio: "ignore", timeout: 90_000 }).status, 0, "the power cut");
  await until("a new start", async () => { const n = await id(); return /^[0-9a-f-]{36}$/.test(n) && n !== was; }, 120);
  adb("root"); await until("root", async () => (await sh("id -u")).trim() === "0", 30);
};
const shut = async (): Promise<boolean> => (await sh("dumpsys window")).includes("isKeyguardShowing=true");
/** Types the PIN only into the lock. On an open screen its Enter would press the button that has the focus. A busy host draws the lock late, and a PIN typed before it is there opens nothing; Android waits only after the fifth wrong one. */
const unlock = async (): Promise<void> => {
  await sh("input keyevent KEYCODE_WAKEUP; sleep 1");
  for (let i = 1; await shut(); i++) { if (i > 4) throw new Error("the lock does not open"); await sh(`wm dismiss-keyguard; sleep ${i}; input text ${PIN}; input keyevent KEYCODE_ENTER`); for (let n = 0; n < 8 && await shut(); n++) await wait(500); }
  await wait(500);
};
/** Locks and opens again, because the owner's key works for 30 seconds after that only. */
const present = async (): Promise<void> => {
  const sleep = async (): Promise<unknown> => { await sh("input keyevent KEYCODE_SLEEP"); return until("the lock", shut, 20); };
  // The system's own bars draw the lock too, and on this virtual GPU they sometimes hang (see `bars`). The record says how often.
  try { await sleep(); } catch { notes.systemUiRestarts = Number(notes.systemUiRestarts ?? 0) + 1; await sh("pkill -9 -f com.android.systemui; input keyevent KEYCODE_WAKEUP; sleep 8"); await sleep(); }
  await wait(1000); await unlock();
};
const serving = (r: Report): boolean => Boolean(r && !r.lending.against.length && r.lending.line && desk.ledger.state.units[r.lending.unit]?.status === "serving" && desk.machines.get(r.lending.unit)?.offer);
const lend = async (): Promise<string> => { let r = await report(); if (!serving(r)) { if (["new", "stopped", "paused"].includes(r.lending.run)) { await present(); r = await report(r.lending.run === "paused" ? "resume" : "agree"); assert.equal(r.error, null, r.error); } r = await until("the machine to take jobs", async () => { const x = await report(); return serving(x) && x; }, 90); } return r.lending.unit; };
const job = (unit: string, tokens = 48, more: object = {}): Promise<any> => buy(desk, unit, [{ role: "user", content: "Write a long story about a fisherman in ten chapters of ten long sentences each. Do not shorten it." }], { maxTokens: tokens, timeoutSec: 240, ...more });

// ---------------------------------------------------------------- the screen

const texts = (dir: string): Record<string, string> => Object.fromEntries([...readFileSync(join(import.meta.dirname, "../res", dir, "strings.xml"), "utf8").matchAll(/<string name="(\w+)">([^<]*)</g)].map((m) => [m[1]!, m[2]!]));
const JA = texts("values-ja"), EN = texts("values");
interface Seen { readonly text: string; readonly on: boolean; readonly checked: boolean; readonly x: number; readonly y: number }
const dump = (): Promise<string> => sh("uiautomator dump /mnt/awai-4961-u.xml >/dev/null 2>&1; cat /mnt/awai-4961-u.xml; rm -f /mnt/awai-4961-u.xml") /* in memory: the disk may be full */;
const look = async (): Promise<Seen[]> => { const x = await dump(), of = (n: string, k: string): string => new RegExp(` ${k}="([^"]*)"`).exec(n)?.[1] ?? ""; return [...x.matchAll(/<node [^>]*>/g)].map(([n]) => { const [l, t, r, b] = of(n, "bounds").match(/\d+/g)!.map(Number) as [number, number, number, number]; return { text: of(n, "text").replace(/&#10;/g, "\n").replace(/&amp;/g, "&"), on: of(n, "enabled") === "true", checked: of(n, "checked") === "true", x: (l + r) >> 1, y: (t + b) >> 1 }; }).filter((n) => n.text); };
const shows = (text: string, sec = 20): Promise<Seen> => until(`"${text}" on the screen`, async () => (await look()).find((n) => n.text === text || n.text.includes(text) && text.length > 12), sec);
const press = async (text: string): Promise<void> => { const n = await until(`"${text}" to press`, async () => (await look()).find((s) => s.text === text && s.on), 20); await sh(`input tap ${n.x} ${n.y}`); };
const picture = async (name: string): Promise<void> => { if (!a.pictures) return; await sh("setprop ctl.stop bootanim"); await wait(600); /* after a hard start this virtual GPU leaves it lying over everything */ mkdirSync(a.pictures, { recursive: true }); const [p, ...r] = a.adb!.split(" "); writeFileSync(join(a.pictures, `${name}.png`), spawnSync(p!, [...r, "exec-out", "screencap", "-p"], { maxBuffer: 64 << 20, timeout: 60_000 }).stdout); };
/** The virtual GPU sometimes keeps the system's own bars waiting for ever, and Android then asks over everything whether to close them. The record says how often. */
const bars = async (): Promise<void> => { if ((await look()).some((n) => /^System UI isn.t responding$/.test(n.text))) { notes.systemUiRestarts = Number(notes.systemUiRestarts ?? 0) + 1; await sh("pkill -9 -f com.android.systemui; sleep 8"); await unlock(); } };
/** The side panel of the launcher sometimes lies over the page, and then only the panel can be read. Going home once takes it away. */
const show = async (lang = "ja"): Promise<void> => { await unlock(); await bars(); const open = `am start -n ${APP}/.MainActivity >/dev/null; sleep 2`; await sh(`cmd locale set-app-locales ${APP} --user 0 --locales ${lang}; ${open}`); for (let i = 0; i < 4 && !(await dump()).includes(`package="${APP}"`); i++) { notes.launcherInFront = Number(notes.launcherInFront ?? 0) + 1; await sh(`input keyevent KEYCODE_HOME; sleep 1; ${open}`); } };
/** The launcher can be read, and the page cannot. A step back would then leave the page. */
const launcherOver = async (): Promise<boolean> => { const d = await dump(), home = /^packageName=(\S+)/m.exec(await sh("cmd package resolve-activity --brief -c android.intent.category.HOME -a android.intent.action.MAIN | tail -1 | sed 's#/.*##; s#^#packageName=#'"))?.[1]; return Boolean(home) && d.includes(`package="${home}"`) && !d.includes(`package="${APP}"`); };
/** The system asks for the PIN; this is the owner typing it. */
const pin = (): Promise<string> => sh(`sleep 2; input text ${PIN}; input keyevent KEYCODE_ENTER; sleep 2`);
/** Nothing agreed and nothing asked, as after the first power-on. For a ledger that knows the machine it would still have its owner, so the ledger is new too. */
const fresh = async (): Promise<void> => { await sh(`am force-stop ${APP}`); assert.deepEqual(await desk.differences(), [], "the chain and the books"); await room.close(); room = await office(); desk = room.desk; await sh(`rm -f ${DATA}/state.json; pm revoke ${APP} android.permission.POST_NOTIFICATIONS 2>/dev/null; am start-foreground-service -n ${APP}/.ServerService`); await until("own use", async () => (await report())?.own.engine?.ready, 90); };
/** Asks like another computer of the network: the status, 0 when nobody opens, and the text. */
let way = "https";
const near = async (key: string | null, extra: string[] = [], path = "/v1/chat/completions"): Promise<[number, string]> => {
  const [p, ...r] = a.near!.split(" "), o = spawnSync(p!, [...r, "-s", "-k", "-m", "60", "-w", " %{http_code}", ...(key ? ["-H", `Authorization: Bearer ${key}`] : []), ...extra, ...(path.endsWith("completions") ? ["-d", '{"messages":[{"role":"user","content":"What is the capital of Japan? One word."}],"max_tokens":16,"temperature":0,"chat_template_kwargs":{"enable_thinking":false}}'] : []), `${way}://${await lan()}:18900${path}`], { encoding: "utf8", timeout: 70_000 });
  // With a proxy, curl ends with 7 when the proxy itself does not answer, and with 97 when the device does not open.
  if (o.error || a.near!.includes("--proxy") && o.status === 7) throw new Error("the other computer is away");
  return [Number(o.stdout.split(" ").at(-1)), o.stdout];
};
/** What somebody hears who listens in the network while another computer asks: whether the question, the key and the answer can be read. */
const heard = async (key: string, ask: () => Promise<[number, string]>): Promise<{ bytes: number; question: boolean; key: boolean; answer: boolean }> => {
  const file = "/mnt/awai-4961-w.pcap"; await sh(`rm -f ${file}; (tcpdump -i any -s 0 -U -w ${file} tcp port 18900 >/dev/null 2>&1 &) ; sleep 2`);
  const [status, text] = await ask(); assert.equal(status, 200, text); const has = (what: string): string => `grep -a -c -F '${what}' ${file}`;
  const [bytes, question, secret, answer] = (await sh(`sleep 1; pkill -x tcpdump; sleep 0.5; stat -c %s ${file}; ${has("capital of Japan")}; ${has(key)}; ${has("Tokyo")}; rm -f ${file}`)).trim().split("\n").map(Number) as [number, number, number, number];
  return { bytes, question: question > 0, key: secret > 0, answer: answer > 0 };
};
/** The same question through the program that connects (connect/connect.mts), as an app on the other computer asks it: the status and the text. */
const connected = async (key: string): Promise<[number, string]> => {
  const host = await lan(), [, at, port] = /socks5h?:\/\/([\d.]+):(\d+)/.exec(a.near!) ?? assert.fail("--near without a socks proxy");
  const through = (): Promise<Socket> => new Promise((ok, no) => { const s = connect(Number(port), at!); s.once("error", no); s.write(Buffer.from([5, 1, 0])); s.once("data", () => { s.write(Buffer.from([5, 1, 0, 1, ...host.split(".").map(Number), 18900 >> 8, 18900 & 255])); s.once("data", (d) => { if (d[1] === 0) { s.off("error", no); ok(s); } else no(new Error("closed")); }); }); });
  const s = connector({ host, port: 18900, through }); await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  try { const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ messages: [{ role: "user", content: "What is the capital of Japan? One word." }], max_tokens: 16, temperature: 0, chat_template_kwargs: { enable_thinking: false } }) }); return [r.status, await r.text()]; } finally { s.close(); }
};
/** The address the device has on its cable or Wi-Fi. */
const lan = async (): Promise<string> => /inet ((?:10|172|192)\.[\d.]+)\//.exec(await sh("ip -4 -o addr show | grep -E ' (eth|wlan)[0-9]'"))?.[1] ?? assert.fail("the device is in no network");
const keyOnScreen = (): Promise<string> => until("the key on the screen", async () => (await look()).map((n) => n.text).find((t) => /^(?:[0-9a-z]{4}-){7}[0-9a-z]{4}$/.test(t)), 20);
const agreeOnScreen = async (): Promise<void> => { await press(JA.ask_yes!); await pin(); await until("the agreement", async () => (await report()).lending.run === "on", 20); if ((await look()).every((n) => n.text !== JA.s_lend)) { await sh("input keyevent KEYCODE_BACK"); await wait(800); } };

/** The check of the model page moves the model to Download. A run that was cut off there leaves it there. */
const modelBack = (): Promise<string> => sh(`f=Qwen3-0.6B-Q8_0.gguf; from=/data/media/0/Download/$f; to=${DATA}/models/$f; [ -f $to ] || { cp $from $to && chown $(stat -c %u:%g ${DATA}) $to && chmod 600 $to && restorecon $to && sync; }; [ -f $to ] && rm -f $from; sync`);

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
    await sh(`mkdir -p ${DATA}/models; chown $(stat -c %u:%g ${DATA}) ${DATA}/models; mv ${f} ${DATA}/kept; echo wrong > ${f}; chown $(stat -c %u ${DATA}) ${f}`);
    // An image that brings the app along has the good file too, in a folder of its own. The app goes on with that one.
    if (modelInImage) {
      try { await sh(`am force-stop ${APP}; am start-foreground-service -n ${APP}/.ServerService`); const r = await until("an answer with the file of the image", async () => { const x = await report(); return x.own.engine?.ready && x; }, 120); assert.equal(r.model.problem, null); assert.match(await ask(), /Tokyo.* 200$/s); assert.equal((await sh(`cat ${f}`)).trim(), "wrong", "the wrong file is still there"); }
      finally { await sh(`rm -f ${f}; [ ! -e ${DATA}/kept ] || mv ${DATA}/kept ${f}`); }
      notes.notCheckedWithAModelInTheImage = "no good file at all, and the refusals with 503"; return;
    }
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
    const unit = await lend(), fill = "/data/local/tmp/awai-4961-fill"; await show(); const d = job(unit, 900, { timeoutSec: 60 }).then(() => "done", (e: Error) => e.message);
    await until("the job to run", async () => (await report()).lending.working === 1, 60);
    try {
      await sh(`n=$(df -k /data | tail -1 | awk '{print $4}'); fallocate -l $((n - 4000))k ${fill}; dd if=/dev/zero of=${fill}.2 bs=4096 2>/dev/null; true`);
      const from = Date.now(), r = await report("stop"), ms = Date.now() - from; assert.ok(ms < 3000, `the stop took ${ms} ms`); assert.equal(r.own.on, false); assert.equal(r.lending.run, "paused"); notes.stopOnAFullDisk = { ms, stored: (await sh(`cat ${DATA}/state.json`)).includes('"run":"paused"') };
      await until("the door to close", async () => / 000$/.test(await ask()), 10); await until("the engines to end", async () => (await sh("pidof libawai_llama_server.so")).trim() === "", 10);
      if (!(notes.stopOnAFullDisk as { stored: boolean }).stored) { await shows(JA.p_unsaved!); assert.ok((await look()).every((n) => n.text !== JA.r_working), "a stopped job is not worked on"); await picture("16-stop-not-stored-ja"); }
    } finally { await sh(`rm -f ${fill} ${fill}.2`); }
    await until("the stop on the disk", async () => { const s = await sh(`cat ${DATA}/state.json`); return s.includes('"run":"paused"') && s.includes('"own":"off"'); }, 30); assert.notEqual(await d, "done");
    await ownOn(); await sh(`am start-foreground-service -n ${APP}/.ServerService`); await until("own use again", async () => (await report())?.own.engine?.ready, 90); await report("withdraw");
  },
  "a stop while an agreement to go on is being signed, and while the key store hangs": async () => {
    await show(); await lend(); assert.equal((await report("pause")).error, null); await until("the desk to know", async () => { const x = (await report()).lending; return !x.waiting; }, 60);
    // The lock is asked for. Before the PIN comes, everything is stopped from the notification.
    await press(JA.a_again!); await wait(2000); await report("pause"); await pin(); await wait(3000);
    assert.equal((await report()).lending.run, "paused", "the stop came last"); assert.ok((await look()).some((n) => n.text === JA.a_again));
    // The key store hangs while it signs. The stop on the page waits for nothing, and what was signed before it does not count.
    await present(); await show(); await sh("kill -STOP $(pidof keystore2)"); const from = Date.now();
    let signing: Promise<Report> | null = null;
    try { signing = report("resume"); await wait(1500); await press(JA.a_all!); await until("the door to close", async () => / 000$/.test(await ask()), 10); await until("the engine to end", async () => (await sh("pidof libawai_llama_server.so")).trim() === "", 10); notes.stopWhileTheKeyStoreHangs = { ms: Date.now() - from }; }
    finally { await sh("kill -CONT $(pidof keystore2)"); }
    await signing; await until("the stop on the disk", async () => { const s = await sh(`cat ${DATA}/state.json`); return s.includes('"run":"paused"') && s.includes('"own":"off"'); }, 30);
    const r = await ownOn(); assert.equal(r.lending.run, "paused"); await sh(`am start-foreground-service -n ${APP}/.ServerService`); await until("own use again", async () => (await report())?.own.engine?.ready, 90); await report("withdraw");
  },
  "the engine forgets a job, and what that costs": async () => {
    const unit = await lend(); await job(unit, 48);
    // The same question again. An engine that still had it would take the known part from its memory.
    const q = (what: string): Promise<string> => sh(`curl -s -m 60 -w ' %{time_total}' --unix-socket ${DATA}/jobs.sock http://x${what}`), chat = "/v1/chat/completions -d '{\"messages\":[{\"role\":\"user\",\"content\":\"Write a long story about a fisherman in ten chapters of ten long sentences each. Do not shorten it.\"}],\"max_tokens\":1,\"temperature\":0,\"chat_template_kwargs\":{\"enable_thinking\":false}}'";
    const known = (o: string): number => Number(/"(?:cached_tokens|cache_n)":(\d+)/.exec(o)?.[1] ?? -1), after = known(await q(chat)), again = known(await q(chat)); assert.equal(after, 0, "nothing of the job was left"); assert.ok(again > 10, `the engine does keep what nobody erases: ${again}`);
    const ms: number[] = []; for (let i = 0; i < 5; i++) { await q(chat); const o = await q("/slots/0?action=erase -X POST -d '{}'"); assert.match(o, /n_erased/); ms.push(Math.round(Number(o.split(" ").at(-1)) * 1000)); } notes.forget = { ms };
  },
  "the owner takes the agreement back in the middle of a job": async () => {
    const unit = await lend(), d = job(unit, 900, { timeoutSec: 60 }).then(() => "done", (e: Error) => e.message); await until("the job to run", async () => (await report()).lending.working === 1, 60);
    await show(); line(false); const r = await report("withdraw"); assert.equal(r.error, null); assert.equal(r.lending.run, "stopped"); await shows(JA.b_sending!); line(true); assert.notEqual(await d, "done");
    await until("the desk to know", () => desk.ledger.state.units[unit]!.status !== "serving", 60);
    await until("the engine for jobs to end", async () => (await report()).lending.engine === null, 30); assert.match(await ask(), /Tokyo.* 200$/s, "own use goes on");
    await shows(JA.b_all_sent!, 120); await picture("17-taken-back-all-sent-ja"); assert.ok(!(await sh(`cat ${DATA}/state.json`)).includes('"reply"'), "no sealed answer is kept");
  },
  "off stays off after the next start": async () => {
    await report("stop"); await until("the service to end", async () => (await report()) === null, 30); await cut(); await booted(); await wait(8000);
    assert.equal(await report(), null); assert.match(await ask(), / 000$/);
    await ownOn(); await until("own use again", async () => { await sh(`am start-foreground-service -n ${APP}/.ServerService`); return (await report())?.own.engine?.ready; }, 90);
  },
  "screen: the agreement, a choice of hours, and no lending without the lock": async () => {
    await fresh(); await show(); await shows(JA.ask_title!); await picture("01-agreement-ja");
    const read = new Set((await look()).map((n) => n.text)); await sh("input swipe 960 800 960 200 300; sleep 1"); (await look()).forEach((n) => read.add(n.text));
    for (const k of ["ask_first", "ask_lead", "ask_point_idle", "ask_point_stop", "ask_point_income", "t_turn_v", "t_stop_v", "t_whom_v", "t_text_v", "t_read_v", "t_earn_v", "t_wallet_v", "t_sent_test_v", "ask_pin"]) assert.ok([...read].some((t) => t.includes(JA[k]!.replace("%1$d %%", "10 %"))), `${k} is not on the screen`);
    assert.ok([...read].some((t) => t.includes("120 W")), "the power of this processor");
    await sh("input swipe 960 200 960 800 300; sleep 1"); await press(JA.t_when_night!); await press(JA.ask_yes!); await wait(2500); /* Android gives no picture of the lock. It takes one or two steps back to leave it, and one more would leave the app */
    for (let i = 0; i < 4 && !(await look()).some((n) => n.text === JA.ask_not_done); i++) { if (await launcherOver()) await show(); else await sh("input keyevent KEYCODE_BACK; sleep 2"); }
    await shows(JA.ask_not_done!, 5); assert.equal((await report()).lending.run, "new", "nothing was agreed"); await show(); await shows(JA.ask_title!);
    if (!(await look()).find((n) => n.text === JA.t_when_night)!.checked) await press(JA.t_when_night!);
    await agreeOnScreen(); const r = await report(); assert.equal(r.lending.night, true); await shows(JA.s_lend!); await picture("03-night-ja");
  },
  "screen: take back, agree for the whole day, a job, stop, and go on": async () => {
    await show(); if ((await report()).lending.run === "on") await press(JA.a_end!); await until("the end", async () => (await report()).lending.run !== "on", 10);
    await shows(JA.a_look!); await picture("04-own-only-ja"); await press(JA.a_look!); await shows(JA.ask_title!); await press(JA.t_when_always!); await agreeOnScreen();
    const r = await until("the machine to take jobs", async () => { const x = await report(); return serving(x) && x; }, 90); await shows(JA.c_waiting!);
    await job(r.lending.unit, 300); await shows(JA.r_done!, 40); await picture("05-running-ja");
    await press(JA.a_stop!); await until("the stop", async () => (await report()).lending.run === "paused", 10); await shows(JA.b_paused!); await picture("06-stopped-ja");
    await press(JA.a_again!); await pin(); await until("jobs again", async () => serving(await report()), 60);
  },
  "screen: another wallet, only with the lock": async () => {
    await show(); await lend(); const was = (await report()).lending.wallet; await press(JA.d_wallet_change!); await wait(1500); await sh("input keyevent KEYCODE_BACK; sleep 1; input keyevent KEYCODE_BACK; sleep 1"); assert.equal((await report()).lending.wallet, was);
    await show(); await press(JA.d_wallet_change!); await pin(); const now = await until("the new wallet", async () => { const w = (await report()).lending; return !w.walletNext && w.wallet !== was && w.wallet; }, 60); await shows(now as string);
    const { lending } = await report(); await job(lending.unit, 64); await until("the money at the new wallet", () => (desk.ledger.state.units[lending.unit]!.paidTo[now as string] ?? 0) > 0, 60);
  },
  "screen: seven days before the end it says so, on the page and as a notice": async () => {
    await show(); await lend(); await sh(`pm grant ${APP} android.permission.POST_NOTIFICATIONS`); const day = Number((await sh("date +%s")).trim());
    try { await sh(`settings put global auto_time 0; date -s @${day + 84 * 86_400} >/dev/null`); await until("the notice", async () => (await sh("dumpsys notification --noredact")).includes(JA.p_soon!.split("%1$s")[1]!), 40); await show(); await shows(JA.p_soon_again!); await picture("07-ends-soon-ja"); }
    finally { await sh(`date -s @$(( ${Math.floor(Date.now() / 1000)} )) >/dev/null; settings put global auto_time 1`); await fresh(); /* the state has seen the later day */ await sh(`pm grant ${APP} android.permission.POST_NOTIFICATIONS`); }
  },
  "screen: no model file, and one from a folder": async () => {
    if (modelInImage) throw new NotChecked("the image has the file, so the page never asks for it");
    const f = "Qwen3-0.6B-Q8_0.gguf"; await sh(`mkdir -p /data/media/0/Download; mv ${DATA}/models/${f} /data/media/0/Download/${f}; chown media_rw:media_rw /data/media/0/Download/${f}; chmod 660 /data/media/0/Download/${f}; restorecon -F /data/media/0/Download/${f}; content call --uri content://media --method scan_volume --arg external_primary >/dev/null`);
    try {
      await show(); await shows(JA.p_no_model!, 60); await picture("08-no-model-ja"); await press(JA.p_model_pick!); await wait(3000); await picture("09-choose");
      if (!(await look()).some((n) => n.text === f)) { await sh(`am force-stop com.android.documentsui`); throw new Error("the file is not offered"); }
      await press(f); await until("the model in place", async () => { const x = await report(); return x.model.problem === null && x.own.engine?.ready; }, 120); await shows(JA.ask_first!);
    } finally { await modelBack(); }
  },
  "screen: stop everything, and own use again": async () => {
    await sh(`pm grant ${APP} android.permission.POST_NOTIFICATIONS`); await show(); if ((await look()).some((n) => n.text === JA.ask_no)) { await press(JA.ask_no!); await wait(1500); } await press(JA.a_all!); await until("everything to stop", async () => { const r = await report(); return !r || !r.own.on && r.lending.run !== "on"; }, 20); await shows(JA.a_own_start!); assert.ok(!(await look()).some((n) => n.text === JA.a_all), "nothing is left to stop"); await picture("10-all-stopped-ja"); assert.match(await ask(), / 000$/);
    await press(JA.a_own_start!); await until("own use again", async () => (await report())?.own.engine?.ready, 60); assert.match(await ask(), /Tokyo.* 200$/s);
  },
  "network: closed until the owner opens it, then only with the key, and closed again with one press": async () => {
    await fresh(); await sh(`pm revoke ${APP} android.permission.ACCESS_LOCAL_NETWORK; pm grant ${APP} android.permission.POST_NOTIFICATIONS`); await until("own use", async () => (await report())?.own.engine?.ready, 90);
    assert.equal((await near(null))[0], 0, "closed from the start");
    await show(); await press(JA.ask_no!); await press(JA.net_look!); await shows(JA.net_how_v!); await picture("18-network-ask-ja"); assert.equal((await near(null))[0], 0, "reading about it opens nothing");
    await press(JA.net_yes!); await press("Allow"); await sh("sleep 2; input keyevent KEYCODE_BACK; sleep 1; input keyevent KEYCODE_BACK; sleep 1"); assert.equal((await report()).network.on, false, "nothing opens without the lock"); assert.equal((await near(null))[0], 0);
    const page = async (): Promise<void> => { await show(); if (!(await look()).some((n) => n.text === JA.net_yes)) await press(JA.net_look!); };
    await page(); await press(JA.net_yes!); await wait(2000); await report("close"); await pin(); await wait(2000); assert.equal((await report()).network.on, false, "closed while the PIN was typed"); assert.equal((await near(null))[0], 0);
    await page(); await press(JA.net_yes!); await pin(); await until("the open door", async () => (await report()).network.at, 20); const key = await keyOnScreen(); await shows(JA.net_secure!); await picture("19-network-open-ja");
    assert.equal((await report()).network.at, `https://${await lan()}:18900`);
    way = "http"; assert.equal((await near(key))[0], 0, "no words without encryption"); way = "https";
    { const from = Date.now(), [status, text] = await connected(key); assert.equal(status, 200, text); assert.match(text, /Tokyo/); notes.connectedMs = Date.now() - from; const h = await heard(key, () => connected(key)); assert.ok(h.bytes > 2000, "something was heard"); assert.deepEqual([h.question, h.key, h.answer], [false, false, false], "nobody can read along"); notes.heard = { encrypted: h }; const [no, why] = await connected("0000-".repeat(7) + "0000"); assert.equal(no, 502); assert.match(why, /not-the-machine-of-this-key/); } assert.ok(!JSON.stringify(await report()).includes(key)); assert.ok(!(await sh(`cat ${DATA}/state.json`)).includes(key), "the key is not in the open storage");
    assert.equal((await near(null))[0], 401, "somebody else in the network, without the key"); assert.equal((await near("0000-".repeat(7) + "0000"))[0], 401, "a wrong key"); assert.equal((await near(null, [], "/v1/models"))[0], 401); assert.equal((await near(null, [], "/health"))[0], 401);
    assert.equal((await near(key, ["-H", "Origin: https://example.com"]))[0], 403, "a web page"); assert.equal((await near(key, ["-H", "Host: ai.example:18900"]))[0], 403, "a name that points here");
    const [status, text] = await near(key); assert.equal(status, 200); assert.match(text, /Tokyo/); assert.match(await ask(), /Tokyo.* 200$/s);
    // The engine says how much of a question it still knew. Another computer must not learn from that what was asked here, nor a program here what another computer asked.
    const known = (o: string): number => Number(/"(?:cached_tokens|cache_n)":(\d+)/.exec(o)?.[1] ?? 0); await ask(); const alike = known(await ask()), theirs = known((await near(key))[1]), after = known(await ask());
    assert.ok(alike > 5, `the engine does remember for own programs: ${alike}`); assert.deepEqual([theirs, after], [0, 0], "nothing is remembered from here to there, or back"); notes.remembered = { own: alike, theirs, after };
    assert.equal((await near(key, ["-d", '{"messages":[{"role":"user","content":"x"}],"tools":[]}'], "/v1/chat/completions?"))[0], 400, "no tools");
    // Four from another address that say nothing. They are the device itself here, and the one with the key is the other computer.
    const silent = sh(`for i in 1 2 3 4 5 6; do (sleep 4 | nc ${await lan()} 18900 >/dev/null 2>&1) & done; wait`); await wait(1500); assert.equal((await near(key, [], "/v1/models"))[0], 200, "who is silent keeps nobody out"); await silent;
    await press(JA.net_renew!); await pin(); const next = await until("another key", async () => { const k = await keyOnScreen(); return k !== key && k; }, 20); assert.equal((await near(key))[0], 401, "the old key"); assert.equal((await near(next))[0], 200);
    await sh("input keyevent KEYCODE_HOME; sleep 2"); await show(); await shows(JA.net_show!); assert.ok(!(await look()).some((n) => n.text === next), "the key is not on the screen when somebody comes back");
    await cut(); await until("the open door after the power came back", async () => (await near(next))[0] === 200, 180); assert.equal((await connected(next))[0], 200, "the same key after the power came back"); assert.equal((await sh("am get-started-user-state 0")).trim(), "RUNNING_LOCKED"); assert.equal((await near(null))[0], 401); await booted();
    await show(); await press(JA.net_close!); await until("the closed door", async () => (await near(next))[0] === 0, 5); assert.match(await ask(), /Tokyo.* 200$/s);
  },
  "network: stop everything closes it, and own use alone does not open it again": async () => {
    await show(); await press(JA.net_look!); await press(JA.net_plain_look!); await shows(JA.net_plain_body!); await picture("20-network-plain-ask-ja"); await press(JA.net_yes!); await pin(); await until("the open door", async () => (await report()).network.at, 20); const key = await keyOnScreen(); await shows(JA.net_plain!); await picture("21-network-plain-open-ja");
    assert.equal((await near(key))[0], 0, "a door speaks one of the two"); assert.match((await connected(key))[1], /machine-not-reached/); way = "http"; assert.match((await report()).network.at, /^http:/); const h = await heard(key, () => near(key)); assert.deepEqual([h.question, h.key, h.answer], [true, true, true], "here one can, or the listening above showed nothing"); notes.heard = { ...(notes.heard as object | undefined), plain: h };
    await press(JA.a_all!); await until("the closed door", async () => (await near(key))[0] === 0, 5); await press(JA.a_own_start!); await until("own use again", async () => (await report())?.own.engine?.ready, 60); assert.equal((await near(key))[0], 0); assert.equal((await report()).network.on, false);
  },
  "screen: English, dark, and as narrow as a phone": async () => {
    await fresh(); await show("en"); await shows(EN.ask_title!); await picture("11-agreement-en"); await press(EN.ask_no!); await wait(1500); await sh(`input keyevent KEYCODE_BACK; pm grant ${APP} android.permission.POST_NOTIFICATIONS`); /* the question about notices */ await show("en"); await shows(EN.a_look!); await picture("12-own-only-en");
    try { await sh("cmd uimode night yes; sleep 2"); await picture("13-dark-en"); await sh("cmd uimode night no; wm size 822x1720; wm density 320; sleep 3"); await show(); await shows(JA.s_own!); await picture("14-phone-ja"); await press(JA.a_look!); await shows(JA.ask_title!); await picture("15-agreement-phone-ja"); }
    finally { await sh("cmd uimode night no; wm size reset; wm density reset; sleep 2"); }
  },
};

let failed = 0; const results: { test: string; /** null: not checked. */ ok: boolean | null; notChecked?: string; seconds: number }[] = [];
try {
  adb("root"); line(true); await sh(`logcat -c; locksettings verify --old ${PIN} || locksettings set-pin ${PIN}; sync; am force-stop ${APP}; rm -f ${DATA}/state.json; am start-foreground-service -n ${APP}/.ServerService`); await until("the app", async () => (await report())?.own, 30);
  await booted(); await unlock(); await modelBack(); await until("its model in place", async () => (await report()).model.problem === null, 60);
  for (const [name, f] of Object.entries(tests)) {
    if (a.only && !name.includes(a.only)) continue;
    const from = Date.now(); let ok = true, not: string | null = null; line(true);
    try { await f(); } catch (e) { if (e instanceof NotChecked) not = e.message; else { ok = false; failed++; await picture(`failed-${results.length + 1}`); if (name.startsWith("screen")) console.log(JSON.stringify((await look()).map((n) => n.text.slice(0, 40)))); console.log((e as Error).stack?.slice(0, 1800), JSON.stringify(desk.log.slice(-6))); } }
    const crash = (await sh("logcat -d -s AndroidRuntime | grep -A3 FATAL | head -8; logcat -c")).trim();
    if (crash.includes(APP)) { if (ok) failed++; ok = false; console.log("the app crashed:", crash); }
    if (!ok) { await booted(); await unlock(); }
    results.push({ test: name, ok: ok && not ? null : ok, ...(not ? { notChecked: not } : {}), seconds: Math.round((Date.now() - from) / 1000) }); console.log(!ok ? "FAIL" : not ? `NOT CHECKED (${not})` : "ok  ", name, `${results.at(-1)!.seconds}s`);
  }
  assert.deepEqual(await desk.differences(), [], "the chain and the books");
} finally { await room.close(); }
console.log(JSON.stringify(notes, null, 2));
if (a.out) writeFileSync(a.out, `${JSON.stringify({ schema: "awai.hataraku.device-check.v1", at: new Date().toISOString(), device: "Cuttlefish, API 37", virtualOnly: true, results, notes }, null, 2)}\n`);
console.log(`${results.length} checks, ${failed} failed, ${results.filter((r) => r.ok === null).length} not checked`); process.exit(failed ? 1 : 0);
