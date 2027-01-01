// What connect/connect.mts protects, checked at 127.0.0.1 only: no network, no Java, nothing skipped (AWAI-5081). So the official
// check runs all of it. The machines here are made up; `connect.test.mts` has the real door of the app.
import assert from "node:assert/strict";
import { createHash, X509Certificate } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as secure } from "node:https";
import { request } from "node:http";
import { connect as tcp, createServer as plainServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { certificate, connector, digestOf, type Machine } from "../connect/connect.mts";
import { ask, code, command, CURIOUS, fake, free, identity, listen, proofOf, QUESTION } from "./other-side.mts";

const out = mkdtempSync(join(tmpdir(), "hataraku-alone-")); after(() => rmSync(out, { recursive: true, force: true }));
/** No machine has this key: Hataraku draws its keys, and this one can be read. */
const KEY = "test-0n1y-n0t-a-rea1-key-n0t-a-rea1-key-00", NOT_IT = "not-the-machine-of-this-key";
const right = proofOf(digestOf(KEY)), id = identity();
/** Everybody at the address of the machine is at 127.0.0.1 here. `to` says who takes the next line. */
const at = (to: () => Machine): Machine => ({ host: "127.0.0.1", port: 1, through: async () => { const m = to(); return tcp(m.port, m.host); } });
const late = (ms: number): Promise<string> => new Promise((ok) => setTimeout(() => ok("nothing happened"), ms).unref());
const quiet = (got: readonly string[]): void => { const all = got.join(""); for (const s of [KEY, digestOf(KEY), QUESTION, "uthorization"]) assert.ok(!all.includes(s), s); };

test("the certificate of these tests is nobody's", () => {
  const c = new X509Certificate(id.certificate), d = new X509Certificate(identity().certificate); assert.match(c.subject, /^O=TEST ONLY\nCN=TEST ONLY - no real machine has this certificate$/);
  assert.ok(c.verify(c.publicKey)); assert.notDeepEqual(c.publicKey.export({ type: "spki", format: "der" }), d.publicKey.export({ type: "spki", format: "der" }), "a new key each time");
});

test("the machine that knows the key gets the question, and only what it needs", async () => {
  const s = await fake(id, right), a = await ask(await listen(connector(s.at)), KEY, { headers: { cookie: "a=1", "x-more": "2" } }); assert.equal(a.status, 200, a.text);
  assert.equal(s.got.length, 2); quiet([s.got[0]!]); assert.match(s.got[1]!, new RegExp(`authorization: Bearer ${KEY}`, "i")); assert.doesNotMatch(s.got[1]!, /cookie|x-more/i);
});

test("a machine without the right proof gets neither the key nor the question", async () => {
  for (const [name, knows] of Object.entries<(c: string, by: string) => string>({ nothing: () => "", zeros: () => "0".repeat(64), "the challenge": (c) => c, "another key": proofOf(digestOf("0".repeat(32))), "no speaker": (c) => right(c, ""), "almost right": (c, by) => { const p = right(c, by); return p.slice(0, -1) + (p.endsWith("0") ? "1" : "0"); } })) {
    const s = await fake(id, knows), a = await ask(await listen(connector(s.at)), KEY); assert.equal(a.status, 502, name); assert.equal(code(a), NOT_IT, name);
    assert.equal(s.got.length, 1, name); assert.match(s.got[0]!, /^GET \/v1\/proof\?challenge=[0-9a-f]{64} /); quiet(s.got);
  }
});

test("somebody who has the proof made by the real machine gets nothing", async () => {
  const real = await fake(id, right), by = (c: string): Promise<string> => new Promise((ok, no) => { secure({ host: real.at.host, port: real.at.port, path: `/v1/proof?challenge=${c}`, rejectUnauthorized: false, agent: false }, (a) => { let t = ""; a.on("data", (d) => { t += String(d); }); a.on("end", () => ok((JSON.parse(t) as { proof: string }).proof)); }).on("error", no).end(); });
  const thief = await fake(identity(), by), a = await ask(await listen(connector(thief.at)), KEY); assert.equal(real.got.length, 1, "the real machine made the proof"); assert.equal(code(a), NOT_IT); assert.equal(thief.got.length, 1); quiet(thief.got);
});

test("the proof over one line and the question over another: the second line must have the same certificate", async () => {
  const real = await fake(id, right), thief = await fake(identity(), right); let line = 0;
  const first = await ask(await listen(connector(at(() => (line++ === 0 ? real : thief).at))), KEY); assert.equal(first.status, 502); assert.equal(code(first), NOT_IT); assert.equal(line, 2); assert.deepEqual(thief.got, []);
});

test("somebody who knows the key cannot take the place of a machine that was proven before", async () => {
  const real = await fake(id, right), thief = await fake(identity(), right); let to = real; const c = await listen(connector(at(() => to.at)));
  assert.equal((await ask(c, KEY)).status, 200); to = thief; for (let i = 0; i < 2; i++) assert.equal(code(await ask(c, KEY)), NOT_IT); assert.deepEqual(thief.got, []); to = real; assert.equal((await ask(c, KEY)).status, 200);
});

test("what one key proved counts for no other key", async () => {
  const s = await fake(id, right), c = await listen(connector(s.at)), another = "0000-".repeat(7) + "0000"; assert.equal((await ask(c, KEY)).status, 200);
  const a = await ask(c, another); assert.equal(a.status, 502); assert.equal(code(a), NOT_IT); assert.equal(s.got.length, 3); assert.match(s.got[2]!, /^GET \/v1\/proof\?/); assert.ok(!s.got.join("").includes(another)); quiet([s.got[2]!]);
});

test("a proof that failed once is asked for again", async () => {
  const real = await fake(id, right), wrong = await fake(identity(), () => ""); let to = wrong; const c = await listen(connector(at(() => to.at)));
  assert.equal(code(await ask(c, KEY)), NOT_IT); to = real; assert.equal((await ask(c, KEY)).status, 200, "the right machine is back");
});

test("a proof is asked for anew each time, and an old one is worth nothing", async () => {
  const s = await fake(id, (_c, by) => right("0".repeat(64), by)); for (let i = 0; i < 2; i++) assert.equal(code(await ask(await listen(connector(s.at)), KEY)), NOT_IT);
  const asked = s.got.map((g) => /challenge=([0-9a-f]{64}) /.exec(g)![1]); assert.equal(asked.length, 2); assert.notEqual(asked[0], asked[1]);
});

test("what is not a key of a machine proves nothing, also to a machine that guesses it", async () => {
  for (const k of ["EMPTY", "-", "x", "sk-no-key-required", KEY.slice(0, -1), `${KEY}0`, `${KEY.slice(0, -1)}u`]) {
    const s = await fake(id, proofOf(createHash("sha256").update(k.toLowerCase().replace(/[\s-]/g, "").replace(/o/g, "0").replace(/[il]/g, "1")).digest("hex"))), a = await ask(await listen(connector(s.at)), k);
    assert.equal(a.status, 401, k); assert.equal(code(a), "not-a-key"); assert.equal(s.hands(), 0, "nobody was asked"); await assert.rejects(certificate(s.at, k), /not a key/);
  }
  await assert.rejects(certificate((await fake(id, right)).at, ""), /not a key/);
});

test("no key, a page, and the key as somebody types it", async () => {
  const s = await fake(id, right), c = await listen(connector(s.at)), none = await ask(c, null); assert.equal(none.status, 401); assert.equal(code(none), "key-needed");
  for (const headers of [{ origin: "https://example.com" }, { "sec-fetch-site": "cross-site" }, { host: "evil.example:80" }, { host: "127.0.0.1.evil.example:80" }, { host: "localhost.evil.example:80" }]) assert.equal((await ask(c, KEY, { headers })).status, 403); assert.equal(s.hands(), 0, "nobody was asked");
  assert.equal((await ask(c, KEY.toUpperCase().replaceAll("-", " "))).status, 200);
});

test("only TLS 1.3", async () => { const s = await fake(id, right, { maxVersion: "TLSv1.2" }); assert.equal(code(await ask(await listen(connector(s.at)), KEY)), "machine-not-reached"); assert.deepEqual(s.got, []); });

test("the program as people start it: only 127.0.0.1 reaches it, and no certificate ends it", async () => {
  const s = await fake(identity(CURIOUS), () => ""), p = await free(), c = command(`https://127.0.0.1:${s.at.port}/v1`, "--port", String(p)); await c.ready();
  for (let i = 0; i < 2; i++) assert.equal((await ask(p, KEY)).status, 502); assert.ok(s.hands() > 0, "the two did speak TLS with that certificate"); assert.equal(c.p.exitCode, null); assert.ok(!c.says().includes(KEY));
  // Linux has all of 127.0.0.0/8, so a program that listens everywhere shows itself there. Elsewhere connect.test.mts asks at the real address.
  if (process.platform === "linux") assert.equal(await new Promise((ok) => { const x = tcp(p, "127.0.0.2", () => { x.destroy(); ok("open"); }); x.on("error", () => ok("closed")); }), "closed");
});

test("the program says nothing about what goes through it", async () => {
  const s = await fake(id, right), p = await free(), c = command(`127.0.0.1:${s.at.port}`, "--port", String(p)); await c.ready(); assert.equal((await ask(p, KEY)).status, 200); c.p.kill(); await c.ended; quiet([c.says()]); assert.equal(c.says().trim().split("\n").length, 1, c.says());
});

test("an answer that breaks off does not look complete", async () => {
  const s = await fake(id, right, { reply: (a) => a.write("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nhalf\r\n", () => setTimeout(() => a.destroy(), 50)) }); await assert.rejects(ask(await listen(connector(s.at)), KEY));
});

test("when the app gives up, the machine hears it", async () => {
  let asked = (): void => undefined, gone = (): void => undefined; const there = new Promise<void>((ok) => { asked = ok; }), left = new Promise<string>((ok) => { gone = () => ok("closed"); });
  const s = await fake(id, right, { reply: (a) => { a.on("close", gone); a.resume(); asked(); } }), r = request({ host: "127.0.0.1", port: await listen(connector(s.at)), path: "/v1/models", headers: { authorization: `Bearer ${KEY}` } }); r.on("error", () => undefined); r.end();
  await there; r.destroy(); assert.equal(await Promise.race([left, late(3000)]), "closed");
});

test("a strange machine holds nobody up: a long proof, a handshake and a proof that never come", async () => {
  assert.equal(code(await ask(await listen(connector((await fake(id, right, { beside: { x: "x".repeat(200_000) } })).at)), KEY)), NOT_IT, "too long");
  const mute = { host: "127.0.0.1", port: await listen(plainServer((a) => { a.on("error", () => undefined); a.resume(); })) }, slow = await fake(id, () => new Promise<string>(() => undefined));
  const said = await Promise.all([mute, slow.at].map(async (to) => Promise.race([ask(await listen(connector(to)), KEY).then(code), late(20_000)]))); assert.deepEqual(said, ["machine-not-reached", NOT_IT]);
});

test("the program writes the certificate only when it was proven", async () => {
  const file = join(out, "machine.pem"), run = (to: Machine, k: string) => { const c = command(`${to.host}:${to.port}`, "--certificate", file); c.p.stdin.end(`${k}\n`); return c.ended; }, s = await fake(id, right);
  assert.equal(await run((await fake(identity(), () => "0".repeat(64))).at, KEY), 1); assert.equal(await run(s.at, ""), 1); assert.ok(!existsSync(file));
  assert.equal(await run(s.at, KEY), 0); assert.equal(readFileSync(file, "utf8"), id.certificate);
});
