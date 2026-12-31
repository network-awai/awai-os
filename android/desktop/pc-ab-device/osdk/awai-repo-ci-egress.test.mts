import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { connect as tlsConnect } from "node:tls";
import { connectTarget, egressArgs, helloName, isPublicAddress, REGISTRIES, registryProxy, withForwarder } from "./awai-repo-ci-egress.mts";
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
async function setup(t: TestContext, ips: string[] = ["104.16.0.1"]) {
  const dir = mkdtempSync(join(tmpdir(), "egress-")), file = join(dir, "s"), refused: string[] = [], opened: string[] = [], arrived: Buffer[] = [];
  const registry = createServer((s) => s.on("error", () => {}).on("data", (d) => (arrived.push(d), s.end("hi")))).listen(0, "127.0.0.1");
  await once(registry, "listening");
  const proxy = registryProxy({
    names: ["registry.example.org"], resolve: async () => ips, refused: (w) => void refused.push(w),
    open: (ip, port) => (opened.push(`${ip}:${port}`), connect((registry.address() as AddressInfo).port, "127.0.0.1")),
  }).listen(file);
  await once(proxy, "listening");
  t.after(() => (proxy.close(), registry.close(), rmSync(dir, { recursive: true, force: true })));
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
  return { say, refused, opened, arrived };
}
const ASK = "CONNECT registry.example.org:443 HTTP/1.1\r\nHost: registry.example.org:443\r\n\r\n";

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
  for (const to of ["example.com:443", "example.com:443", "registry.example.org:8443", "10.1.2.3:443", "x.registry.example.org:443", "registry.example.org.:443", "[::1]:443"]) {
    assert.match(await p.say(`CONNECT ${to} HTTP/1.1\r\n\r\n`), /^HTTP\/1\.1 403 /, to);
  }
  assert.match(await p.say("GET http://registry.example.org/ HTTP/1.1\r\n\r\n"), /^HTTP\/1\.1 403 /);
  assert.match(await p.say("x".repeat(9000)), /^HTTP\/1\.1 403 /);
  assert.deepEqual(p.opened, []);
  assert.deepEqual(p.refused, ["example.com", "registry.example.org:8443", "10.1.2.3", "x.registry.example.org", "registry.example.org.", "[::1]", "a request without HTTPS", "a request that is too long"]);
});

test("the name in the TLS greeting has to be the one that was asked for", async (t) => {
  const p = await setup(t);
  for (const b of [await hello("other.example.com"), await hello(undefined), Buffer.from("SSH-2.0-x\r\n")]) assert.doesNotMatch(await p.say(ASK, b), /hi/);
  assert.deepEqual(p.opened, []);
  assert.deepEqual(p.refused, ["other.example.com (asked for as registry.example.org)", "registry.example.org without TLS or without its name"]);
});

test("a name on the list that leads to an address inside is refused", async (t) => {
  for (const ips of [["10.0.0.5"], ["104.16.0.1", "127.0.0.1"], []]) {
    const p = await setup(t, ips);
    assert.match(await p.say(ASK), /^HTTP\/1\.1 403 /);
    assert.deepEqual([p.opened, p.refused], [[], ["registry.example.org (its address is not public)"]]);
  }
  for (const ip of ["10.0.0.1", "100.64.0.1", "100.127.255.255", "127.0.0.1", "169.254.169.254", "172.17.0.1", "192.168.1.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "fd7a:115c::1", "fe80::1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:a00:1::", "x"]) assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ["104.16.0.1", "100.63.255.255", "100.128.0.1", "172.32.0.1", "2606:4700::1"]) assert.equal(isPublicAddress(ip), true, ip);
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
  assert.equal(connectTarget("CONNECT a b:443 HTTP/1.1\r\n\r\n"), null);
});

test("the list has whole names only, and an install container has no network", () => {
  for (const n of REGISTRIES) assert.match(n, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
  assert.equal(new Set(REGISTRIES).size, REGISTRIES.length);
  const argv = buildRepoCiDockerArgs({ name: "n", workDir: "/w", image: "i", workdir: "/w", network: "registries", command: "pnpm install" });
  assert.deepEqual(argv.filter((_, i) => argv[i - 1] === "--network"), ["none"]);
  assert.ok(argv.includes("/tmp/awai-ci-net-n:/awai-net:ro"));
  assert.equal(argv.at(-1), withForwarder("pnpm install"));
  assert.ok(egressArgs("/x").every((a) => !a.includes("privileged")));
});
