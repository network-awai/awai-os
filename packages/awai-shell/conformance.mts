/**
 * The shared conformance test for saving (contract.mts, SAVE-01 to SAVE-06). An app wraps its own save path as
 * `Tab` and calls `runSaveConformance` from its test file. The storage and the locks are synthetic:
 * a pass here says nothing about a real browser or WebView.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

export interface Storage { getItem(key: string): string | null; setItem(key: string, value: string): void }
export interface Locks { request(name: string, task: () => Promise<unknown>): Promise<unknown> }
export interface Tab {
  /** Starts the app on the stored data. May throw when the data cannot be read. */
  open(): Promise<unknown>;
  /** Saves one entry with its audit record, as one action of the person. Never throws. */
  add(id: string): Promise<{ ok: boolean; code?: string }>;
  /** The entries and audit records that the app shows now. */
  shown(): { items: string[]; audit: string[] };
  /** The reason shown to the person after the last failed save, or an empty string. */
  message(): string;
}
export type MakeTab = (world: { storage: Storage; locks: Locks | null }) => Tab;

export function memoryStorage() {
  const values = new Map<string, string>();
  const refuse: { next: number } = { next: 0 };
  let writes = 0;
  return {
    values, refuse, writes: () => writes,
    storage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem(key: string, value: string) {
        if (refuse.next > 0) { refuse.next -= 1; throw new DOMException("full", "QuotaExceededError"); }
        writes += 1;
        values.set(key, value);
      },
    } satisfies Storage,
  };
}

/** Web Locks as far as the contract needs them: one holder at a time per name, first come first served. */
export function memoryLocks(): Locks {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request(name, task) {
      const run = (tails.get(name) ?? Promise.resolve()).then(task);
      tails.set(name, run.catch(() => undefined));
      return run;
    },
  };
}

const both = (tab: Tab, ids: string[]) => assert.deepEqual(tab.shown(), { items: ids, audit: ids.map((id) => `add:${id}`) });

export function runSaveConformance(name: string, make: MakeTab): void {
  const title = (id: string, what: string) => `${name}: ${id} ${what}`;

  test(title("no-lock", "without exclusive writes nothing is written and the reason is shown"), async () => {
    const m = memoryStorage();
    const tab = make({ storage: m.storage, locks: null });
    await tab.open();
    const r = await tab.add("a");
    assert.equal(r.ok, false);
    assert.equal(m.writes(), 0);
    both(tab, []);
    assert.match(tab.message(), /atomic-write-unavailable/);
  });

  test(title("refused-write", "a refused write changes nothing on the screen, and the next save works"), async () => {
    const m = memoryStorage();
    const tab = make({ storage: m.storage, locks: memoryLocks() });
    await tab.open();
    m.refuse.next = 1;
    assert.equal((await tab.add("a")).ok, false);
    both(tab, []);
    assert.match(tab.message(), /storage-unavailable/);
    assert.equal((await tab.add("b")).ok, true);
    both(tab, ["b"]);
  });

  test(title("two-tabs", "one of two saves on the same revision wins, and a retry keeps both"), async () => {
    const m = memoryStorage();
    const locks = memoryLocks();
    const [one, two] = [make({ storage: m.storage, locks }), make({ storage: m.storage, locks })];
    await one.open();
    await two.open();
    const results = await Promise.all([one.add("a"), two.add("b")]);
    assert.deepEqual(results.map((r) => r.ok).sort(), [false, true]);
    assert.equal(m.writes(), 1);
    const [lost, id, first] = results[0].ok ? [two, "b", "a"] as const : [one, "a", "b"] as const;
    assert.notEqual(lost.message(), "");
    both(lost, [first]);
    assert.equal((await lost.add(id)).ok, true);
    both(lost, [first, id]);
  });

  test(title("overlap", "when the first of two overlapping saves fails, only the other one is kept"), async () => {
    const m = memoryStorage();
    const tab = make({ storage: m.storage, locks: memoryLocks() });
    await tab.open();
    m.refuse.next = 1;
    const [a, b] = await Promise.all([tab.add("a"), tab.add("b")]);
    assert.equal(a.ok, false);
    if (!b.ok) assert.equal((await tab.add("b")).ok, true); // an app may refuse a second save while one runs
    both(tab, ["b"]);
    const again = make({ storage: m.storage, locks: memoryLocks() });
    await again.open();
    both(again, ["b"]);
  });

  test(title("unreadable", "stored data that cannot be read is left exactly as it is"), async () => {
    const m = memoryStorage();
    const locks = memoryLocks();
    const tab = make({ storage: m.storage, locks });
    await tab.open();
    await tab.add("a");
    const [key] = [...m.values.keys()];
    m.values.set(key, "{broken");
    const writes = m.writes();
    const later = make({ storage: m.storage, locks });
    await later.open().catch(() => undefined);
    assert.equal((await later.add("b")).ok, false);
    assert.equal(m.writes(), writes);
    assert.equal(m.values.get(key), "{broken");
  });
}
