// What the tests of connect/connect.mts share: an app that asks, and machines at 127.0.0.1 that are not the door of the app (AWAI-5081).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac, createSign, generateKeyPairSync, X509Certificate } from "node:crypto";
import { request } from "node:http";
import { createServer as plainServer, type AddressInfo, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { after } from "node:test";
import { createServer as tlsServer, type TlsOptions, type TLSSocket } from "node:tls";
import type { Machine } from "../connect/connect.mts";

// A line that is still open when a test failed would keep the whole check from ending.
const open: Server[] = [], lines = new Set<Socket>(); after(() => { for (const s of open) s.close(); for (const l of lines) l.destroy(); });
export const QUESTION = "a secret about the contract";
export const listen = async (s: Server, at = "127.0.0.1"): Promise<number> => { open.push(s); s.on("connection", (l: Socket) => { lines.add(l); l.on("close", () => lines.delete(l)); }); await new Promise<void>((ok) => s.listen(0, at, ok)); return (s.address() as AddressInfo).port; };
export const free = async (): Promise<number> => { const s = plainServer(), p = await new Promise<number>((ok) => s.listen(0, "127.0.0.1", () => ok((s.address() as AddressInfo).port))); await new Promise((ok) => s.close(ok)); return p; };

export interface Said { readonly status: number; readonly text: string }
export const ask = (at: number, k: string | null, more: { path?: string; headers?: Record<string, string> } = {}): Promise<Said> => new Promise((ok, no) => {
  const body = more.path ? undefined : JSON.stringify({ messages: [{ role: "user", content: QUESTION }] });
  const r = request({ host: "127.0.0.1", port: at, path: more.path ?? "/v1/chat/completions", method: body ? "POST" : "GET", headers: { ...(k === null ? {} : { authorization: `Bearer ${k}` }), ...(body ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } : {}), ...more.headers } }, (a) => { let t = ""; a.setEncoding("utf8"); a.on("data", (d: string) => { t += d; }); a.on("error", no); a.on("end", () => ok({ status: a.statusCode!, text: t })); });
  r.on("error", no); r.end(body);
});
export const code = (s: Said): string => (JSON.parse(s.text) as { error: { code: string } }).error.code;
/** The program as people start it. */
export const command = (...a: string[]) => { const p = spawn(process.execPath, [join(import.meta.dirname, "../connect/connect.mts"), ...a], { stdio: ["pipe", "pipe", "pipe"] }); let says = ""; for (const o of [p.stdout, p.stderr]) o.on("data", (d) => { says += String(d); }); const ended = new Promise<number | null>((ok) => p.on("close", ok)); after(() => p.kill()); return { p, ended, says: () => says, ready: async () => { for (let i = 0; i < 100 && !says.includes("Ready."); i++) await new Promise((ok) => setTimeout(ok, 50)); assert.match(says, /Ready\./); } }; };

