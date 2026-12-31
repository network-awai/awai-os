/**
 * The way out of an install step (AWAI-4910). Its container has no network (`--network none`). A socket file is mounted into
 * it, and behind that file a proxy on gad connects to the names below and to nothing else. A process in the container can
 * ignore the proxy settings, but then there is nowhere to go: there is no other interface, no route and no DNS.
 *
 * The list is in this file and comes with the client, so a pull request can not add to it. Its own .npmrc, .cargo/config.toml
 * or gradle settings can only choose among these names.
 *
 * On gad this file runs alone: `serve <socket>` until its parent ends. It prints one line per refused name.
 */
import { lookup } from "node:dns/promises";
import { chmodSync } from "node:fs";
import { createServer, connect, BlockList, isIPv4, isIPv6, type Server, type Socket } from "node:net";
import { fileURLToPath } from "node:url";

/** Whole names, HTTPS only. Each serves packages to be read. */
export const REGISTRIES: readonly string[] = [
  "registry.npmjs.org",
  "codeload.github.com", // npm packages that are named by a commit
  "index.crates.io",
  "static.crates.io",
];

const MAX_HEAD = 8 * 1024, MAX_HELLO = 5 + 16 * 1024, MAX_OPEN = 256, HELLO_MS = 20_000, IDLE_MS = 120_000;

const NOT_PUBLIC = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) NOT_PUBLIC.addSubnet(net, bits, "ipv4");
const GLOBAL_V6 = new BlockList(), NOT_PUBLIC_V6 = new BlockList();
GLOBAL_V6.addSubnet("2000::", 3, "ipv6");
// these carry or stand for other addresses, or are for examples
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) NOT_PUBLIC_V6.addSubnet(net, bits, "ipv6");

export const isPublicAddress = (ip: string): boolean =>
  isIPv4(ip) ? !NOT_PUBLIC.check(ip, "ipv4") : isIPv6(ip) && GLOBAL_V6.check(ip, "ipv6") && !NOT_PUBLIC_V6.check(ip, "ipv6");

/** The name and port of `CONNECT name:port HTTP/1.x`; null for every other request. */
export function connectTarget(head: string): { host: string; port: number } | null {
  const m = /^CONNECT ([A-Za-z0-9.:[\]_-]{1,255}):(\d{1,5}) HTTP\/1\.[01]\r\n/.exec(head);
  return m ? { host: m[1]!.toLowerCase(), port: Number(m[2]) } : null;
}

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
  refused: (what: string) => void;
}

/** What is shown of a name from the container: no control characters, no long text. */
const shown = (s: string) => s.replace(/[^A-Za-z0-9.:_[\]-]/g, "?").slice(0, 100);

export function registryProxy(d: ProxyDeps): Server {
  const names = new Set(d.names), said = new Set<string>();
  const refuse = (s: Socket, what: string, answer = true) => {
    if (!said.has(what) && said.size < 20) {
      said.add(what);
      d.refused(what);
    }
    if (answer) s.end("HTTP/1.1 403 Not a package registry\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    else s.destroy();
  };
  const server = createServer((inside) => {
    inside.on("error", () => inside.destroy());
    inside.setTimeout(HELLO_MS, () => inside.destroy());
    let got = Buffer.alloc(0), target: string | null = null, address = "", busy = false;
    const read = (chunk: Buffer) => {
      got = Buffer.concat([got, chunk]);
      if (!busy) void next();
    };
    const next = async () => {
      if (target === null) {
        const end = got.indexOf("\r\n\r\n");
        if (end < 0) return got.length > MAX_HEAD ? refuse(inside, "a request that is too long") : undefined;
        const to = connectTarget(got.subarray(0, end + 4).toString("latin1"));
        if (!to) return refuse(inside, "a request without HTTPS");
        if (to.port !== 443 || !names.has(to.host)) return refuse(inside, shown(to.port === 443 ? to.host : `${to.host}:${to.port}`));
        got = got.subarray(end + 4);
        busy = true;
        let ips: string[];
        try {
          ips = await d.resolve(to.host);
        } catch {
          inside.end("HTTP/1.1 502 The name was not found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
          return;
        }
        busy = false;
        // connected to this very address later: a second question could get another answer
        if (!ips.length || !ips.every(isPublicAddress)) return refuse(inside, `${to.host} (its address is not public)`);
        address = ips[0]!;
        target = to.host;
        inside.write("HTTP/1.1 200 Connection established\r\n\r\n");
      }
      const name = helloName(got);
      if (name === undefined) return;
      if (name !== target) return refuse(inside, name ? `${shown(name)} (asked for as ${target})` : `${target} without TLS or without its name`, false);
      busy = true;
      inside.off("data", read);
      inside.pause();
      const outside = d.open(address, 443);
      const end = () => (inside.destroy(), outside.destroy());
      outside.once("error", end);
      outside.once("close", end);
      inside.once("close", end);
      inside.setTimeout(IDLE_MS, end);
      outside.setTimeout(IDLE_MS, end);
      outside.once("connect", () => {
        outside.write(got);
        inside.pipe(outside).pipe(inside);
      });
    };
    inside.on("data", read);
  });
  server.maxConnections = MAX_OPEN;
  return server;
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

const PROXY = "http://127.0.0.1:3128";
const JAVA = ["-Djava.net.useSystemProxies=false", ...["http", "https"].flatMap((p) => [`-D${p}.proxyHost=127.0.0.1`, `-D${p}.proxyPort=3128`])].join(" ");

/** The `docker run` arguments of an install step: no network, and the socket file. `net` is netDir(...). */
export const egressArgs = (net: string): string[] => [
  "--network", "none",
  "--volume", `${net}:/awai-net:ro`,
  ...["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"].flatMap((k) => ["--env", `${k}=${PROXY}`]),
  "--env", "NODE_USE_ENV_PROXY=1",
  "--env", `JAVA_TOOL_OPTIONS=${JAVA}`,
];

const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

/** Starts the forwarder before the command of the step. */
export const withForwarder = (command: string): string => `exec 9< <(exec python3 -I -c ${q(FORWARDER)}); read -r -t 20 _ <&9 || { echo "the way to the package registries did not open"; exit 1; }\n${command}`;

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
  const file = process.argv[3]!, parent = process.ppid;
  registryProxy({
    names: REGISTRIES,
    resolve: async (host) => (await lookup(host, { all: true, family: 4 })).map((a) => a.address),
    open: (host, port) => connect({ host, port }),
    refused: (what) => console.log(`install: refused ${what}. It is not one of the package registries in awai-repo-ci-egress.mts.`),
  }).listen(file, () => chmodSync(file, 0o600));
  setInterval(() => process.ppid !== parent && process.exit(0), 5_000);
}
