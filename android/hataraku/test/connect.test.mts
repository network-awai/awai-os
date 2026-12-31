// The encrypted way from another computer, with the door of the app (core/Face, core/Tls) and the program on the other side (AWAI-5011).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { request } from "node:http";
import { connect as tcp, createServer as plainServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { connect as tls, createServer as tlsServer } from "node:tls";
import { request as secure } from "node:https";
import { certificate, connector, type Machine } from "../connect/connect.mts";

const here = import.meta.dirname, bin = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin/") : "", core = join(here, "../src/network/awai/hataraku/core"), out = mkdtempSync(join(tmpdir(), "hataraku-front-"));
execFileSync(`${bin}javac`, ["--release", "17", "-Xlint:all,-serial", "-Werror", "-d", out, ...readdirSync(core).map((f) => join(core, f)), join(here, "CoreTest.java"), join(here, "Front.java")], { stdio: "inherit" });
const front = spawn(`${bin}java`, ["-cp", out, "Front"], { stdio: ["pipe", "pipe", "inherit"] }), lines = createInterface({ input: front.stdout })[Symbol.asyncIterator]();
const open: Server[] = []; after(() => { front.stdin.end(); front.kill(); for (const s of open) s.close(); rmSync(out, { recursive: true, force: true }); });
const said = async (): Promise<Record<string, string>> => JSON.parse((await lines.next()).value as string) as Record<string, string>, tell = (c: string): Promise<Record<string, string>> => { front.stdin.write(`${c}\n`); return said(); };
const first = await said(), skip = first.at ? false : "this computer has no private address", [host, port] = (first.at ?? "https://127.0.0.1:1").replace("https://", "").split(":") as [string, string];
let key = first.key ?? ""; const m: Machine = { host, port: Number(port) }, QUESTION = "a secret about the contract";
const listen = async (s: Server, at = "127.0.0.1"): Promise<number> => { open.push(s); await new Promise<void>((ok) => s.listen(0, at, ok)); return (s.address() as AddressInfo).port; };
interface Said { readonly status: number; readonly text: string }
const ask = (at: number, k: string | null, more: { path?: string; headers?: Record<string, string> } = {}): Promise<Said> => new Promise((ok, no) => {
  const body = more.path ? undefined : JSON.stringify({ messages: [{ role: "user", content: QUESTION }] });
  const r = request({ host: "127.0.0.1", port: at, path: more.path ?? "/v1/chat/completions", method: body ? "POST" : "GET", headers: { ...(k === null ? {} : { authorization: `Bearer ${k}` }), ...(body ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } : {}), ...more.headers } }, (a) => { let t = ""; a.setEncoding("utf8"); a.on("data", (d: string) => { t += d; }); a.on("end", () => ok({ status: a.statusCode!, text: t })); });
  r.on("error", no); r.end(body);
});
const code = (s: Said): string => (JSON.parse(s.text) as { error: { code: string } }).error.code;
/** Stands between the two and writes down what goes through. */
const between = async (to: Machine): Promise<{ at: Machine; heard: () => string }> => { const all: Buffer[] = []; const s = plainServer((a) => { const b = tcp(to.port, to.host); a.on("data", (d: Buffer) => { all.push(d); b.write(d); }); b.on("data", (d: Buffer) => { all.push(d); a.write(d); }); for (const [x, y] of [[a, b], [b, a]] as const) { x.on("error", () => y.destroy()); x.on("close", () => y.end()); } }); return { at: { host: "127.0.0.1", port: await listen(s) }, heard: () => Buffer.concat(all).toString("latin1") }; };

test("this computer has an address of a private network, or nothing here was checked", () => assert.ok(first.at));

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
  assert.equal((await ask(c, key, { headers: { origin: "https://example.com" } })).status, 403); assert.equal((await ask(c, key, { headers: { host: "evil.example:80" } })).status, 403);
  const wrong = await ask(c, "0000-".repeat(7) + "0000"); assert.equal(wrong.status, 502); assert.equal(code(wrong), "not-the-machine-of-this-key");
  assert.equal((await ask(c, key.toUpperCase().replaceAll("-", " "))).status, 200, "as somebody types it");
});

