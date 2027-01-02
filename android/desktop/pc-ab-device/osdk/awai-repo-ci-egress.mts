/**
 * The way out of an install step (AWAI-4910). Its container has no network (`--network none`). A socket file is mounted into
 * it, and behind that file a proxy on gad answers. A process in the container can ignore the proxy settings, but then there is
 * nowhere to go: there is no other interface, no route and no DNS. The proxy knows two ways:
 *
 * - REGISTRIES: a tunnel to a name. What goes through is encrypted, so the name is all that is known. A name is allowed here
 *   only when its servers answer for no other site (awai-repo-ci-egress-check.mts asks each of them).
 * - READERS: the proxy itself asks for a path of a known form, without anything that identifies somebody.
 *
 * Both lists are in this file and come with the client, so a pull request can not add to them. Its own .npmrc,
 * .cargo/config.toml or gradle settings can only choose among them. A registry can also take packages from who brings a token
 * of its own, so no secret may ever be in an install container.
 *
 * On gad this file runs alone: `serve <socket>` until its parent ends. It prints one line per refused name.
 */
import { lookup } from "node:dns/promises";
import { chmodSync, createReadStream, createWriteStream, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Agent, request } from "node:https";
import { BlockList, connect, isIPv4, isIPv6, type LookupFunction, type Socket } from "node:net";
import { dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";

/** Whole names, port 443. */
export const REGISTRIES: readonly string[] = [
  "registry.npmjs.org",
  "codeload.github.com", // npm packages that are named by a commit
];

const PROXY = "http://127.0.0.1:3128";
const CRATE = "[A-Za-z0-9_-]{1,64}", REPO = "[A-Za-z0-9][A-Za-z0-9-]{0,38}/(?!\\.)[A-Za-z0-9._-]{1,100}?";

export interface Reader {
  method: "GET" | "POST";
  path: RegExp;
  /** The address it is read from, made from the groups of `path`. */
  from: (m: RegExpExecArray) => string;
  /** Never changes once it is published, and its client checks it: kept on gad under this name. */
  keepAs?: (m: RegExpExecArray) => string;
}
/** What the proxy reads itself. The hosts here are fixed; only the parts that `path` lets through come from the container. */
export const READERS: readonly Reader[] = [
  { method: "GET", path: new RegExp(`^/crates/index/((?:[12]|3/[a-z0-9_-]|[a-z0-9_-]{2}/[a-z0-9_-]{2})/${CRATE})$`), from: (m) => `https://index.crates.io/${m[1]}` },
  { method: "GET", path: new RegExp(`^/crates/dl/(${CRATE})/([0-9][0-9A-Za-z.+-]{0,63})/download$`), from: (m) => `https://static.crates.io/crates/${m[1]}/${m[1]}-${encodeURIComponent(m[2]!)}.crate`, keepAs: (m) => `${m[1]}-${m[2]}.crate` },
  // git clone and fetch of public repositories; a push asks for another service
  { method: "GET", path: new RegExp(`^/github/(${REPO})(?:\\.git)?/info/refs\\?service=git-upload-pack$`), from: (m) => `https://github.com/${m[1]}.git/info/refs?service=git-upload-pack` },
  { method: "POST", path: new RegExp(`^/github/(${REPO})(?:\\.git)?/git-upload-pack$`), from: (m) => `https://github.com/${m[1]}.git/git-upload-pack` },
];
const CRATES_CONFIG = JSON.stringify({ dl: `${PROXY}/crates/dl` });
/** cargo reads this file from the root of the container. */
const CARGO_CONFIG = `[source.crates-io]\nreplace-with = "awai"\n[source.awai]\nregistry = "sparse+${PROXY}/crates/index/"\n`;
/** Headers that are passed on. None of them can carry a name or a token. */
const ASK_HEADERS = ["accept", "content-type", "content-encoding", "git-protocol"], ANSWER_HEADERS = ["content-type", "content-length", "content-encoding", "etag", "last-modified", "location"];

const MAX_HELLO = 5 + 16 * 1024, MAX_OPEN = 256, HELLO_MS = 20_000, IDLE_MS = 120_000, MAX_ASK = 16 * 1024 * 1024;

const NOT_PUBLIC = new BlockList();
// the first numbers of each net, and how many bits of the address they fix
for (const [start, bits] of [[[0], 8], [[10], 8], [[100, 64], 10], [[127], 8], [[169, 254], 16], [[172, 16], 12], [[192, 0, 0], 24], [[192, 0, 2], 24],
  [[192, 88, 99], 24], [[192, 168], 16], [[198, 18], 15], [[198, 51, 100], 24], [[203, 0, 113], 24], [[224], 3]] as const) {
  NOT_PUBLIC.addSubnet([...start, 0, 0, 0].slice(0, 4).join("."), bits, "ipv4");
}
const GLOBAL_V6 = new BlockList(), NOT_PUBLIC_V6 = new BlockList();
GLOBAL_V6.addSubnet("2000::", 3, "ipv6");
// these carry or stand for other addresses, or are for examples
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) NOT_PUBLIC_V6.addSubnet(net, bits, "ipv6");