/** The fixed certificate of these tests, for 192.0.2.1 (an address for examples). Its name says what it is, and nobody has its key. */
const TEST_ONLY = `-----BEGIN CERTIFICATE-----
MIIBzzCCAXWgAwIBAgIBATAKBggqhkjOPQQDAjBPMRIwEAYDVQQKDAlURVNUIE9O
TFkxOTA3BgNVBAMMMFRFU1QgT05MWSAtIG5vIHJlYWwgbWFjaGluZSBoYXMgdGhp
cyBjZXJ0aWZpY2F0ZTAgFw0yNzAxMDEwMDUzMDlaGA8yMTI2MTIwODAwNTMwOVow
TzESMBAGA1UECgwJVEVTVCBPTkxZMTkwNwYDVQQDDDBURVNUIE9OTFkgLSBubyBy
ZWFsIG1hY2hpbmUgaGFzIHRoaXMgY2VydGlmaWNhdGUwWTATBgcqhkjOPQIBBggq
hkjOPQMBBwNCAATNnEjFHvLbH2+f06GOmOaOOlypif3IIg5vfE2Sd95sifqpnoJf
rTlmlMxW+vBM8Lmpukf/XZ1OcA7aJv4BFKL5o0AwPjAdBgNVHQ4EFgQULTu96TwK
CWhrWAlCut9bmE2IC3kwDwYDVR0RBAgwBocEwAACATAMBgNVHRMBAf8EAjAAMAoG
CCqGSM49BAMCA0gAMEUCIE7otp7fdcxkwBBGM8Fm2l4/QJL4+iUuv4Y6Vi7BCq+P
AiEAs6EK6S8nEEH0zjazNykjhftpEVT4UFMl/WPVPeO+D3Q=
-----END CERTIFICATE-----
`;
export interface Identity { readonly certificate: string; readonly secret: string }
/** That certificate with a key made right now: this repository keeps no private key, not even one for tests (AWAI-4195). */
export const identity = (namedCurve = "prime256v1"): Identity => {
  const k = generateKeyPairSync("ec", { namedCurve }), parts = (b: Buffer): Buffer[] => { const l: Buffer[] = []; for (let i = 0; i < b.length; ) { const n = b[i + 1]!, h = n < 128 ? 2 : 2 + (n & 127), size = n < 128 ? n : b.readUIntBE(i + 2, n & 127); l.push(b.subarray(i, i + h + size)); i += h + size; } return l; };
  const inside = (b: Buffer): Buffer => b.subarray(b[1]! < 128 ? 2 : 2 + (b[1]! & 127)), wrap = (tag: number, ...p: Buffer[]): Buffer => { const b = Buffer.concat(p), n = b.length; return Buffer.concat([Buffer.from(n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]), b]); };
  const [body, how] = parts(inside(new X509Certificate(TEST_ONLY).raw)), p = parts(inside(body!)); p[6] = k.publicKey.export({ type: "spki", format: "der" }); const signed = wrap(0x30, ...p);
  return { certificate: `-----BEGIN CERTIFICATE-----\n${wrap(0x30, signed, how!, wrap(3, Buffer.from([0]), createSign("sha256").update(signed).sign(k.privateKey))).toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----\n`, secret: k.privateKey.export({ type: "pkcs8", format: "pem" }) as string };
};
/** A curve that OpenSSL knows and Node has no name for. */
export const CURIOUS = "brainpoolP256r1";

type Knows = (challenge: string, speaker: string) => string | Promise<string>;
export interface Fake { readonly at: Machine; readonly got: string[]; readonly hands: () => number }
/** `beside`: what stands next to the proof. `reply`: what it does with a question instead of answering it. */
interface Manners extends TlsOptions { readonly beside?: object; readonly reply?: (a: TLSSocket) => void }
/** A machine at 127.0.0.1. It proves what `knows` makes it prove, answers every question, and writes down everything it hears. */
export const fake = async (id: Identity, knows: Knows, { beside, reply, ...more }: Manners = {}): Promise<Fake> => {
  const got: string[] = []; let hands = 0; const speaker = createHash("sha256").update(new X509Certificate(id.certificate).publicKey.export({ type: "spki", format: "der" })).digest("hex");
  const s = tlsServer({ cert: id.certificate, key: id.secret, ...more }, (a) => { hands++; a.on("error", () => a.destroy()); a.once("data", (d) => { got.push(String(d)); void (async () => { const c = /challenge=(\w+)/.exec(String(d))?.[1]; if (!c && reply) return reply(a); const body = c ? JSON.stringify({ proof: await knows(c, speaker), ...beside }) : "{}"; a.end(`HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n\r\n${body}`); })(); }); });
  s.on("tlsClientError", () => undefined); return { at: { host: "127.0.0.1", port: await listen(s) }, got, hands: () => hands };
};
/** What a machine says that knows this key. The connection it says it over is another matter. */
export const proofOf = (digest: string) => (challenge: string, speaker: string): string => createHmac("sha256", Buffer.from(digest, "hex")).update(`awai-hataraku-certificate-v1\n${challenge}\n${speaker}`).digest("hex");
