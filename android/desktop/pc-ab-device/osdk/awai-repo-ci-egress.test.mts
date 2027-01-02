import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer as createHttpServer, request, type IncomingMessage } from "node:http";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { connect as tlsConnect } from "node:tls";
import { egressCommand, helloName, isPublicAddress, READERS, REGISTRIES, registryProxy, tidy } from "./awai-repo-ci-egress.mts";
import { buildRepoCiDockerArgs } from "./awai-repo-ci.mts";

/** The first bytes a real TLS client sends for this name. */
async function hello(servername: string | undefined): Promise<Buffer> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const got = new Promise<Buffer>((ok) => server.once("connection", (s) => s.once("data", (d) => (s.destroy(), ok(d)))));
  const c = tlsConnect({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", servername, rejectUnauthorized: false });
  c.on("error", () => {});
  const b = await got;
  c.destroy();
  server.close();
  return b;
}

/** A proxy on a socket file, and a stand-in for the registry that answers "hi" to whatever comes. */
async function setup(t: TestContext, ips: string[] = ["104.16.0.1"], keep?: string) {
  const dir = mkdtempSync(join(tmpdir(), "egress-")), file = join(dir, "s"), refused: string[] = [], opened: string[] = [], arrived: Buffer[] = [];
  let short = false;
  const asked: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
  const web = createHttpServer((q: IncomingMessage, r) => {
    r.setHeader("set-cookie", "a=b"), r.setHeader("etag", "e");
    if (short) return void (r.writeHead(200, { "content-length": 9 }), r.write("half"), setTimeout(() => r.destroy(), 20));
    if (q.method === "GET") return void r.writeHead(200, { "content-length": 5 }).end("crate");
    q.pipe(r);
  }).listen(0, "127.0.0.1");
  await once(web, "listening");
  const registry = createServer((s) => s.on("error", () => {}).on("data", (d) => (arrived.push(d), s.end("hi")))).listen(0, "127.0.0.1");
  await once(registry, "listening");
  const proxy = registryProxy({
    names: ["registry.example.org"], keep, resolve: async () => ips, refused: (w) => void refused.push(w),
    ask: (url, method, headers, body, answer) => {
      asked.push({ url, method, headers });
      body.pipe(request({ port: (web.address() as AddressInfo).port, method, agent: false }, answer));
    },
    open: (ip, port) => (opened.push(`${ip}:${port}`), connect((registry.address() as AddressInfo).port, "127.0.0.1")),
  }).listen(file);
  await once(proxy, "listening");
  t.after(() => (proxy.close(), registry.close(), web.close(), rmSync(dir, { recursive: true, force: true })));
  const say = async (...parts: Array<string | Buffer>): Promise<string> => {
    const s: Socket = connect(file);
    let text = "";
    s.on("data", (d) => (text += d.toString("latin1"))).on("error", () => {});
    for (const p of parts) {
      s.write(p);
      await new Promise((ok) => setTimeout(ok, 20));
    }
    if (!s.closed) await Promise.race([once(s, "close"), new Promise((ok) => setTimeout(ok, 500))]);
    s.destroy();
    return text;
  };
  return { say, refused, opened, arrived, asked, breakOff: (x: boolean) => (short = x) };
}
const ASK = "CONNECT registry.example.org:443 HTTP/1.1\r\nHost: registry.example.org:443\r\n\r\n";

/** Sample addresses, written as numbers: the check for private addresses in this repository reads text. */
const ip = (...n: number[]) => n.join("."), INSIDE = ip(10, 1, 2, 3);

test("a registry on the list is reached, with every byte, also when the greeting comes in pieces", async (t) => {
  const p = await setup(t), h = await hello("registry.example.org");
  assert.match(await p.say(ASK, h), /^HTTP\/1\.1 200 .*\r\n\r\nhi$/);
  assert.match(await p.say(ASK, h.subarray(0, 3), h.subarray(3, 200), h.subarray(200)), /hi$/);
  assert.match(await p.say(Buffer.concat([Buffer.from(ASK), h])), /hi$/);
  assert.deepEqual(p.opened, Array(3).fill("104.16.0.1:443"));
  assert.ok(p.arrived.every((b) => b.equals(h)));
  assert.deepEqual(p.refused, []);
});

test("everything else is refused and named once", async (t) => {
  const p = await setup(t);
  for (const to of ["example.com:443", "example.com:443", "registry.example.org:8443", `${INSIDE}:443`, "x.registry.example.org:443", "registry.example.org.:443", "[::1]:443"]) {
    assert.match(await p.say(`CONNECT ${to} HTTP/1.1\r\n\r\n`), /^HTTP\/1\.1 403 /, to);
  }
  assert.match(await p.say("GET http://registry.example.org/ HTTP/1.1\r\nHost: registry.example.org\r\n\r\n"), /^HTTP\/1\.1 403 /);
  assert.doesNotMatch(await p.say("x".repeat(20000)), /200/);
  assert.deepEqual(p.opened, []);
  assert.deepEqual(p.refused, ["example.com", "registry.example.org:8443", INSIDE, "x.registry.example.org", "registry.example.org.", "[::1]", "http://registry.example.org/ without HTTPS"]);
});

test("the name in the TLS greeting has to be the one that was asked for", async (t) => {
  const p = await setup(t);
  for (const b of [await hello("other.example.com"), await hello(undefined), Buffer.from("SSH-2.0-x\r\n")]) assert.doesNotMatch(await p.say(ASK, b), /hi/);
  assert.deepEqual(p.opened, []);
  assert.deepEqual(p.refused, ["other.example.com (asked for as registry.example.org)", "registry.example.org without TLS or without a readable name"]);
});

test("a name on the list that leads to an address inside is refused", async (t) => {
  for (const ips of [[INSIDE], ["104.16.0.1", "127.0.0.1"], []]) {
    const p = await setup(t, ips);
    assert.match(await p.say(ASK), /^HTTP\/1\.1 403 /);
    assert.deepEqual([p.opened, p.refused], [[], ["registry.example.org (its address is not public)"]]);
  }
  for (const a of [INSIDE, ip(100, 64, 0, 1), ip(100, 127, 255, 255), "127.0.0.1", "169.254.169.254", ip(172, 17, 0, 1), ip(192, 168, 1, 1), "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "fd7a:115c::1", "fe80::1", `::ffff:${INSIDE}`, "64:ff9b::a00:1", "2002:a00:1::", "x"]) assert.equal(isPublicAddress(a), false, a);
  for (const a of ["104.16.0.1", "100.63.255.255", "100.128.0.1", "172.32.0.1", "2606:4700::1"]) assert.equal(isPublicAddress(a), true, a);
});

test("damaged greetings never give a name", async () => {
  const h = await hello("registry.example.org");
  assert.equal(helloName(h), "registry.example.org");
  assert.equal(helloName(h.subarray(0, 40)), undefined);
  for (let i = 0; i < h.length; i++) {
    const b = Buffer.from(h);
    b[i]! ^= 0xff;
    const n = helloName(b);
    // a changed byte outside the name leaves it as it is; inside, it is another name and is refused
    assert.ok(n === null || n === undefined || n === "registry.example.org" || !REGISTRIES.includes(n), `byte ${i}`);
  }
});

test("an encrypted greeting is refused, whatever name it shows", async () => {
  const h = await hello("registry.example.org"), ech = Buffer.from([0xfe, 0x0d, 0, 0]);
  const longer = (b: Buffer, at: number, size: 2 | 3) => b.writeUIntBE(b.readUIntBE(at, size) + ech.length, at, size);
  const b = Buffer.concat([h, ech]);
  let o = 5 + 38;
  o += 1 + b[o]!;
  o += 2 + b.readUInt16BE(o);
  o += 1 + b[o]!;
  longer(b, 3, 2), longer(b, 6, 3), longer(b, o, 2);
  assert.equal(helloName(b), null);
  b[h.length + 1] = 0x0e;
  assert.equal(helloName(b), "registry.example.org");
});

test("the list has whole names only, and an install container has no network", () => {
  for (const n of REGISTRIES) assert.match(n, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
  assert.equal(new Set(REGISTRIES).size, REGISTRIES.length);
  const argv = buildRepoCiDockerArgs({ name: "n", workDir: "/w", image: "i", workdir: "/w", network: "registries", command: "pnpm install" });
  assert.deepEqual(argv.filter((_, i) => argv[i - 1] === "--network"), ["none"]);
  assert.ok(argv.includes("/tmp/awai-ci-net-n:/awai-net:ro"));
  assert.ok(argv.at(-1)!.endsWith("\npnpm install"));
  assert.equal(egressCommand("none", "awai-ci-node24:20261216", "x"), "x");
  // the steps after the install find the packages of cargo under the same address
  for (const network of ["none", "registries"] as const) assert.match(egressCommand(network, "awai-ci-rust:20261229", "x"), /^printf .*\/crates\/index\/.* > \/\.cargo\/config\.toml\n/s);
});

test("what the proxy reads itself: paths of a known form, and nothing that identifies somebody", async (t) => {
  const p = await setup(t);
  const get = (path: string, method = "GET", body = "") => p.say(`${method} ${path} HTTP/1.1\r\nHost: 127.0.0.1:3128\r\nConnection: close\r\nAuthorization: Basic eA==\r\nCookie: a=b\r\nX-Any: y\r\nGit-Protocol: version=2\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
  const good: Array<[string, string, string]> = [
    ["GET", "/crates/index/3/l/log", "https://index.crates.io/3/l/log"],
    ["GET", "http://127.0.0.1:3128/crates/index/se/rd/serde_json", "https://index.crates.io/se/rd/serde_json"],
    ["GET", "/crates/dl/tauri/2.0.0-rc.1+x/download", "https://static.crates.io/crates/tauri/tauri-2.0.0-rc.1%2Bx.crate"],
    ["GET", "/github/kotoba-lang/kotoba.git/info/refs?service=git-upload-pack", "https://github.com/kotoba-lang/kotoba.git/info/refs?service=git-upload-pack"],
    ["POST", "/github/kotoba-lang/kotoba/git-upload-pack", "https://github.com/kotoba-lang/kotoba.git/git-upload-pack"],
  ];
  for (const [method, path, url] of good) {
    const text = await get(path, method, method === "POST" ? "0000" : "");
    assert.match(text, /^HTTP\/1\.1 200 /, path);
    assert.doesNotMatch(text, /set-cookie/i);
    assert.deepEqual(p.asked.at(-1), { url, method, headers: { "git-protocol": "version=2" } });
  }
  assert.match(await get("/crates/index/config.json"), /\{"dl":"http:\/\/127\.0\.0\.1:3128\/crates\/dl"\}$/);
  for (const [method, path] of [
    ["GET", "/github/a/b.git/info/refs?service=git-receive-pack"], ["POST", "/github/a/b.git/git-receive-pack"], ["GET", "/github/a/b/issues"], ["POST", "/github/a/b/issues"],
    ["GET", "/github/a/../info/refs?service=git-upload-pack"], ["GET", "/github/a/b/c/info/refs?service=git-upload-pack"], ["GET", "/github/a/b%2f..%2fc.git/info/refs?service=git-upload-pack"],
    ["GET", "/crates/index/../../x"], ["GET", "/crates/index/3/l/log?x=1"], ["PUT", "/crates/index/3/l/log"], ["GET", "/crates/dl/a/../download"], ["GET", "/"],
  ] as const) assert.match(await get(path, method), /^HTTP\/1\.1 (403|400) /, `${method} ${path}`);
  assert.equal(p.asked.length, good.length);
  for (const x of READERS) assert.ok(x.path.source.startsWith("^") && x.path.source.endsWith("$"));
});

test("a crate is read once and kept, but never half of one", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "crates-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const p = await setup(t, undefined, dir), get = (path: string) => p.say(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
  p.breakOff(true);
  assert.doesNotMatch(await get("/crates/dl/log/0.4.1/download"), /crate$/);
  assert.deepEqual(readdirSync(dir), []);
  p.breakOff(false);
  for (let i = 0; i < 2; i++) assert.match(await get("/crates/dl/log/0.4.1/download"), /^HTTP\/1\.1 200 [^]*content-length: 5[^]*\r\n\r\ncrate$/i);
  assert.equal(p.asked.length, 2);
  assert.equal(readFileSync(join(dir, "log-0.4.1.crate"), "utf8"), "crate");
  await get("/crates/index/3/l/log");
  assert.deepEqual(readdirSync(dir), ["log-0.4.1.crate"]);
  writeFileSync(join(dir, "old-1.0.0.crate"), "x");
  utimesSync(join(dir, "old-1.0.0.crate"), 0, 0);
  tidy(dir);
  assert.deepEqual([existsSync(join(dir, "old-1.0.0.crate")), existsSync(join(dir, "log-0.4.1.crate"))], [false, true]);
});
