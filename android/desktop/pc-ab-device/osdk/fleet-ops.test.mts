// Tests of fleet-ops.mts: local checks, journal folding, the run lifecycle with a fake host and gate, and boot
// parsing. Nothing here reaches ssh, the gate CLI or an OSDK server.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  EVENTS_PROGRAM, FLEET_GATED_STATES, FLEET_OPERATION_EDGES, FLEET_OPERATION_KINDS, FleetError, Journal, PXE_PROGRAM, HOSTED_PROGRAM, VM_STEP,
  GBL_BUILD_STEP, VM_SIGN_STEP, VM_UEFI_STEP, WIPE_PROGRAM, VM_LIVE_ISO_STEP, VM_MISC_RECOVERY_STEP, VM_INSTALLER_STEP, MISC_RECOVERY_DEFAULTS,
  NET_PROGRAM, escalationRefusal, main, shellQuote, osdkParams, parseBoot, splitVmBoots, transition, type Gate, type HostRunner, type Writer,
} from "./fleet-ops.mts";

const writer = (): Writer & { mirrored: string[] } => {
  const mirrored: string[] = [];
  return { journal: new Journal(mkdtempSync(path.join(tmpdir(), "fleet-ops-"))), mirror: async (action) => (mirrored.push(action), "local:test"), mirrored };
};

const gate = (log: string[], refuse = false): Gate => ({
  admit: (target, _verify, _onFailure, authority) => {
    assert.ok(authority, "the gate needs an authority basis");
    log.push(`admit ${target}`);
    if (refuse) throw new FleetError("GATE_REFUSED", "[DENY] test");
    return { admissionId: "adm-1", leaseId: "lease-1" };
  },
  receipt: (id, outcome, readback) => (log.push(`receipt ${id} ${outcome} ${readback.slice(0, 7)}`), "rcpt-1"),
});

const UNIT = ["register-unit", "--unit", "7735hs-609cbf", "--mac", "0c:47:a9:60:9c:bf", "--pxe-address", "10.77.0.31"];

async function rejects(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: unknown) => error instanceof FleetError && error.code === code);
}

test("register, refuse a duplicate, update, and fold the journal", async () => {
  const w = writer();
  await main(UNIT, { writer: w });
  await rejects(main(UNIT, { writer: w }), "ALREADY_EXISTS");
  await main(["update-unit", "--unit", "7735hs-609cbf", "--pxe-state", "ignore", "--notes", "RC installed"], { writer: w });
  const unit = w.journal.objects().get("FleetUnit")?.get("7735hs-609cbf");
  assert.equal(unit?.wiredMac, "0c:47:a9:60:9c:bf");
  assert.equal(unit?.pxeState, "ignore");
  assert.deepEqual(w.mirrored, ["register-fleet-unit", "update-fleet-unit"]);
  await rejects(main(["update-unit", "--unit", "nope"], { writer: w }), "NOT_FOUND");
  await rejects(main(["register-unit", "--unit", "x", "--mac", "0C:47:A9:60:9C:BF"], { writer: w }), "INVALID_ARGUMENT");
});

test("signing is recorded, never performed, and refuses vault paths", async () => {
  const w = writer();
  const sha = "a".repeat(64);
  await main(["record-artifact", "--artifact", "gbl-fa58f262", "--name", "GBL", "--kind", "gbl", "--unsigned-sha256", sha], { writer: w });
  await rejects(main(["record-signing", "--artifact", "gbl-fa58f262", "--signed-sha256", sha, "--signer-key", "db-v2", "--approval", "op://vault/item"], { writer: w }), "INVALID_ARGUMENT");
  await rejects(main(["record-signing", "--artifact", "gbl-fa58f262", "--signed-sha256", sha, "--signer-key", "root", "--approval", "x"], { writer: w }), "INVALID_ARGUMENT");
  await main(["record-signing", "--artifact", "gbl-fa58f262", "--signed-sha256", "b".repeat(64), "--signer-key", "db-v2", "--approval", "1Password prompt approved by owner 2026-12-07"], { writer: w });
  const artifact = w.journal.objects().get("EfiArtifact")?.get("gbl-fa58f262");
  assert.equal(artifact?.signerKey, "db-v2");
  assert.equal(artifact?.unsignedSha256, sha);
});