export const isPublicAddress = (ip: string): boolean =>
  isIPv4(ip) ? !NOT_PUBLIC.check(ip, "ipv4") : isIPv6(ip) && GLOBAL_V6.check(ip, "ipv6") && !NOT_PUBLIC_V6.check(ip, "ipv6");

/**
 * The server name in the first TLS record: undefined while bytes are missing, null when there is none. A server for many
 * sites goes by this name and not by the one that was asked for with CONNECT, so both have to be the same.
 */
export function helloName(b: Buffer): string | null | undefined {
  if (b.length < 5) return b.length && b[0] !== 22 ? null : undefined;
  if (b[0] !== 22) return null;
  const end = 5 + b.readUInt16BE(3);
  if (end > MAX_HELLO) return null;
  if (b.length < end) return undefined;
  try {
    const r = b.subarray(5, end);
    // the hello is whole in this record, or it is refused
    if (r[0] !== 1 || 4 + r.readUIntBE(1, 3) !== r.length) return null;
    let o = 38;
    o += 1 + r.readUInt8(o);
    o += 2 + r.readUInt16BE(o);
    o += 1 + r.readUInt8(o);
    o += 2;
    let name: string | null = null;
    while (o < r.length) {
      const type = r.readUInt16BE(o), length = r.readUInt16BE(o + 2), x = r.subarray(o + 4, o + 4 + length);
      if (x.length !== length) return null;
      if (type === 0) {
        // one list with one host name, and only once
        if (name !== null || x.readUInt16BE(0) !== length - 2 || x[2] !== 0 || x.readUInt16BE(3) !== length - 5) return null;
        name = x.subarray(5).toString("latin1").toLowerCase();
      }
      // an encrypted greeting: the name outside need not be the real one
      if (type === 0xfe0d) return null;
      o += 4 + length;
    }
    return name;
  } catch {
    return null;
  }
}

export interface ProxyDeps {
  names: readonly string[];
  resolve: (host: string) => Promise<string[]>;
  open: (ip: string, port: number) => Socket;
  /** Reads from one of READERS. */
  ask: (url: string, method: string, headers: Record<string, string>, body: IncomingMessage, answer: (r: IncomingMessage) => void, failed: () => void) => void;
  refused: (what: string) => void;
  /** The folder for what is kept. Only this proxy writes there; no container sees it. */
  keep?: string;
}

/** What is shown of a name from the container: no control characters, no long text. */
const shown = (s: string) => s.replace(/[^A-Za-z0-9.:/_[\]-]/g, "?").slice(0, 100);
const kept = (from: IncomingMessage, names: string[]) => Object.fromEntries(names.flatMap((n) => (typeof from.headers[n] === "string" ? [[n, from.headers[n] as string]] : [])));

export function registryProxy(d: ProxyDeps): Server {
  const names = new Set(d.names), said = new Set<string>();
  const note = (what: string) => {
    if (said.has(what) || said.size >= 20) return;
    said.add(what);
    d.refused(what);
  };
  const server = createServer({ maxHeaderSize: 16 * 1024 }, (q, r) => read(d, q, r, note));
  server.on("connect", (q, inside, head) => void tunnel(d, names, q.url ?? "", inside, head, note));
  server.on("clientError", (_e, s) => s.destroy());
  server.maxConnections = MAX_OPEN;
  return server;
}

