import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@osdk/client";
import { HOME_ONTOLOGY_RID, HOME_OSDK_URL, HomeEngine, rowsFromSnapshot } from "../src/engine.ts";
import { HomeAgendaEvent, HomeAgent, HomeApp, HomeDevice } from "../src/ontology.ts";

const snapshot = {
  platform: "android", locale: "ja-JP", isPC: true, isDefaultHome: false, storageKind: "persistent",
  apps: [
    { id: "org.lineageos.jelly", label: "ブラウザ", icon: "data:image/png;base64,AA==" },
    { id: "network.itonami.app", label: "Itonami" },
    { id: "network.awai.store", label: "Store" },
    { id: "network.awai.home", label: "Awai Home" },
  ],
  agenda: [{ id: "e1", title: "出荷", at: "2026-12-12T03:00:00Z" }],
};

const clientFor = (s: object) => {
  const engine = new HomeEngine(s);
  return createClient(HOME_OSDK_URL, HOME_ONTOLOGY_RID, async () => "t", undefined, engine.fetch);
};

test("unreported host values are unknown, never false", () => {
  const rows = rowsFromSnapshot({});
  assert.equal(rows.HomeDevice[0].isDefaultHome, "unknown");
  assert.equal(rows.HomeDevice[0].hasWifi, "unknown");
  assert.equal(rows.HomeDevice[0].storageKind, "unknown");
  assert.deepEqual(rows.HomeApp, []);
  assert.equal(rows.HomeAgent[0].availability, "not-installed");
  assert.equal(rows.HomeAgent[0].activity, "unknown");
});

test("@osdk/client loads every home object type through the engine", async () => {
  const client = clientFor(snapshot);
  const apps = await client(HomeApp).fetchPage({ $orderBy: { label: "asc" } } as never);
  assert.deepEqual(apps.data.map((a: any) => a.appId).sort(), ["network.awai.store", "network.itonami.app", "org.lineageos.jelly"]);
  assert.equal((apps.data.find((a: any) => a.appId === "network.itonami.app") as any).role, "agent");
  const agents = await client(HomeAgent).fetchPage();
  assert.equal((agents.data[0] as any).availability, "ready");
  const device = await client(HomeDevice).fetchPage();
  assert.equal((device.data[0] as any).isPC, "true");
  assert.equal((device.data[0] as any).isDefaultHome, "false");
  const events = await client(HomeAgendaEvent).fetchPage();
  assert.equal((events.data[0] as any).title, "出荷");
});

test("agent availability follows the installed apps", async () => {
  const client = clientFor({ apps: [{ id: "org.lineageos.jelly", label: "Browser" }] });
  const agents = await client(HomeAgent).fetchPage();
  assert.equal((agents.data[0] as any).availability, "not-installed");
});

test("requests outside the engine origin or ontology fail closed", async () => {
  const engine = new HomeEngine(snapshot);
  assert.equal(engine.handle("GET", "https://relay.awai.network/api/v2/ontologies/ri.awai-home/fullMetadata").status, 403);
  assert.equal(engine.handle("GET", `${HOME_OSDK_URL}/api/v2/ontologies/ri.other/fullMetadata`).status, 404);
  assert.equal(engine.handle("POST", `${HOME_OSDK_URL}/api/v2/ontologies/${HOME_ONTOLOGY_RID}/actions/x/apply`, {}).status, 404);
});

test("filter object sets apply supported clauses and refuse others", () => {
  const engine = new HomeEngine(snapshot);
  const url = `${HOME_OSDK_URL}/api/v2/ontologies/${HOME_ONTOLOGY_RID}/objectSets/loadObjects`;
  const base = { type: "base", objectType: "HomeApp" };
  const all = engine.handle("POST", url, { objectSet: { type: "filter", objectSet: base, where: { type: "and", value: [] } } });
  assert.equal((all.body as any).data.length, 3);
  const agents = engine.handle("POST", url, { objectSet: { type: "filter", objectSet: base, where: { type: "eq", field: "role", value: "agent" } } });
  assert.deepEqual((agents.body as any).data.map((r: any) => r.appId), ["network.itonami.app"]);
  const unsupported = engine.handle("POST", url, { objectSet: { type: "filter", objectSet: base, where: { type: "containsAnyTerm", field: "label", value: "x" } } });
  assert.equal(unsupported.status, 400);
});

test("AWAI-4358 D77: a paused (suspended) app is marked; the host's flag maps to true/false/unknown", () => {
  const rows = rowsFromSnapshot({ apps: [
    { id: "network.itonami.yotei", label: "Yotei", paused: true },
    { id: "org.lineageos.jelly", label: "Browser", paused: false },
    { id: "network.itonami.app", label: "Itonami" },
  ] });
  assert.deepEqual(rows.HomeApp.map((a) => [a.appId, a.paused]), [
    ["network.itonami.yotei", "true"], ["org.lineageos.jelly", "false"], ["network.itonami.app", "unknown"],
  ]);
});
