import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createHost } from "../host.js";
import { createSaver, destroyedTooEarly, sha256 } from "../save.js";
import { memoryLocks, memoryStorage, runSaveConformance, type MakeTab } from "../conformance.mts";
import { APPS, CODES, RULES, markdown } from "../contract.mts";

type Data = { items: string[]; audit: string[]; erased?: unknown[] };
const empty = (): Data => ({ items: [], audit: [] });
const add = (id: string) => (d: Data | null): Data => ({ ...(d ?? empty()), items: [...(d?.items ?? []), id], audit: [...(d?.audit ?? []), `add:${id}`] });

const shared: MakeTab = ({ storage, locks }) => {
  const saver = createSaver({ host: createHost({ appId: "network.awai.conformance", storage, locks }) });
  let message = "";
  return {
    open: () => saver.load(),
    async add(id) {
      const r = await saver.save(add(id), id);
      message = r.ok ? "" : r.code;
      if (!r.ok) assert.equal(r.input, id, "the input goes back to the person");
      return r;
    },
    shown: () => { const { items, audit } = (saver.current() as Data | null) ?? empty(); return { items, audit }; },
    message: () => message,
  };
};
runSaveConformance("createSaver", shared);

// The save function of each app in this repository, taken from its own source.
for (const { app } of APPS.filter((a) => a.where === `apps/${a.app}` && a.save === "pass" && a.app !== "bengoshi")) {
  const source = readFileSync(new URL(`../../../apps/${app}/src/app.js`, import.meta.url), "utf8");
  const from = source.indexOf("async function load()");
  const start = source.indexOf("async function persist(");
  const end = source.indexOf("\n}", start) + 2;
  assert.ok(from >= 0 && start > from && end > start, `${app}: load() and persist() not found`);
  runSaveConformance(app, ({ storage, locks }) => {
    const host = createHost({ appId: `network.itonami.${app.replaceAll("-", "")}`, storage, locks });
    let message = "";
    const make = new Function("host", "say", "t", "route", "decodeState", "MAX_DRAFTS",
      `let state=decodeState(null),snapshot={revision:0,data:null},busy=false,readOnly=false;
       ${source.slice(from, end)}
       return {load,persist,state:()=>state};`);
    const inner = make(host, (s: string) => { message = s; }, (key: string, p?: object) => `${key} ${JSON.stringify(p ?? {})}`, () => undefined, (d: Data | null) => d ?? empty(), 9);
    return {
      open: inner.load,
      add: async (id) => ({ ok: await inner.persist(add(id)) }),
      shown: () => ({ items: inner.state().items, audit: inner.state().audit }),
      message: () => message,
    };
  });
}

test("a save path that writes without the host fails the conformance cases", async () => {
  // The defect of Bengoshi #530: memory changes first and the rollback of A removes B.
  const m = memoryStorage();
  let state = empty();
  const save = async (id: string) => {
    const before = state;
    state = add(id)(state);
    const raw = JSON.stringify(state);
    await Promise.resolve();
    try { m.storage.setItem("k", raw); return { ok: true }; } catch { state = before; return { ok: false }; }
  };
  m.refuse.next = 1;
  await Promise.all([save("a"), save("b")]);
  assert.deepEqual(state.items, [], "B is on the disk but gone from the screen");
  assert.deepEqual(JSON.parse(m.values.get("k")!).audit, ["add:a", "add:b"], "and the failed A is in the stored audit");
});

const keeper = (m = memoryStorage()) => {
  const host = createHost({ appId: "network.awai.keeper", storage: m.storage, locks: memoryLocks() });
  const make = (subtle?: SubtleCrypto | null) => createSaver({ host, retained: (d: Data | null) => d?.audit ?? [], now: () => new Date("2026-12-25T00:00:00Z"), ...(subtle === null ? { subtle: undefined as never } : {}) });
  return { m, saver: make(), make };
};
const wipe = { change: () => empty(), record: (d: Data, e: unknown): Data => ({ ...d, erased: [e] }) };

test("erase: declared records go only with confirmation and an export of exactly these records", async () => {
  const { m, saver } = keeper();
  await saver.load();
  await saver.save(add("a"), "a");
  const stored = [...m.values.values()];
  const old = await saver.exportRetained();
  assert.ok(old.ok);
  assert.equal(old.sha256, await sha256('["add:a"]'));
  assert.deepEqual(await saver.erase({ ...wipe, confirmed: false, exported: old.sha256 }), { ok: false, code: "confirmation-required" });
  assert.deepEqual(await saver.erase({ ...wipe, confirmed: true }), { ok: false, code: "export-required" });
  assert.deepEqual([...m.values.values()], stored);
  await saver.save(add("b"), "b");
  assert.deepEqual(await saver.erase({ ...wipe, confirmed: true, exported: old.sha256 }), { ok: false, code: "export-required" }, "an export from before the last entry is too old");
  const now = await saver.exportRetained();
  assert.ok(now.ok);
  assert.equal((await saver.erase({ ...wipe, confirmed: true, exported: now.sha256 })).ok, true);
  assert.deepEqual(saver.current(), { items: [], audit: [], erased: [{ at: "2026-12-25T00:00:00.000Z", count: 2, exportSha256: now.sha256 }] });
});

test("erase: a failed write keeps everything, and entries that are not declared need no export", async () => {
  const { m, saver } = keeper();
  await saver.load();
  await saver.save(add("a"), "a");
  const x = await saver.exportRetained();
  assert.ok(x.ok);
  m.refuse.next = 1;
  assert.deepEqual(await saver.erase({ ...wipe, confirmed: true, exported: x.sha256 }), { ok: false, code: "storage-unavailable" });
  assert.deepEqual(saver.current(), { items: ["a"], audit: ["add:a"] });
  assert.equal((await saver.erase({ change: (d: Data) => ({ ...d, items: [] }), record: wipe.record, confirmed: true })).ok, true);
  assert.deepEqual(saver.current(), { items: [], audit: ["add:a"] });
});

test("a copy must be on the disk, with its name, before the original is destroyed", () => {
  const good = [{ op: "write", target: "copy", copyOf: "log" }, { op: "sync", target: "copy" }, { op: "sync-directory", target: "copy" }, { op: "destroy", target: "log" }] as const;
  assert.equal(destroyedTooEarly([...good]), null);
  assert.equal(destroyedTooEarly([good[0], good[1], good[3], good[2]]), "log", "directory synced after the truncation (app-kagitaba#22)");
  assert.equal(destroyedTooEarly([good[0], good[2], good[3]]), "log");
  assert.equal(destroyedTooEarly([good[3]]), "log");
});

test("CONTRACT.md is what contract.mts says, and every code of the helper is explained", () => {
  assert.equal(readFileSync(new URL("../CONTRACT.md", import.meta.url), "utf8"), markdown());
  assert.equal(new Set(RULES.map((r) => r.id)).size, RULES.length);
  const source = readFileSync(new URL("../save.js", import.meta.url), "utf8") + readFileSync(new URL("../host.js", import.meta.url), "utf8").split("export function createHost")[1];
  for (const code of ["atomic-write-unavailable", "storage-unavailable", "state-conflict", "not-loaded", "digest-unavailable", "confirmation-required", "export-required"]) {
    assert.ok(source.includes(`'${code}'`) && code in CODES, code);
  }
});
