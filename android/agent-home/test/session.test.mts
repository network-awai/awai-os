import { test } from "node:test";
import assert from "node:assert/strict";
import { create, ask, answer, observe, launcherRpc, browse, project } from "../src/session.ts";
import { HomeEngine, HOME_OSDK_URL, HOME_ONTOLOGY_RID } from "../src/engine.ts";
import { HomeSession, HomeSessionResource, HomePage, HomeAppTool } from "../src/ontology.ts";
import { createClient } from "@osdk/client";
const apps = [{ label: "予定", appId: "network.itonami.yotei" }],
  launch = "予定を開いて";
test("local operation approval is session scoped and single-use", () => {
  const a = create("a"),
    b = create("b");
  const id = ask(a, launch, apps, [])!.stepId;
  const log: string[] = [];
  for (const [s, ok] of [
    [b, false],
    [a, true],
    [a, false],
  ] as const)
    assert.equal(
      answer(s, id, true, apps, (p) => log.push(p)),
      ok
    );
  assert.deepEqual(log, [apps[0].appId]);
  assert.equal(b.assets.length, 0);
});
test("refusals, uninstalled and paused apps cannot launch", () => {
  for (const list of [apps, [], [{ ...apps[0], paused: "true" }]]) {
    const s = create("a");
    const id = ask(s, launch, apps, [])!.stepId;
    let calls = 0;
    answer(s, id, list !== apps, list, () => calls++);
    assert.equal(calls, 0);
    assert.notEqual(s.steps[0].state, "dispatched");
  }
});
test("observation deduplicates and respects pause", () => {
  const s = create("a");
  observe(s, apps, []);
  observe(s, apps, []);
  s.watching = false;
  observe(s, [], []);
  assert.equal(s.turns.length, 1);
  s.watching = true;
  observe(s, [], []);
  assert.equal(s.turns.length, 2);
});
test("local APK tools never grant access to unlisted operations", () => {
  const s = create("a");
  const req = { jsonrpc: "2.0", id: 1, method: "tools/call" };
  for (const name of ["shell", "open.network.other"])
    assert.ok("error" in launcherRpc(s, apps, { ...req, params: { name } }));
});
test("SDK session and file projections carry no messages or file contents", async () => {
  const s = create("a");
  browse(s, apps);
  ask(s, "メモに保存", apps, []);
  s.assets[1].body = "private-file";
  s.turns.push({ by: "me", text: "private-turn" });
  assert.ok(!JSON.stringify(project([s])).includes("private-"));
  const engine = new HomeEngine({ apps: [{ id: apps[0].appId, label: "予定" }] }, [s, create("b")]);
  const client = createClient(HOME_OSDK_URL, HOME_ONTOLOGY_RID, async () => "local", undefined, engine.fetch);
  for (const [obj, n] of [
    [HomeSession, 2],
    [HomeSessionResource, 2],
    [HomePage, 5],
    [HomeAppTool, 1],
  ] as const)
    assert.equal((await client(obj).fetchPage()).data.length, n);
});
