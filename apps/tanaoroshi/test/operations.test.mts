// Operations over a ledger made by the real collector, and the same provenance rule in Python (collector) and cljc (domain).
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const here = resolve(import.meta.dirname, ".."), root = realpathSync(mkdtempSync(join(tmpdir(), "tana-root-"))), home = mkdtempSync(join(tmpdir(), "tana-home-"));
process.env.TANAOROSHI_HOME = home;
const put = (p: string, body = "x") => { const f = join(root, p); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body); };
put("misc/mystery.bin", "y".repeat(50_000)); put("workspaces/claude/awai-4392-x/out/a.log"); put("workspaces/claude/awai-4392-x/venv/pyvenv.cfg", "command = python -m venv x\n"); put("workspaces/claude/awai-4392-x/venv/lib/m.py"); put("100%_done.txt"); put("misc/graph.ext4"); put("misc/backup.tar.age"); put("misc/small.img");
mkdirSync(join(home, "ledger"));
execFileSync("python3", [join(here, "collector/tanaoroshi_scan.py"), "scan", "--root", root, "--volume", "t:/", "--display-root", "/disk", "--out", join(home, "ledger/t.db")], { stdio: "pipe" });
{ // Two files too large to write in a test: only the ledger's size is changed.
  const db = new DatabaseSync(join(home, "ledger/t.db"));
  db.exec("UPDATE entry SET alloc=100000000 WHERE name IN ('graph.ext4','backup.tar.age')");
  db.close();
}
const { app, call, operations, provenanceReading, screens } = await import("../operations/tanaoroshi.mts");
const { bindOperations } = await import("../../itonami/operations/owner/core.mts");
const { applications: catalog } = await import("../../itonami/operations/owner/catalog.mts");
const domain = await import("../src/domain.js");
const why = (p: string) => call("why", { volume: "t:/", path: p }).structured;