/** Keeps an answer that came whole. Two at once write a file each, and the last one stays. */
function keepWhole(a: IncomingMessage, file: string): void {
  const part = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}`, out = createWriteStream(part);
  const drop = () => (out.destroy(), rmSync(part, { force: true }));
  out.on("error", drop).on("finish", () => (a.complete && out.bytesWritten === Number(a.headers["content-length"]) ? renameSync(part, file) : drop()));
  a.once("close", () => a.complete || drop());
  a.pipe(out);
}

/** Makes the folder, and removes what nobody asked for in 30 days. */
export function tidy(dir: string, now = Date.now()): string {
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) {
    const s = statSync(`${dir}/${f}`, { throwIfNoEntry: false });
    if (s && now - s.mtimeMs > 30 * 86_400_000) rmSync(`${dir}/${f}`, { force: true });
  }
  return dir;
}

function read(d: ProxyDeps, q: IncomingMessage, r: ServerResponse, note: (what: string) => void): void {
  const end = (status: number, text = "") => void r.writeHead(status, { connection: "close" }).end(text);
  // a client that uses the proxy setting for this address too asks with the whole address
  const url = q.url ?? "", path = url.startsWith(`${PROXY}/`) ? url.slice(PROXY.length) : url;
  if (q.method === "GET" && path === "/crates/index/config.json") return void r.end(CRATES_CONFIG);
  for (const x of READERS) {
    const m = x.method === q.method ? x.path.exec(path) : null;
    if (!m) continue;
    const file = d.keep && x.keepAs ? `${d.keep}/${x.keepAs(m)}` : null;
    if (file) {
      try {
        const { size } = statSync(file);
        utimesSync(file, new Date(), new Date());
        r.writeHead(200, { "content-length": size });
        return void createReadStream(file).on("error", () => r.destroy()).pipe(r);
      } catch {
        // not there yet
      }
    }
    let size = 0;
    q.on("data", (b: Buffer) => (size += b.length) > MAX_ASK && q.destroy());
    return d.ask(x.from(m), x.method, kept(q, ASK_HEADERS), q, (a) => {
      r.writeHead(a.statusCode ?? 502, kept(a, ANSWER_HEADERS));
      a.pipe(r);
      if (file && a.statusCode === 200) keepWhole(a, file);
      a.once("error", () => r.destroy());
      r.once("close", () => a.destroy());
    }, () => (r.headersSent ? r.destroy() : end(502)));
  }
  note(path.startsWith("/") ? `${q.method === "GET" ? "" : `${shown(q.method ?? "")} `}${shown(path)}` : `${shown(url)} without HTTPS`);
  end(403);
}

async function tunnel(d: ProxyDeps, names: ReadonlySet<string>, to: string, inside: Duplex, head: Buffer, note: (what: string) => void): Promise<void> {
  const status = (text: string) => void inside.end(`HTTP/1.1 ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  const refuse = (what: string) => (note(what), status("403 Not a package registry"));
  inside.on("error", () => inside.destroy());
  // nothing is read while a name is looked up, so nothing collects here
  inside.pause();
  const cut = to.lastIndexOf(":"), host = to.slice(0, cut).toLowerCase(), port = to.slice(cut + 1);
  if (port !== "443" || !names.has(host)) return refuse(shown(port === "443" ? host : to));
  let ips: string[];
  try {
    ips = await d.resolve(host);
  } catch {
    return status("502 The name was not found");
  }
  // connected to this very address later: a second question could get another answer
  if (!ips.length || !ips.every(isPublicAddress)) return refuse(`${host} (its address is not public)`);
  if (inside.destroyed) return;
  const late = setTimeout(() => inside.destroy(), HELLO_MS);
  inside.once("close", () => clearTimeout(late));
  let got = head;
  const next = () => {
    const name = helloName(got);
    if (name === undefined) return;
    clearTimeout(late);
    inside.off("data", more);
    inside.pause();
    if (name !== host) {
      note(name ? `${shown(name)} (asked for as ${host})` : `${host} without TLS or without a readable name`);
      return void inside.destroy();
    }
    const outside = d.open(ips[0]!, 443), end = () => (inside.destroy(), outside.destroy());
    for (const e of ["error", "close", "timeout"]) outside.once(e, end);
    inside.once("close", end);
    outside.setTimeout(IDLE_MS);
    outside.once("connect", () => {
      outside.write(got);
      inside.pipe(outside).pipe(inside);
    });
  };
  const more = (b: Buffer) => {
    got = Buffer.concat([got, b]);
    next();
  };
  inside.write("HTTP/1.1 200 Connection established\r\n\r\n");
  inside.on("data", more);
  inside.resume();
  next();
}

/** In the container: port 3128 of its own loopback leads to the socket file. Every image has python3. */
const FORWARDER = `import socket,threading
s=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(("127.0.0.1",3128));s.listen(256);print("ready",flush=True)
def copy(a,b):
  try:
    while d:=a.recv(65536): b.sendall(d)
  except OSError: pass
  for x in (a,b):
    try: x.shutdown(socket.SHUT_RDWR)
    except OSError: pass
def one(c):
  u=socket.socket(socket.AF_UNIX)
  try: u.connect("/awai-net/s")
  except OSError: c.close();return
  t=threading.Thread(target=copy,args=(u,c),daemon=True);t.start();copy(c,u);t.join();u.close();c.close()
while True: threading.Thread(target=one,args=(s.accept()[0],),daemon=True).start()`;

