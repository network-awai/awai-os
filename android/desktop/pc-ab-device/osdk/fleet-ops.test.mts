// Tests of fleet-ops.mts: local checks, journal folding, the run lifecycle with a fake host and gate, and boot
// parsing. Nothing here reaches ssh, the gate CLI or an OSDK server.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  AB_PACKAGING_CHECK_STEP, APPLY_SOURCE_PATCHES_STEP, BUILD_DERIVED_IMAGES_STEP, BUILD_MISC_RECOVERY_STEP,
  BUILD_UEFI_KEYS_UKI_STEP, BUILDER_HOST_PROGRAMS, BUILDER_OPERATION_KINDS, COLLECT_OTA_READBACK_STEP,
  COMPOSE_RC_DEFAULTS, COMPOSE_RC_FACTORY_STEP, CREATE_PERSISTENCE_IMAGES_STEP, EVENTS_PROGRAM,
  FLEET_GATED_STATES, FLEET_OPERATION_EDGES, FLEET_OPERATION_KINDS, FleetError, GBL_BUILD_STEP,
  HOSTED_PROGRAM, Journal, MAKE_TF_DISK_STEP, hostInput, MISC_RECOVERY_DEFAULTS, NET_PROGRAM, OTA_REFERENCE_BUILD_STEP,
  PXE_PROGRAM, RELOCATE_USERDATA_STEP, SOURCE_PATCH_PROFILES, STAGE_BRAVE_APK_STEP, STAGE_SETUPWIZARD_STEP,
  UEFI_KEYS_UKI_BASE_DEFAULT, VM_INSTALLER_STEP, VM_LIVE_ISO_STEP, VM_MISC_RECOVERY_STEP, VM_SIGN_STEP,
  VM_STEP, VM_UEFI_STEP, WIPE_PROGRAM, escalationRefusal, main, osdkParams, parseBoot, runOperation,
  shellQuote, splitVmBoots, transition,
  act, type Gate, type HostRunner, type Writer,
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

/** A DeviceActionRun admitted for VALIDATE_AND_EXECUTE of one PXE operation (what device-ops.mts records). */
async function admitted(w: Writer, operationId: string, runId = `run-${operationId.slice(-8)}`): Promise<string[]> {
  await act(w, "record-device-action-run", {
    runId, deviceId: "7735hs-609cbf", actionName: "arm-pxe-relocate", mode: "VALIDATE_AND_EXECUTE", decision: "allow-execute",
    reasons: "[]", validateReceiptDigest: "d".repeat(64), remainingControlPaths: "[\"pxe\"]", fleetOperationId: operationId,
    state: "executing", policyVersion: "2026-12-19.1", requiresOwner: false, at: new Date().toISOString(),
  });
  return ["--device-action-run", runId];
}

async function rejects(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: unknown) => error instanceof FleetError && error.code === code);
}

test("the fold skips rows of actions this build does not know (a newer writer shares the journal)", () => {
  const j = new Journal(mkdtempSync(path.join(tmpdir(), "fleet-fold-")));
  j.append("register-fleet-unit", { unitId: "u1", mac: "0c:47:a9:00:00:01" }, "local:test");
  j.append("record-something-newer", { someId: "x", value: 1 }, "local:test");
  const o = j.objects();
  assert.equal(o.get("FleetUnit")?.get("u1")?.mac, "0c:47:a9:00:00:01");
  assert.equal(j.lines().length, 2);
});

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
    return { ok: true, before: "0c:47:a9:60:9c:bf,ignore", after: input.line, fleetUnit: { unitId: input.unitId, pxeState: "installrc" } };
  };
  const log: string[] = [];
  await rejects(main(["run", "--operation", operationId, "--approval", "standing fleet approval"], { writer: w, runner, gate: gate(log) }), "DEVICE_ACTION_REQUIRED");
  assert.deepEqual(calls, []);
  const result = await main(["run", "--operation", operationId, "--approval", "standing fleet approval", ...await admitted(w, operationId)], { writer: w, runner, gate: gate(log) });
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

test("arm-pxe-relocate points the unit at the userdata relocate installer (AWAI-4332)", async () => {
  const w = writer();
  await main(UNIT, { writer: w });
  const operationId = String(await main(["plan", "--kind", "arm-pxe-relocate", "--unit", "7735hs-609cbf", "--issue", "AWAI-4332"], { writer: w }));
  const calls: Array<[string, Record<string, unknown>]> = [];
  const runner: HostRunner = (program, input) => {
    calls.push([program, input]);
    return { ok: true, before: "0c:47:a9:60:9c:bf,set:inet,10.77.0.31", after: input.line, fleetUnit: { unitId: input.unitId, pxeState: "relocate" } };
  };
  const result = await main(["run", "--operation", operationId, "--approval", "standing fleet approval", ...await admitted(w, operationId)], { writer: w, runner, gate: gate([]) });
  assert.deepEqual(result, { operationId, state: "done", summary: "pxe line now 0c:47:a9:60:9c:bf,set:relocate,10.77.0.31" });
  assert.equal(calls[0][0], PXE_PROGRAM);
  assert.match(PXE_PROGRAM, /set:\(installrc\|relocate\)/);
  assert.equal(w.journal.objects().get("FleetUnit")?.get("7735hs-609cbf")?.pxeState, "relocate");
});