test("run arms PXE under a gate admission and walks planned -> admitted -> running -> done", async () => {
  const w = writer();
  await main(UNIT, { writer: w });
  const operationId = String(await main(["plan", "--kind", "arm-pxe-install", "--unit", "7735hs-609cbf", "--issue", "AWAI-4316"], { writer: w }));
  const calls: Array<[string, Record<string, unknown>]> = [];
  const runner: HostRunner = (program, input) => {
    calls.push([program, input]);
    return { ok: true, before: "0c:47:a9:60:9c:bf,ignore", after: input.line };
  };
  const log: string[] = [];
  const result = await main(["run", "--operation", operationId, "--approval", "standing fleet approval"], { writer: w, runner, gate: gate(log) });
  assert.deepEqual(result, { operationId, state: "done", summary: "pxe line now 0c:47:a9:60:9c:bf,set:installrc,10.77.0.31" });
  assert.equal(calls[0][0], PXE_PROGRAM);
  assert.equal(calls[0][1].line, "0c:47:a9:60:9c:bf,set:installrc,10.77.0.31");
  assert.match(log[1], /^receipt adm-1 verified sha256:/);
  const objects = w.journal.objects();
  const op = objects.get("FleetOperation")?.get(operationId);
  assert.equal(op?.state, "done");
  assert.equal(op?.lastTransitionSeq, 3);
  const transitions = [...(objects.get("FleetOperationTransition")?.values() ?? [])];
  assert.deepEqual(transitions.map((t) => `${t.fromState}>${t.toState}`), ["planned>admitted", "admitted>running", "running>done"]);
  assert.equal(transitions[0].gateAdmissionId, "adm-1");
  assert.equal(transitions[2].gateReceiptId, "rcpt-1");
  assert.equal(objects.get("FleetUnit")?.get("7735hs-609cbf")?.pxeState, "installrc");
  await rejects(main(["run", "--operation", operationId, "--approval", "again"], { writer: w, runner, gate: gate([]) }), "NOT_PLANNED");
});

test("a gate refusal moves the operation to refused without touching the host", async () => {
  const w = writer();
  await main(UNIT, { writer: w });
  const operationId = String(await main(["plan", "--kind", "disarm-pxe", "--unit", "7735hs-609cbf"], { writer: w }));
  let ran = false;
  await rejects(main(["run", "--operation", operationId, "--approval", "x"], { writer: w, runner: () => ((ran = true), {}), gate: gate([], true) }), "GATE_REFUSED");
  assert.equal(ran, false);
  assert.equal(w.journal.objects().get("FleetOperation")?.get(operationId)?.state, "refused");
});

test("a host refusal ends in failed with a failed receipt", async () => {
  const w = writer();
  await main(UNIT, { writer: w });
  const operationId = String(await main(["plan", "--kind", "approve-wipe", "--unit", "7735hs-609cbf", "--param", "diskGuid=0FC63DAF-8483-4772-8E79-3D69D8477DE4"], { writer: w }));
  const log: string[] = [];
  const result = await main(["run", "--operation", operationId, "--approval", "x"], {
    writer: w, gate: gate(log),
    runner: (program, input) => (assert.equal(program, WIPE_PROGRAM), assert.equal(input.diskGuid, "0FC63DAF-8483-4772-8E79-3D69D8477DE4"), { ok: false, error: "guid-not-in-probe" }),
  });
  assert.equal((result as { state: string }).state, "failed");
  assert.match(log[1], /^receipt adm-1 failed/);
});

test("transition guards mirror the ontology's validation", async () => {
  const w = writer();
  await main(UNIT, { writer: w });
  const operationId = String(await main(["plan", "--kind", "disarm-pxe", "--unit", "7735hs-609cbf"], { writer: w }));
  await rejects(transition(w, operationId, "running"), "ILLEGAL_TRANSITION");
  await rejects(transition(w, operationId, "admitted", { approvalRef: "x" }), "GATE_OR_APPROVAL_MISSING");
  await rejects(main(["plan", "--kind", "rm-rf", "--unit", "7735hs-609cbf"], { writer: w }), "INVALID_ARGUMENT");
  await rejects(main(["plan", "--kind", "arm-pxe-install"], { writer: w }), "INVALID_ARGUMENT");
});