test("volumes: totals and coverage", () => {
  const [v] = call("volumes", {}).structured.volumes;
  assert.equal(v.root, "/disk");
  assert.ok(v.coverage.known > 0 && v.coverage.known < 1);
  assert.equal(v.grades.reduce((s: number, g: any) => s + g.entries, 0), v.coverage.entries);
});
test("volumes: large images and encrypted files nobody opened are named", () => {
  const [v] = call("volumes", {}).structured.volumes;
  assert.deepEqual(v.unopened.map((u: any) => [u.path, u.reason]).sort(), [["/disk/misc/backup.tar.age", "encrypted"], ["/disk/misc/graph.ext4", "image"]]);
});
test("provenance: shares by bytes and entries, under the property names of ProvenanceReading", () => {
  const [r] = call("provenance", {}).structured.readings, [v] = call("volumes", {}).structured.volumes;
  const type = JSON.parse(readFileSync(join(here, "supervisor/ontology.json"), "utf8")).ontology.objectTypes.ProvenanceReading.objectType;
  assert.deepEqual(Object.keys(r).sort(), Object.keys(type.propertyTypes).sort());
  assert.equal(r.knownByteShare, v.coverage.known);
  const known = v.grades.filter((g: any) => g.grade > 0).reduce((s: number, g: any) => s + g.entries, 0);
  assert.equal(r.knownEntryShare, known / v.coverage.entries);
  assert.deepEqual([r.unopenedFiles, r.unopenedBytes], [2, 200_000_000]);
});
test("provenance: an empty ledger has no share, not zero", () => {
  const r = provenanceReading({ id: "e:/", host: "e", scannedAt: "2026-12-24T00:00:00Z", unreadable: 0, grades: [], unopened: [] });
  assert.deepEqual([r.knownByteShare, r.knownEntryShare, r.bytes], [null, null, 0]);
});
test("provenance: a reading is recorded once, and only with --execute", () => {
  const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ["--no-warnings", join(here, "scripts/provenance.mts"), ...args], { encoding: "utf8", env: { ...process.env, TANAOROSHI_HOME: home } }));
  const file = join(home, "provenance-readings.jsonl");
  assert.equal(run().recorded, 0);
  assert.equal(existsSync(file), false);
  assert.deepEqual([run("--execute").recorded, run("--execute").recorded], [1, 0]);
  assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 1);
});
test("why: own evidence, ancestors' evidence, unknown stays unknown", () => {
  const u = why("/disk/misc/mystery.bin");
  assert.deepEqual([u.label, u.own.length, u.above.length], ["不明", 0, 0]);
  const m = why("/disk/workspaces/claude/awai-4392-x/venv/lib/m.py");
  assert.equal(m.grade, 2);
  assert.deepEqual(m.above.map((a: any) => a.source), ["venv", "layout"]);
  assert.equal(m.above[1].issue, "AWAI-4392");
});
test("the collector and the cljc rule agree on every entry", () => {
  const db = new DatabaseSync(join(home, "ledger/t.db"), { readOnly: true });
  const q = (sql: string, id: number) => (db.prepare(sql).get(id) as any).g;
  for (const e of db.prepare("SELECT id,parent,grade FROM entry").all() as any[]) {
    const up: number[] = [];
    for (let p = e.parent; p; p = (db.prepare("SELECT parent FROM entry WHERE id=?").get(p) as any).parent) { const g = q("SELECT max(grade) g FROM claim WHERE inherit=1 AND entry=?", p); if (g !== null) up.push(g); }
    assert.equal(e.grade, domain.effective(q("SELECT max(grade) g FROM claim WHERE entry=?", e.id) ?? undefined, up), `entry ${e.id}`);
  }
});
test("list, find and gaps", () => {
  assert.deepEqual(call("list", { volume: "t:/", path: "/disk" }).structured.items.map((i: any) => i.name).sort(), ["100%_done.txt", "misc", "workspaces"]);
  assert.deepEqual(call("find", { volume: "t:/", name: "100%_" }).structured.items.map((i: any) => i.path), ["/disk/100%_done.txt"]);
  assert.equal(call("gaps", { volume: "t:/" }).structured.items[0].path, "/disk/misc");
});
test("a path outside the volume or missing is refused", () => {
  assert.throws(() => why("/etc/passwd"), { code: "outside" });
  assert.throws(() => why("/disk/../etc"), { code: "not-found" });
  assert.throws(() => call("why", { volume: "nope", path: "/" }), { code: "no-volume" });
});
test("record adds the user's words and changes no ledger", () => {
  const before = readFileSync(join(home, "ledger/t.db"));
  call("record", { volume: "t:/", path: "/disk/misc", origin: "友人からもらった" });
  assert.equal(why("/disk/misc/mystery.bin").said[0].origin, "友人からもらった");
  assert.equal(why("/disk/workspaces").said.length, 0);
  assert.ok(before.equals(readFileSync(join(home, "ledger/t.db"))));
});
test("only record writes, and it asks", () => {
  assert.deepEqual(operations.filter((o) => !o.readOnly).map((o) => [o.name, !!(o as any).consent]), [["record", true]]);
});
test("exported operations and screens match the owner-locked Itonami catalog contract (AWAI-4770)", () => {
  const row = bindOperations([...catalog], app.appId, "tanaoroshi", operations, screens.map((s) => s.id));
  assert.equal(row.id, "network.itonami.tanaoroshi");
});
test("the local page needs its token and the loopback host", async (t) => {
  if (!existsSync(join(here, "../../packages/awai-ui/dist/integrity.json"))) return t.skip("Awai UI is not built");
  const { serve } = await import("../scripts/serve.mts");
  const s = await serve(0); after(() => s.close());
  const page = await (await fetch(s.url)).text(), token = page.match(/tanaoroshi-token" content="([0-9a-f]+)"/)![1];
  const post = (headers: Record<string, string>) => fetch(s.url + "call", { method: "POST", headers, body: '{"name":"volumes"}' });
  assert.equal((await post({})).status, 403);
  assert.equal((await post({ "x-tanaoroshi": token })).status, 200);
});
test("placement operations answer from the ontology rules and create-worktree fails closed without a fresh reading", () => {
  const p = call("placement", { host: "gad", path: "/home/gad/workspaces/awai-os" }).structured;
  assert.deepEqual([p.zoneId, p.verdict], ["gad/legacy-workspaces", "migrate"]);
  assert.ok(call("zones", {}).structured.zones.some((z: any) => z.zoneId === "mac/task-worktree" && z.createWorktree));
  const c = call("create-worktree", { org: "network-awai", repo: "awai-os", branch: "codex/x", agent: "codex", task: "x" }).structured;
  assert.equal(c.mode, "VALIDATE_ONLY");
  assert.deepEqual(c.failures, ["worktree-count-unknown", "free-space-unknown"]);
  assert.equal(call("classify-consumer", { path: "/Users/a/github/wt/codex/x" }).structured.zone, "task-worktree");
  assert.equal(call("placement-report", {}).structured.report, null);
  assert.equal(call("decide-consumer", { id: "mac:/nope" }).structured.consumer, null);
});
