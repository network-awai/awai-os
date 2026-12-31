#!/usr/bin/env node
/**
 * Runs on the computer of somebody who uses the AI of a Hataraku machine in the same network. The app they use talks to this
 * program at http://127.0.0.1:18900/v1, with the key from the screen of the machine. This program talks to the machine, encrypted.
 *
 *   node connect.mts 192.0.2.20 [--port 18900] [--certificate <file.pem>]
 *
 * Before it hands over the key or a word of the question, the machine has to prove that the certificate of this very connection is
 * its own. Only a machine that knows the key can do that (core/Tls.java), so nobody has to compare a fingerprint, and there is no
 * switch that leaves the check out. The program keeps nothing on the disk: the key comes with each question, and only what was
 * proven is remembered while it runs. A key that was proven once goes to no other machine until the program is started again. It listens on 127.0.0.1 only and writes neither keys nor texts anywhere.
 *
 * --certificate writes the proven certificate to a file and ends, for a program that can check it by itself (SSL_CERT_FILE,
 * NODE_EXTRA_CA_CERTS). It then reads the key from standard input.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual, X509Certificate } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIPv4, type Socket } from "node:net";
import { connect as tls, type TLSSocket } from "node:tls";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";

export const PORT = 18900;
const WAIT_MS = 10_000, /** An answer takes three minutes at most. A machine that lost its power says nothing any more. */ SILENT_MS = 240_000;
/** What the caller has to know. `NOT_IT` covers a key that was replaced too: from here the two look the same. */
const SAYS = {
  "key-needed": "The app sent no key. Give it the key from the screen of the machine as its API key.",
  "not-a-key": "This is not a key of a Hataraku machine. Give the app the key from the screen of the machine as its API key.",
  "web-pages-are-not-served": "This address is not for web pages.",
  "machine-not-reached": "The machine does not answer at this address. It may be off, closed to other computers, open without encryption, have another address now, or be answering too many at once.",
  "not-the-machine-of-this-key": "Another machine answers at this address, or the key is no longer the right one. Neither the key nor the question was sent. Look at the address and the key on the screen of the machine.",
} as const;
type Why = keyof typeof SAYS;
export class Refused extends Error { readonly why: Why; readonly status: number; constructor(why: Why, status: number) { super(SAYS[why]); this.why = why; this.status = status; } }

const sha256 = (b: string | Uint8Array): string => createHash("sha256").update(b).digest("hex");
/** As `Lan.digest` does it: groups, capital letters and the letters that look like numbers are for the reader only. */
export const digestOf = (key: string): string => {
  const k = key.toLowerCase().replace(/[\s-]/g, "").replace(/o/g, "0").replace(/[il]/g, "1");
  // "EMPTY" and the like stand in many apps where a key belongs. Somebody who guesses that could prove anything with it.
  if (!/^[0-9a-hjkmnp-tv-z]{32}$/.test(k)) throw new Refused("not-a-key", 401);
  return sha256(k);
};

export interface Machine { readonly host: string; readonly port: number; /** For a check that reaches the machine's network another way. */ readonly through?: () => Promise<Socket> }
interface Line { readonly socket: TLSSocket; /** SHA-256 of the public key this connection was made with. */ readonly speaker: string; readonly pem: string }
/** A connection that is encrypted, with somebody. Who it is has to be proven before anything is said. */
const dialOnce = async (m: Machine): Promise<Line | null> => { const by = m.through ? { socket: await m.through() } : { host: m.host, port: m.port }; return new Promise((ok, no) => {
  const socket = tls({ ...by, rejectUnauthorized: false /* no authority can know this certificate; `prove` checks it */, minVersion: "TLSv1.3" });
  const fail = (e?: unknown): void => { socket.destroy(); if ((e as { code?: string } | undefined)?.code === "ECONNRESET") ok(null); else no(new Refused("machine-not-reached", 502)); };
  const gone = (): void => fail(); socket.setTimeout(WAIT_MS, gone); socket.once("error", fail); socket.once("close", gone);
  socket.once("secureConnect", () => {
    socket.setTimeout(0); socket.off("error", fail); socket.off("close", gone); socket.on("error", () => socket.destroy());
    // Not getPeerCertificate(): that one ends the whole program for a certificate with a curve Node has no name for.
    try { const c = socket.getPeerX509Certificate(); if (c) ok({ socket, speaker: sha256(c.publicKey.export({ type: "spki", format: "der" })), pem: c.toString() }); else fail(); } catch { fail(); }
  });
}); };
/** The machine hangs up without a word when too many stand in its door. Nothing was said by then, so it can be tried again. */
const dial = async (m: Machine): Promise<Line> => { for (let i = 1; i <= 4; i++) { const l = await dialOnce(m); if (l) return l; if (i < 4) await wait(i * 250); } throw new Refused("machine-not-reached", 502); };
const over = (l: Line, m: Machine, method: string, path: string, headers: Record<string, string>): ReturnType<typeof request> => request({ createConnection: () => l.socket, method, path, headers: { ...headers, host: `${m.host}:${m.port}`, connection: "close" } });