test("sync-install-steps records each event once", async () => {
  const w = writer();
  await main(UNIT, { writer: w });
  const events = [
    { step: "probe", sender: "10.77.0.31", time: "2026-12-07T12:01:00+0900" },
    { step: "write-done", sender: "10.77.0.31", time: "2026-12-07T12:26:00+0900" },
  ];
  const runner: HostRunner = (program) => (assert.equal(program, EVENTS_PROGRAM), { ok: true, events });
  for (const expected of ["2 events, 2 new", "2 events, 0 new"]) {
    const operationId = String(await main(["plan", "--kind", "sync-install-steps", "--unit", "7735hs-609cbf"], { writer: w }));
    const result = await main(["run", "--operation", operationId, "--approval", "read only"], { writer: w, runner, gate: gate([]) });
    assert.equal((result as { summary: string }).summary, expected);
  }
  const steps = [...(w.journal.objects().get("FleetInstallStep")?.values() ?? [])];
  assert.deepEqual(steps.map((s) => s.at), ["2026-12-07T03:01:00.000Z", "2026-12-07T03:26:00.000Z"]);
});

const SERIAL = `== 1-pxe
>>Start PXE over IPv4.
AWAI_EFI_TPM2_PCR4_SHA256=${"4".repeat(64)}
AWAI_EFI_TPM2_PCR7_SHA256=${"7".repeat(64)}
AWAI_EFI_REFUSED=TPM_POLICY_MISMATCH
== 2-disk
AWAI_EFI_TPM2_NV=COMMISSIONED
AWAI_EFI_BOOT_PROVIDERS=REGISTERED
AVB verification passed. Color: green
Booting kernel @ 0x1000
`;

test("boot parsing reads GBL, AVB and kernel markers", () => {
  const boots = splitVmBoots(SERIAL);
  assert.deepEqual(boots.map((b) => `${b.bootIndex}-${b.bootKind}`), ["1-pxe", "2-disk"]);
  const first = parseBoot(boots[0].lines);
  assert.equal(first.refusal, "TPM_POLICY_MISMATCH");
  assert.equal(first.pcr4Sha256, "4".repeat(64));
  assert.equal(first.kernelHandoff, false);
  const second = parseBoot(boots[1].lines);
  assert.deepEqual([second.summary, second.avbColor, second.kernelHandoff, second.tpmCommissioned], ["commissioned; kernel handoff, AVB green", "green", true, true]);
});

test("vm-boot-test records one observation per boot and checks paths", async () => {
  const w = writer();
  const params = ["--param", "raw=/home/gad/github/workspaces/claude/x/awai.raw", "--param", "cert=/home/gad/github/workspaces/claude/x/vmdb.pem", "--param", "sequence=pxe disk"];
  const operationId = String(await main(["plan", "--kind", "vm-boot-test", "--issue", "AWAI-4327", ...params], { writer: w }));
  const runner: HostRunner = (program, input) => {
    assert.equal(program, HOSTED_PROGRAM);
    assert.equal(input.program, VM_STEP);
    assert.equal(input.user, "root");
    assert.equal((input.input as { efi?: string }).efi, undefined);
    return { ok: true, output: SERIAL, log: "/home/gad/github/workspaces/claude/awai-fleet-ops/x.log" };
  };
  const ctxRun = await import("./fleet-ops.mts").then((m) => m.runOperation({ writer: w, runner, gate: gate([]) }, operationId, "vm only"));
  assert.equal(ctxRun.state, "done");
  const observations = [...(w.journal.objects().get("BootObservation")?.values() ?? [])];
  assert.deepEqual(observations.map((o) => [o.bootIndex, o.subject, o.refusal]), [[1, "vm", "TPM_POLICY_MISMATCH"], [2, "vm", ""]]);
  const bad = String(await main(["plan", "--kind", "vm-boot-test", "--param", "raw=/etc/shadow", "--param", "cert=/home/gad/github/workspaces/x"], { writer: w }));
  const result = await main(["run", "--operation", bad, "--approval", "x"], { writer: w, runner, gate: gate([]) });
  assert.equal((result as { state: string }).state, "failed");
  assert.match((result as { summary: string }).summary, /param raw/);
});

test("the executor's state machine is the ontology's", () => {
  const source = readFileSync(new URL("./ontology.mts", import.meta.url), "utf8");
  const literal = (name: string) => {
    const body = new RegExp(`export const ${name}[^=]*= (\\[[^\\]]*\\]|\\{[^}]*\\})`).exec(source)?.[1];
    assert.ok(body, name);
    return JSON.parse(body.replace(/([a-z]+):/g, '"$1":').replace(/,(\s*[\]}])/g, "$1"));
  };
  assert.deepEqual(literal("FLEET_OPERATION_KINDS"), [...FLEET_OPERATION_KINDS]);
  assert.deepEqual(literal("FLEET_OPERATION_EDGES"), FLEET_OPERATION_EDGES);
  assert.deepEqual(literal("FLEET_GATED_STATES"), FLEET_GATED_STATES);
  const compiled = readFileSync(new URL("./ontology.json", import.meta.url), "utf8");
  for (const kind of FLEET_OPERATION_KINDS) assert.ok(compiled.includes(`"${kind}"`), `ontology.json lacks ${kind}`);
});

