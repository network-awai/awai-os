import { createFixtureTransport, DEFAULT_FIXTURE_ONTOLOGY, fixtureError, FixtureRequestError, objectFixtureRoutes } from "../src/osdk/index.ts";
import { fixtureNoteType } from "../stories/fixtures/note-fixtures.ts";

const base = `https://awai-storybook.invalid/api/v2/ontologies/${DEFAULT_FIXTURE_ONTOLOGY}`;

it("accepts only an https origin under the reserved .invalid TLD", () => {
  expect(() => createFixtureTransport({ routes: [], origin: "https://example.com" })).toThrow(FixtureRequestError);
  expect(() => createFixtureTransport({ routes: [], origin: "http://fixture.invalid" })).toThrow(FixtureRequestError);
  expect(() => createFixtureTransport({ routes: [], origin: "https://fixture.invalid/path" })).toThrow(FixtureRequestError);
  expect(createFixtureTransport({ routes: [], origin: "https://app.invalid" }).origin).toBe("https://app.invalid");
});

it("serves seeded routes and records every call in order", async () => {
  const t = createFixtureTransport({ routes: [{ method: "GET", path: "/ping", reply: { json: { ok: true } } }] });
  const response = await t.fetch(`${base}/ping?x=1`);
  expect(await response.json()).toEqual({ ok: true });
  expect(t.calls).toEqual([{ method: "GET", path: "/ping", search: "?x=1", body: undefined, route: "/ping", sequence: 0 }]);
  expect(t.unexpected).toEqual([]);
});

it("fails loudly for unregistered routes and other origins without touching the network", async () => {
  const global = vi.spyOn(globalThis, "fetch");
  const t = createFixtureTransport({ routes: [] });
  await expect(t.fetch(`${base}/objectSets/loadObjects`, { method: "POST", body: "{}" })).rejects.toThrow("No fixture route for POST /objectSets/loadObjects");
  await expect(t.fetch("https://api.example.com/v2")).rejects.toThrow("Blocked request outside the fixture origin");
  expect(t.unexpected).toHaveLength(2);
  expect(global).not.toHaveBeenCalled();
  global.mockRestore();
});

it("keeps pending requests open until reset, then clears logs", async () => {
  const t = createFixtureTransport({ routes: [{ method: "GET", path: "/slow", reply: "pending" }] });
  const request = t.fetch(`${base}/slow`);
  await Promise.resolve();
  t.reset();
  await expect(request).rejects.toThrow("Fixture transport reset");
  expect(t.calls).toEqual([]);
});

it("aborts a pending request with the caller's signal", async () => {
  const t = createFixtureTransport({ routes: [{ method: "GET", path: "/slow", reply: "pending" }] });
  const controller = new AbortController();
  const request = t.fetch(`${base}/slow`, { signal: controller.signal });
  controller.abort();
  await expect(request).rejects.toMatchObject({ name: "AbortError" });
});

it("produces Foundry-shaped error bodies", async () => {
  const t = createFixtureTransport({ routes: [{ method: "GET", path: "/x", reply: fixtureError(403, "Denied") }] });
  const response = await t.fetch(`${base}/x`);
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ errorCode: "PERMISSION_DENIED", errorName: "Denied" });
});

it("rejects rows with undeclared properties or a missing primary key", () => {
  expect(() => objectFixtureRoutes(fixtureNoteType, [{ title: "no key" }])).toThrow("missing primary key");
  expect(() => objectFixtureRoutes(fixtureNoteType, [{ noteId: "a", secret: "x" }])).toThrow("undeclared property secret");
});

it("returns identical object pages on every call (deterministic)", async () => {
  const t = createFixtureTransport({ routes: objectFixtureRoutes(fixtureNoteType, [{ noteId: "a", title: "A" }]) });
  const body = JSON.stringify({ objectSet: { type: "base", objectType: "FixtureNote" } });
  const first = await (await t.fetch(`${base}/objectSets/loadObjects`, { method: "POST", body })).json();
  const second = await (await t.fetch(`${base}/objectSets/loadObjects`, { method: "POST", body })).json();
  expect(first).toEqual(second);
  expect(first).toEqual({ data: [{ noteId: "a", title: "A", __apiName: "FixtureNote", __primaryKey: "a" }], totalCount: "1" });
  const one = await t.fetch(`${base}/objects/FixtureNote/a`);
  expect((await one.json()).__primaryKey).toBe("a");
  expect((await t.fetch(`${base}/objects/FixtureNote/missing`)).status).toBe(404);
});
