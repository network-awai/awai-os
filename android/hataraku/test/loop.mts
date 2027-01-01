/**
 * Plays the whole loop, and everything that can go wrong in it, with the app's own classes on the build machine (AWAI-4961):
 * the real mailbox (`deploy/awai-mailbox`), the real desk with the ontology's rules, and a real chain (Anvil, 31337).
 * Only Android, its keys and the model are replaced. What Android does is checked on a virtual device.
 *
 *   node test/loop.mts --apex <checkout of network-awai-apex> --classes <compiled classes> [--only name]
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

const { values: a } = parseArgs({ options: { apex: { type: "string" }, classes: { type: "string" }, only: { type: "string" }, java: { type: "string", default: "/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home/bin/java" } } });
if (process.getuid?.() === 0) throw new Error("run this as an ordinary user: root also writes into a closed folder, and one scenario needs a disk that takes nothing");
const apex = resolve(a.apex!), { Desk, buy } = await import(join(apex, "ontology/lib/agent-server-desk.mts")), { anvilChain, makeKeys, readKeys } = await import(join(apex, "ontology/scripts/agent-server-desk.mts"));
const { newParty, newSeal, boxOf, seal, signBy } = await import(join(apex, "ontology/lib/agent-server-mail.mts")), { LOOP_POLICY } = await import(join(apex, "ontology/otehon/ai-server-loop.mts"));
const { canonicalJson } = await import(join(apex, "ontology/otehon/app-maturity.mts"));
const { createMailbox, MAX_BODY } = await import("../../../deploy/awai-mailbox/mailbox.mts"), { serve } = await import("../../../deploy/topic-node/http.mts");
const wait = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));
const until = async (what: string, f: () => Promise<boolean> | boolean, sec = 25): Promise<void> => { for (const end = Date.now() + sec * 1000; !(await f()); ) { if (Date.now() > end) throw new Error(`waited in vain for: ${what}`); await wait(100); } };
const free = (): Promise<number> => new Promise((ok) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); }); });

/** A stand-in for the model: it says how often it was asked, and answers when the test lets it. */
class Engine {
  asked = 0; forgot = 0; hold = false; broken = false; private waiting: (() => void)[] = []; server!: Server; port = 0;
  async start(): Promise<void> {
    this.server = createServer((q, r) => { let b = ""; q.on("data", (c) => { b += c; }); q.on("end", () => { if (q.url === "/slots/0?action=erase") this.forgot++; if (q.url !== "/v1/chat/completions") { r.end('{"status":"ok"}'); return; } this.asked++; const say = (): void => this.say(r, JSON.parse(b)); if (this.hold) this.waiting.push(say); else say(); }); });
    await new Promise<void>((ok) => this.server.listen(0, "127.0.0.1", ok)); this.port = (this.server.address() as { port: number }).port;
  }
  private say(r: ServerResponse, q: { messages: { content: string }[] }): void {
    if (this.broken) { r.statusCode = 500; r.end("{}"); return; }
    r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: `answer to ${q.messages.at(-1)!.content}` } }], usage: { prompt_tokens: 7, completion_tokens: 5 } }));
  }
  go(): void { this.hold = false; this.waiting.splice(0).forEach((f) => f()); }
}
class Machine {
  p!: ChildProcess; unit = ""; door = 0; private lines: ((l: string) => void)[] = []; now: Record<string, unknown> = {}; dir: string;
  constructor(dir: string, engine: Engine) { this.dir = dir; this.set({ engine: engine.port }); this.model("model"); }
  set(x: Record<string, unknown>): void { this.now = { ...this.now, ...x }; writeFileSync(join(this.dir, "now.json"), JSON.stringify(this.now)); }
  model(text: string | null): void { if (text === null) rmSync(join(this.dir, "model.bin"), { force: true }); else writeFileSync(join(this.dir, "model.bin"), text); }
  async on(): Promise<void> {
    this.p = spawn(a.java!, ["-cp", resolve(a.classes!), "Host", this.dir], { stdio: ["pipe", "pipe", "inherit"] });
    createInterface({ input: this.p.stdout! }).on("line", (l) => this.lines.shift()?.(l));
    const r = JSON.parse(await new Promise<string>((ok) => this.lines.push(ok))); this.unit = r.unit; this.door = r.door;
  }
  async say(c: string): Promise<any> { const back = new Promise<string>((ok) => this.lines.push(ok)); this.p.stdin!.write(`${c}\n`); return JSON.parse(await back); }
  /** The power goes: nothing is written any more, nothing is said. */
  async cut(): Promise<void> { const gone = new Promise((ok) => this.p.once("exit", ok)); this.p.kill("SIGKILL"); this.lines = []; await gone; }
}
interface World { dir: string; desk: any; machine: Machine; engine: Engine; chain: any; line: { up(): Promise<void>; down(): void; wipe(): Promise<void> } }
async function world(policy: object, f: (w: World) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "awai-4961-loop-")), port = await free(), engine = new Engine(), stop = new AbortController();
  let mailbox = createMailbox(), http: any = null;
  const line = { up: async () => { http = serve(mailbox, { port, maxBody: MAX_BODY + 1 }); await wait(200); }, down: () => { http?.closeAllConnections?.(); http?.close?.(); http = null; }, wipe: async () => { line.down(); mailbox = createMailbox(); await line.up(); } };
  await engine.start(); await line.up();
  const keys = join(dir, "desk"); makeKeys(keys, `http://127.0.0.1:${port}`);
  const own = mkdtempSync(join(dir, "machine-")); cpSync(join(keys, "network.json"), join(own, "network.json"));
  const { origin, loop, keys: k } = readKeys(keys), chain = await anvilChain(), desk = new Desk(origin, loop, k, chain, { ...LOOP_POLICY, ...policy }), machine = new Machine(own, engine);
  try { desk.start(stop.signal); await machine.on(); await f({ dir, desk, machine, engine, chain, line }); assert.deepEqual(await desk.differences(), [], "the chain and the books"); }
  catch (e) { (e as Error).message += `\n     log ${JSON.stringify(desk.log.slice(-8))}\n     state ${JSON.stringify((await Promise.race([machine.say("state"), wait(2000)])) ?? null).slice(0, 1500)}`; throw e; }
  finally { stop.abort(); machine.p.kill("SIGKILL"); line.down(); engine.server.closeAllConnections(); engine.server.close(); chain.stop(); rmSync(dir, { recursive: true, force: true }); }
}
const q = (t: string) => [{ role: "user", content: t }];
const status = (w: World): string | undefined => w.desk.ledger.state.units[w.machine.unit]?.status;
const begin = async (w: World): Promise<void> => { const r = await w.machine.say("agree"); assert.equal(r.error, undefined); await until("serving", () => status(w) === "serving" && Boolean(w.desk.machines.get(w.machine.unit)?.offer)); };
const jobOf = (w: World, id: string) => w.desk.ledger.state.jobs[id];
const refused = async (p: Promise<unknown>, why: RegExp): Promise<void> => { await assert.rejects(p, (e: Error) => { assert.match(e.message, why); return true; }); };
const receipts = (w: World): number => w.desk.log.filter((l: any) => l.record === "receipt").length;