test("every action the executor sends fits the compiled ontology's parameters", async () => {
  const compiled = JSON.parse(readFileSync(new URL("./ontology.json", import.meta.url), "utf8"));
  const declared = new Map<string, Set<string>>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    const meta = (node as { actionType?: { metadata?: { apiName?: string; parameters?: object } } }).actionType?.metadata;
    if (meta?.apiName && meta.parameters) declared.set(meta.apiName, new Set(Object.keys(meta.parameters)));
    else Object.values(node).forEach(walk);
  };
  walk(compiled);
  const sent: Array<[string, Record<string, unknown>]> = [];
  const w: Writer = { journal: new Journal(mkdtempSync(path.join(tmpdir(), "fleet-ops-"))), mirror: async (action, params) => (sent.push([action, params]), "local:test") };
  const sha = "c".repeat(64);
  await main([...UNIT, "--fleet", "awai-7735hs", "--keys", "product-v1+db-v2", "--image", "rc-1796450117"], { writer: w });
  await main(["update-unit", "--unit", "7735hs-609cbf", "--boot-order", "PXE4,PXE6,UEFI OS"], { writer: w });
  await main(["record-artifact", "--artifact", "gbl-a", "--name", "GBL", "--kind", "gbl", "--unsigned-sha256", sha, "--unsigned-bytes", "10", "--source", "x", "--build-run", "r", "--issue", "AWAI-1", "--notes", "n"], { writer: w });
  await main(["record-signing", "--artifact", "gbl-a", "--signed-sha256", sha, "--signer-key", "db-v2", "--approval", "owner"], { writer: w });
  await main(["record-image", "--image", "rc-1796450117", "--release", "RC", "--raw-sha256", sha, "--raw-bytes", "1", "--zst-sha256", sha, "--zst-bytes", "1", "--gbl", "gbl-a", "--source", "s", "--issue", "AWAI-1"], { writer: w });
  const op = String(await main(["plan", "--kind", "sync-install-steps", "--unit", "7735hs-609cbf", "--issue", "AWAI-1", "--by", "test"], { writer: w }));
  await main(["run", "--operation", op, "--approval", "x"], { writer: w, gate: gate([]),
    runner: () => ({ ok: true, events: [{ step: "probe", sender: "10.77.0.31", time: "2026-12-07T12:01:00+0900" }] }) });
  const opVm = String(await main(["plan", "--kind", "vm-boot-test", "--param", "raw=/home/gad/github/workspaces/a.raw", "--param", "cert=/home/gad/github/workspaces/a.pem"], { writer: w }));
  await main(["run", "--operation", opVm, "--approval", "x"], { writer: w, gate: gate([]), runner: () => ({ ok: true, output: SERIAL, log: "l" }) });
  const actions = new Set(sent.map(([action]) => action));
  assert.equal(actions.size, declared.size, `exercised ${[...actions].join(",")}`);
  for (const [action, params] of sent) {
    const allowed = declared.get(action);
    assert.ok(allowed, action);
    for (const name of Object.keys(osdkParams(action, params))) assert.ok(allowed.has(name), `${action} has no parameter ${name}`);
  }
});

