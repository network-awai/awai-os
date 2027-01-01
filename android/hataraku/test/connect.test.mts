// The encrypted way from another computer, with the door of the app (core/Face, core/Tls) and the program on the other side (AWAI-5011).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { connect as tcp, createServer as plainServer, type AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { connect as tls, createServer as tlsServer } from "node:tls";
import { request as secure } from "node:https";
import { certificate, connector, digestOf, type Machine } from "../connect/connect.mts";
import { ask, code, command, CURIOUS, fake, free, identity, listen, proofOf, QUESTION } from "./other-side.mts";

const here = import.meta.dirname, bin = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin/") : "", core = join(here, "../src/network/awai/hataraku/core"), out = mkdtempSync(join(tmpdir(), "hataraku-front-"));
execFileSync(`${bin}javac`, ["--release", "17", "-Xlint:all,-serial", "-Werror", "-d", out, ...readdirSync(core).map((f) => join(core, f)), join(here, "CoreTest.java"), join(here, "Front.java")], { stdio: "inherit" });
const front = spawn(`${bin}java`, ["-cp", out, "Front"], { stdio: ["pipe", "pipe", "inherit"] }), lines = createInterface({ input: front.stdout })[Symbol.asyncIterator]();
after(() => { front.stdin.end(); front.kill(); rmSync(out, { recursive: true, force: true }); });
const said = async (): Promise<Record<string, string>> => JSON.parse((await lines.next()).value as string) as Record<string, string>, tell = (c: string): Promise<Record<string, string>> => { front.stdin.write(`${c}\n`); return said(); };
const first = await said(), skip = first.at ? false : "this computer has no private address", [host, port] = (first.at ?? "https://127.0.0.1:1").replace("https://", "").split(":") as [string, string];
let key = first.key ?? ""; const m: Machine = { host, port: Number(port) };
/** Stands between the two and writes down what goes through. */
const between = async (to: Machine): Promise<{ at: Machine; heard: () => string }> => { const all: Buffer[] = []; const s = plainServer((a) => { const b = tcp(to.port, to.host); a.on("data", (d: Buffer) => { all.push(d); b.write(d); }); b.on("data", (d: Buffer) => { all.push(d); a.write(d); }); for (const [x, y] of [[a, b], [b, a]] as const) { x.on("error", () => y.destroy()); x.on("close", () => y.end()); } }); return { at: { host: "127.0.0.1", port: await listen(s) }, heard: () => Buffer.concat(all).toString("latin1") }; };

// The container of the official check has no network at all. There this file is skipped, and it says so; a computer with a network runs it.
// What the program alone protects is in connect-alone.test.mts, which runs everywhere.
test("this computer has an address of a private network, or nothing here is checked", { skip: Object.keys(networkInterfaces()).every((n) => n === "lo") && "NOT CHECKED: this computer has no network, so nothing of this file runs" }, () => assert.ok(first.at));

test("an app of the other computer gets its answer", { skip }, async () => {
  const c = await listen(connector(m)), a = await ask(c, key); assert.equal(a.status, 200, a.text); assert.match(a.text, new RegExp(QUESTION));
  assert.equal((await ask(c, key, { path: "/v1/models" })).status, 200);
  assert.match((await ask(c, key, { path: "/.well-known/agent-card.json" })).text, new RegExp(`"https://${host}:${port}/v1/`));
});

test("what goes over the line shows neither the key nor the question nor the answer", { skip }, async () => {
  const wire = await between(m), pem = await certificate(m, key), body = JSON.stringify({ messages: [{ role: "user", content: QUESTION }] });
  const text = await new Promise<string>((ok, no) => { const r = secure({ host: "127.0.0.1", port: wire.at.port, ca: pem, checkServerIdentity: () => undefined, agent: false, method: "POST", path: "/v1/chat/completions", headers: { host: `${host}:${port}`, authorization: `Bearer ${key}`, "content-length": String(Buffer.byteLength(body)) } }, (a) => { let t = ""; a.on("data", (d) => { t += d; }); a.on("end", () => ok(t)); }); r.on("error", no); r.end(body); });
  assert.match(text, new RegExp(QUESTION)); const heard = wire.heard(); assert.ok(heard.length > 1000); for (const s of [QUESTION, key, "Bearer", "messages"]) assert.ok(!heard.includes(s), s);
});