/** Lets whoever is at the other end of a connection prove that it knows the key and speaks with this certificate. */
async function prove(m: Machine, digest: string): Promise<Line> {
  const line = await dial(m), challenge = randomBytes(32).toString("hex");
  const said = await new Promise<string>((ok) => {
    const r = over(line, m, "GET", `/v1/proof?challenge=${challenge}`, {}), late = setTimeout(() => { r.destroy(); ok(""); }, WAIT_MS), end = (s: string): void => { clearTimeout(late); ok(s); };
    r.on("error", () => end("")); r.on("response", (a) => { let t = ""; a.setEncoding("utf8"); a.on("data", (d: string) => { t += d; if (t.length > 4096) r.destroy(); }); a.on("end", () => end(t)); a.on("close", () => end("")); }); r.end();
  });
  line.socket.destroy();
  let proof = ""; try { proof = String((JSON.parse(said) as { proof?: unknown }).proof ?? ""); } catch { /* no proof */ }
  const want = createHmac("sha256", Buffer.from(digest, "hex")).update(`awai-hataraku-certificate-v1\n${challenge}\n${line.speaker}`).digest();
  if (!/^[0-9a-f]{64}$/.test(proof) || !timingSafeEqual(Buffer.from(proof, "hex"), want)) throw new Refused("not-the-machine-of-this-key", 502);
  return line;
}

/** The proven certificate as text, for a program that checks it by itself. */
export const certificate = async (m: Machine, key: string): Promise<string> => (await prove(m, digestOf(key))).pem;

/** Passes on what an app of this computer asks, once the machine has proven itself for the key the app sent. */
export function connector(m: Machine): Server {
  /** The public key that was proven with a key, or is being proven right now. It stays: the machine keeps its own as long as it keeps the key, so another one is somebody who only knows the key. */
  const proven = new Map<string, Promise<string>>();
  const speakerOf = (digest: string): Promise<string> => { let p = proven.get(digest); if (!p) { p = prove(m, digest).then((l) => l.speaker); proven.set(digest, p); p.catch(() => proven.delete(digest)); } return p; };
  const passed = ["content-type", "content-length", "transfer-encoding", "accept", "authorization"];
  const answer = async (q: IncomingMessage, a: ServerResponse): Promise<void> => {
    if (q.headers.origin !== undefined || q.headers["sec-fetch-site"] === "cross-site" || !/^(127\.0\.0\.1|localhost):\d+$/.test(q.headers.host ?? "")) throw new Refused("web-pages-are-not-served", 403);
    const key = /^Bearer (\S.*)$/i.exec(q.headers.authorization ?? "")?.[1]; if (!key) throw new Refused("key-needed", 401);
    const speaker = await speakerOf(digestOf(key)), line = await dial(m);
    if (line.speaker !== speaker) { line.socket.destroy(); throw new Refused("not-the-machine-of-this-key", 502); }
    if (a.destroyed) { line.socket.destroy(); return; }
    const headers = Object.fromEntries(passed.flatMap((k) => (q.headers[k] === undefined ? [] : [[k, String(q.headers[k])]])));
    line.socket.setTimeout(SILENT_MS, () => line.socket.destroy());
    await new Promise<void>((ok, no) => {
      const r = over(line, m, q.method ?? "GET", q.url ?? "/", headers);
      r.on("error", () => no(new Refused("machine-not-reached", 502)));
      r.on("response", (from) => { const { connection: _c, "keep-alive": _k, ...h } = from.headers; a.writeHead(from.statusCode ?? 502, h); from.pipe(a); from.on("aborted", () => a.destroy()); from.on("close", ok); });
      // Whoever gives up here is given up there too, or the machine would go on writing for nobody.
      a.on("close", () => { r.destroy(); line.socket.destroy(); ok(); });
      q.pipe(r);
    });
  };
  return createServer((q, a) => { answer(q, a).catch((e: unknown) => {
    if (a.headersSent) { a.destroy(); return; }
    const r = e instanceof Refused ? e : new Refused("machine-not-reached", 502);
    a.writeHead(r.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", connection: "close" }).end(JSON.stringify({ error: { message: r.message, type: "awai", code: r.why } }));
  }); });
}

if (import.meta.main) {
  const { values: v, positionals: [where, ...more] } = parseArgs({ allowPositionals: true, options: { port: { type: "string", default: String(PORT) }, certificate: { type: "string" } } });
  // The screen shows https://192.0.2.20:18900/v1, and people copy all of it.
  const [host = "", at = String(PORT)] = (where ?? "").replace(/^https:\/\//, "").replace(/\/.*$/, "").split(":");
  if (!isIPv4(host) || !/^\d{1,5}$/.test(at) || more.length) { console.error("usage: node connect.mts <address on the screen of the machine> [--port 18900] [--certificate <file.pem>]"); process.exit(2); }
  const m: Machine = { host, port: Number(at) };
  if (v.certificate !== undefined) {
    console.error("Key:"); let key = ""; for await (const d of process.stdin.setEncoding("utf8")) { key += d; if (key.includes("\n")) break; }
    try { writeFileSync(v.certificate, await certificate(m, key.trim())); console.error(`The machine proved that this certificate is its own: ${v.certificate}`); process.exit(0); } catch (e) { console.error((e as Error).message); process.exit(1); }
  }
  const s = connector(m); s.on("error", (e) => { console.error(`This program cannot listen at 127.0.0.1:${v.port}: ${e.message}`); process.exit(1); });
  s.listen(Number(v.port), "127.0.0.1", () => console.error(`Ready. In your app, use the address http://127.0.0.1:${v.port}/v1 and the key from the screen of the machine.`));
}