const tests: Record<string, [object, (w: World) => Promise<void>]> = {
  "own use from the first start, and jobs of others only after the owner agreed": [{}, async (w) => {
    // The machine answers its own programs at once and is silent to everybody else, also after a start.
    const mine = async (): Promise<number> => (await fetch(`http://127.0.0.1:${w.machine.door}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ messages: q("own") }) })).status;
    assert.equal(await mine(), 200); await w.machine.cut(); await w.machine.on(); assert.equal(await mine(), 200);
    await wait(1500); assert.equal(w.desk.machines.size, 0, "a machine nobody agreed to says nothing");
    await w.machine.say("own off"); assert.equal(await mine(), 503); await w.machine.cut(); await w.machine.on(); assert.equal(await mine(), 503, "off stays off");
    await w.machine.say("own on"); await w.machine.cut(); await w.machine.on();
    await begin(w);
    for (const t of ["one", "two"]) { const d = await buy(w.desk, w.machine.unit, q(t), { maxTokens: 100 }); assert.equal(d.text, `answer to ${t}`); assert.deepEqual(d.settled, []); }
    await until("the engine to forget each job", () => w.engine.forgot === 2);
    const u = () => w.desk.ledger.state.units[w.machine.unit];
    await until("the payout", () => u().balance === 0);
    assert.deepEqual(Object.values(u().paidTo), [180]); assert.equal(w.desk.ledger.state.work.fees, 20);
    await until("the screen's numbers", async () => { const s = (await w.machine.say("state")).state; return s["account-now"]?.settled === 2 && s["account-now"]?.paidOut === 180 && s.tally.jobs === 2; });
    const own = await (await fetch(`http://127.0.0.1:${w.machine.door}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ messages: q("mine") }) })).json() as any;
    assert.equal(own.choices[0].message.content, "answer to mine");
    assert.equal((await fetch(`http://127.0.0.1:${w.machine.door}/v1/models`, { headers: { origin: "https://example.com" } })).status, 403);
    const kept = async (): Promise<number> => Object.values((await w.machine.say("state")).state.jobs).filter((j: any) => j.reply).length;
    assert.equal(await kept(), 2); await w.machine.say("withdraw"); await until("all sent, and the sealed answers gone", async () => !(await w.machine.say("state")).line && await kept() === 0);
  }],
  "the power goes in the middle of a job": [{}, async (w) => {
    await begin(w); w.engine.hold = true;
    const d = buy(w.desk, w.machine.unit, q("long"));
    await until("the job runs", () => w.engine.asked === 1);
    await w.machine.cut(); w.engine.go(); w.machine.set({ loading: 1 }); await w.machine.on();
    // The engine needs longer than the asker waits before it asks again. The job is not given back for that.
    void wait(17_000).then(() => w.machine.set({ loading: 0 })).catch(() => undefined);
    const done = await d;
    assert.deepEqual(done.settled, []); assert.equal(w.engine.asked, 2, "the work was done again"); assert.equal(receipts(w), 1, "but handed in once");
    assert.ok(w.desk.log.some((l: any) => l.record === "restart" && !l.reasons.length));
  }],
  "the line is cut before the answer leaves": [{}, async (w) => {
    await begin(w); w.engine.hold = true;
    const d = buy(w.desk, w.machine.unit, q("cut"), { timeoutSec: 90 });
    await until("the job runs", () => w.engine.asked === 1);
    w.line.down(); w.engine.go(); await wait(3000); await w.line.wipe();
    assert.deepEqual((await d).settled, []); assert.equal(w.engine.asked, 1, "the stored answer was sent again, not made again");
  }],
  "the same job and the same receipt twice": [{}, async (w) => {
    await begin(w);
    let letter = "";
    const d = await buy(w.desk, w.machine.unit, q("twice"), { onFunded: async (_: string, l: string) => { letter = l; } });
    await w.machine.say(`letter ${letter}`); await w.machine.say(`letter ${letter}`); await wait(1000);
    assert.equal(w.engine.asked, 1); assert.equal((await w.machine.say("state")).state.tally.jobs, 1);
    const again = await w.desk.take({ kind: "receipt", receipt: { ...d.receipt, checker: null } }), other = await w.desk.settle(d.job);
    assert.ok(again.includes("job-not-taken") || again.length === 0 && jobOf(w, d.job).status === "settled", String(again)); assert.ok(other.includes("job-not-accepted"));
    await assert.rejects(w.chain.settle(d.job, "11".repeat(32), 0), (e: Error & { stdout?: string }) => /NotHeld|0x845eadf1/.test(`${e.message} ${e.stdout ?? ""}`), "the chain refuses it too: NotHeld"); // newer versions of cast say it on stdout
  }],
  "a receipt after the money went back": [{ deliverSec: 6 }, async (w) => {
    await begin(w); w.engine.hold = true;
    const d = buy(w.desk, w.machine.unit, q("late"), { timeoutSec: 25 }).catch((e: Error) => e);
    await until("the job runs", () => w.engine.asked === 1);
    w.line.down(); w.engine.go();
    await until("the refund", () => Object.values(w.desk.ledger.state.jobs).some((j: any) => j.status === "refunded"));
    await w.line.wipe(); await d;
    await until("the late receipt", () => receipts(w) >= 1, 45);
    assert.ok(w.desk.log.find((l: any) => l.record === "receipt").reasons.includes("job-not-taken"));
    await until("the machine knows", async () => Object.values((await w.machine.say("state")).state.jobs).some((j: any) => j.refused?.includes("job-not-taken")));
    assert.equal(w.desk.ledger.state.units[w.machine.unit].balance, 0);
  }],
  "a buyer nobody knows, and data that may not come": [{}, async (w) => {
    await begin(w);
    await refused(buy(w.desk, w.machine.unit, q("who"), { by: newParty(), timeoutSec: 4 }), /no-answer/);
    await refused(buy(w.desk, w.machine.unit, q("secret"), { data: "own-machine-only" }), /data-not-allowed/);
    assert.equal(w.engine.asked, 0);
  }],
  "an asker that came onto the list after the owner agreed": [{}, async (w) => {
    const f = join(w.machine.dir, "network.json"), net = JSON.parse(readFileSync(f, "utf8")), list = async (buyers: string[]): Promise<void> => { await w.machine.cut(); writeFileSync(f, JSON.stringify({ ...net, buyers })); await w.machine.on(); await until("the offer", async () => !(await w.machine.say("state")).against.length && Boolean(w.desk.machines.get(w.machine.unit)?.offer)); };
    await w.machine.cut(); writeFileSync(f, JSON.stringify({ ...net, buyers: [newParty().did] })); await w.machine.on(); await begin(w);
    await list(net.buyers); await refused(buy(w.desk, w.machine.unit, q("new"), { timeoutSec: 6 }), /no-answer/); assert.equal(w.engine.asked, 0); assert.equal((await w.machine.say("state")).problem, "asker-not-allowed");
    await wait(1100); await begin(w); assert.deepEqual((await buy(w.desk, w.machine.unit, q("agreed"))).settled, []);
    await list([newParty().did]); await refused(buy(w.desk, w.machine.unit, q("taken off"), { timeoutSec: 6 }), /no-answer/);
  }],
  "work that is not paid, or not paid in full": [{}, async (w) => {
    await begin(w);
    const m = w.desk.machines.get(w.machine.unit), by = w.desk.keys.buyer, at = new Date().toISOString().replace(/\.\d+Z/, "Z"), key = newSeal(), box = boxOf("ab".repeat(16), key);
    const send = async (job: string, ticket: any, maxTokens: number): Promise<any> => w.machine.say(`letter ${seal(by, m.box, { kind: "job", job, data: "public", at, box, ticket, input: { messages: q("free"), maxTokens } })}`);
    const paid = { kind: "ticket", loop: w.desk.context.loop, job: "job-unpaid-1", node: w.desk.ledger.state.units[w.machine.unit].node, buyer: by.did, data: "public", amount: 10, until: Math.floor(Date.now() / 1000) + 600, chainId: 31337 };
    const sign = (p: any, b: object) => ({ body: b, did: p.did, sig: signBy(p, Buffer.from(`awai.agent-server.ticket.v1\n${canonicalJson(b)}`)) });
    await send("job-unpaid-1", null, 10); await send("job-unpaid-1", sign(by, paid), 10); await send("job-unpaid-1", { ...sign(by, paid), did: w.desk.keys.desk.did }, 10);
    const real = sign(w.desk.keys.desk, paid);
    await send("job-unpaid-1", real, 1000); await send("job-unpaid-2", real, 10);
    await send("job-unpaid-1", sign(w.desk.keys.desk, { ...paid, chainId: 1 }), 10); await send("job-unpaid-1", sign(w.desk.keys.desk, { ...paid, until: paid.until - 700 }), 10);
    const r = await send("job-unpaid-1", sign(w.desk.keys.desk, { ...paid, node: by.did }), 10);
    await wait(500); assert.equal(w.engine.asked, 0); assert.equal(r.state.jobs, undefined);
    await send("job-unpaid-1", real, 10); await until("the paid one is done", () => w.engine.asked === 1);
  }],
  "a model that is too slow for the deadline": [{ deliverSec: 5 }, async (w) => {
    await begin(w); w.engine.hold = true;
    const d = buy(w.desk, w.machine.unit, q("slow"), { timeoutSec: 9 }).catch((e: Error) => e);
    await until("the refund", () => Object.values(w.desk.ledger.state.jobs).some((j: any) => j.status === "refunded")); w.engine.hold = false; await d;
    // The slow answer never comes. The machine must let go of it by itself.
    assert.equal(receipts(w), 0); assert.equal((await w.machine.say("state")).state.tally, undefined);
    assert.deepEqual((await buy(w.desk, w.machine.unit, q("quick"), { timeoutSec: 10 })).settled, [], "the next job is not held up");
  }],
  "the owner stops in the middle of a job": [{}, async (w) => {
    await begin(w); w.engine.hold = true;
    const d = buy(w.desk, w.machine.unit, q("stop"), { timeoutSec: 8 }).catch((e: Error) => e);
    await until("the job runs", () => w.engine.asked === 1);
    const mine = async (): Promise<number> => (await fetch(`http://127.0.0.1:${w.machine.door}/health`)).status;
    await w.machine.say("withdraw"); assert.equal(await mine(), 200, "only the lending stops");
    await until("withdrawn and given back", () => status(w) === "withdrawn" && Object.values(w.desk.ledger.state.jobs).every((j: any) => j.status === "refunded"));
    w.engine.go(); await d; await w.machine.cut(); await w.machine.on(); await wait(1500);
    assert.equal(status(w), "withdrawn", "a restart does not start it again"); assert.equal(receipts(w), 0);
    assert.deepEqual((await w.machine.say("state")).against, ["stopped"]);
    await wait(1100); await begin(w); assert.deepEqual((await buy(w.desk, w.machine.unit, q("again"))).settled, []);
  }],
  "a stop on a disk that takes nothing": [{}, async (w) => {
    await begin(w); w.engine.hold = true;
    const d = buy(w.desk, w.machine.unit, q("full"), { timeoutSec: 8 }).catch((e: Error) => e), mine = async (): Promise<number> => (await fetch(`http://127.0.0.1:${w.machine.door}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ messages: q("own") }) })).status;
    await until("the job runs", () => w.engine.asked === 1); chmodSync(w.machine.dir, 0o500);
    try {
      assert.match((await w.machine.say("own off")).error, /state\.json/); assert.match((await w.machine.say("pause")).error, /state\.json/);
      assert.equal(await mine(), 503); const s = await w.machine.say("state"); assert.equal(s.state.run, "on", "the disk still says the old"); assert.equal(s.run, "paused"); assert.deepEqual(s.against, ["paused-by-owner"]);
      await until("the job to end", async () => (await w.machine.say("state")).working === 0, 5);
      w.engine.go(); await refused(buy(w.desk, w.machine.unit, q("next"), { timeoutSec: 5 }), /paused-by-owner/);
    } finally { chmodSync(w.machine.dir, 0o700); }
    await until("the stop on the disk and at the desk", async () => (await w.machine.say("state")).state.run === "paused" && status(w) === "paused" && Object.values(w.desk.ledger.state.jobs).every((j: any) => j.status !== "taken" && j.status !== "funded"), 20);
    await w.machine.say("own off"); await d; assert.equal(receipts(w), 0); await w.machine.cut(); await w.machine.on(); assert.equal(await mine(), 503); assert.deepEqual((await w.machine.say("state")).against, ["paused-by-owner"]);
    // Paused and with nothing to say, the machine reads no mailbox. Taking the agreement back has to wake it.
    await until("nothing left to say", async () => !(await w.machine.say("state")).line); chmodSync(w.machine.dir, 0o500);
    try { assert.match((await w.machine.say("withdraw")).error, /state\.json/); const s = await w.machine.say("state"); assert.equal(s.run, "stopped"); assert.equal(s.line, true); } finally { chmodSync(w.machine.dir, 0o700); }
    await until("the desk to know", async () => status(w) === "withdrawn" && (await w.machine.say("state")).state.run === "stopped", 20);
  }],
  "a stop between the answer and its receipt": [{}, async (w) => {
    await begin(w); w.engine.hold = true;
    const d = buy(w.desk, w.machine.unit, q("late stop"), { timeoutSec: 8 }).then(() => "paid", (e: Error) => e.message);
    await until("the job runs", () => w.engine.asked === 1); w.machine.set({ stopLate: 1 }); w.engine.go();
    await until("paused and given back", () => status(w) === "paused" && Object.values(w.desk.ledger.state.jobs).every((j: any) => j.status === "refunded"));
    assert.notEqual(await d, "paid"); assert.equal(receipts(w), 0); assert.equal((await w.machine.say("state")).state.tally, undefined);
  }],
  "a pause holds over a restart, and only the owner ends it": [{}, async (w) => {
    await begin(w); await w.machine.say("pause"); await until("paused", () => status(w) === "paused");
    await w.machine.cut(); await w.machine.on(); await wait(1500); assert.equal(status(w), "paused");
    await wait(1000); await w.machine.say("resume"); await until("serving again", () => status(w) === "serving");
    assert.deepEqual((await buy(w.desk, w.machine.unit, q("on"))).settled, []);
  }],
  "no model file, then a wrong one, then the right one": [{}, async (w) => {
    w.machine.model(null); await w.machine.say("agree"); await wait(1500);
    assert.deepEqual((await w.machine.say("state")).against.slice(0, 1), ["no-model-file"]); assert.notEqual(status(w), "serving");
    w.machine.model("wrong"); assert.deepEqual((await w.machine.say("state")).against.slice(0, 1), ["wrong-model-file"]);
    w.machine.model("model"); await until("serving", () => status(w) === "serving" && Boolean(w.desk.machines.get(w.machine.unit)?.offer));
    assert.deepEqual((await buy(w.desk, w.machine.unit, q("right"))).settled, []);
  }],
  "a full disk, an engine that fails, a clock that goes back": [{}, async (w) => {
    await begin(w);
    w.machine.set({ free: 1 << 20 }); await refused(buy(w.desk, w.machine.unit, q("full")), /disk-full/);
    w.machine.set({ free: 2 ** 30 }); w.engine.broken = true; await refused(buy(w.desk, w.machine.unit, q("broken")), /no-answer-from-the-model/);
    await until("given back", () => Object.values(w.desk.ledger.state.jobs).every((j: any) => j.status === "refunded"));
    w.engine.broken = false; w.machine.set({ clock: -3600 }); assert.deepEqual((await w.machine.say("state")).against, ["clock-goes-back"]);
  }],
  "another wallet needs the owner, and gets the money from then on": [{}, async (w) => {
    await begin(w); await buy(w.desk, w.machine.unit, q("first"), { maxTokens: 100 });
    const u = () => w.desk.ledger.state.units[w.machine.unit];
    await until("the first payout", () => u().balance === 0 && Object.keys(u().paidTo).length === 1);
    await wait(1100); assert.equal((await w.machine.say("wallet 2")).error, undefined);
    await until("the ledger has it", () => w.desk.log.some((l: any) => l.record === "wallet" && !l.reasons.length));
    await buy(w.desk, w.machine.unit, q("second"), { maxTokens: 100 }); await until("the second payout", () => Object.keys(u().paidTo).length === 2);
    assert.deepEqual(Object.values(u().paidTo), [90, 90]);
  }],
};
const more: typeof tests = {
  "a new wallet, signed while the line was cut for too long": [{ signedWithinSec: 4 }, async (w) => {
    await begin(w); const state = async () => (await w.machine.say("state")).state, first = (await state()).wallet.address;
    w.line.down(); await wait(1100); assert.equal((await w.machine.say("wallet 2")).error, undefined); await wait(5000); await w.line.up();
    await until("the change is refused", async () => (await state()).signAgain === "wallet", 60);
    assert.equal((await state()).wallet.address, first, "the wallet the ledger has"); assert.equal((await state()).signLate, true);
    await buy(w.desk, w.machine.unit, q("paid"), { maxTokens: 100 });
    await until("paid to the old wallet", () => w.desk.ledger.state.units[w.machine.unit].paidTo[first] === 90);
  }],
  "a resume, signed while the line was cut for too long": [{ signedWithinSec: 4 }, async (w) => {
    await begin(w); const state = async () => (await w.machine.say("state")).state;
    await w.machine.say("pause"); await until("paused", () => status(w) === "paused");
    w.line.down(); await wait(1100); await w.machine.say("resume"); await wait(5000); await w.line.up();
    await until("the machine is paused like the ledger", async () => { const s = await state(); return s.signAgain === "resume" && s.signLate === true && s.run === "paused"; }, 60);
    assert.equal(status(w), "paused"); await wait(1100); await w.machine.say("resume"); await until("serving", () => status(w) === "serving");
  }],
  "a stop, pressed while the line was cut for too long": [{ signedWithinSec: 4 }, async (w) => {
    await begin(w);
    w.line.down(); await w.machine.say("withdraw"); await wait(6000); await w.line.up();
    await until("the late stop reaches the ledger", () => status(w) === "withdrawn", 90);
  }],
  "the owner's limits count when the job starts, not when it came": [{}, async (w) => {
    await begin(w); w.engine.hold = true;
    const one = buy(w.desk, w.machine.unit, q("one")); await until("the first runs", () => w.engine.asked === 1);
    const two = refused(buy(w.desk, w.machine.unit, q("two")), /over-the-power-limit/); await until("the second waits", () => Object.values(w.desk.ledger.state.jobs).filter((j: any) => j.status === "taken").length === 2);
    w.machine.set({ watt: 99 }); w.engine.go(); await one; await two;
    assert.equal(w.engine.asked, 1); await until("given back", () => Object.values(w.desk.ledger.state.jobs).filter((j: any) => j.status === "refunded").length === 1);
    w.machine.set({ watt: 45, inUse: 1 }); await refused(buy(w.desk, w.machine.unit, q("not now")), /user-is-active/);
    w.machine.set({ inUse: 0 }); const three = buy(w.desk, w.machine.unit, q("three"), { onFunded: async () => { w.machine.set({ inUse: 1 }); } }); await wait(4000); const before = w.engine.asked;
    // The person came after the price was paid: the job waits, or it was already running.
    assert.ok(before <= 2);
    w.machine.set({ inUse: 0 }); assert.deepEqual((await three).settled, []);
  }],
  "own questions, and hours the owner did not give": [{}, async (w) => {
    await begin(w); await fetch(`http://127.0.0.1:${w.machine.door}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ messages: q("own") }) });
    await refused(buy(w.desk, w.machine.unit, q("soon after")), /user-is-active/);
    await wait(1100); const m = new Date().getUTCHours() * 60, r = await w.machine.say(`agree 1 ${JSON.stringify({ from: (m + 120) % 1440, to: (m + 180) % 1440 })}`); assert.equal(r.error, undefined);
    await until("the new terms", () => w.desk.log.filter((l: any) => l.record === "consent" && !l.reasons.length).length === 2);
    assert.ok((await w.machine.say("state")).against.includes("outside-the-hours"));
  }],
  "a stop and a new agreement while the line is cut": [{}, async (w) => {
    await begin(w); w.line.down(); await wait(1100); await w.machine.say("withdraw"); await wait(1100); assert.equal((await w.machine.say("agree")).error, undefined); await w.line.up();
    await until("the new agreement counts", () => w.desk.log.filter((l: any) => l.record === "consent" && !l.reasons.length).length === 2 && status(w) === "serving", 60);
    assert.deepEqual((await buy(w.desk, w.machine.unit, q("on"))).settled, []);
  }],
  "somebody else at the machine does not become its owner": [{}, async (w) => {
    await begin(w); await wait(1100); const before = (await w.machine.say("other")).state.account;
    assert.equal((await w.machine.say("agree")).error, "not-the-owner"); assert.equal((await w.machine.say("wallet 9")).error, "not-signed-by-the-owner");
    assert.equal((await w.machine.say("back")).state.account, before); assert.equal(status(w), "serving"); assert.equal((await w.machine.say("wallet 2")).error, undefined);
  }],
  "more records than one letter holds": [{}, async (w) => {
    await begin(w); w.line.down(); await w.machine.say("restarts 80"); await w.line.up();
    await until("all of them are answered", async () => (await w.machine.say("state")).state.outbox.length === 0, 90);
    assert.ok(w.desk.log.filter((l: any) => l.record === "restart").length >= 80); assert.deepEqual((await buy(w.desk, w.machine.unit, q("on"))).settled, []);
  }],
};
Object.assign(tests, more);
const chosen = Object.entries(tests).filter(([n]) => !a.only || n.includes(a.only));
if (!chosen.length) throw new Error("no such scenario");
const started = Date.now();
const results = await Promise.all(chosen.map(async ([name, [policy, f]], i) => { await wait(i * 150); const from = Date.now(); try { await world(policy, f); return [name, null, Date.now() - from] as const; } catch (e) { return [name, e as Error, Date.now() - from] as const; } }));
for (const [name, e, ms] of results) console.log(`${e ? "FAIL" : "ok  "} ${name} (${(ms / 1000).toFixed(1)} s)${e ? `\n     ${e.message.slice(0, 4000)}\n${(e.stack ?? "").split("\n").filter((l) => l.includes("loop.mts")).slice(0, 2).join("\n")}` : ""}`);
console.log(`${results.length} scenarios, ${results.filter((r) => r[1]).length} failed, ${((Date.now() - started) / 1000).toFixed(0)} s`);
process.exit(results.some((r) => r[1]) ? 1 : 0);
