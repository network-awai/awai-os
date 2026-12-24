import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { networkExposure, splitVmBoots, VM_STEP } from "./fleet-ops.mts";
import { CONNECTIVITY_HOSTS, SINK, VM_NETWORK } from "./vm-network-step.mts";

const python = (program: string) => execFileSync("python3", ["-I", "-"], { input: program, encoding: "utf8" });
const part = (from: string, name: string, until: string) => from.slice(from.indexOf(`def ${name}(`), from.indexOf(until, from.indexOf(`def ${name}(`)));

test("the capture reader lists what the guest opened and how it answered on the ADB port", () => {
  const out = python(`import socket, struct
${part(VM_NETWORK, "flows", "def network_close")}
GUEST = bytes.fromhex("0c47a961000b"); HOST = bytes.fromhex("525400123502")
def frame(src, proto, dst, body, kind=0x0800):
    ip = bytes([0x45, 0]) + struct.pack(">HHHBBH", 20 + len(body), 0, 0, 64, proto, 0) + socket.inet_aton("10.0.2.15") + socket.inet_aton(dst)
    return (HOST if src == GUEST else GUEST) + src + struct.pack(">H", kind) + ip + body
def tcp(sport, dport, flags): return struct.pack(">HHIIBBHHH", sport, dport, 0, 0, 0x50, flags, 0, 0, 0)
packets = [frame(GUEST, 6, "198.18.0.1", tcp(40000, 443, 2)), frame(GUEST, 6, "198.18.0.1", tcp(40000, 443, 16)), frame(HOST, 6, "10.0.2.15", tcp(50000, 5555, 2)),
           frame(GUEST, 6, "10.0.2.2", tcp(5555, 50000, 0x14)), frame(GUEST, 17, "10.0.2.3", struct.pack(">HHHH", 1000, 53, 8, 0)), frame(GUEST, 0, "0.0.0.0", b"", 0x0806)]
import tempfile
f = tempfile.NamedTemporaryFile(); f.write(b"\\xd4\\xc3\\xb2\\xa1" + bytes(20) + b"".join(struct.pack("<IIII", 0, 0, len(p), len(p)) + p for p in packets)); f.flush()
print(flows(f.name))`);
  assert.equal(out.trim(), "({('tcp', '198.18.0.1', 443): 1, ('udp', '10.0.2.3', 53): 1}, {'RST': 1}, {'0x0806': 1})");
});

test("a running property is read with the length its header states, and leftovers are not values", () => {
  const out = python(`PROPS_SEEN = {}
${VM_NETWORK.slice(VM_NETWORK.indexOf("PROP_NAMES ="), VM_NETWORK.indexOf("PROPS_SEEN = {}"))}
${part(VM_NETWORK, "see_props", "class Relay")}
prop = lambda name, value: bytes([0, 0, 0, len(value)]) + value.ljust(92, b"\\x00") + name + b"\\x00"
see_props(b"junk" + prop(b"ro.debuggable", b"0") + bytes(120) + b"ro.build.type\\x00" + prop(b"ro.build.type", b"user") + b"x" * 200 + b"ro.adb.secure\\x00")
print(PROPS_SEEN); PROPS_SEEN.clear()
see_props(b"\\x00\\x10no_factory_reset\\x00\\x06no_fun"); print(PROPS_SEEN)
see_props(b"2\\xff\\xff\\x00\\x0crestrictions\\xcf\\xff\\xff\\x00\\x10no_factory_reset3\\x00\\x0a"); print(PROPS_SEEN)`);
  assert.deepEqual(out.trim().split("\n"), ["{'ro.debuggable': {'0'}, 'ro.build.type': {'user'}}", "{}", "{'restriction.no_factory_reset': {'true'}}"]);
});

test("the sink reads a TLS server name and carries only the connectivity check", () => {
  const out = python(`import ssl, struct
${part(SINK, "server_name", "def pump")}
incoming, outgoing = ssl.MemoryBIO(), ssl.MemoryBIO()
tls = ssl.create_default_context().wrap_bio(incoming, outgoing, server_hostname="stats.lineageos.org")
try: tls.do_handshake()
except ssl.SSLWantReadError: pass
print(server_name(outgoing.read()), server_name(b"GET / HTTP/1.1"))`);
  assert.equal(out.trim(), "stats.lineageos.org None");
  assert.deepEqual([...CONNECTIVITY_HOSTS], ["connectivitycheck.gstatic.com", "www.google.com"]);
  python(`compile(${JSON.stringify(VM_STEP)}, "step", "exec")`);
});

const recorded = (n: number, kind: string, o: { port: string; shell?: boolean; debuggable: string; type: string; dns?: string; carried?: boolean }) => `== ${n}-${kind}
BOOT_COMPLETED=yes
ADB_SHELL=${o.shell ? "uid=2000(shell) gid=2000(shell) 1 userdebug rc=0" : "error: device offline rc=1"}
NET_DNS=${o.dns ?? "www.google.com"} x2
NET_TLS=www.google.com x1${o.carried === false ? "" : " carried"}
ADB_PORT=${o.port}
PROP=ro.build.type=${o.type}
PROP=ro.debuggable=${o.debuggable}
`;
const flag = (n: number) => `== ${n}-flag\nFLAG=.enable_insecure_debugging\n`;

test("a product image passes only closed, a control only open (AWAI-3684, AWAI-4093)", () => {
  const closed = { port: "RST x2", debuggable: "0", type: "user" }, open = { port: "SYN-ACK x1", debuggable: "0", type: "userdebug" };
  const judge = (text: string, control = false) => networkExposure(splitVmBoots(text), control).ok;
  assert.equal(judge(recorded(1, "android", closed) + flag(2) + recorded(3, "android", closed)), true);
  assert.equal(judge(recorded(1, "android", { ...closed, debuggable: "0|ro.config.max_magnification_scale" })), true, "a property name in memory is not a value");
  for (const wrong of [{ port: "SYN-ACK x1" }, { port: "no answer" }, { debuggable: "1" }, { debuggable: "0|1" }, { debuggable: "ro.secure" }, { type: "userdebug" }, { shell: true }, { dns: "stats.lineageos.org" }, { carried: false }])
    assert.equal(judge(recorded(1, "android", { ...closed, ...wrong })), false, JSON.stringify(wrong));
  const lifted = { ...open, shell: true, debuggable: "1" }, sends = { ...open, dns: "stats.lineageos.org" };
  assert.equal(judge(recorded(1, "control", sends) + flag(2) + recorded(3, "control", lifted), true), true);
  assert.equal(judge(recorded(1, "control", open) + flag(2) + recorded(3, "control", lifted), true), false, "a control that sends no statistics proves nothing");
  assert.equal(judge(recorded(1, "control", sends) + flag(2) + recorded(3, "control", open), true), false, "a control whose flag does nothing proves nothing");
  assert.equal(judge(recorded(1, "control", closed), true), false);
});
