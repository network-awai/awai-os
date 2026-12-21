import assert from "node:assert/strict";
import test from "node:test";
import { createSoudanAgentPlugin } from "../src/agent-plugin.ts";
import { createInProcessFetch } from "../src/in-process.ts";
import { APP_SCOPE, ONTOLOGY_RID, resolveOntology, VIRTUAL_ORIGIN } from "../src/ontology-contract.ts";
import { createSoudanSdkStore } from "../src/sdk-store.ts";
import { createSoudanHostStorage } from "../host-storage.mts";
import { SOUDAN_BINDING } from "../sdk/binding.ts";

test("OSDK query, draft links and Action Types use only injected in-process fetch", async t => {
  const fetchTrap = t.mock.method(globalThis, "fetch", () => { throw Error("ambient fetch observed"); });
  const wsTrap = t.mock.method(globalThis, "WebSocket", () => { throw Error("ambient WebSocket observed"); });
  const store = createSoudanSdkStore({ locale: "en" });
  const agent = createSoudanAgentPlugin(store);
  const change = (operation: string, args: Record<string, unknown> = {}) => store.execute(operation, args);
  assert.equal((await change("soudan.draft.update", {
    patch: {
      jurisdiction: "JPN", category: "money", summary: "Synthetic consultation.",
      wish: "Synthetic question", name: "Person A", contact: "memo@example.invalid",
    },
  })).ok, true);
  assert.equal((await agent.invoke("soudan.timeline.add", { date: "2026-11-02", event: "Synthetic event." })).ok, true);
  assert.equal((await change("soudan.evidence.add", { row: { url: "https://example.invalid/photo" } })).ok, true);
  assert.equal((await change("soudan.evidence.attach-hash", { index: 0, sha256: "a".repeat(64),
    shotName: "synthetic.png", shotSize: 42, capturedAt: "2026-11-02T00:00:00Z" })).ok, true);
  assert.equal((await change("soudan.recipient.set", {name: "Synthetic recipient", office: "Synthetic office", contact: "test@example.invalid"})).ok, true);
  assert.equal((await change("soudan.inference.organize")).ok, true);
  assert.equal((await store.listDrafts()).data[0].summary, "Synthetic consultation.");
  assert.ok((await store.listGuidance()).data.length);
  const links = await store.linkedDraft("draft-1");
  assert.equal(links.timeline[0].description, "Synthetic event.");
  assert.equal(links.evidence[0].sha256, "a".repeat(64));
  assert.equal(links.recipient[0].name, "Synthetic recipient");
  assert.match(links.memo[0].text!, /Synthetic consultation/);
  assert.equal((await change("soudan.memo.assemble")).ok, true);
  assert.ok(links.audit.some(entry => entry.actorKind === "agent"));
  assert.equal((await change("soudan.timeline.remove", { index: 0 })).ok, true);
  assert.equal((await store.linkedDraft("draft-1")).timeline.length, 0);
  assert.equal((await agent.invoke("soudan.draft.delete", { id: "draft-1", confirmed: true })).ok, false);
  assert.equal((await agent.invoke("soudan.memo.send", { confirmed: true })).ok, false);
  assert.equal((await change("soudan.memo.send", { mode: "web-share" })).ok, false);
  assert.equal(fetchTrap.mock.callCount(), 0);
  assert.equal(wsTrap.mock.callCount(), 0);
  assert.throws(() => fetch("https://example.invalid"), /ambient fetch observed/);
  assert.throws(() => WebSocket("wss://example.invalid"), /ambient WebSocket observed/);
  assert.equal(fetchTrap.mock.callCount(), 1);
  assert.equal(wsTrap.mock.callCount(), 1);
});

