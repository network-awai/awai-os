// End-to-end: fleet-ops.mts against the local loopback OSDK server (local-server.mts), through the official
// @osdk/client. Needs AWAI_FLEET_YATAVERSE (an app-itonami-yataverse checkout with node_modules); skipped without.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { FleetError, Journal, main, osdkMirror, type Gate, type Writer } from "./fleet-ops.mts";
import { applyActionChecked, resolveOsdk } from "./osdk-client.mts";
import { ONTOLOGY, startFleetServer } from "./local-server.mts";

const yataverse = process.env.AWAI_FLEET_YATAVERSE;
const skip = yataverse ? false : "AWAI_FLEET_YATAVERSE is not set";
const scratch = mkdtempSync(path.join(tmpdir(), "fleet-e2e-"));
let server: Awaited<ReturnType<typeof startFleetServer>> | undefined;

before(async () => {
  if (skip) return;
  const token = randomBytes(32).toString("hex");
  server = await startFleetServer({ yataverse: yataverse!, token, dataDir: path.join(scratch, "data") });
  Object.assign(process.env, { YATAVERSE_OSDK_URL: server.url, YATAVERSE_OSDK_TOKEN: token, ONTOLOGY_OSDK_MODE: "require" });
});
after(async () => {
  await server?.close();
  rmSync(scratch, { recursive: true, force: true });
});

const gate: Gate = { admit: () => ({ admissionId: "adm-e2e", leaseId: "lease-e2e" }), receipt: () => "rcpt-e2e" };
const sha = (c: string) => c.repeat(64);

async function rows(type: string) {
  const route = await resolveOsdk(ONTOLOGY);
  assert.equal(route.route, "osdk");
  if (route.route !== "osdk") return [];
  const page = await (route.client({ type: "object", apiName: type } as never) as { fetchPage(o: unknown): Promise<{ data: Record<string, unknown>[] }> }).fetchPage({ $pageSize: 100 });
  return page.data;
}

test("every action fleet-ops takes is applied by the server and reads back the same", { skip }, async () => {
  const writer: Writer = { journal: new Journal(path.join(scratch, "history")), mirror: osdkMirror };
  await main(["register-unit", "--unit", "7735hs-609cbf", "--mac", "0c:47:a9:60:9c:bf", "--pxe-address", "10.77.0.31", "--keys", "product-v1+db-v2"], { writer });
  await main(["update-unit", "--unit", "7735hs-609cbf", "--boot-order", "PXE4,PXE6,UEFI OS"], { writer });
  await main(["record-artifact", "--artifact", "gbl-test", "--name", "GBL", "--kind", "gbl", "--unsigned-sha256", sha("a")], { writer });
  await main(["record-signing", "--artifact", "gbl-test", "--signed-sha256", sha("b"), "--signer-key", "vm-only", "--approval", "e2e"], { writer });
  await main(["record-image", "--image", "rc-test", "--release", "RC", "--raw-sha256", sha("c"), "--raw-bytes", "1", "--gbl", "gbl-test"], { writer });
  // PXE kinds now run only for a device-ops DeviceActionRun (codex:device-ops-ontology); this e2e uses a read-only kind.
  const operationId = String(await main(["plan", "--kind", "sync-install-steps", "--unit", "7735hs-609cbf"], { writer }));
  const result = await main(["run", "--operation", operationId, "--approval", "e2e"], { writer, gate, runner: () => ({ ok: true, events: [], installSteps: [] }) });
  assert.equal((result as { state: string }).state, "done");

  const lines = writer.journal.lines();
  assert.ok(lines.length >= 10);
  assert.deepEqual(lines.filter((line) => line.mirror !== "osdk:applied").map((line) => `${line.action}:${line.mirror}`), []);

  const local = writer.journal.objects();
  for (const [type, table] of local) {
    const served = await rows(type);
    assert.equal(served.length, table.size, type);
    for (const row of served) {
      const key = Object.keys(row).find((name) => table.has(String(row[name])) && /Id$/.test(name));
      assert.ok(key, `${type} row without a journal key`);
      const mine = table.get(String(row[key!]))!;
      for (const [name, value] of Object.entries(mine)) {
        if (name === "operation") continue;
        const got = row[name];
        assert.equal(typeof got === "string" && /T.*Z$/.test(got) ? new Date(got).toISOString() : got, value, `${type}.${name}`);
      }
    }
  }
  const [unit] = await rows("FleetUnit");
  assert.equal(unit.pxeState, "installrc");
  assert.equal(unit.bootOrder, "PXE4,PXE6,UEFI OS");
});

test("the server refuses what the ontology forbids, even past the local checks", { skip }, async () => {
  const route = await resolveOsdk(ONTOLOGY);
  if (route.route !== "osdk") assert.fail("no osdk route");
  const [op] = (await rows("FleetOperation")).filter((row) => row.state === "done");
  const transition = (extra: Record<string, unknown>) => applyActionChecked(route.client, { type: "action", apiName: "apply-fleet-operation-transition" }, {
    transitionId: `${op.operationId}.x`, operation: op.operationId, operationId: op.operationId, seq: 99, at: new Date().toISOString(), actor: "e2e", ...extra,
  });
  for (const extra of [
    { fromState: "planned", toState: "admitted", gateAdmissionId: "a", approvalRef: "b" }, // stale from-state
    { fromState: "done", toState: "running" }, // done is terminal
  ]) {
    const outcome = await transition(extra);
    assert.equal(outcome.status, "rejected", JSON.stringify(extra));
  }
  const signing = await applyActionChecked(route.client, { type: "action", apiName: "record-efi-signing" },
    { objectToModifyParameter: "gbl-test", signedSha256: "not-a-hash", signerKey: "root", approvalRef: "x", signedAt: new Date().toISOString() });
  assert.equal(signing.status, "rejected");
  assert.ok(FleetError);
});