test("network-check finds the unit, records its state, and escalation to the owner needs it first", async () => {
  const w = writer();
  await main(UNIT, { writer: w });
  const ask = ["escalate", "--unit", "7735hs-609cbf", "--question", "Please join the unit to Wi-Fi", "--tried", "comet: setup Internet page shows no Ethernet, Wi-Fi needs a PSK"];
  await rejects(main(ask, { writer: w }), "ESCALATION_REFUSED");
  const operationId = String(await main(["plan", "--kind", "network-check", "--unit", "7735hs-609cbf", "--issue", "AWAI-4336"], { writer: w }));
  const runner: HostRunner = (program, input) => {
    assert.equal(program, NET_PROGRAM);
    assert.equal(input.mac, "0c:47:a9:60:9c:bf");
    return { ok: true, address: "10.10.10.99", openPorts: [], adbServices: [], adbEndpoint: null, state: "lan-no-adb" };
  };
  const result = await main(["run", "--operation", operationId, "--approval", "read-only network check"], { writer: w, runner, gate: gate([]) }) as { state: string; summary: string };
  assert.equal(result.state, "done");
  assert.match(result.summary, /^lan-no-adb at 10.10.10.99/);
  const unit = w.journal.objects().get("FleetUnit")?.get("7735hs-609cbf")!;
  assert.equal(unit.networkState, "lan-no-adb");
  assert.equal(unit.lanAddress, "10.10.10.99");
  await rejects(main([...ask.slice(0, -1), "asked"], { writer: w }), "ESCALATION_REFUSED");
  assert.equal(await main(ask, { writer: w }), "ask the owner: Please join the unit to Wi-Fi");
  assert.match(String(w.journal.objects().get("FleetUnit")?.get("7735hs-609cbf")?.escalation), /tried: comet/);
});

test("escalation refuses a stale check and a unit that answers on adb", () => {
  const now = Date.parse("2026-12-07T15:00:00Z");
  const tried = "adb: mdns shows nothing; comet: Wi-Fi page needs a PSK";
  assert.match(escalationRefusal({ networkCheckedAt: "2026-12-07T14:00:00Z", networkState: "lan-no-adb" }, tried, now)!, /older than 30 minutes/);
  assert.match(escalationRefusal({ networkCheckedAt: "2026-12-07T14:50:00Z", networkState: "adb-ready", adbEndpoint: "10.10.10.99:5555" }, tried, now)!, /use it instead/);
  assert.equal(escalationRefusal({ networkCheckedAt: "2026-12-07T14:50:00Z", networkState: "unreachable" }, tried, now), undefined);
});

test("host programs reach the remote shell unchanged (ssh joins its arguments into one command)", async () => {
  const { execFileSync } = await import("node:child_process");
  for (const program of [PXE_PROGRAM, WIPE_PROGRAM, EVENTS_PROGRAM, HOSTED_PROGRAM, NET_PROGRAM, "a'b\"c $HOME `x` \\d"]) {
    const echoed = execFileSync("sh", ["-c", ["printf", "%s", program].map(shellQuote).join(" ")], { encoding: "utf8" });
    assert.equal(echoed, program);
  }
});

const HOST_PROGRAMS = { PXE_PROGRAM, WIPE_PROGRAM, EVENTS_PROGRAM, HOSTED_PROGRAM, NET_PROGRAM, VM_STEP, GBL_BUILD_STEP, VM_SIGN_STEP, VM_UEFI_STEP, VM_LIVE_ISO_STEP, VM_MISC_RECOVERY_STEP, VM_INSTALLER_STEP };

test("host programs are valid Python and never start a shell (AWAI-4373)", async () => {
  const { execFileSync } = await import("node:child_process");
  for (const [name, program] of Object.entries(HOST_PROGRAMS)) {
    execFileSync("python3", ["-I", "-c", "import ast, sys; ast.parse(sys.stdin.read())"], { input: program });
    for (const shell of [/["'](ba)?sh["']/, /\/bin\/(ba)?sh\b/, /shell\s*=\s*True/, /os\.(system|popen)\b/, /\.sh["']/])
      assert.doesNotMatch(program, shell, `${name} must not run a shell`);
  }
});

const FAKE_TREE = Buffer.from("efi tree");
const SHA = (c: string) => c.repeat(64);