test("SDK route and binding reject unknown origin, method, RID, query and duplicate RID", async () => {
  const root = `/api/v2/ontologies/${ONTOLOGY_RID}`;
  const router = createInProcessFetch(() => [], async () => { throw Error("should not apply"); });
  for (const target of [
    "https://example.invalid", "http://127.0.0.1:8788", "http://[::1]:8788",
    "https://soudan-osdk.invalid:444",
  ]) {
    assert.equal((await router(target + root + "/actionTypes/update-draft")).status, 400);
  }
  assert.equal((await router(VIRTUAL_ORIGIN + root + "/actionTypes/update-draft")).status, 200);
  assert.equal((await router(VIRTUAL_ORIGIN + root + "/actionTypes/update-draft?branch=unknown")).status, 400);
  assert.equal((await router(VIRTUAL_ORIGIN + root + "/actionTypes/update-draft", { method: "DELETE" })).status, 400);
  assert.equal((await router(VIRTUAL_ORIGIN + root + "/subscriptions")).status, 400);
  assert.equal((await router(VIRTUAL_ORIGIN + root + "/actionTypes/update-draft", { headers: { authorization: "Bearer foreign" } })).status, 400);
  assert.equal((await router(VIRTUAL_ORIGIN + root.replace("soudan", "other") + "/actionTypes/update-draft")).status, 400);
  assert.throws(() => resolveOntology([SOUDAN_BINDING, SOUDAN_BINDING], SOUDAN_BINDING, SOUDAN_BINDING.digest), /binding-denied/);
  assert.throws(() => resolveOntology([SOUDAN_BINDING], {...SOUDAN_BINDING, scope: "other"}, SOUDAN_BINDING.digest), /binding-denied/);
  assert.throws(() => resolveOntology([SOUDAN_BINDING], {...SOUDAN_BINDING, digest: "0".repeat(64)}, SOUDAN_BINDING.digest), /binding-denied/);
});

test("host-only fixture preserves the authenticated head on interrupted migration and rejects missing keys and corruption", async () => {
  const profile = { ...SOUDAN_BINDING, scope: APP_SCOPE, store: "soudan-state", profile: "synthetic-profile" };
  type Factory = typeof createSoudanHostStorage;
  type Authority = Parameters<Factory>[2];
  type Writer = Parameters<Parameters<Authority["exclusive"]>[1]>[0];
  type Head = Awaited<ReturnType<Writer["head"]>>;
  let head: Head = null;
  let loseKey = false;
  let failSwap = false;
  let nonceCounter = 0;
  const blocks = new Map<string, Uint8Array>();
  const key = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
  const writer: Writer = {
    head: async () => head,
    key: async () => loseKey ? null : key,
    reserveNonce: async () => {
      const nonce = new Uint8Array(12);
      new DataView(nonce.buffer).setUint32(8, ++nonceCounter);
      return nonce;
    },
    get: async cid => blocks.get(cid) ?? null,
    putImmutable: async (cid, bytes) => { blocks.set(cid, bytes.slice()); },
    compareAndSwap: async (expected, next) => {
      if (failSwap || head !== expected) return false;
      head = next;
      return true;
    },
  };
  let queue = Promise.resolve<unknown>(null);
  const authority: Authority = {
    authorize: identity => identity.profile === profile.profile,
    exclusive: (_identity, fn) => {
      const next = queue.then(() => fn(writer));
      queue = next.catch(() => {});
      return next;
    },
  };
  const storage = createSoudanHostStorage(profile, SOUDAN_BINDING, authority);
  const bytes = new TextEncoder().encode("synthetic confidential record");
  const snapshot = Object.fromEntries(["snapshot", "journal", "index", "backup"].map(id => [id, bytes]));
  const committed = await storage.write(null, 1, "epoch-1", snapshot);
  assert.deepEqual((await storage.read()).records?.snapshot, bytes);
  for (const encrypted of blocks.values()) assert.doesNotMatch(Buffer.from(encrypted).toString(), /synthetic confidential record/);
  failSwap = true;
  await assert.rejects(storage.migrate(2, "epoch-1", records => records), /generation-conflict/);
  assert.equal(head, committed);
  failSwap = false;
  const migrated = await storage.migrate(2, "epoch-1", records => records);
  assert.equal(migrated.generation, 2);
  assert.notEqual(migrated.cid, committed.cid);
  assert.equal(nonceCounter, 15);
  loseKey = true;
  await assert.rejects(storage.read(), /key-unavailable/);
  loseKey = false;
  const bad = blocks.get(migrated.cid)!.slice();
  bad[bad.length - 1] ^= 1;
  blocks.set(migrated.cid, bad);
  await assert.rejects(storage.read(), /cid-mismatch/);
  assert.equal(head, migrated);
});
