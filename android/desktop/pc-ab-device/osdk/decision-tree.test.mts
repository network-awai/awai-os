import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ASK_MAX, JUDGED, RESERVED, ask, check, judge, objects, route, summary, waiting, type Item, type Option } from "./decision-tree.mts";

const now = new Date("2026-12-10T14:30:00Z");
const item = (o: Partial<Item> = {}): Item => ({ itemId: "x", issueKey: "X-1", question: "q", covers: [], live: true, reserved: "none", reversible: true, ownWork: true, ...o });
const read = (f: string) => JSON.parse(readFileSync(new URL(f, import.meta.url), "utf8"));
const items: Item[] = read("./decision-queue.json").items;

test("work that can be undone and is the owner's own does not wait for the owner", () => {
  assert.equal(route(item(), now).end, "agent");
});
test("what is reserved stays with the owner, however easy it is to undo and whatever is delegated", () => {
  assert.equal(route(item({ reserved: "access-grant", delegated: { policyId: "p", allowed: true } }), now).end, "owner");
});
test("a missing fact goes to the owner", () => {
  for (const o of [{ reserved: null }, { reversible: null }, { ownWork: null }, { ownWork: false }, { reversible: false }]) assert.equal(route(item(o), now).end, "owner", JSON.stringify(o));
});
test("a refused delegation is not a permission, and a measurement comes before a question", () => {
  assert.equal(route(item({ delegated: { policyId: "p", allowed: false }, reversible: false }), now).end, "owner");
  assert.equal(route(item({ measure: "m", reversible: false }), now).end, "measure");
});
test("past its date an unanswered question takes the safe course, and an answer is kept", () => {
  const late = { reserved: "ship", due: "2026-12-10T00:00:00Z", withoutAnswer: "not shipped" };
  assert.equal(route(item(late), now).state, "default-taken");
  assert.equal(route(item({ ...late, answer: { text: "yes", at: "2026-12-09T00:00:00Z", source: "chat" } }), now).state, "answered");
});
test("the check refuses a question that says nothing about silence, or that is not in the queue", () => {
  assert.deepEqual(check([item({ reserved: "ship" })], []), ["x: does not say what happens without an answer"]);
  assert.deepEqual(check([item({ reserved: "ship", withoutAnswer: "-", standsStill: true })], []), ["x: work stands still and there is no date"]);
  assert.deepEqual(check([item({ reserved: "shipp", withoutAnswer: "-" })], ["b/a"]), ["x: shipp is not a reserved kind", "b/a: waits for the owner but is not in the queue"]);
});
test("the owner is asked little: dated questions only, soonest first", () => {
  const many = [5, 1, 3, 2, 4].map((d) => item({ itemId: String(d), reserved: "ship", withoutAnswer: "-", due: `2026-12-1${d}T15:00:00Z` }));
  assert.deepEqual(ask([...many, item({ itemId: "undated", reserved: "ship", withoutAnswer: "-" })], now).map((i) => i.itemId), ["1", "2", "3"].slice(0, ASK_MAX));
});
test("the real queue covers every blocker action that waits for the owner, and only shipping stands still", () => {
  assert.deepEqual(check(items, waiting(read("./blockers-7735hs.json")), read("./decision-queue.json").initiatives), []);
  assert.deepEqual(items.filter((i) => i.standsStill).map((i) => i.itemId), ["ship-1212"]);
  assert.equal(summary(items, now).standsStill, 1);
});
const opt = (o: Partial<Option> = {}): Option => ({ id: "o", label: "l", constraint: 0, initiative: 0, basis: "b", ...o });
const asIs = opt({ id: "as-is", asIs: true });
test("the constraint outranks the initiative, and no measured gain leaves things as they are", () => {
  const c = opt({ id: "c", constraint: 1 }), n = opt({ id: "n", initiative: 1 });
  assert.equal(judge(item({ options: [asIs, n, c] }))?.id, "c");
  assert.equal(judge(item({ options: [asIs, opt()] }))?.id, "as-is");
  assert.equal(judge(item({ options: [asIs, opt({ id: "x", constraint: -1, initiative: 1 })] }))?.id, "as-is");
  assert.equal(judge(item())?.id, undefined);
});
test("an option that breaks a rule is never chosen", () => {
  assert.equal(judge(item({ options: [asIs, opt({ constraint: 1, breaks: "a rule" })] }))?.id, "as-is");
});
test("leaving things as they are needs nobody, but a change of a reserved kind still goes to the owner", () => {
  const gain = opt({ constraint: 1 });
  for (const reserved of RESERVED) {
    assert.equal(route(item({ reserved, options: [asIs, opt()] }), now).end, "agent", reserved);
    assert.equal(route(item({ reserved, options: [asIs, gain] }), now).end, "owner", reserved);
  }
  for (const reserved of JUDGED) {
    assert.equal(route(item({ reserved, options: [asIs, gain] }), now).end, "agent", reserved);
    assert.equal(route(item({ reserved, reversible: false, options: [asIs, gain] }), now).end, "owner", reserved);
  }
});
test("the check wants one option that changes nothing, an initiative, and a judgement on whatever goes to the owner", () => {
  const ini = [{ id: "I-2", name: "n", measure: "m", value: "unknown", health: "atRisk", readAt: "2026-12-11T05:00:00Z" }];
  assert.deepEqual(check([item({ options: [opt()], initiative: "I-9" })], [], ini), ["x: needs exactly one option that leaves things as they are", "x: no Linear initiative to measure it against"]);
  assert.deepEqual(check([item({ reserved: "ship", withoutAnswer: "-" })], [], ini), ["x: goes to the owner without the agent's judgement"]);
});
test("of the real queue, only shipping and the GitHub payment reach the owner", () => {
  assert.deepEqual(items.filter((i) => { const r = route(i, now); return r.end === "owner" && r.state === "open"; }).map((i) => i.itemId), ["ship-1212", "github-billing"]);
  assert.equal(judge(items.find((i) => i.itemId === "version-1212")!)?.id, "rc132");
});
test("the rows carry only declared properties", () => {
  const src = readFileSync(new URL("./decision-ontology.mts", import.meta.url), "utf8"), body = src.slice(src.indexOf('apiName: "DecisionRouting"'));
  for (const k of objects(items, now).flatMap((r) => Object.keys(r.params))) assert.match(body, new RegExp(`\\b${k}: (string|boolean|timestamp)`));
});