test("a gate refusal moves the operation to refused without touching the host", async () => {
  const w = writer();
  await main(UNIT, { writer: w });
  const operationId = String(await main(["plan", "--kind", "disarm-pxe", "--unit", "7735hs-609cbf"], { writer: w }));
  let ran = false;
  await rejects(main(["run", "--operation", operationId, "--approval", "x", ...await admitted(w, operationId)], { writer: w, runner: () => ((ran = true), {}), gate: gate([], true) }), "GATE_REFUSED");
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
  const runner = eventsRunner("7735hs-609cbf", events);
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

test("vm-boot-test install: the factory installer's /data must fill the disk and outlive a restart (AWAI-4332)", async () => {
  const w = writer();
  const host = "/home/gad/github/workspaces/claude/x", hash = (c: string) => c.repeat(64);
  const params = Object.entries({ sequence: "install android android", zst: `${host}/f.raw.zst`, zstSha256: hash("a"), rawSha256: hash("b"), uki: `${host}/i.efi`, ukiSha256: hash("c"), initrdTree: `${host}/tree` })
    .flatMap(([k, v]) => ["--param", `${k}=${v}`]);
  const boot = (n: number, count: number, grow: string) => `== ${n}-android
[1.4] AVB verification passed. Device is unlocked: false. Missed partitions: 0. Color: green.
[1.5] Booting kernel @ 0x72e00000, ramdisk @ 0x6ccdd000, fdt @ 0x7bd1b018
GBL_STARTS=1
BOOT_COMPLETED=yes
BOOT_SECONDS=120
UPDATER_HANDLED_BOOT=handled_boot_count" value="${count}"
USERDATA=60434432..500117503
${grow}
`;
  const grown = "DATA_GROW=EXT4-fs (dm-9): resized filesystem to 54960384", grownWithLeftover = `${grown}84`; // both as read from guest memory
  const install = "== 1-install\nINSTALL_STEP=done\nINSTALL_STEP=rebooting\nUSERDATA=60434432..500117503\n";
  const old = install.replace("60434432..500117503", "26877952..60432383");
  const cases: [string, string, RegExp][] = [
    ["done", install + boot(2, 1, "") + boot(3, 2, grown), /reaches the end of the disk, \/data grew to 225\.1 GB, start 2 of 2 counted \(data kept\)/],
    ["done", install + boot(2, 0, grownWithLeftover) + boot(3, 2, ""), /data kept/], // the first start had not written its number yet
    ["failed", install + boot(2, 1, "") + boot(3, 2, grown.replace("54960384", "4194304")), /did NOT grow/],
    ["failed", old + boot(2, 1, "") + boot(3, 2, grown), /does NOT reach the end/],
    ["failed", install + boot(2, 1, "") + boot(3, 2, ""), /did NOT grow/],
    ["failed", install + boot(2, 1, "") + boot(3, 1, grown), /data NOT kept/],
  ];
  for (const [state, output, summary] of cases) {
    const op = String(await main(["plan", "--kind", "vm-boot-test", "--issue", "AWAI-4332", ...params], { writer: w }));
    const runner: HostRunner = (_program, input) => {
      const given = input.input as { raw?: string; cert: string; install: { diskBytes: number; files: Record<string, string> } };
      assert.deepEqual([given.raw, given.cert, given.install.diskBytes], [undefined, "pc/db.pem", 256060514304]);
      assert.match(given.install.files["autorun.sh"], /\nrelocate_userdata\nsgdisk -v/);
      return { ok: true, output, log: `${host}/x.log` };
    };
    const run = await import("./fleet-ops.mts").then((m) => m.runOperation({ writer: w, runner, gate: gate([]) }, op, "vm only"));
    assert.equal(run.state, state, run.summary);
    assert.match(run.summary, summary);
  }
  const mixed = String(await main(["plan", "--kind", "vm-boot-test", ...params, "--param", "sequence=install swap"], { writer: w }));
  const refused = await main(["run", "--operation", mixed, "--approval", "x"], { writer: w, runner: () => { throw new Error("must not run"); }, gate: gate([]) });
  assert.match((refused as { summary: string }).summary, /swapArtifact|only disk and android/);
});

test("vm-boot-test android boots fail without sys.boot_completed and record the build they booted (AWAI-4332)", async () => {
  const w = writer();
  const tf = ["--param", "targetFiles=/home/gad/github/workspaces/claude/x/tf.zip", "--param", `targetSha256=${"a".repeat(64)}`,
    "--param", "vbmeta=/home/gad/github/workspaces/claude/x/vbmeta.img", "--param", `vbmetaSha256=${"b".repeat(64)}`];
  const params = ["--param", "raw=/home/gad/github/workspaces/claude/x/awai.raw", "--param", "sequence=android", ...tf];
  const out = (completed: boolean) => `COMPOSED target-files ${"a".repeat(64)} vbmeta ${"b".repeat(64)}
== 1-android
[1.4619] AVB verification passed. Device is unlocked: false. Missed partitions: 0. Color: green.
[1.5009] Booting kernel @ 0x72e00000, ramdisk @ 0x6ccdd000, fdt @ 0x7bd1b018
GBL_STARTS=1
BOOT_COMPLETED=${completed ? "yes" : "no"}
BOOT_SECONDS=${completed ? 126 : 900}
${completed ? "" : "BOOT_FAILURE=privileged permissions not in privileged permission allowlist: {org.lineageos.updater (/system/system_ext/priv-app/Updater): android.permission.SCHEDULE_EXACT_ALARM}"}
`;
  for (const completed of [false, true]) {
    const operationId = String(await main(["plan", "--kind", "vm-boot-test", "--issue", "AWAI-4332", ...params], { writer: w }));
    const runner: HostRunner = (_program, input) => {
      const given = input.input as { compose?: Record<string, string>; sequence: string };
      assert.deepEqual(given.compose, { targetFiles: "/home/gad/github/workspaces/claude/x/tf.zip", targetSha256: "a".repeat(64),
        vbmeta: "/home/gad/github/workspaces/claude/x/vbmeta.img", vbmetaSha256: "b".repeat(64) });
      return { ok: true, output: out(completed), log: "/home/gad/github/workspaces/claude/awai-fleet-ops/x.log" };
    };
    const run = await import("./fleet-ops.mts").then((m) => m.runOperation({ writer: w, runner, gate: gate([]) }, operationId, "vm only"));
    assert.equal(run.state, completed ? "done" : "failed", run.summary);
    const obs = w.journal.objects().get("BootObservation")?.get(`${operationId}.boot1`);
    assert.equal(obs?.bootCompleted, completed);
    assert.equal(obs?.targetFilesSha256, "a".repeat(64));
    assert.equal(obs?.avbColor, "green");
    if (!completed) assert.match(String(obs?.bootFailure), /SCHEDULE_EXACT_ALARM/);
    assert.match(String(obs?.summary), completed ? /boot_completed in ≤126s/ : /NO boot_completed in 900s/);
  }
  // An android boot without a build to compose is refused before anything runs on the host.
  const bare = String(await main(["plan", "--kind", "vm-boot-test", "--param", "raw=/home/gad/github/workspaces/claude/x/awai.raw", "--param", "sequence=android"], { writer: w }));
  const refused = await main(["run", "--operation", bare, "--approval", "x"], { writer: w, runner: () => { throw new Error("must not run"); }, gate: gate([]) });
  assert.equal((refused as { state: string }).state, "failed");
  assert.match((refused as { summary: string }).summary, /targetFiles/);

  // Optional scratch param passes through and UPDATER_CRASH fails an android boot even if BOOT_COMPLETED=yes.
  const withScratch = String(await main(["plan", "--kind", "vm-boot-test", "--issue", "AWAI-4296", ...params,
    "--param", "scratch=/home/gad/github/workspaces/claude/x/scratch"], { writer: w }));
  const crashOut = `COMPOSED target-files ${"a".repeat(64)} vbmeta ${"b".repeat(64)}
== 1-android
[1.4619] AVB verification passed. Device is unlocked: false. Missed partitions: 0. Color: green.
[1.5009] Booting kernel @ 0x72e00000, ramdisk @ 0x6ccdd000, fdt @ 0x7bd1b018
GBL_STARTS=1
BOOT_COMPLETED=yes
BOOT_SECONDS=170
UPDATER_CRASH=Process: org.lineageos.updater IllegalStateException: credential encrypted storage
DIRECT_BOOT_CLUE=AwaiBootReport wrote report
`;
  const crashRun = await import("./fleet-ops.mts").then((m) => m.runOperation({
    writer: w,
    runner: (_program, input) => {
      assert.equal((input.input as { scratch?: string }).scratch, "/home/gad/github/workspaces/claude/x/scratch");
      return { ok: true, output: crashOut, log: "/home/gad/github/workspaces/claude/awai-fleet-ops/x.log" };
    },
    gate: gate([]),
  }, withScratch, "vm only"));
  assert.equal(crashRun.state, "failed");
  const crashObs = w.journal.objects().get("BootObservation")?.get(`${withScratch}.boot1`);
  assert.match(String(crashObs?.bootFailure), /org\.lineageos\.updater/);
  const badScratch = String(await main(["plan", "--kind", "vm-boot-test", ...params, "--param", "scratch=/tmp/nope"], { writer: w }));
  const badScratchRun = await main(["run", "--operation", badScratch, "--approval", "x"], { writer: w, runner: () => { throw new Error("must not run"); }, gate: gate([]) });
  assert.equal((badScratchRun as { state: string }).state, "failed");
  assert.match((badScratchRun as { summary: string }).summary, /param scratch/);

  // Optional settle param defaults to 30, passes through valid 1..300, and fails closed outside that range.
  const defaultSettle = String(await main(["plan", "--kind", "vm-boot-test", ...params], { writer: w }));
  await import("./fleet-ops.mts").then((m) => m.runOperation({
    writer: w,
    runner: (_program, input) => {
      assert.equal((input.input as { settle?: number }).settle, 30);
      return { ok: true, output: crashOut.replace(/UPDATER_CRASH=.*\n/, ""), log: "/home/gad/github/workspaces/claude/awai-fleet-ops/x.log" };
    },
    gate: gate([]),
  }, defaultSettle, "vm only"));
  const customSettle = String(await main(["plan", "--kind", "vm-boot-test", ...params, "--param", "settle=180"], { writer: w }));
  await import("./fleet-ops.mts").then((m) => m.runOperation({
    writer: w,
    runner: (_program, input) => {
      assert.equal((input.input as { settle?: number }).settle, 180);
      return { ok: true, output: crashOut.replace(/UPDATER_CRASH=.*\n/, ""), log: "/home/gad/github/workspaces/claude/awai-fleet-ops/x.log" };
    },
    gate: gate([]),
  }, customSettle, "vm only"));
  for (const bad of ["0", "301", "abc"]) {
    const op = String(await main(["plan", "--kind", "vm-boot-test", ...params, "--param", `settle=${bad}`], { writer: w }));
    const r = await main(["run", "--operation", op, "--approval", "x"], { writer: w, runner: () => { throw new Error("must not run"); }, gate: gate([]) });
    assert.equal((r as { state: string }).state, "failed", bad);
    assert.match((r as { summary: string }).summary, /param settle/, bad);
  }

  // Optional poll param defaults to 60, passes through valid 10..120, and fails closed outside that range.
  const defaultPoll = String(await main(["plan", "--kind", "vm-boot-test", ...params], { writer: w }));
  await import("./fleet-ops.mts").then((m) => m.runOperation({
    writer: w,
    runner: (_program, input) => {
      assert.equal((input.input as { poll?: number }).poll, 60);
      return { ok: true, output: crashOut.replace(/UPDATER_CRASH=.*\n/, ""), log: "/home/gad/github/workspaces/claude/awai-fleet-ops/x.log" };
    },
    gate: gate([]),
  }, defaultPoll, "vm only"));
  const customPoll = String(await main(["plan", "--kind", "vm-boot-test", ...params, "--param", "poll=20"], { writer: w }));
  await import("./fleet-ops.mts").then((m) => m.runOperation({
    writer: w,
    runner: (_program, input) => {
      assert.equal((input.input as { poll?: number }).poll, 20);
      return { ok: true, output: crashOut.replace(/UPDATER_CRASH=.*\n/, ""), log: "/home/gad/github/workspaces/claude/awai-fleet-ops/x.log" };
    },
    gate: gate([]),
  }, customPoll, "vm only"));
  for (const bad of ["5", "121", "abc"]) {
    const op = String(await main(["plan", "--kind", "vm-boot-test", ...params, "--param", `poll=${bad}`], { writer: w }));
    const r = await main(["run", "--operation", op, "--approval", "x"], { writer: w, runner: () => { throw new Error("must not run"); }, gate: gate([]) });
    assert.equal((r as { state: string }).state, "failed", bad);
    assert.match((r as { summary: string }).summary, /param poll/, bad);
  }
});

test("VM_STEP UPDATER_CRASH catches NUL-delimited logd crashes and ignores raw dex pools (AWAI-4296)", async () => {
  const { execFileSync } = await import("node:child_process");
  const script = `
import json, re, sys
src = sys.stdin.read()
ns = {"re": re}
for name in ("UPDATER_CRASH", "UPDATER_HEALTH"):
    m = re.search(rf"{name} = re\\.compile\\(([\\s\\S]*?)\\n\\)", src)
    assert m, name
    ns[name] = eval("re.compile(" + m.group(1) + ")", {"re": re})
def clean(raw):
    return " ".join(re.sub(r"[\\x00-\\x1f\\x7f-\\x9f]+", " ", raw[:300].decode("latin-1")).split())
logd_crash = (
    b"AndroidRuntime\\x00FATAL EXCEPTION: main\\x00"
    b"Process: org.lineageos.updater, PID: 1644\\x00"
    b"java.lang.RuntimeException: Unable to get provider androidx.startup.InitializationProvider: "
    b"androidx.startup.StartupException: java.lang.IllegalStateException: Cannot initialize WorkManager in direct boot mode\\x00"
)
am_died = b"ActivityManager\\x00Process org.lineageos.updater (pid 1644) has died: fg  RCVR\\x00"
dex_pool = (
    b"\\x001Cannot initialize WorkManager in direct boot mode\\x00"
    b"\\x1dandroidx.startup.StartupException\\x00"
    b"\\x1cScheduled periodic check (policy=\\x00"
    b"\\x12boot report: HTTP \\x00"
)
healthy_log = (
    b"ActivityManager\\x00Start proc 1412:org.lineageos.updater/u0a88 for broadcast\\x00"
    b"UpdatesCheckWorker\\x00Scheduled periodic check (policy=KEEP, interval=1d)\\x00"
    b"AwaiBootReport\\x00boot report: HTTP 200\\x00"
)
assert ns["UPDATER_CRASH"].search(logd_crash), "missed logd crash"
assert ns["UPDATER_CRASH"].search(am_died), "missed am died"
assert not ns["UPDATER_CRASH"].search(dex_pool), "false positive crash on dex pool"
assert not ns["UPDATER_CRASH"].search(healthy_log), "false positive crash on healthy log"
assert not ns["UPDATER_HEALTH"].search(dex_pool), "false positive health on dex pool"
hits = [clean(m.group(0)) for m in ns["UPDATER_HEALTH"].finditer(healthy_log)]
assert len(hits) == 3, hits
print("REGEX_OK")
`;
  const out = execFileSync("python3", ["-c", script], { input: VM_STEP, encoding: "utf8" });
  assert.equal(out.trim(), "REGEX_OK");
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
    runner: eventsRunner("7735hs-609cbf", [{ step: "probe", sender: "10.77.0.31", time: "2026-12-07T12:01:00+0900" }]) });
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
    return { ok: true, address: "10.10.10.99", openPorts: [], adbServices: [], adbEndpoint: null, state: "lan-no-adb",
      fleetUnit: { unitId: input.unitId, networkState: "lan-no-adb", lanAddress: "10.10.10.99", adbEndpoint: "" } };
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

const HOST_PROGRAMS = {
  PXE_PROGRAM, WIPE_PROGRAM, EVENTS_PROGRAM, HOSTED_PROGRAM, NET_PROGRAM, VM_STEP, GBL_BUILD_STEP,
  VM_SIGN_STEP, VM_UEFI_STEP, VM_LIVE_ISO_STEP, VM_MISC_RECOVERY_STEP, VM_INSTALLER_STEP,
  ...BUILDER_HOST_PROGRAMS,
};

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
    return { ok: true, unsignedSha256: SHA("b"), unsignedBytes: 1110000, backendMode: "product", backendSha256: SHA("a"),
      efiArtifact: { artifactId: given.artifactId, kind: "gbl", unsignedSha256: SHA("b"), unsignedBytes: 1110000, signerKey: "none", buildRunId: given.operationId } };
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
      const given = input.input as Record<string, unknown>;
      return { ok: true, signedSha256: SHA(signed), efiSigning: { artifactId: given.artifactId, signedSha256: SHA(signed), signerKey: "vm-only" } };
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

// ----------------------------------------------------------------------------- AWAI-4377 builders tests

const hexSha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** Runs the real EVENTS_PROGRAM (with its awai_osdk bundle) on this machine against a fleet-server events file. */
function eventsRunner(unit: string, events: Array<Record<string, unknown>>): HostRunner {
  const live = mkdtempSync(path.join(tmpdir(), "fleet-live-"));
  mkdirSync(path.join(live, "state"));
  writeFileSync(path.join(live, "state", "events.jsonl"), events.map((e) => JSON.stringify({ unit, ...e })).join("\n") + "\n{\"unit\": \"other\"}\nnot json\n");
  return (program, input) => {
    assert.equal(program, EVENTS_PROGRAM);
    const out = execFileSync("python3", ["-I", "-c", program], { input: hostInput(program, { ...input, live }), encoding: "utf8" });
    return JSON.parse(out.trim().split("\n").pop()!) as Record<string, unknown>;
  };
}

function runPyStep(program: string, input: Record<string, unknown>, extraPath?: string): Record<string, unknown> {
  const workdir = mkdtempSync(path.join(tmpdir(), "fleet-step-"));
  const stepPath = path.join(workdir, "step.py");
  const inPath = path.join(workdir, "input.json");
  const outPath = path.join(workdir, "result.json");
  // sync() waits for every write of the host, minutes on a busy CI machine; like mount and umount it is not real here.
  writeFileSync(stepPath, "import os\nos.sync = lambda: None\n" + program); writeFileSync(inPath, JSON.stringify({ workdir, testMode: true, ...input }));
  const env = extraPath ? { ...process.env, PATH: `${extraPath}:${process.env.PATH ?? ""}` } : process.env;
  execFileSync("python3", ["-I", stepPath, inPath, outPath], { env, encoding: "utf8", timeout: 300_000 });
  return JSON.parse(readFileSync(outPath, "utf8")) as Record<string, unknown>;
}

function makeFakeBin(dir: string, tools: Record<string, string>) {
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(tools)) {
    const p = path.join(dir, name);
    writeFileSync(p, `#!/bin/sh\n${body}\n`);
    chmodSync(p, 0o755);
  }
}

test("AWAI-4377 builders: plan, run, strict param validation and SHA-256 recording for all 11 kinds", async () => {
  const w = writer();
  const seen: Array<{ program: string; user: string; input: Record<string, unknown> }> = [];
  const fakeLoad = (relPaths: readonly string[]) => {
    const files: Record<string, string> = {}, filesSha256: Record<string, string> = {};
    for (const rel of relPaths) {
      const b = Buffer.from(`fake:${rel}`);
      files[rel] = b.toString("base64");
      filesSha256[rel] = hexSha(b);
    }
    return { files, filesSha256 };
  };
  const hosted = (expectedStep: string, expectedUser: "root" | "gad", answer: Record<string, unknown>): HostRunner => (program, input) => {
    assert.equal(program, HOSTED_PROGRAM);
    assert.equal(input.program, expectedStep);
    assert.equal(input.user, expectedUser);
    seen.push({ program: String(input.program), user: String(input.user), input: input.input as Record<string, unknown> });
    return answer;
  };
  const exec = async (args: string[], runner: HostRunner) => {
    const op = String(await main(["plan", "--issue", "AWAI-4377", ...args], { writer: w }));
    return runOperation({ writer: w, runner, gate: gate([]), loadFiles: fakeLoad }, op, "AWAI-4377 test");
  };
  const WS = "/home/gad/github/workspaces/claude/test";
  assert.equal(BUILDER_OPERATION_KINDS.length, 14);

  // 1. build-derived-images
  const derived = await exec(
    ["--kind", "build-derived-images", "--param", `base=${WS}/base`, "--param", `apks=${WS}/apks`],
    hosted(BUILD_DERIVED_IMAGES_STEP, "root", { ok: true, sha256: { "system.img": SHA("1"), "vendor.img": SHA("2") } }),
  );
  assert.equal(derived.state, "done");
  assert.match(derived.summary, /system=111111111111/);
  assert.equal((await exec(["--kind", "build-derived-images", "--param", "base=/home/gad/github/workspaces/../etc", "--param", `apks=${WS}/apks`], () => assert.fail("must not run"))).state, "failed");

  // 2. compose-rc-factory
  const rc = await exec(
    ["--kind", "compose-rc-factory", "--param", `gbl=${WS}/gbl.efi`, "--param", `gblSha256=${SHA("a")}`],
    hosted(COMPOSE_RC_FACTORY_STEP, "root", { ok: true, rawSha256: SHA("3"), zstSha256: SHA("4") }),
  );
  assert.equal(rc.state, "done");
  assert.equal(seen[seen.length - 1].input.v4, COMPOSE_RC_DEFAULTS.v4);
  assert.equal(seen[seen.length - 1].input.minFreeGb, 40);
  assert.equal((await exec(["--kind", "compose-rc-factory", "--param", `gbl=${WS}/gbl.efi`, "--param", "gblSha256=bad"], () => assert.fail("must not run"))).state, "failed");

  // 3. make-tf-disk (legacy + protectedPc rejection without pins)
  const tf = await exec(
    ["--kind", "make-tf-disk", "--param", `targetFiles=${WS}/tf.zip`, "--param", `stockDisk=${WS}/stock.img`],
    hosted(MAKE_TF_DISK_STEP, "gad", { ok: true, layout: "legacy", outputSha256: SHA("5") }),
  );
  assert.equal(tf.state, "done");
  assert.equal((await exec(["--kind", "make-tf-disk", "--param", `targetFiles=${WS}/tf.zip`, "--param", `stockDisk=${WS}/stock.img`, "--param", "protectedPc=yes"], () => assert.fail("must not run"))).state, "failed");

  // 4. build-uefi-keys-uki (enroll + append + refusal when missing specs)
  const enroll = await exec(
    ["--kind", "build-uefi-keys-uki", "--param", "mode=enroll", "--param", `keysDir=${WS}/keys`, "--param", "serial=yes"],
    hosted(BUILD_UEFI_KEYS_UKI_STEP, "root", { ok: true, unsignedSha256: SHA("6"), unsignedBytes: 20_000_000 }),
  );
  assert.equal(enroll.state, "done");
  assert.equal(seen[seen.length - 1].input.base, UEFI_KEYS_UKI_BASE_DEFAULT);
  assert.equal(seen[seen.length - 1].input.serial, true);
  const append = await exec(
    ["--kind", "build-uefi-keys-uki", "--param", "mode=append", "--param", `dbxNeedle=${WS}/v4.bin`, "--param", `dbxAuth=${WS}/dbx.auth`],
    hosted(BUILD_UEFI_KEYS_UKI_STEP, "root", { ok: true, unsignedSha256: SHA("7"), unsignedBytes: 20_000_000 }),
  );
  assert.equal(append.state, "done");
  assert.equal((await exec(["--kind", "build-uefi-keys-uki", "--param", "mode=append"], () => assert.fail("must not run"))).state, "failed");

  // 5. build-misc-recovery
  const misc = await exec(
    ["--kind", "build-misc-recovery", "--param", `ramBase=${WS}/ram`, "--param", `baseEfi=${WS}/base.efi`, "--param", `espTemplate=${WS}/esp.img`],
    hosted(BUILD_MISC_RECOVERY_STEP, "root", { ok: true, efiSha256: SHA("8"), isoSha256: SHA("9") }),
  );
  assert.equal(misc.state, "done");
  assert.match(misc.summary, /efi=888888888888, iso=999999999999/);

  // 6. stage-brave-apk
  const brave = await exec(
    ["--kind", "stage-brave-apk", "--param", `lineageRoot=${WS}/src`, "--param", `apk=${WS}/Brave.apk`, "--param", `buildTools=${WS}/tools`],
    hosted(STAGE_BRAVE_APK_STEP, "gad", { ok: true, apkSha256: SHA("a") }),
  );
  assert.equal(brave.state, "done");

  // 7. stage-setupwizard-apk
  const sw = await exec(
    ["--kind", "stage-setupwizard-apk", "--param", `targetFilesDir=${WS}/tf`, "--param", `apk=${WS}/sw.apk`, "--param", `apkSha256=${SHA("b")}`, "--param", `toolsBin=${WS}/bin`],
    hosted(STAGE_SETUPWIZARD_STEP, "gad", { ok: true, apkSha256: SHA("b"), apkcertsSha256: SHA("c") }),
  );
  assert.equal(sw.state, "done");
  assert.equal((await exec(["--kind", "stage-setupwizard-apk", "--param", `targetFilesDir=${WS}/tf`, "--param", `apk=${WS}/sw.apk`, "--param", "apkSha256=not-hex", "--param", `toolsBin=${WS}/bin`], () => assert.fail("must not run"))).state, "failed");

  // 8. ab-packaging-check (all valid pairs + invalid profile/check pair rejected)
  for (const [profile, check, extra] of [
    ["standard", "boot-packaging", ["--param", `lineageRoot=${WS}/src`]],
    ["standard", "first-stage-fstab", ["--param", `lineageRoot=${WS}/src`]],
    ["standard", "stage-first-stage", ["--param", `lineageRoot=${WS}/src`]],
    ["protected-v3", "boot-packaging", ["--param", `lineageRoot=${WS}/src`]],
    ["protected-v3", "stage-boot-state-hal", ["--param", `hardwareRoot=${WS}/hw`, "--param", `sharedPersistHeader=${WS}/shared-persist.h`]],
  ] as const) {
    const r = await exec(["--kind", "ab-packaging-check", "--param", `profile=${profile}`, "--param", `check=${check}`, ...extra],
      hosted(AB_PACKAGING_CHECK_STEP, "gad", { ok: true, profile, check }));
    assert.equal(r.state, "done", `${profile}/${check}: ${r.summary}`);
  }
  assert.equal((await exec(["--kind", "ab-packaging-check", "--param", "profile=standard", "--param", "check=stage-boot-state-hal", "--param", `hardwareRoot=${WS}/hw`, "--param", `sharedPersistHeader=${WS}/h`], () => assert.fail("must not run"))).state, "failed");

  // 9. ota-reference-build
  for (const mode of ["ab-build", "ab-ota"] as const) {
    const r = await exec(["--kind", "ota-reference-build", "--param", `mode=${mode}`, "--param", `buildRoot=${WS}/build`, "--param", "jobs=8"],
      hosted(OTA_REFERENCE_BUILD_STEP, "gad", { ok: true, mode }));
    assert.equal(r.state, "done");
  }
  assert.equal((await exec(["--kind", "ota-reference-build", "--param", "mode=ab-build", "--param", `buildRoot=${WS}/build`, "--param", "jobs=99"], () => assert.fail("must not run"))).state, "failed");

  // 10. create-persistence-images
  const pers = await exec(
    ["--kind", "create-persistence-images", "--param", `sourceDir=${WS}/img`, "--param", "userdataBytes=16777216", "--param", "metadataBytes=16777216", "--param", "cacheBytes=16777216"],
    hosted(CREATE_PERSISTENCE_IMAGES_STEP, "gad", { ok: true, outDir: `${WS}/out` }),
  );
  assert.equal(pers.state, "done");
  assert.equal((await exec(["--kind", "create-persistence-images", "--param", `sourceDir=${WS}/img`, "--param", "userdataBytes=16777217"], () => assert.fail("must not run"))).state, "failed");

  // 11. collect-ota-readback
  const rb = await exec(
    ["--kind", "collect-ota-readback", "--param", "serial=10.10.10.2:5555", "--param", "expectedIncremental=200", "--param", "previousSlot=_a",
      "--param", "retainedFile=/sdcard/Documents/awai-ota-check.txt", "--param", `retainedSha256=${SHA("A")}`],
    hosted(COLLECT_OTA_READBACK_STEP, "gad", { ok: true, product: "Generic_x86_64", incremental: "200", slot: "_b", verifiedBoot: "green", output: "ok" }),
  );
  assert.equal(rb.state, "done");
  assert.equal(seen[seen.length - 1].input.retainedSha256, SHA("a"));
  assert.equal((await exec(["--kind", "collect-ota-readback", "--param", "serial=bad;id", "--param", "expectedIncremental=200"], () => assert.fail("must not run"))).state, "failed");
  assert.equal((await exec(["--kind", "collect-ota-readback", "--param", "serial=10.0.0.1:5555", "--param", "expectedIncremental=200", "--param", "retainedFile=/sdcard/Documents/awai-ota-x.txt"], () => assert.fail("must not run"))).state, "failed");
});

test("AWAI-4377 Python steps direct execution: build-derived-images & compose-rc-factory", () => {
  // build-derived-images with fake erofs/mount/xattr tools
  const root = mkdtempSync(path.join(tmpdir(), "derived-test-"));
  const base = path.join(root, "base"), apks = path.join(root, "apks"), bin = path.join(root, "bin");
  mkdirSync(base); mkdirSync(apks);
  writeFileSync(path.join(base, "system.img"), "SYS_BASE");
  writeFileSync(path.join(base, "vendor.img"), "VEN_BASE");
  for (const fn of ["kernel", "ramdisk-all-combined.img", "system_dlkm.img", "vendor_dlkm.img", "firmware.img"]) writeFileSync(path.join(base, fn), fn);
  writeFileSync(path.join(apks, "home-v15.apk"), "HOME_APK");
  writeFileSync(path.join(apks, "store-v15.apk"), "STORE_APK");
  makeFakeBin(bin, {
    mount: `img="$5"; mp="$6"; case "$img" in *system.img) mkdir -p "$mp/system/product/app"; echo old > "$mp/system/product/app/Base.apk" ;; *vendor.img) echo "ro.v=1" > "$mp/build.prop" ;; esac; [ -d "$img.tree" ] && cp -R "$img.tree/." "$mp/" || true`,
    umount: `exit 0`,
    cp: `for a in "$@"; do :; done; dst="$a"; prev=""; for a in "$@"; do if [ "$a" != "$dst" ]; then prev="$a"; fi; done; /bin/cp -R "$prev" "$dst"`,
    getfattr: `echo u:object_r:system_file:s0`,
    setfattr: `exit 0`,
    install: `if [ "$1" = "-d" ]; then mkdir -p "$8"; else /bin/cp "$7" "$8"; fi`,
    "dump.erofs": `echo "Filesystem UUID: 11111111-2222-3333-4444-555555555555"`,
    "mkfs.erofs": `out="$8"; src="$9"; echo "EROFS:$src" > "$out"; /bin/cp -R "$src" "$out.tree"`,
  });
  const outDir = path.join(root, "out");
  const r = runPyStep(BUILD_DERIVED_IMAGES_STEP, {
    base, apks, out: outDir, systemPin: hexSha("SYS_BASE"), vendorPin: hexSha("VEN_BASE"),
  }, bin);
  assert.equal(r.ok, true, String(r.error));
  assert.equal(r.marker, "AWAI_DERIVED_IMAGES_READY");
  const diffVen = JSON.parse(readFileSync(path.join(outDir, "vendor-diff.json"), "utf8"));
  assert.deepEqual(diffVen.changed, ["build.prop"]);
  const bad = runPyStep(BUILD_DERIVED_IMAGES_STEP, { base, apks, out: path.join(root, "out2"), systemPin: SHA("0"), vendorPin: hexSha("VEN_BASE") }, bin);
  assert.equal(bad.ok, false);
  assert.match(String(bad.error), /pin mismatch: system\.img/);

  // compose-rc-factory with compact synthetic sectors + fake zstd/mount/sgdisk
  const rcRoot = mkdtempSync(path.join(tmpdir(), "rc-test-"));
  const v4 = path.join(rcRoot, "v4"), rec = path.join(rcRoot, "rec");
  const assets = path.join(rec, "assets-1796450117"), ram = path.join(rec, "ram-v12");
  mkdirSync(v4); mkdirSync(assets, { recursive: true }); mkdirSync(ram, { recursive: true });
  const rawBuf = Buffer.alloc(64 * 512, 0xaa);
  const espBuf = Buffer.alloc(4 * 512, 0xbb);
  const superBuf = Buffer.alloc(4 * 512, 0x11);
  const vbootBuf = Buffer.alloc(2 * 512, 0x22);
  const vbmetaBuf = Buffer.alloc(1 * 512, 0x33);
  const metaBuf = Buffer.alloc(2 * 512, 0x44);
  const userBuf = Buffer.alloc(4 * 512, 0x55);
  const seedBuf = Buffer.alloc(2 * 512, 0x66);
  const gblBuf = Buffer.from("SIGNED_GBL_BYTES");
  writeFileSync(path.join(v4, "Awai-7735HS-1796368467-Factory-V4.raw"), rawBuf);
  writeFileSync(path.join(v4, "product-esp.img"), espBuf);
  writeFileSync(path.join(assets, "super-1796450117.raw.zst"), superBuf);
  writeFileSync(path.join(assets, "vendor_boot-1796450117.img"), vbootBuf);
  writeFileSync(path.join(ram, "product-vbmeta.img"), vbmetaBuf);
  writeFileSync(path.join(assets, "metadata-factory.raw.zst"), metaBuf);
  writeFileSync(path.join(assets, "userdata-factory.raw.zst"), userBuf);
  writeFileSync(path.join(ram, "bootstate.seed"), seedBuf);
  const gblPath = path.join(rcRoot, "gbl.efi"); writeFileSync(gblPath, gblBuf);
  const manifestText = [
    "build=1796450117",
    `seed_hash=${hexSha(seedBuf)}`, `vbmeta_hash=${hexSha(vbmetaBuf)}`, `vendor_boot_hash=${hexSha(vbootBuf)}`,
    `super_zst_hash=${hexSha(superBuf)}`, `super_raw_hash=${hexSha(superBuf)}`,
    `metadata_zst_hash=${hexSha(metaBuf)}`, `metadata_raw_hash=${hexSha(metaBuf)}`,
    `userdata_zst_hash=${hexSha(userBuf)}`, `userdata_raw_hash=${hexSha(userBuf)}`,
  ].join("\n") + "\n";
  writeFileSync(path.join(ram, "recovery-manifest"), manifestText);
  const rcBin = path.join(rcRoot, "bin");
  makeFakeBin(rcBin, {
    cp: `/bin/cp "$2" "$3"`,
    // whole words only: the temporary folder's random name can itself contain "-dc", "-t" or "-o"
    zstd: `case " $* " in *" -dc "*) cat "$3" ;; *" -t "*) exit 0 ;; *" -o "*) /bin/cp "$6" "$5" ;; esac`,
    mount: `mkdir -p "$4/EFI/BOOT"; echo old > "$4/EFI/BOOT/BOOTX64.EFI"; echo old > "$4/EFI/BOOT/AWAI-NVME-V4.EFI"`,
    umount: `exit 0`,
    sgdisk: `echo "Disk identifier (GUID): DE8E770F-775E-4D96-8ACD-E3AF4ED8DF1D"`,
  });
  const rcRes = runPyStep(COMPOSE_RC_FACTORY_STEP, {
    gbl: gblPath, gblSha256: hexSha(gblBuf), v4, rec, minFreeGb: 0,
    rawPin: hexSha(rawBuf), espPin: hexSha(espBuf), manifestPin: hexSha(manifestText),
    sectors: { esp: 0, super: [4, 4], vendor_boot: [[8, 10], 2], vbmeta: [[12, 13], 1], misc: [14, 1024], metadata: [16, 2], userdata: [18, 4], seed: [22, 2] },
  }, rcBin);
  assert.equal(rcRes.ok, true, String(rcRes.error));
  assert.equal(rcRes.marker, "RC_FACTORY_COMPOSED");
  assert.match(String(rcRes.rawSha256), /^[0-9a-f]{64}$/);
  assert.match(String(rcRes.zstSha256), /^[0-9a-f]{64}$/);
});

test("AWAI-4377 Python steps direct execution: make-tf-disk, build-uefi-keys-uki, build-misc-recovery", () => {
  // make-tf-disk end-to-end with synthetic zip + GPT + fake build_super_image & sgdisk
  const tfRoot = mkdtempSync(path.join(tmpdir(), "tf-test-"));
  const tfZip = path.join(tfRoot, "tf.zip");
  const stock = path.join(tfRoot, "stock.img");
  const outImg = path.join(tfRoot, "out.img");
  writeFileSync(stock, Buffer.alloc(64 * 512, 0));
  execFileSync("python3", ["-c", `
import zipfile, sys
with zipfile.ZipFile(sys.argv[1], "w") as z:
    z.writestr("IMAGES/boot.img", b"B" * 1024)
    z.writestr("IMAGES/vendor_boot.img", b"V" * 1024)
    z.writestr("META/misc_info.txt", "avb_enable=false\\n")
`, tfZip]);
  const tfBin = path.join(tfRoot, "bin");
  makeFakeBin(tfBin, {
    build_super_image: `python3 -c 'import sys; open(sys.argv[1], "wb").write(b"S" * 2048)' "$2"`,
    sgdisk: `cat <<'EOF'
Sector size (logical/physical): 512/512 bytes
Number  Start (sector)    End (sector)  Size       Code  Name
   1              4             7   2.0 KiB     8300  boot_a
   2              8            11   2.0 KiB     8300  boot_b
   3             12            15   2.0 KiB     8300  vendor_boot_a
   4             16            19   2.0 KiB     8300  vendor_boot_b
   5             20            27   4.0 KiB     8300  super
EOF`,
  });
  const makeTfPy = readFileSync(new URL("../make-tf-disk.py", import.meta.url));
  const tfRes = runPyStep(MAKE_TF_DISK_STEP, {
    targetFiles: tfZip, stockDisk: stock, output: outImg,
    files: { "android/desktop/pc-ab-device/make-tf-disk.py": makeTfPy.toString("base64") },
    filesSha256: { "android/desktop/pc-ab-device/make-tf-disk.py": hexSha(makeTfPy) },
    env: { AWAI_TARGET_FILES_SHA256: hexSha(readFileSync(tfZip)), AWAI_STOCK_DISK_SHA256: hexSha(readFileSync(stock)) },
  }, tfBin);
  assert.equal(tfRes.ok, true, String(tfRes.error));
  assert.equal(tfRes.layout, "legacy");
  assert.equal(tfRes.outputSha256, hexSha(readFileSync(outImg)));

  // build-uefi-keys-uki (enroll & append modes)
  const ukiRoot = mkdtempSync(path.join(tmpdir(), "uki-test-"));
  const baseDir = path.join(ukiRoot, "base"), keysDir = path.join(ukiRoot, "keys"), ukiBin = path.join(ukiRoot, "bin");
  mkdirSync(path.join(baseDir, "initrd-probe"), { recursive: true });
  writeFileSync(path.join(baseDir, "uki-noinitrd.efi"), "BASE_UKI");
  mkdirSync(keysDir);
  for (const fn of ["PK.auth", "KEK.auth", "db.auth", "PK.esl", "KEK.esl", "db.esl"]) writeFileSync(path.join(keysDir, fn), fn);
  writeFileSync(path.join(keysDir, "v4.bin"), "HASH_NEEDLE");
  writeFileSync(path.join(keysDir, "dbx.auth"), "DBX_AUTH");
  makeFakeBin(ukiBin, {
    gcc: `for a in "$@"; do if [ "$prev" = "-o" ]; then echo ELF > "$a"; chmod +x "$a"; fi; prev="$a"; done`,
    cp: `/bin/cp -R "$2" "$3"`,
    cpio: `cat >/dev/null; printf "CPIO_ARCHIVE"`,
    objcopy: `out=""; for a in "$@"; do out="$a"; done; echo "OBJCOPY:$*" > "$out"`,
  });
  const cBytes = Buffer.from("int main(void){return 0;}\n");
  const arBytes = Buffer.from("#!/bin/sh\necho ok\n");
  const ukiEnroll = runPyStep(BUILD_UEFI_KEYS_UKI_STEP, {
    mode: "enroll", base: baseDir, keysDir, serial: true,
    efivarWriteC: cBytes.toString("base64"), efivarWriteCSha256: hexSha(cBytes),
    autorun: arBytes.toString("base64"), autorunSha256: hexSha(arBytes), autorunName: "autorun.sh",
  }, ukiBin);
  assert.equal(ukiEnroll.ok, true, String(ukiEnroll.error));
  assert.match(String(ukiEnroll.unsignedSha256), /^[0-9a-f]{64}$/);
  assert.equal(Object.keys(ukiEnroll.uefiSha256 as object).length, 6);
  const ukiAppend = runPyStep(BUILD_UEFI_KEYS_UKI_STEP, {
    mode: "append", base: baseDir, serial: false,
    specs: [{ var: "dbx", needle: path.join(keysDir, "v4.bin"), auth: path.join(keysDir, "dbx.auth") }],
    efivarWriteC: cBytes.toString("base64"), efivarWriteCSha256: hexSha(cBytes),
    autorun: arBytes.toString("base64"), autorunSha256: hexSha(arBytes), autorunName: "autorun.sh",
  }, ukiBin);
  assert.equal(ukiAppend.ok, true, String(ukiAppend.error));
  assert.equal((ukiAppend.uefiSha256 as Record<string, string>)["dbx-append.der"], hexSha("HASH_NEEDLE"));

  // build-misc-recovery using the REAL rebuild-uki.py on a synthetic PE32+ UKI
  const mrRoot = mkdtempSync(path.join(tmpdir(), "mr-test-"));
  const ramBase = path.join(mrRoot, "ram-v12"), baseEfi = path.join(mrRoot, "base.efi"), espTpl = path.join(mrRoot, "esp.img"), mrBin = path.join(mrRoot, "bin");
  mkdirSync(ramBase);
  writeFileSync(path.join(ramBase, "init"), "echo AWAI OS MEIJI SIGNED RECOVERY STARTED\n");
  writeFileSync(path.join(ramBase, "root-install-nvme.sh"), "old");
  writeFileSync(espTpl, "ESP");
  // Build a minimal valid PE32+ with a single .initrd section at the end.
  execFileSync("python3", ["-c", `
import struct, sys
d = bytearray(0x400)
d[0:2] = b"MZ"
pe = 0x80; opt = 0xf0; struct.pack_into("<I", d, 0x3c, pe)
d[pe:pe+4] = b"PE\\0\\0"
struct.pack_into("<H", d, pe + 6, 1); struct.pack_into("<H", d, pe + 20, opt)
struct.pack_into("<H", d, pe + 24, 0x20b)
struct.pack_into("<I", d, pe + 24 + 32, 0x1000); struct.pack_into("<I", d, pe + 24 + 36, 0x200)
entry = pe + 24 + opt
struct.pack_into("<8sIIII", d, entry, b".initrd\\0", 0x200, 0x2000, 0x200, 0x200)
open(sys.argv[1], "wb").write(d)
`, baseEfi]);
  makeFakeBin(mrBin, {
    cp: `/bin/cp -R "$2" "$3"`,
    cpio: `cat >/dev/null; printf "CPIO_MISC"`,
    mcopy: `exit 0`,
    xorriso: `prev=""; for a in "$@"; do if [ "$prev" = "-o" ]; then echo ISO_BYTES > "$a"; fi; prev="$a"; done`,
  });
  const rebuildPy = readFileSync(new URL("../lab/misc-recovery/rebuild-uki.py", import.meta.url));
  const mrRes = runPyStep(BUILD_MISC_RECOVERY_STEP, {
    ramBase, baseEfi, espTemplate: espTpl,
    scripts: { "autorun.sh": Buffer.from("a").toString("base64"), "clear-misc.sh": Buffer.from("c").toString("base64") },
    scriptsSha256: { "autorun.sh": hexSha("a"), "clear-misc.sh": hexSha("c") },
    removeFiles: ["root-install-nvme.sh", "product-vbmeta.img", "bootstate.seed", "recovery-manifest"],
    rebuildUkiPy: rebuildPy.toString("base64"), rebuildUkiPySha256: hexSha(rebuildPy),
  }, mrBin);
  assert.equal(mrRes.ok, true, String(mrRes.error));
  assert.match(String(mrRes.efiSha256), /^[0-9a-f]{64}$/);
  assert.match(String(mrRes.isoSha256), /^[0-9a-f]{64}$/);
  assert.ok(!readFileSync(path.join(String(mrRes.out), "ram/init"), "utf8").includes("SIGNED RECOVERY"));
  assert.match(readFileSync(path.join(String(mrRes.out), "ram/init"), "utf8"), /MISC RECOVERY STARTED/);
});

/** ab-packaging-check drives GNU make on fixture makefiles; a host or CI image without make cannot run it. */
const HAS_MAKE = (() => { try { execFileSync("make", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();

test("AWAI-4377 Python steps direct execution: stage-brave-apk, stage-setupwizard-apk, ab-packaging-check",
  { skip: HAS_MAKE ? false : "no make on this host: ab-packaging-check runs make on its fixtures" }, () => {
  // stage-brave-apk on a real temp git repo + fake Android tools
  const bRoot = mkdtempSync(path.join(tmpdir(), "brave-test-"));
  const dev = path.join(bRoot, "src/device/mainline/generic"), bTools = path.join(bRoot, "tools");
  mkdirSync(dev, { recursive: true });
  writeFileSync(path.join(dev, "device.mk"), "PRODUCT := generic\n");
  execFileSync("git", ["-C", dev, "init", "-q"]);
  execFileSync("git", ["-C", dev, "config", "user.email", "t@example.com"]);
  execFileSync("git", ["-C", dev, "config", "user.name", "t"]);
  execFileSync("git", ["-C", dev, "add", "device.mk"]);
  execFileSync("git", ["-C", dev, "commit", "-q", "-m", "init"]);
  const devHead = execFileSync("git", ["-C", dev, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const apkPath = path.join(bRoot, "Brave.apk");
  writeFileSync(apkPath, "BRAVE_APK_BYTES");
  const apkSha = hexSha("BRAVE_APK_BYTES");
  makeFakeBin(bTools, {
    apksigner: `echo "Signer #1 certificate SHA-256 digest: 9c2db70513515fdbfbbc585b3edf3d7123d4dc67c94ffd306361c1d79bbf18ac"`,
    aapt2: `printf "package: name='com.brave.browser' versionCode='430005908' versionName='1.100.59'\\nnative-code: 'x86_64'\\n"`,
    zipalign: `exit 0`,
  });
  const abp = Buffer.from("android_app_import {}\n");
  const pmk = Buffer.from(`awai_brave_sha256 := ${apkSha}\n`);
  const patch = Buffer.from("--- a/device.mk\n+++ b/device.mk\n@@ -1 +1,2 @@\n PRODUCT := generic\n+$(call inherit-product, vendor/awai/brave-dev/product.mk)\n");
  const bFiles = {
    "android/desktop/mainline-generic/brave/Android.bp": abp.toString("base64"),
    "android/desktop/mainline-generic/brave/product.mk": pmk.toString("base64"),
    "android/desktop/mainline-generic/brave/product.patch": patch.toString("base64"),
  };
  const bShas = {
    "android/desktop/mainline-generic/brave/Android.bp": hexSha(abp),
    "android/desktop/mainline-generic/brave/product.mk": hexSha(pmk),
    "android/desktop/mainline-generic/brave/product.patch": hexSha(patch),
  };
  const bRes1 = runPyStep(STAGE_BRAVE_APK_STEP, {
    lineageRoot: path.join(bRoot, "src"), apk: apkPath, buildTools: bTools,
    expectedRev: devHead, expectedSha256: apkSha, files: bFiles, filesSha256: bShas,
  });
  assert.equal(bRes1.ok, true, String(bRes1.error));
  assert.equal(bRes1.appliedPatch, true);
  assert.equal(bRes1.apkSha256, apkSha);
  // Idempotent second run
  const bRes2 = runPyStep(STAGE_BRAVE_APK_STEP, {
    lineageRoot: path.join(bRoot, "src"), apk: apkPath, buildTools: bTools,
    expectedRev: devHead, expectedSha256: apkSha, files: bFiles, filesSha256: bShas,
  });
  assert.equal(bRes2.ok, true, String(bRes2.error));
  assert.equal(bRes2.appliedPatch, false);

  // stage-setupwizard-apk preserves hard-linked donor and refuses missing receiver
  const swRoot = mkdtempSync(path.join(tmpdir(), "sw-test-"));
  const swTools = path.join(swRoot, "bin");
  makeFakeBin(swTools, {
    apksigner: `echo "Signer #1 certificate SHA-256 digest: f4387023c0e9c3bac91e0d74ae8b9ee72f9b84a6173011030bfe2aea634ac819"`,
    aapt2: `[ "$2" = badging ] && echo "package: name='org.lineageos.setupwizard' versionCode='5'" || echo 'receiver.FactoryResetReceiver"'`,
  });
  const appDir = path.join(swRoot, "tf/SYSTEM/system_ext/priv-app/LineageSetupWizard");
  mkdirSync(path.join(appDir, "oat"), { recursive: true });
  writeFileSync(path.join(appDir, "LineageSetupWizard.apk"), "OLD_SW");
  const donor = path.join(swRoot, "donor.apk");
  linkSync(path.join(appDir, "LineageSetupWizard.apk"), donor);
  mkdirSync(path.join(swRoot, "tf/META"), { recursive: true });
  writeFileSync(path.join(swRoot, "tf/META/apkcerts.txt"), 'name="LineageSetupWizard.apk" certificate="x.x509.pem" private_key="x.pk8"\n');
  const newSw = path.join(swRoot, "new.apk"); writeFileSync(newSw, "NEW_SW");
  const swOk = runPyStep(STAGE_SETUPWIZARD_STEP, {
    targetFilesDir: path.join(swRoot, "tf"), apk: newSw, apkSha256: hexSha("NEW_SW"), toolsBin: swTools,
  });
  assert.equal(swOk.ok, true, String(swOk.error));
  assert.equal(readFileSync(donor, "utf8"), "OLD_SW");
  assert.equal(readFileSync(path.join(appDir, "LineageSetupWizard.apk"), "utf8"), "NEW_SW");
  assert.match(readFileSync(path.join(swRoot, "tf/META/apkcerts.txt"), "utf8"), /certificate="PRESIGNED" private_key=""/);

  // ab-packaging-check: stage-first-stage on a real temp git repo + first-stage-fstab with fake clang++
  const abRoot = mkdtempSync(path.join(tmpdir(), "ab-test-"));
  const vendor = path.join(abRoot, "src/vendor/mainline");
  mkdirSync(path.join(vendor, "services/generic_init"), { recursive: true });
  writeFileSync(path.join(vendor, "services/generic_init/first_stage_init.cpp"), "int main() { return 0; }\n");
  execFileSync("git", ["-C", vendor, "init", "-q"]);
  execFileSync("git", ["-C", vendor, "config", "user.email", "t@example.com"]);
  execFileSync("git", ["-C", vendor, "config", "user.name", "t"]);
  execFileSync("git", ["-C", vendor, "add", "."]);
  execFileSync("git", ["-C", vendor, "commit", "-q", "-m", "init"]);
  const vHead = execFileSync("git", ["-C", vendor, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const fsPatch = Buffer.from("--- a/services/generic_init/first_stage_init.cpp\n+++ b/services/generic_init/first_stage_init.cpp\n@@ -1 +1,2 @@\n+// patched\n int main() { return 0; }\n");
  const h1 = Buffer.from("// h1\n"), h2 = Buffer.from("// h2\n"), cpp = Buffer.from("int main(){}\n"), fstab = Buffer.from("# fstab\n");
  const abRes = runPyStep(AB_PACKAGING_CHECK_STEP, {
    profile: "standard", check: "stage-first-stage", lineageRoot: path.join(abRoot, "src"), expectedVendorRev: vHead,
    files: {
      "android/desktop/mainline-generic/ab/generic-init-first-stage.patch": fsPatch.toString("base64"),
      "android/desktop/mainline-generic/ab/first_stage_awai_ab.h": h1.toString("base64"),
      "android/desktop/mainline-generic/ab/first_stage_awai_ab_persist.h": h2.toString("base64"),
    },
    filesSha256: {
      "android/desktop/mainline-generic/ab/generic-init-first-stage.patch": hexSha(fsPatch),
      "android/desktop/mainline-generic/ab/first_stage_awai_ab.h": hexSha(h1),
      "android/desktop/mainline-generic/ab/first_stage_awai_ab_persist.h": hexSha(h2),
    },
  });
  assert.equal(abRes.ok, true, String(abRes.error));
  assert.equal((abRes.sha256 as Record<string, string>)["first_stage_awai_ab.h"], hexSha(h1));

  // first-stage-fstab with fake clang++
  const clangDir = path.join(abRoot, "src/prebuilts/clang/host/linux-x86/clang-r596125/bin");
  makeFakeBin(clangDir, {
    "clang++": `prev=""; for a in "$@"; do if [ "$prev" = "-o" ]; then printf '#!/bin/sh\\necho FSTAB_OK "$1"\\n' > "$a"; chmod +x "$a"; fi; prev="$a"; done`,
  });
  const fstabRes = runPyStep(AB_PACKAGING_CHECK_STEP, {
    profile: "standard", check: "first-stage-fstab", lineageRoot: path.join(abRoot, "src"),
    files: {
      "android/desktop/mainline-generic/ab/check-first-stage-fstab.cpp": cpp.toString("base64"),
      "android/desktop/mainline-generic/ab/fstab.generic_awai_ab": fstab.toString("base64"),
    },
    filesSha256: {
      "android/desktop/mainline-generic/ab/check-first-stage-fstab.cpp": hexSha(cpp),
      "android/desktop/mainline-generic/ab/fstab.generic_awai_ab": hexSha(fstab),
    },
  });
  assert.equal(fstabRes.ok, true, String(fstabRes.error));
  assert.match(String(fstabRes.output), /FSTAB_OK/);
  assert.equal(fstabRes.fstabSha256, hexSha(fstab));

  // stage-boot-state-hal on a real temp git repo
  const halRoot = mkdtempSync(path.join(tmpdir(), "hal-test-"));
  const hw = path.join(halRoot, "hw");
  mkdirSync(path.join(hw, "grub/libgrub_boot_control"), { recursive: true });
  mkdirSync(path.join(hw, "interfaces/boot/grub"), { recursive: true });
  writeFileSync(path.join(hw, "grub/libgrub_boot_control/Android.bp"), "cc_library {}\n");
  writeFileSync(path.join(hw, "interfaces/boot/grub/android.hardware.boot-service.grub.rc"), "service boot\n");
  execFileSync("git", ["-C", hw, "init", "-q"]);
  execFileSync("git", ["-C", hw, "config", "user.email", "t@example.com"]);
  execFileSync("git", ["-C", hw, "config", "user.name", "t"]);
  execFileSync("git", ["-C", hw, "add", "."]);
  execFileSync("git", ["-C", hw, "commit", "-q", "-m", "init"]);
  const hwHead = execFileSync("git", ["-C", hw, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const sharedHdr = path.join(halRoot, "shared-persist.h");
  writeFileSync(sharedHdr, "// shared persist\n");
  const p1 = Buffer.from("--- a/grub/libgrub_boot_control/Android.bp\n+++ b/grub/libgrub_boot_control/Android.bp\n@@ -1 +1,2 @@\n cc_library {}\n+// p1\n");
  const p2 = Buffer.from("--- a/interfaces/boot/grub/android.hardware.boot-service.grub.rc\n+++ b/interfaces/boot/grub/android.hardware.boot-service.grub.rc\n@@ -1 +1,2 @@\n service boot\n+# p2\n");
  const halFilesRaw: Record<string, Buffer> = {
    "android/desktop/mainline-generic/ab/protected-v3/mainline-grub-boot-state.patch": p1,
    "android/desktop/mainline-generic/ab/protected-v3/mainline-boot-control-kmsg.patch": p2,
    "android/desktop/mainline-generic/ab/protected-v3/AwaiBootState.cpp": Buffer.from("// cpp\n"),
    "android/desktop/mainline-generic/ab/protected-v3/AwaiBootState.h": Buffer.from("// h\n"),
    "android/desktop/mainline-generic/efi/boot-state-record.c": Buffer.from("// rec c\n"),
    "android/desktop/mainline-generic/efi/boot-state-record.h": Buffer.from("// rec h\n"),
    "android/desktop/mainline-generic/efi/boot-state-android.c": Buffer.from("// and c\n"),
    "android/desktop/mainline-generic/efi/boot-state-android.h": Buffer.from("// and h\n"),
  };
  const halRes = runPyStep(AB_PACKAGING_CHECK_STEP, {
    profile: "protected-v3", check: "stage-boot-state-hal", hardwareRoot: hw, sharedPersistHeader: sharedHdr,
    expectedHardwareRev: hwHead, expectedHeaderSha256: hexSha("// shared persist\n"),
    files: Object.fromEntries(Object.entries(halFilesRaw).map(([k, v]) => [k, v.toString("base64")])),
    filesSha256: Object.fromEntries(Object.entries(halFilesRaw).map(([k, v]) => [k, hexSha(v)])),
  });
  assert.equal(halRes.ok, true, String(halRes.error));
  assert.equal((halRes.sha256 as Record<string, string>)["shared-persist.h"], hexSha("// shared persist\n"));

  // boot-packaging (standard & protected-v3) against the REAL repo .mk fragments + fake host tools
  const bpRoot = mkdtempSync(path.join(tmpdir(), "bp-test-"));
  const bpSrc = path.join(bpRoot, "src");
  const mkDir = path.join(bpSrc, "system/tools/mkbootimg");
  const bpHostBin = path.join(bpSrc, "out/host/linux-x86/bin");
  mkdirSync(mkDir, { recursive: true });
  mkdirSync(path.join(bpSrc, "system/core/rootdir"), { recursive: true });
  writeFileSync(path.join(bpSrc, "system/core/rootdir/init.rc"), "service init_dev_config /system/bin/x\n    user root\n\n");
  writeFileSync(path.join(mkDir, "mkbootimg.py"), `
import os, shutil, sys
args = sys.argv[1:]
def val(flag): return args[args.index(flag)+1]
if "--output" in args:
    out = val("--output")
    open(out, "wb").write(b"BOOT" + b"\\0" * 5000)
    open(out + ".k", "wb").write(open(val("--kernel"), "rb").read())
    open(out + ".r", "wb").write(open(val("--ramdisk"), "rb").read())
else:
    out = val("--vendor_boot")
    open(out, "wb").write(b"VBOT" + b"\\0" * 5000)
    open(out + ".vr", "wb").write(open(val("--vendor_ramdisk"), "rb").read())
    open(out + ".bc", "wb").write(open(val("--vendor_bootconfig"), "rb").read())
`);
  writeFileSync(path.join(mkDir, "unpack_bootimg.py"), `
import os, shutil, sys
args = sys.argv[1:]
img = args[args.index("--boot_img")+1]; out = args[args.index("--out")+1]
os.makedirs(out, exist_ok=True)
if os.path.exists(img + ".k"):
    shutil.copyfile(img + ".k", os.path.join(out, "kernel"))
    shutil.copyfile(img + ".r", os.path.join(out, "ramdisk"))
else:
    shutil.copyfile(img + ".vr", os.path.join(out, "vendor_ramdisk00"))
    shutil.copyfile(img + ".bc", os.path.join(out, "bootconfig"))
`);
  execFileSync("git", ["-C", mkDir, "init", "-q"]);
  execFileSync("git", ["-C", mkDir, "config", "user.email", "t@example.com"]);
  execFileSync("git", ["-C", mkDir, "config", "user.name", "t"]);
  execFileSync("git", ["-C", mkDir, "add", "."]);
  execFileSync("git", ["-C", mkDir, "commit", "-q", "-m", "init"]);
  const mkHead = execFileSync("git", ["-C", mkDir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  makeFakeBin(bpHostBin, {
    host_init_verifier: `case "$*" in *--out_vendor*) echo "cannot override across the treble boundary" >&2; exit 1 ;; *) exit 0 ;; esac`,
    // Written here, not by cpio: a host can have make and no cpio.
    mkbootfs: `python3 -c '
import os, sys
root = sys.argv[1]
def entry(name, data):
    n = name.encode() + b"\\0"
    head = b"070701" + b"".join(b"%08X" % v for v in (0, 0o100644, 0, 0, 1, 0, len(data), 0, 0, 0, 0, len(n), 0)) + n
    return head + b"\\0" * (-len(head) % 4) + data + b"\\0" * (-len(data) % 4)
out = sys.stdout.buffer
for d, _, files in sorted(os.walk(root)):
    for f in sorted(files):
        p = os.path.join(d, f)
        out.write(entry(os.path.relpath(p, root), open(p, "rb").read()))
out.write(entry("TRAILER!!!", b""))
' "$1"`,
    avbtool: `cmd="$1"; shift
case "$cmd" in
  add_hash_footer) img=""; for a in "$@"; do if [ "$prev" = "--image" ]; then img="$a"; fi; prev="$a"; done; shasum -a 256 "$img" | awk '{print $1}' > "$img.sha" ;;
  make_vbmeta_image) out=""; key=""; for a in "$@"; do if [ "$prev" = "--output" ]; then out="$a"; fi; if [ "$prev" = "--key" ]; then key="$a"; fi; prev="$a"; done; echo "$key" > "$out" ;;
  info_image) echo "Rollback Index: 7" ;;
  calculate_vbmeta_digest) echo "${SHA("d")}" ;;
  verify_image) img=""; key=""; for a in "$@"; do if [ "$prev" = "--image" ]; then img="$a"; fi; if [ "$prev" = "--key" ]; then key="$a"; fi; prev="$a"; done
    if [ "$(cat "$img")" != "$key" ]; then echo "does not match given key" >&2; exit 1; fi
    for p in boot.img vendor_boot.img; do if [ "$(shasum -a 256 "$p" | awk '{print $1}')" != "$(cat "$p.sha")" ]; then echo "digest of $p does not match" >&2; exit 1; fi; done ;;
esac`,
  });
  const repoRoot = path.resolve(import.meta.dirname, "../../../..");
  const loadReal = (rels: string[]) => {
    const files: Record<string, string> = {}, filesSha256: Record<string, string> = {};
    for (const rel of rels) {
      const b = readFileSync(path.join(repoRoot, rel));
      files[rel] = b.toString("base64"); filesSha256[rel] = hexSha(b);
    }
    return { files, filesSha256 };
  };
  const stdLoaded = loadReal([
    "android/desktop/mainline-generic/ab/boot-image-board.mk",
    "android/desktop/mainline-generic/ab/boot-image-product.mk",
    "android/desktop/mainline-generic/ab/init.awai_ab_persist.rc",
    "android/desktop/mainline-generic/ab/fstab.generic_awai_ab",
  ]);
  const bpStd = runPyStep(AB_PACKAGING_CHECK_STEP, {
    profile: "standard", check: "boot-packaging", lineageRoot: bpSrc, expectedMkbootimgRev: mkHead, ...stdLoaded,
  });
  assert.equal(bpStd.ok, true, String(bpStd.error));
  assert.equal(bpStd.vbmetaDigest, SHA("d"));

  const v3Loaded = loadReal([
    "android/desktop/mainline-generic/ab/boot-image-board.mk",
    "android/desktop/mainline-generic/ab/protected-v3/boot-image-product.mk",
    "android/desktop/mainline-generic/ab/protected-v3/init.awai_ab_persist.rc",
    "android/desktop/mainline-generic/ab/protected-v3/init_dev_config_override.rc",
    "android/desktop/mainline-generic/ab/protected-v3/fstab.generic_awai_ab",
  ]);
  const bpV3 = runPyStep(AB_PACKAGING_CHECK_STEP, {
    profile: "protected-v3", check: "boot-packaging", lineageRoot: bpSrc, expectedMkbootimgRev: mkHead, ...v3Loaded,
  });
  assert.equal(bpV3.ok, true, String(bpV3.error));
  assert.equal(bpV3.vbmetaDigest, SHA("d"));
});

test("AWAI-4377 Python steps direct execution: ota-reference-build, create-persistence-images, collect-ota-readback", () => {
  // ota-reference-build (ab-build + ab-ota)
  const otaRoot = mkdtempSync(path.join(tmpdir(), "ota-test-"));
  const src = path.join(otaRoot, "src"), soongDir = path.join(src, "build/soong");
  const prodOut = path.join(src, "out/target/product/virtio_x86_64");
  const tfDir = path.join(prodOut, "obj/PACKAGING/target_files_intermediates");
  const hostBin = path.join(src, "out/host/linux-x86/bin");
  mkdirSync(soongDir, { recursive: true }); mkdirSync(tfDir, { recursive: true });
  mkdirSync(path.join(otaRoot, "awai-test-keys"), { recursive: true });
  writeFileSync(path.join(otaRoot, "awai-test-keys/otakey.pk8"), "WRONG");
  makeFakeBin(soongDir, {
    "soong_ui.bash": `python3 -c '
import os, sys, zipfile
p = os.path.join(os.getcwd(), "out/target/product/virtio_x86_64")
tf = os.path.join(p, "obj/PACKAGING/target_files_intermediates/lineage_virtio_x86_64-target_files.zip")
bn = os.environ.get("BUILD_NUMBER", "v1")
with zipfile.ZipFile(tf, "w") as z:
    z.writestr("SYSTEM/build.prop", f"ro.build.date.utc=100\\nro.build.version.incremental={bn}\\n")
open(os.path.join(p, "disk-vda.img"), "wb").write(b"DISK_VDA")
'`,
  });
  makeFakeBin(hostBin, {
    ota_from_target_files: `out=""; for a in "$@"; do out="$a"; done; echo "OTA:$*" > "$out"`,
    cp: `/bin/cp "$3" "$4"`,
  });
  const abBuild = runPyStep(OTA_REFERENCE_BUILD_STEP, { mode: "ab-build", buildRoot: otaRoot, jobs: 4 });
  assert.equal(abBuild.ok, true, String(abBuild.error));
  assert.equal(abBuild.marker, "AB_OK");
  const abOta = runPyStep(OTA_REFERENCE_BUILD_STEP, { mode: "ab-ota", buildRoot: otaRoot, jobs: 4 }, hostBin);
  assert.equal(abOta.ok, true, String(abOta.error));
  assert.deepEqual(Object.keys(abOta.otas as object).sort(), ["v1_full", "v2_full", "v2_incremental", "v2_wrongkey"]);

  // create-persistence-images (success + refuses symlink input + refuses existing outDir)
  const pRoot = mkdtempSync(path.join(tmpdir(), "pers-test-"));
  const pSrc = path.join(pRoot, "src"), pBin = path.join(pRoot, "bin");
  mkdirSync(pSrc);
  for (const n of ["system", "system_dlkm", "vendor", "vendor_dlkm", "firmware"]) writeFileSync(path.join(pSrc, `${n}.img`), `IMG_${n}`);
  makeFakeBin(pBin, {
    fallocate: `python3 -c 'import os, sys; os.truncate(sys.argv[2], int(sys.argv[1]))' "$2" "$3"`,
    mke2fs: `exit 0`,
    blkid: `echo "$1: TYPE=\\"ext4\\""`,
  });
  const pOut = path.join(pRoot, "out");
  const pRes = runPyStep(CREATE_PERSISTENCE_IMAGES_STEP, {
    sourceDir: pSrc, outDir: pOut, minFreeKb: 0,
    userdataBytes: 16 * 1024 * 1024, metadataBytes: 16 * 1024 * 1024, cacheBytes: 16 * 1024 * 1024,
  }, pBin);
  assert.equal(pRes.ok, true, String(pRes.error));
  assert.equal(pRes.marker, "AWAI_NEW_IMAGE_FILES_READY");
  assert.equal((pRes.copied as Record<string, { sha256: string }>).system.sha256, hexSha("IMG_system"));
  assert.equal((pRes.formatted as Record<string, { bytes: number }>).userdata.bytes, 16 * 1024 * 1024);
  // Existing outDir refused
  assert.equal(runPyStep(CREATE_PERSISTENCE_IMAGES_STEP, { sourceDir: pSrc, outDir: pOut, minFreeKb: 0 }, pBin).ok, false);
  // Symlink source refused
  const symSrc = path.join(pRoot, "sym-src"); mkdirSync(symSrc);
  for (const n of ["system_dlkm", "vendor", "vendor_dlkm", "firmware"]) writeFileSync(path.join(symSrc, `${n}.img`), n);
  symlinkSync(path.join(pSrc, "system.img"), path.join(symSrc, "system.img"));
  assert.equal(runPyStep(CREATE_PERSISTENCE_IMAGES_STEP, { sourceDir: symSrc, outDir: path.join(pRoot, "out-sym"), minFreeKb: 0 }, pBin).ok, false);

  // collect-ota-readback (pass + slot mismatch fail + retained marker mismatch fail)
  const adbRoot = mkdtempSync(path.join(tmpdir(), "adb-test-"));
  makeFakeBin(adbRoot, {
    adb: `shift 2
case "$*" in
  get-state) echo device ;;
  "shell getprop ro.product.device") echo Generic_x86_64 ;;
  "shell getprop ro.build.version.incremental") echo 200 ;;
  "shell getprop ro.boot.slot_suffix") echo _b ;;
  "shell getprop sys.boot_completed") echo 1 ;;
  "shell getprop ro.boot.verifiedbootstate") echo green ;;
  "shell sha256sum "*) echo "${SHA("a")}  marker" ;;
  "logcat -d") echo "update_verifier: Marked slot as booted successfully" ;;
  *) echo ok ;;
esac`,
  });
  const rbOk = runPyStep(COLLECT_OTA_READBACK_STEP, {
    serial: "host:5555", expectedIncremental: "200", previousSlot: "_a",
    retainedFile: "/sdcard/Documents/awai-ota-test.txt", retainedSha256: SHA("A"),
  }, adbRoot);
  assert.equal(rbOk.ok, true, String(rbOk.error));
  assert.equal(rbOk.retainedMarkerSha256, SHA("a"));
  assert.match(String(rbOk.reportSha256), /^[0-9a-f]{64}$/);
  const rbSameSlot = runPyStep(COLLECT_OTA_READBACK_STEP, {
    serial: "host:5555", expectedIncremental: "200", previousSlot: "_b",
  }, adbRoot);
  assert.equal(rbSameSlot.ok, false);
  const rbBadSha = runPyStep(COLLECT_OTA_READBACK_STEP, {
    serial: "host:5555", expectedIncremental: "200", previousSlot: "_a",
    retainedFile: "/sdcard/Documents/awai-ota-test.txt", retainedSha256: SHA("b"),
  }, adbRoot);
  assert.equal(rbBadSha.ok, false);
});

test("AWAI-4378 apply-source-patches: plan, validation, every profile, and direct Python execution", async () => {
  const w = writer();
  const WS = "/home/gad/github/workspaces/claude/awai-4378";
  const seen: Array<{ step: string; user: string; input: Record<string, unknown> }> = [];
  const exec = async (planArgs: string[], runner: HostRunner) => {
    const op = String(await main(["plan", ...planArgs], { writer: w }));
    return await runOperation({ writer: w, runner, gate: gate([]) }, op, "AWAI-4378 unit test") as { state: string; summary: string };
  };
  const hosted = (answer: Record<string, unknown>): HostRunner => (program, input) => {
    assert.equal(program, HOSTED_PROGRAM);
    assert.equal(input.program, APPLY_SOURCE_PATCHES_STEP);
    assert.equal(input.user, "gad");
    seen.push({ step: String(input.program), user: String(input.user), input: input.input as Record<string, unknown> });
    return answer;
  };

  // All source patch profiles exist and pack real files with valid SHA-256 digests
  assert.equal(Object.keys(SOURCE_PATCH_PROFILES).length, 19);
  for (const profile of Object.keys(SOURCE_PATCH_PROFILES)) {
    const r = await exec(
      ["--kind", "apply-source-patches", "--param", `profile=${profile}`, "--param", `srcRoot=${WS}/src`, "--param", "checkOnly=yes"],
      hosted({ ok: true, profile, checkOnly: true, returncode: 0, stdout: "ok\n", stderr: "" }),
    );
    assert.equal(r.state, "done", `${profile}: ${r.summary}`);
    assert.match(r.summary, /apply-source-patches/);
    const last = seen[seen.length - 1].input;
    assert.equal(last.profile, profile);
    assert.equal(last.checkOnly, true);
    assert.ok(String(last.scriptRel).endsWith(".py"));
  }

  // The agent-access profile must carry every source that the copied app needs.
  const repoRoot = path.resolve(import.meta.dirname, "../../../..");
  const agentAccess = seen.find((entry) => entry.input.profile === "agent-access")?.input;
  assert.ok(agentAccess);
  const packaged = Object.keys(agentAccess.files as Record<string, string>).sort();
  const appRoot = path.resolve(import.meta.dirname, "../agent-access");
  const appFiles = readdirSync(appRoot, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(repoRoot, path.join(entry.parentPath ?? entry.path, entry.name)).replaceAll(path.sep, "/"))
    .sort();
  const appRootRel = "android/desktop/pc-ab-device/agent-access/";
  assert.deepEqual(packaged.filter((file) => file.startsWith(appRootRel)), appFiles);

  // An ordered list is one operation: the first failure stops the rest. An unknown name or a bad path never reaches the host.
  const list = (profile: string, runner: HostRunner, src = `${WS}/src`) => exec(["--kind", "apply-source-patches", "--param", `profile=${profile}`, "--param", `srcRoot=${src}`], runner);
  const before = seen.length, never = () => assert.fail("must not run");
  assert.equal((await list("swcodec-seccomp,target-files", hosted({ ok: true }))).state, "done");
  assert.match((await list("swcodec-seccomp,target-files", hosted({ ok: false, error: "x" }))).summary, /swcodec-seccomp failed: x/);
  assert.deepEqual(seen.slice(before).map((entry) => entry.input.profile), ["swcodec-seccomp", "target-files", "swcodec-seccomp"]);
  for (const bad of [await list("nope", never), await list("swcodec-seccomp,nope", never), await list("target-files", never, "/etc/passwd")]) assert.equal(bad.state, "failed");

  // Direct execution of APPLY_SOURCE_PATCHES_STEP against a real temporary git repo (target-files profile)
  const root = mkdtempSync(path.join(tmpdir(), "apply-step-test-"));
  const dev = path.join(root, "src/device/mainline/generic");
  mkdirSync(dev, { recursive: true });
  const patchRel = "android/desktop/target-files/mkbootimg-header-version.patch";
  const scriptRel = "android/desktop/target-files/apply.py";
  const patchText = readFileSync(path.join(repoRoot, patchRel), "utf8");
  const preimageLines = patchText
    .split("\n")
    .filter((l) => l.startsWith(" ") || (l.startsWith("-") && !l.startsWith("---")))
    .map((l) => l.slice(1));
  writeFileSync(path.join(dev, "BoardConfig.mk"), preimageLines.join("\n") + "\n");
  execFileSync("git", ["init", "-q", dev]);
  execFileSync("git", ["-C", dev, "config", "user.email", "t@awai.invalid"]);
  execFileSync("git", ["-C", dev, "config", "user.name", "T"]);
  execFileSync("git", ["-C", dev, "add", "."]);
  execFileSync("git", ["-C", dev, "commit", "-q", "-m", "base"]);

  const files: Record<string, string> = {};
  const filesSha256: Record<string, string> = {};
  for (const rel of [scriptRel, patchRel]) {
    const raw = readFileSync(path.join(repoRoot, rel));
    files[rel] = raw.toString("base64");
    filesSha256[rel] = createHash("sha256").update(raw).digest("hex");
  }

  // Dry-run checkOnly=true succeeds and leaves tree clean
  const dry = runPyStep(APPLY_SOURCE_PATCHES_STEP, {
    profile: "target-files", scriptRel, srcRoot: path.join(root, "src"), checkOnly: true, files, filesSha256,
  });
  assert.equal(dry.ok, true, String(dry.error));
  assert.equal(execFileSync("git", ["-C", dev, "status", "--porcelain"], { encoding: "utf8" }).trim(), "");

  // Real apply succeeds and updates BoardConfig.mk
  const applied = runPyStep(APPLY_SOURCE_PATCHES_STEP, {
    profile: "target-files", scriptRel, srcRoot: path.join(root, "src"), checkOnly: false, files, filesSha256,
  });
  assert.equal(applied.ok, true, String(applied.error));
  assert.match(readFileSync(path.join(dev, "BoardConfig.mk"), "utf8"), /--header_version \$\(BOARD_BOOT_HEADER_VERSION\)/);

  // Re-run is idempotent
  const again = runPyStep(APPLY_SOURCE_PATCHES_STEP, {
    profile: "target-files", scriptRel, srcRoot: path.join(root, "src"), checkOnly: false, files, filesSha256,
  });
  assert.equal(again.ok, true, String(again.error));
  assert.match(String(again.stdout), /already applied/);

  // Digest mismatch refuses
  const tampered = runPyStep(APPLY_SOURCE_PATCHES_STEP, {
    profile: "target-files", scriptRel, srcRoot: path.join(root, "src"), checkOnly: false,
    files, filesSha256: { ...filesSha256, [patchRel]: "0".repeat(64) },
  });
  assert.equal(tampered.ok, false);
  assert.match(String(tampered.error), /digest mismatch/);
});

test("AWAI-4332 relocate-userdata: plan, validation, noFormat opt-out, and direct Python step execution", async () => {
  const w = writer();
  const WS = "/home/gad/github/workspaces/claude/awai-4332";
  const seen: Record<string, unknown>[] = [];
  const exec = async (planArgs: string[], runner: HostRunner) => {
    const op = String(await main(["plan", ...planArgs], { writer: w }));
    return await runOperation({ writer: w, runner, gate: gate([]) }, op, "AWAI-4332 unit test") as { state: string; summary: string };
  };
  const ok = await exec(
    ["--kind", "relocate-userdata", "--param", `target=${WS}/disk.raw`],
    (program, input) => {
      assert.equal(program, HOSTED_PROGRAM);
      const inp = input as { program: string; user: string; input: Record<string, unknown> };
      assert.equal(inp.program, RELOCATE_USERDATA_STEP);
      assert.equal(inp.user, "gad");
      assert.equal(inp.input.target, `${WS}/disk.raw`);
      assert.equal(inp.input.allowAnyGuid, false);
      assert.equal(inp.input.noFormat, false);
      seen.push(inp.input);
      return {
        ok: true,
        formattedExt4: true,
        ext4BlockSize: 4096,
        ext4BlockCount: 54960384,
        newUserdata: { start: 60434432, end: 500117503, sectors: 439683072, bytes: 225117732864 },
        p14Sha256After: "a".repeat(64),
      };
    },
  );
  assert.equal(ok.state, "done");
  assert.match(ok.summary, /60434432\.\.500117503.*ext4/);
  assert.equal(seen.length, 1);

  const okNoFormat = await exec(
    ["--kind", "relocate-userdata", "--param", `target=${WS}/disk.raw`, "--param", "noFormat=yes"],
    (program, input) => {
      assert.equal(program, HOSTED_PROGRAM);
      const inp = input as { program: string; user: string; input: Record<string, unknown> };
      assert.equal(inp.input.noFormat, true);
      seen.push(inp.input);
      return {
        ok: true,
        formattedExt4: false,
        ext4BlockSize: null,
        ext4BlockCount: null,
        newUserdata: { start: 60434432, end: 500117503, sectors: 439683072, bytes: 225117732864 },
        p14Sha256After: "a".repeat(64),
      };
    },
  );
  assert.equal(okNoFormat.state, "done");
  assert.match(okNoFormat.summary, /60434432\.\.500117503.*zero-only/);
  assert.equal(seen.length, 2);

  // Refuses unsafe paths (e.g. raw block devices) and invalid boolean params
  assert.equal(
    (await exec(["--kind", "relocate-userdata", "--param", "target=/dev/nvme0n1"], () => assert.fail("must not run"))).state,
    "failed",
  );
  assert.equal(
    (await exec(["--kind", "relocate-userdata", "--param", `target=${WS}/disk.raw`, "--param", "allowAnyGuid=maybe"], () => assert.fail("must not run"))).state,
    "failed",
  );
  assert.equal(
    (await exec(["--kind", "relocate-userdata", "--param", `target=${WS}/disk.raw`, "--param", "noFormat=maybe"], () => assert.fail("must not run"))).state,
    "failed",
  );

  // Direct Python step execution fails closed on tampered script digest and missing target
  const repoRoot = path.resolve(import.meta.dirname, "../../../..");
  const rel = "android/desktop/pc-ab-device/relocate_userdata.py";
  const raw = readFileSync(path.join(repoRoot, rel));
  const sha = createHash("sha256").update(raw).digest("hex");
  const tmpDir = mkdtempSync(path.join(tmpdir(), "relocate-step-test-"));
  const dummyTarget = path.join(tmpDir, "missing.raw");

  const missing = runPyStep(RELOCATE_USERDATA_STEP, {
    target: dummyTarget, allowAnyGuid: false, noFormat: false,
    files: { [rel]: raw.toString("base64") }, filesSha256: { [rel]: sha },
  });
  assert.equal(missing.ok, false);
  assert.match(String(missing.error), /regular disk image/);

  writeFileSync(dummyTarget, "not-a-gpt");
  const tampered = runPyStep(RELOCATE_USERDATA_STEP, {
    target: dummyTarget, allowAnyGuid: false, noFormat: false,
    files: { [rel]: raw.toString("base64") }, filesSha256: { [rel]: "0".repeat(64) },
  });
  assert.equal(tampered.ok, false);
  assert.match(String(tampered.error), /digest mismatch/);
});

test("AWAI-4683: vm-boot-test supports upgrade sequence and compose-fleet-factory refuses forbidden GBL", async () => {
  const parsed = splitVmBoots("== 1-android\nBOOT_COMPLETED=yes\n== 2-upgrade\nCOMPOSED target-files x\n== 3-android\nBOOT_COMPLETED=yes\n");
  assert.deepEqual(parsed.map((b) => [b.bootIndex, b.bootKind]), [[1, "android"], [2, "upgrade"], [3, "android"]]);

  const w = writer();
  const WS = "/home/gad/github/workspaces/claude/test";
  const missingUpgrade = String(await main(["plan", "--issue", "AWAI-4683", "--kind", "vm-boot-test",
    "--param", `raw=${WS}/rc.raw`, "--param", "sequence=android upgrade android",
    "--param", `targetFiles=${WS}/tf147.zip`, "--param", `targetSha256=${SHA("1")}`,
    "--param", `vbmeta=${WS}/v147.img`, "--param", `vbmetaSha256=${SHA("2")}`], { writer: w }));
  const rMissing = await runOperation({ writer: w, runner: () => assert.fail("must not run"), gate: gate([]) }, missingUpgrade, "AWAI-4683 test");
  assert.equal(rMissing.state, "failed");

  const op = String(await main(["plan", "--issue", "AWAI-4683", "--kind", "compose-fleet-factory",
    "--param", "build=1796450148",
    "--param", `targetFiles=${WS}/tf148.zip`, "--param", `targetFilesSha256=${SHA("1")}`,
    "--param", `vbmeta=${WS}/v148.img`, "--param", `vbmetaSha256=${SHA("2")}`,
    "--param", `gbl=${WS}/gbl.efi`, "--param", `gblSha256=${SHA("a")}`], { writer: w }));
  const rOk = await runOperation({
    writer: w, gate: gate([]),
    runner: (_prog, input) => {
      assert.equal(input.program, BUILDER_HOST_PROGRAMS.COMPOSE_FLEET_FACTORY_STEP);
      assert.equal(input.user, "root");
      return { ok: true, composition: { rawSha256: SHA("3"), zstSha256: SHA("4") } };
    },
  }, op, "AWAI-4683 test");
  assert.equal(rOk.state, "done");
  assert.match(rOk.summary, /fleet factory 1796450148 composed/);

  const badGbl = runPyStep(BUILDER_HOST_PROGRAMS.COMPOSE_FLEET_FACTORY_STEP, {
    build: "1796450148", targetFiles: `${WS}/tf.zip`, targetFilesSha256: SHA("1"),
    vbmeta: `${WS}/v.img`, vbmetaSha256: SHA("2"), gbl: `${WS}/bad.efi`,
    gblSha256: "224dec9bb5040191cdf4c110ef1c9688da135d32e26cbcf80774d0c9e3065b34",
    v4: `${WS}/v4`, rec: `${WS}/rec`, out: `${WS}/out`,
  });
  assert.equal(badGbl.ok, false);
  assert.match(String(badGbl.error), /forbidden 609d34/);
});