test("no key, a page, and a key that is not right", { skip }, async () => {
  const c = await listen(connector(m)), none = await ask(c, null); assert.equal(none.status, 401); assert.equal(code(none), "key-needed");
  assert.equal((await ask(c, key, { headers: { origin: "https://example.com" } })).status, 403); assert.equal((await ask(c, key, { headers: { "sec-fetch-site": "cross-site" } })).status, 403); assert.equal((await ask(c, key, { headers: { host: "evil.example:80" } })).status, 403);
  const wrong = await ask(c, "0000-".repeat(7) + "0000"); assert.equal(wrong.status, 502); assert.equal(code(wrong), "not-the-machine-of-this-key");
  assert.equal((await ask(c, key.toUpperCase().replaceAll("-", " "))).status, 200, "as somebody types it");
});

test("another machine at the address gets neither the key nor the question, also when it asks the real one", { skip }, async () => {
  const other = identity(), got: string[] = [];
  // It speaks TLS with a certificate of its own, and hands every word on to the real machine.
  const thief = tlsServer({ cert: other.certificate, key: other.secret }, (a) => { a.on("error", () => a.destroy()); const b = tls({ host: m.host, port: m.port, rejectUnauthorized: false }); b.on("error", () => a.destroy()); a.on("data", (d) => { got.push(String(d)); b.write(String(d).replace(/host: [^\r]+/i, `Host: ${host}:${port}`)); }); b.on("data", (d) => a.write(d)); b.on("close", () => a.end()); });
  const c = await listen(connector({ host: "127.0.0.1", port: await listen(thief) })), a = await ask(c, key);
  assert.equal(a.status, 502); assert.equal(code(a), "not-the-machine-of-this-key");
  assert.match(got.join(""), /^GET \/v1\/proof\?challenge=[0-9a-f]{64} /); assert.ok(!got.join("").includes(key) && !got.join("").includes(QUESTION) && !/authorization/i.test(got.join("")));
  await assert.rejects(certificate({ host: "127.0.0.1", port: (thief.address() as AddressInfo).port }, key), /Another machine answers/);
});