test("another machine at the address gets neither the key nor the question, also when it asks the real one", { skip }, async () => {
  const other = await tell("somebody else"), got: string[] = [];
  // It speaks TLS with a certificate of its own, and hands every word on to the real machine.
  const thief = tlsServer({ cert: other.certificate, key: other.secret }, (a) => { a.on("error", () => a.destroy()); const b = tls({ host: m.host, port: m.port, rejectUnauthorized: false }); b.on("error", () => a.destroy()); a.on("data", (d) => { got.push(String(d)); b.write(String(d).replace(/host: [^\r]+/i, `Host: ${host}:${port}`)); }); b.on("data", (d) => a.write(d)); b.on("close", () => a.end()); });
  const c = await listen(connector({ host: "127.0.0.1", port: await listen(thief) })), a = await ask(c, key);
  assert.equal(a.status, 502); assert.equal(code(a), "not-the-machine-of-this-key");
  assert.match(got.join(""), /^GET \/v1\/proof\?challenge=[0-9a-f]{64} /); assert.ok(!got.join("").includes(key) && !got.join("").includes(QUESTION) && !/authorization/i.test(got.join("")));
  await assert.rejects(certificate({ host: "127.0.0.1", port: (thief.address() as AddressInfo).port }, key), /Another machine answers/);
});

test("somebody who lets the proof through to the real machine and takes the question gets nothing either", { skip }, async () => {
  const other = await tell("somebody else"), got: string[] = []; let turn = 0, honest = (n: number): boolean => n === 1;
  const mine = await listen(tlsServer({ cert: other.certificate, key: other.secret }, (a) => { a.on("error", () => a.destroy()); a.on("data", (d) => { got.push(String(d)); a.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nme"); }); }));
  const between = await listen(plainServer((a) => { const b = honest(turn++) ? tcp(m.port, m.host) : tcp(mine, "127.0.0.1"); a.pipe(b); b.pipe(a); for (const [x, y] of [[a, b], [b, a]] as const) { x.on("error", () => y.destroy()); x.on("close", () => y.destroy()); } }));
  // The first line is for the question, the second for the proof.
  const c = await listen(connector({ host, port: m.port, through: async () => tcp(between, "127.0.0.1") })), a = await ask(c, key);
  assert.equal(a.status, 502); assert.equal(code(a), "not-the-machine-of-this-key"); assert.equal(turn, 2, "the proof was asked for"); assert.deepEqual(got, []);
  // And later, when the machine has proven itself before.
  honest = () => true; assert.equal((await ask(c, key)).status, 200);
  const from = turn; honest = (n) => n > from; const late = await ask(c, key); assert.equal(late.status, 502); assert.equal(code(late), "not-the-machine-of-this-key"); assert.deepEqual(got, []);
});

test("the machine changes its key or its certificate while the program runs", { skip }, async () => {
  const c = await listen(connector(m)); assert.equal((await ask(c, key)).status, 200);
  await tell("another certificate"); assert.equal((await ask(c, key)).status, 200, "the key proves the new one too");
  const old = key; key = (await tell("another key")).key!; assert.equal((await ask(c, old)).status, 401, "the certificate was proven before, and the machine refuses the old key itself"); assert.equal((await ask(c, key)).status, 200);
  assert.equal(code(await ask(await listen(connector(m)), old)), "not-the-machine-of-this-key", "to a program that starts now the old key proves nothing");
});

test("the door: no words without TLS, no proof for a bad question, and five seconds for a stranger", { skip }, async () => {
  const raw = (first: string | null, each?: string): Promise<{ text: string; ms: number }> => new Promise((ok) => { const from = Date.now(), s = tcp(m.port, m.host); let t = ""; const more = each ? setInterval(() => s.write(each), 500) : undefined; if (first) s.write(first); s.on("data", (d) => { t += d.toString("latin1"); }); s.on("error", () => undefined); s.on("close", () => { clearInterval(more); ok({ text: t, ms: Date.now() - from }); }); });
  assert.doesNotMatch((await raw(`GET /v1/models HTTP/1.1\r\nHost: ${host}:${port}\r\nAuthorization: Bearer ${key}\r\n\r\n`)).text, /HTTP/);
  const slow = await raw("\x16\x03\x01\x02\x00\x01", "\x00"); assert.ok(slow.ms > 3000 && slow.ms < 8000, `a handshake letter by letter: ${slow.ms} ms`);
  const over = (path: string): Promise<string> => new Promise((ok) => { const s = tls({ host: m.host, port: m.port, rejectUnauthorized: false }, () => s.write(`GET ${path} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`)); let t = ""; s.on("data", (d) => { t += String(d); }); s.on("error", () => undefined); s.on("close", () => ok(t)); });
  assert.match(await over(`/v1/proof?challenge=${"0".repeat(64)}`), /^HTTP\/1.1 200/); for (const p of ["/v1/proof", "/v1/proof?challenge=", `/v1/proof?challenge=${"0".repeat(63)}`, `/v1/proof?challenge=${"0".repeat(64)}&x=1`, "/v1/models"]) assert.match(await over(p), /^HTTP\/1.1 401/, p);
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