test("gbl-build sends the efi tree, runs as gad and records the unsigned artifact", async () => {
  const w = writer();
  const rev = "5".repeat(40);
  const operationId = String(await main(["plan", "--kind", "gbl-build", "--artifact", "gbl-v4p", "--issue", "AWAI-4373", "--param", `efiRev=${rev}`,
    "--param", "profile=/home/gad/github/workspaces/claude/x/v4-profile.c", "--param", `profileSha256=${SHA("a")}`], { writer: w }));
  const runner: HostRunner = (program, input) => {
    assert.equal(program, HOSTED_PROGRAM);
    assert.equal(input.program, GBL_BUILD_STEP);
    assert.equal(input.user, "gad");
    assert.match(String(input.workdir), new RegExp(`/awai-fleet-ops/${operationId}$`));
    const given = input.input as Record<string, string>;
    assert.equal(Buffer.from(given.tree, "base64").toString(), "efi tree");
    assert.equal(given.profileSha256, SHA("a"));
    return { ok: true, unsignedSha256: SHA("b"), unsignedBytes: 1110000, backendMode: "product", backendSha256: SHA("a") };
  };
  const ran = await (await import("./fleet-ops.mts")).runOperation({ writer: w, runner, gate: gate([]), efiTree: (r) => (assert.equal(r, rev), FAKE_TREE) }, operationId, "owner 2026-12-09");
  assert.equal(ran.state, "done");
  const artifact = w.journal.objects().get("EfiArtifact")?.get("gbl-v4p");
  assert.deepEqual([artifact?.unsignedSha256, artifact?.signerKey, artifact?.buildRunId], [SHA("b"), "none", operationId]);
  assert.match(String(artifact?.sourceRef), new RegExp(`awai-os@${rev}.*backend product`));
  // A second build to the same artifact is refused before it reaches the host.
  const again = String(await main(["plan", "--kind", "gbl-build", "--artifact", "gbl-v4p", "--param", `efiRev=${rev}`], { writer: w }));
  const refused = await (await import("./fleet-ops.mts")).runOperation({ writer: w, runner: () => assert.fail("must not run"), gate: gate([]), efiTree: () => FAKE_TREE }, again, "x");
  assert.equal(refused.state, "failed");
  // A profile without its digest never builds.
  const bad = String(await main(["plan", "--kind", "gbl-build", "--artifact", "gbl-x", "--param", `efiRev=${rev}`, "--param", "profile=/home/gad/github/workspaces/p.c"], { writer: w }));
  assert.match((await main(["run", "--operation", bad, "--approval", "x"], { writer: w, runner: () => assert.fail("must not run"), gate: gate([]) }) as { summary: string }).summary, /profileSha256/);
});

test("vm-sign makes a vm-only artifact; vm-boot-test places it, swaps, and refuses a product-signed one", async () => {
  const w = writer();
  await main(["record-artifact", "--artifact", "gbl-v4p", "--name", "GBL", "--kind", "gbl", "--unsigned-sha256", SHA("b"), "--unsigned-bytes", "10"], { writer: w });
  await main(["record-artifact", "--artifact", "gbl-e2", "--name", "GBL epoch 2", "--kind", "gbl", "--unsigned-sha256", SHA("e")], { writer: w });
  for (const [source, target, signed] of [["gbl-v4p", "gbl-v4p-vm", "c"], ["gbl-e2", "gbl-e2-vm", "f"]]) {
    const op = String(await main(["plan", "--kind", "vm-sign", "--artifact", source, "--param", `as=${target}`], { writer: w }));
    const runner: HostRunner = (program, input) => {
      assert.equal(input.program, VM_SIGN_STEP);
      assert.equal(input.user, "root");
      return { ok: true, signedSha256: SHA(signed) };
    };
    assert.equal((await main(["run", "--operation", op, "--approval", "vm-only key, AWAI-4373"], { writer: w, runner, gate: gate([]) }) as { state: string }).state, "done");
  }
  const vm = w.journal.objects().get("EfiArtifact")?.get("gbl-v4p-vm");
  assert.deepEqual([vm?.signerKey, vm?.signedSha256, vm?.unsignedSha256, vm?.approvalRef], ["vm-only", SHA("c"), SHA("b"), "vm-only key, AWAI-4373"]);

  const raw = "raw=/home/gad/github/workspaces/claude/x/awai.raw";
  const op = String(await main(["plan", "--kind", "vm-boot-test", "--artifact", "gbl-v4p-vm", "--param", raw, "--param", "sequence=pxe disk swap disk",
    "--param", "swapArtifact=gbl-e2-vm"], { writer: w }));
  const output = `${SERIAL}== 3-swap\n== 4-disk\nAWAI_EFI_REFUSED=TPM_POLICY_MISMATCH\nAWAI_EFI_RETURN_TO_FIRMWARE\nGBL_STARTS=2\n`;
  const runner: HostRunner = (_program, input) => {
    const given = input.input as Record<string, unknown>;
    assert.deepEqual([given.efi, given.swapEfi, given.cert], [SHA("c"), SHA("f"), "/home/gad/github/workspaces/claude/awai-4327-gbl/vmfix/vmdb.pem"]);
    return { ok: true, output, log: "l" };
  };
  assert.equal((await main(["run", "--operation", op, "--approval", "vm"], { writer: w, runner, gate: gate([]) }) as { state: string }).state, "done");
  const fourth = w.journal.objects().get("BootObservation")?.get(`${op}.boot4`);
  assert.deepEqual([fourth?.gblArtifactId, fourth?.refusal, fourth?.returnedToFirmware, fourth?.gblStarts], ["gbl-e2-vm", "TPM_POLICY_MISMATCH", true, 2]);
  assert.equal(w.journal.objects().get("BootObservation")?.get(`${op}.boot1`)?.gblArtifactId, "gbl-v4p-vm");
  assert.equal(w.journal.objects().get("BootObservation")?.has(`${op}.boot3`), false);

  const unsignedVm = String(await main(["plan", "--kind", "vm-boot-test", "--artifact", "gbl-v4p", "--param", raw], { writer: w }));
  const refused = await main(["run", "--operation", unsignedVm, "--approval", "vm"], { writer: w, runner: () => assert.fail("must not run"), gate: gate([]) }) as { state: string; summary: string };
  assert.deepEqual([refused.state, /NOT_VM_SIGNED/.test(refused.summary)], ["failed", true]);
});

