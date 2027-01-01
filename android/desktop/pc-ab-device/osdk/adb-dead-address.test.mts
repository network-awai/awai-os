import assert from "node:assert/strict";
import { test } from "node:test";
import { classifySocketAccess, parseArgs, whyNot } from "./adb-dead-address.mts";

test("only a private adb socket in /dev/shm and a vsock address are taken", () => {
  assert.equal(parseArgs(["--socket", "/dev/shm/x.1/adb.sock", "--address", "vsock:726547:5555"]).cid, "726547");
  for (const [s, a] of [["tcp:5037", "vsock:3:5555"], ["/dev/shm/../tmp/adb.sock", "vsock:3:5555"], ["/dev/shm/x/adb.sock", "192.168.1.2:5555"], ["/dev/shm/x/adb.sock", "vsock:3:5555; id"]])
    assert.throws(() => parseArgs(["--socket", s!, "--address", a!]));
  assert.throws(() => parseArgs(["--address", "vsock:3:5555"]));
});

test("refused unless the server calls it offline and no process has its guest id", () => {
  const list = (state: string) => `List of devices attached\nvsock:726547:5555\t${state}\nemulator-5554\tdevice\n`;
  assert.equal(whyNot(list("offline"), "vsock:726547:5555", []), null);
  assert.match(whyNot(list("device"), "vsock:726547:5555", [])!, /not offline/);
  assert.match(whyNot(list("offline"), "vsock:726547:5555", ["crosvm --cid=726547"])!, /names this guest id/);
  assert.match(whyNot("List of devices attached\n", "vsock:726547:5555", [])!, /does not know/);
});

test("classifySocketAccess permits readable uid=1000 sockets and fail-closes root-owned/unreadable sockets under Rule 38", () => {
  assert.deepEqual(classifySocketAccess(1000, true, "/dev/shm/x/adb.sock", "vsock:7:5555"), { allowed: true });
  assert.deepEqual(classifySocketAccess(null, true, "/dev/shm/x/adb.sock", "vsock:7:5555"), { allowed: true });
  for (const [uid, accessible] of [[0, true], [0, false], [1000, false], [null, false]] as const) {
    const res = classifySocketAccess(uid, accessible, "/dev/shm/awai-exact-ota.uHNSvgWe/adb.sock", "vsock:726547:5555");
    assert.equal(res.allowed, false);
    assert.equal(res.gate.requiresOwner, true);
    assert.equal(res.gate.rule, 38);
    assert.equal(res.gate.operationId, "root-owned-adb-socket-disconnect");
    assert.equal(res.gate.proposalOnly, true);
    assert.equal(res.gate.grantsAuthority, false);
    assert.ok(res.gate.humanStep.instruction.length > 0);
    assert.equal(res.gate.humanStep.completionSignalKind, "adb-device");
  }
});