const JAVA = ["-Djava.net.useSystemProxies=false", ...["http", "https"].flatMap((p) => [`-D${p}.proxyHost=127.0.0.1`, `-D${p}.proxyPort=3128`])].join(" ");

const hasCargo = (image: string) => /^awai-ci-(?:rust|android):/.test(image);
export type PhaseNetwork = "none" | "registries";

/** The `docker run` arguments of a phase: never a network. An install step gets the socket file of netDir(name). */
export const egressArgs = (network: PhaseNetwork, name: string, image: string): string[] => [
  "--network", "none",
  ...(hasCargo(image) ? ["--tmpfs", "/.cargo:rw,nosuid,size=64k,mode=1777"] : []),
  ...(network === "none" ? [] : socketArgs(netDir(name))),
];
const socketArgs = (net: string): string[] => [
  "--volume", `${net}:/awai-net:ro`,
  ...["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"].flatMap((k) => ["--env", `${k}=${PROXY}`]),
  "--env", "NODE_USE_ENV_PROXY=1",
  "--env", `JAVA_TOOL_OPTIONS=${JAVA}`,
  "--env", "GIT_CONFIG_COUNT=1", "--env", `GIT_CONFIG_KEY_0=url.${PROXY}/github/.insteadOf`, "--env", "GIT_CONFIG_VALUE_0=https://github.com/",
];

const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

/**
 * The command of a phase with what has to come before it. cargo keeps packages under the address they came from, so the steps
 * without a way out need the same setting as the install.
 */
export const egressCommand = (network: PhaseNetwork, image: string, command: string): string =>
  (hasCargo(image) ? `printf %s ${q(CARGO_CONFIG)} > /.cargo/config.toml\n` : "") + (network === "none" ? command : withForwarder(command));
const withForwarder = (command: string): string => `exec 9< <(exec python3 -I -c ${q(FORWARDER)}); read -r -t 20 _ <&9 || { echo "the way to the package registries did not open"; exit 1; }\n${command}`;

/** The folder of the socket file on gad. */
export const netDir = (name: string): string => `/tmp/awai-ci-net-${name}`;

/** The gad command of an install step: the proxy, the container, and at the end one line per refused name. `serve` starts this file. */
export function withRegistries(net: string, serve: string, command: string): string {
  const d = q(net);
  return `bash -c ${q([
    `rm -rf ${d} && mkdir -m 700 ${d} || exit 1`,
    `( ${serve} ) > ${q(`${net}.log`)} 2>&1 & p=$!`,
    `trap 'kill $p 2>/dev/null; rm -rf ${net} ${net}.log' EXIT`,
    `for i in $(seq 100); do test -S ${d}/s && break; sleep 0.1; done`,
    `test -S ${d}/s || { echo "the proxy for the package registries did not start"; cat ${q(`${net}.log`)}; exit 1; }`,
    `( ${command} ); r=$?`,
    `cat ${q(`${net}.log`)}`,
    "exit $r",
  ].join("\n"))}`;
}

if (process.argv[1] && process.argv[2] === "serve" && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = process.argv[1], socket = process.argv[3]!, parent = process.ppid;
  const addresses = async (host: string) => (await lookup(host, { all: true, family: 4 })).map((a) => a.address);
  const publicOnly: LookupFunction = (host, options, done) => void addresses(host).then((ips) => {
    if (!ips.length || !ips.every(isPublicAddress)) throw new Error(`${host}: its address is not public`);
    if (options.all) done(null, ips.map((address) => ({ address, family: 4 })));
    else done(null, ips[0]!, 4);
  }).catch((e: Error) => done(e, "", 4));
  const agent = new Agent({ keepAlive: true, maxSockets: 32, lookup: publicOnly });
  registryProxy({
    names: REGISTRIES,
    // beside the folder this file was laid into (HELPER_DIR in awai-repo-ci.mts)
    keep: tidy(join(dirname(file), "..", "awai-repo-ci-crates")),
    resolve: addresses,
    open: (host, port) => connect({ host, port }),
    ask: (url, method, headers, body, answer, failed) => {
      const out = request(url, { method, agent, timeout: IDLE_MS, headers: { "user-agent": "git/2 (package install)", ...headers } }, answer);
      out.on("error", failed).on("timeout", () => out.destroy());
      body.once("close", () => body.complete || out.destroy());
      body.pipe(out);
    },
    refused: (what) => console.log(`install: refused ${what}. It is not on the list in awai-repo-ci-egress.mts.`),
  }).listen(socket, () => chmodSync(socket, 0o600));
  setInterval(() => process.ppid !== parent && process.exit(0), 5_000);
}