test("vm-uefi-keys-test runs each scenario's boots and fails on a wrong verdict (AWAI-4375)", async () => {
  const w = writer();
  const dir = "/home/gad/github/workspaces/claude/awai-4316-uefi-enroll";
  const enroll = String(await main(["plan", "--kind", "vm-uefi-keys-test", "--issue", "AWAI-4375", "--param", "scenario=enroll",
    "--param", `uki=${dir}/enroll-test-serial.efi`], { writer: w }));
  const sent: Record<string, unknown>[] = [];
  const answer = (verdicts: string[]): HostRunner => (program, input) => {
    assert.equal(program, HOSTED_PROGRAM);
    assert.equal(input.program, VM_UEFI_STEP);
    assert.equal(input.user, "root");
    const given = input.input as { boots: { name: string; expect: string }[] };
    sent.push(given);
    return { ok: true, output: "x", boots: given.boots.map((b, i) => ({ name: b.name, expect: b.expect, verdict: verdicts[i] })) };
  };
  // Without "signed" the third boot is left out; the enroll scenario starts from an empty store and sends no certificates.
  const ran = await main(["run", "--operation", enroll, "--approval", "vm only"], { writer: w, runner: answer(["runs", "refused"]), gate: gate([]) }) as { state: string; summary: string };
  assert.equal(ran.state, "done", ran.summary);
  assert.deepEqual((sent[0].boots as { name: string }[]).map((b) => b.name), ["1-enroll", "2-unsigned-after"]);
  assert.deepEqual([sent[0].vars, sent[0].certs], ["empty", undefined]);

  const append = String(await main(["plan", "--kind", "vm-uefi-keys-test", "--param", "scenario=append", "--param", `dbUki=${dir}/a.efi`,
    "--param", `dbxUki=${dir}/b.efi`, "--param", `v2=${dir}/v2.efi`, "--param", `v1=${dir}/v1.efi`], { writer: w }));
  const wrong = ["refused", "runs", "starts", "starts", "runs", "starts", "starts"];
  const failed = await main(["run", "--operation", append, "--approval", "vm only"], { writer: w, runner: answer(wrong), gate: gate([]) }) as { state: string; summary: string };
  assert.equal(failed.state, "failed");
  assert.match(failed.summary, /6-v1-after-dbx: starts \(expected refused\)/);
  const certs = sent[1].certs as Record<string, string>;
  assert.deepEqual(Object.keys(certs).sort(), ["KEK", "PK", "db"]);
  for (const pem of Object.values(certs)) assert.match(pem, /^-----BEGIN CERTIFICATE-----/);
  assert.deepEqual(sent[1].sign, ["dbUki", "dbxUki"]);

  const missing = String(await main(["plan", "--kind", "vm-uefi-keys-test", "--param", "scenario=append", "--param", `dbUki=${dir}/a.efi`], { writer: w }));
  const refused = await main(["run", "--operation", missing, "--approval", "x"], { writer: w, runner: () => assert.fail("must not run"), gate: gate([]) }) as { summary: string };
  assert.match(refused.summary, /dbxUki/);
});