test("somebody who lets the proof through to the real machine and takes the question gets nothing either", { skip }, async () => {
  const other = identity(), got: string[] = []; let turn = 0, honest = (n: number): boolean => n === 0;
  const mine = await listen(tlsServer({ cert: other.certificate, key: other.secret }, (a) => { a.on("error", () => a.destroy()); a.on("data", (d) => { got.push(String(d)); a.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nme"); }); }));
  const between = await listen(plainServer((a) => { const b = honest(turn++) ? tcp(m.port, m.host) : tcp(mine, "127.0.0.1"); a.pipe(b); b.pipe(a); for (const [x, y] of [[a, b], [b, a]] as const) { x.on("error", () => y.destroy()); x.on("close", () => y.destroy()); } }));
  // The first line is for the proof, the second for the question.
  const c = await listen(connector({ host, port: m.port, through: async () => tcp(between, "127.0.0.1") })), a = await ask(c, key);
  assert.equal(a.status, 502); assert.equal(code(a), "not-the-machine-of-this-key"); assert.equal(turn, 2, "the proof was asked for"); assert.deepEqual(got, []);
  // And later, when the machine has proven itself before.
  turn = 0;
  honest = () => true; assert.equal((await ask(c, key)).status, 200);
  honest = () => false; const late = await ask(c, key); assert.equal(late.status, 502); assert.equal(code(late), "not-the-machine-of-this-key"); assert.deepEqual(got, []);
});

test("a proof that failed once is asked for again", { skip }, async () => {
  const s = await fake(identity(), () => ""); let to: Machine = s.at; const c = await listen(connector({ host, port: m.port, through: async () => tcp(to.port, to.host) }));
  assert.equal(code(await ask(c, key)), "not-the-machine-of-this-key"); to = m; assert.equal((await ask(c, key)).status, 200, "the right machine is back");
});

test("somebody who knows the key cannot take the place of a machine that was proven before", { skip }, async () => {
  const s = await fake(identity(), proofOf(digestOf(key))); let to: Machine = m; const c = await listen(connector({ host, port: m.port, through: async () => tcp(to.port, to.host) }));
  assert.equal((await ask(c, key)).status, 200); to = s.at; const a = await ask(c, key); assert.equal(a.status, 502); assert.equal(code(a), "not-the-machine-of-this-key"); assert.deepEqual(s.got, []);
  // What the README says: a program that starts now cannot tell the two apart.
  assert.equal((await ask(await listen(connector(s.at)), key, { headers: { cookie: "a=1", "x-more": "2" } })).status, 200);
  const q = s.got.at(-1)!; assert.match(q, /authorization: Bearer/i); assert.doesNotMatch(q, /cookie|x-more/i, "only what the machine needs");
});

test("the machine gets another key or another certificate", { skip }, async () => {
  const c = await listen(connector(m)); assert.equal((await ask(c, key)).status, 200);
  await tell("another certificate"); assert.equal(code(await ask(c, key)), "not-the-machine-of-this-key"); assert.equal((await ask(await listen(connector(m)), key)).status, 200, "after a new start");
  const d = await listen(connector(m)), old = key; assert.equal((await ask(d, key)).status, 200); key = (await tell("another key")).key!; assert.equal((await ask(d, old)).status, 401, "the machine refuses the old key itself"); assert.equal((await ask(d, key)).status, 200);
  assert.equal(code(await ask(await listen(connector(m)), old)), "not-the-machine-of-this-key", "to a program that starts now the old key proves nothing");
});

test("a start of the app keeps the certificate, as long as key and address are the same", { skip }, async () => {
  const c = await tell("start again"); assert.equal(c.kept, c.last); for (const k of ["none", "elsewhere", "other", "broken"]) assert.notEqual(c[k], c.last, k);
  assert.equal(new X509Certificate(Buffer.from(c.elsewhere!, "hex")).checkIP("192.0.2.7"), "192.0.2.7");
});

test("many first questions at once are all answered", { skip }, async () => { const c = await listen(connector(m)); assert.deepEqual((await Promise.all(Array.from({ length: 8 }, () => ask(c, key, { path: "/v1/models" })))).map((a) => a.status).filter((s) => s !== 200 && s !== 503), []); });

test("a stranger makes the machine sign only so often, and that stops nobody with the key", { skip }, async () => {
  const id = await tell("another certificate"); assert.ok(id.at); let hands = 0; const c = await listen(connector(m)); assert.equal((await ask(c, key)).status, 200);
  const knock = (): Promise<boolean> => new Promise((ok) => { const s = tls({ host: m.host, port: m.port, rejectUnauthorized: false }, () => { s.destroy(); ok(true); }); s.on("error", () => ok(false)); s.on("close", () => ok(false)); });
  for (let i = 0; i < 40; i++) if (await knock()) hands++; assert.ok(hands > 5 && hands <= 20, String(hands));
  await new Promise((ok) => setTimeout(ok, 10_200)); for (let i = 0; i < 30; i++) assert.equal((await ask(c, key, { path: "/v1/models" })).status, 200, "whoever shows the key is not counted");
});

test("the door: no words without TLS, no proof for a bad question, and five seconds for a stranger", { skip }, async () => {
  const raw = (first: string | null, each?: string): Promise<{ text: string; ms: number }> => new Promise((ok) => { const from = Date.now(), s = tcp(m.port, m.host); let t = ""; const more = each ? setInterval(() => s.write(each), 500) : undefined; if (first) s.write(first); s.on("data", (d) => { t += d.toString("latin1"); }); s.on("error", () => undefined); s.on("close", () => { clearInterval(more); ok({ text: t, ms: Date.now() - from }); }); });
  assert.doesNotMatch((await raw(`GET /v1/models HTTP/1.1\r\nHost: ${host}:${port}\r\nAuthorization: Bearer ${key}\r\n\r\n`)).text, /HTTP/);
  const slow = await raw("\x16\x03\x01\x02\x00\x01", "\x00"); assert.ok(slow.ms > 3000 && slow.ms < 8000, `a handshake letter by letter: ${slow.ms} ms`);
  const over = (path: string): Promise<string> => new Promise((ok) => { const s = tls({ host: m.host, port: m.port, rejectUnauthorized: false }, () => s.write(`GET ${path} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`)); let t = ""; s.on("data", (d) => { t += String(d); }); s.on("error", () => undefined); s.on("close", () => ok(t)); });
  assert.match(await over(`/v1/proof?challenge=${"0".repeat(64)}`), /^HTTP\/1.1 200/); for (const p of ["/v1/proof", "/v1/proof?challenge=", `/v1/proof?challenge=${"0".repeat(63)}`, `/v1/proof?challenge=${"0".repeat(64)}&x=1`, "/v1/models"]) assert.match(await over(p), /^HTTP\/1.1 401/, p);
});

test("only new TLS: 1.3 for the program, at least 1.2 at the door", { skip }, async () => {
  const s = await fake(identity(), proofOf(digestOf(key)), { maxVersion: "TLSv1.2" }); assert.equal(code(await ask(await listen(connector(s.at)), key)), "machine-not-reached"); assert.deepEqual(s.got, []);
  const door = (v: "TLSv1.1" | "TLSv1.2" | "TLSv1.3"): Promise<string | null> => new Promise((ok) => { const c = tls({ host: m.host, port: m.port, rejectUnauthorized: false, minVersion: v, maxVersion: v, ciphers: "DEFAULT:@SECLEVEL=0" }, () => { ok(c.getProtocol()); c.destroy(); }); c.on("error", () => ok(null)); });
  assert.deepEqual([await door("TLSv1.1"), await door("TLSv1.2"), await door("TLSv1.3")], [null, "TLSv1.2", "TLSv1.3"]);
});

test("the program as people start it: only this computer reaches it, and no certificate ends it", { skip }, async () => {
  const id = identity(CURIOUS), s = await fake(id, () => ""), p = await free(), c = command(`https://127.0.0.1:${s.at.port}/v1`, "--port", String(p)); await c.ready();
  for (let i = 0; i < 2; i++) assert.equal((await ask(p, key)).status, 502); assert.ok(s.hands() > 0, "the two did speak TLS with that certificate"); assert.equal(c.p.exitCode, null); assert.ok(!c.says().includes(key));
  assert.equal(await new Promise((ok) => { const x = tcp(p, host, () => { x.destroy(); ok("open"); }); x.on("error", () => ok("closed")); }), "closed");
});

test("the program writes the certificate only when it was proven", { skip }, async () => {
  const file = join(out, "machine.pem"), run = (to: Machine, k: string) => { const c = command(`${to.host}:${to.port}`, "--certificate", file); c.p.stdin.end(`${k}\n`); return c.ended; };
  assert.equal(await run((await fake(identity(), () => "0".repeat(64))).at, key), 1); assert.equal(await run(m, ""), 1); assert.ok(!existsSync(file));
  assert.equal(await run(m, key), 0); assert.equal(readFileSync(file, "utf8"), await certificate(m, key));
});

test("a program that checks certificates by itself can use the proven one", { skip }, async () => {
  const pem = await certificate(m, key), c = new X509Certificate(pem); assert.equal(c.checkIP(host), host); assert.equal(c.ca, false); assert.equal(c.subject, "CN=Hataraku"); assert.ok(c.verify(c.publicKey));
  const status = await new Promise<number>((ok, no) => { secure({ host, port: m.port, ca: pem, agent: false, path: "/v1/models", headers: { authorization: `Bearer ${key}` } }, (a) => { a.resume(); ok(a.statusCode!); }).on("error", no).end(); }); assert.equal(status, 200);
});

test("the door that is not encrypted gives no proof, and the program does not use it", { skip }, async () => {
  const p = await tell("plain"); assert.match(p.at!, /^http:/);
  const a = await ask(await listen(connector(m)), key); assert.equal(a.status, 502); assert.equal(code(a), "machine-not-reached");
  const s = await new Promise<number>((ok, no) => { request({ host, port: m.port, path: `/v1/proof?challenge=${"0".repeat(64)}`, headers: { host: `${host}:${port}` } }, (r) => { r.resume(); ok(r.statusCode!); }).on("error", no).end(); }); assert.equal(s, 401);
});