test("VM checks of AWAI-4376 send validated input to their hosted step and judge its result", async () => {
  const w = writer();
  const seen: Record<string, unknown>[] = [];
  const hosted = (step: string, answer: Record<string, unknown>): HostRunner => (program, input) => {
    assert.equal(program, HOSTED_PROGRAM);
    assert.equal(input.program, step);
    assert.equal(input.user, "root");
    seen.push(input.input as Record<string, unknown>);
    return answer;
  };
  const run = async (args: string[], runner: HostRunner, installerTree?: (rev: string) => Buffer) => {
    const op = String(await main(["plan", ...args], { writer: w }));
    const { runOperation } = await import("./fleet-ops.mts");
    return runOperation({ writer: w, runner, gate: gate([]), installerTree }, op, "vm only, AWAI-4376");
  };
  const dir = "dir=/home/gad/github/workspaces/claude/live";

  // Live ISO: adb uid and boot_completed decide; a bad gpu never reaches the host.
  const live = await run(["--kind", "vm-live-iso-check", "--param", dir], hosted(VM_LIVE_ISO_STEP,
    { ok: true, bootSecondsUpperBound: 40, props: { fingerprint: "Generic/x" }, screenHasContent: true }));
  assert.equal(live.state, "done", live.summary);
  assert.deepEqual([seen[0].gpu, seen[0].secs], ["std", 900]);
  assert.equal((await run(["--kind", "vm-live-iso-check", "--param", dir, "--param", "gpu=pkill"], () => assert.fail("must not run"))).state, "failed");
  const busy = await run(["--kind", "vm-live-iso-check", "--param", dir], hosted(VM_LIVE_ISO_STEP, { ok: false, error: "port(s) [10829] already in use" }));
  assert.deepEqual([busy.state, /10829/.test(busy.summary)], ["failed", true]);

  // Misc-only Recovery: the 2026-12-06 inputs by default, any of them overridable; one failed check fails the run.
  const misc = await run(["--kind", "vm-misc-recovery-test", "--param", "bootImg=/home/gad/github/workspaces/claude/tf/boot.img"],
    hosted(VM_MISC_RECOVERY_STEP, { ok: true, checks: { "1-normal": true, "2-recovery-refused": true, userdataKept: true } }));
  assert.equal(misc.state, "done", misc.summary);
  const sent = seen[seen.length - 1];
  assert.equal(sent.bootImg, "/home/gad/github/workspaces/claude/tf/boot.img");
  assert.equal(sent.migrate, MISC_RECOVERY_DEFAULTS.migrate);
  assert.equal(sent.minFreeGb, 20);
  const kept = await run(["--kind", "vm-misc-recovery-test"], hosted(VM_MISC_RECOVERY_STEP, { ok: false, error: "failed: userdataKept", checks: { userdataKept: false } }));
  assert.deepEqual([kept.state, /userdataKept FAILED/.test(kept.summary)], ["failed", true]);
  assert.equal((await run(["--kind", "vm-misc-recovery-test", "--param", "vbmeta=/etc/passwd"], () => assert.fail("must not run"))).state, "failed");

  // Installer: the tree of the given commit travels with its digest; actions must be qmp.py tokens; 1366 wide picks virtio-vga.
  const rev = "c".repeat(40), tree = Buffer.from("installer tree");
  const iso = "iso=/home/gad/github/workspaces/claude/x/installer.iso";
  const installer = await run(["--kind", "vm-installer-test", "--param", iso, "--param", `installerRev=${rev}`, "--param", "size=1366x768",
    "--param", "actions=wait:90 shot:a.png key:ret click:640,360 type:yes", "--param", "compare=yes"],
    hosted(VM_INSTALLER_STEP, { ok: true, checks: { qmp: true, usedUnchanged: true, compare: true } }), (r) => (assert.equal(r, rev), tree));
  assert.equal(installer.state, "done", installer.summary);
  const given = seen[seen.length - 1];
  assert.deepEqual([given.vga, given.width, given.height, given.compare, given.overlay], ["virtio-vga", 1366, 768, true, false]);
  assert.deepEqual(given.actions, ["wait:90", "shot:a.png", "key:ret", "click:640,360", "type:yes"]);
  assert.equal(Buffer.from(String(given.tree), "base64").toString(), "installer tree");
  for (const bad of ["shot:../x.png", "key:ret;reboot", "quit"]) {
    const refused = await run(["--kind", "vm-installer-test", "--param", iso, "--param", `installerRev=${rev}`, "--param", `actions=${bad}`],
      () => assert.fail("must not run"), () => tree);
    assert.equal(refused.state, "failed", bad);
  }
});
