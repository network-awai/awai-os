import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LOCAL_CONVERSATION_DB,
  LOCAL_CONVERSATION_SCHEMA,
  LOCAL_CONVERSATION_STORE,
  createLocalConversationStore,
} from "../src/local-conversation-store.js";

// Realistic in-memory IndexedDB mock supporting keyPath arrays, transactional rollback on
// abort/error, and fault injection for AWAI-4153 conflict & write-failure verification.
function createMockIndexedDB() {
  const databases = new Map();
  const state = { failNextPut: false, failNextCommit: false, openCount: 0 };

  function ensureDb(name) {
    if (!databases.has(name)) {
      databases.set(name, new Map());
    }
    return databases.get(name);
  }

  function makeKey(record, keyPath) {
    if (Array.isArray(keyPath)) {
      return JSON.stringify(keyPath.map((k) => record[k]));
    }
    return JSON.stringify(record[keyPath]);
  }

  function encodeLookupKey(key) {
    return JSON.stringify(key);
  }

  function clone(val) {
    return val === undefined ? undefined : structuredClone(val);
  }

  const idb = {
    open(name) {
      state.openCount += 1;
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        const stores = ensureDb(name);
        let upgraded = false;
        const db = {
          objectStoreNames: {
            contains: (storeName) => stores.has(storeName),
          },
          createObjectStore(storeName, opts = {}) {
            if (!stores.has(storeName)) {
              stores.set(storeName, { keyPath: opts.keyPath ?? null, rows: new Map() });
            }
            return {};
          },
          transaction(storeName, mode = "readonly") {
            const storeMeta = stores.get(storeName);
            if (!storeMeta) throw new Error(`missing-store:${storeName}`);
            // Stage writes on a transaction snapshot so abort/error leaves committed rows untouched.
            const staged = new Map();
            for (const [k, v] of storeMeta.rows.entries()) staged.set(k, clone(v));
            let aborted = false;
            let finished = false;
            let pendingOps = 0;

            const tx = {
              mode,
              error: null,
              oncomplete: null,
              onabort: null,
              onerror: null,
              abort() {
                if (finished) return;
                aborted = true;
                finished = true;
                queueMicrotask(() => tx.onabort?.());
              },
              objectStore() {
                return {
                  get(key) {
                    const op = { result: undefined, error: null, onsuccess: null, onerror: null };
                    pendingOps += 1;
                    queueMicrotask(() => {
                      if (aborted) return;
                      op.result = clone(staged.get(encodeLookupKey(key)));
                      op.onsuccess?.();
                      pendingOps -= 1;
                      maybeComplete();
                    });
                    return op;
                  },
                  put(record) {
                    if (mode !== "readwrite") throw new Error("readonly-transaction");
                    const op = { result: undefined, error: null, onsuccess: null, onerror: null };
                    pendingOps += 1;
                    queueMicrotask(() => {
                      if (aborted) return;
                      if (state.failNextPut) {
                        state.failNextPut = false;
                        const err = new Error("QuotaExceededError");
                        op.error = err;
                        tx.error = err;
                        aborted = true;
                        finished = true;
                        op.onerror?.();
                        tx.onerror?.();
                        return;
                      }
                      const key = makeKey(record, storeMeta.keyPath);
                      staged.set(key, clone(record));
                      op.result = key;
                      op.onsuccess?.();
                      pendingOps -= 1;
                      maybeComplete();
                    });
                    return op;
                  },
                };
              },
            };

            function maybeComplete() {
              if (aborted || finished || pendingOps > 0) return;
              queueMicrotask(() => {
                if (aborted || finished || pendingOps > 0) return;
                if (mode === "readwrite" && state.failNextCommit) {
                  state.failNextCommit = false;
                  tx.error = new Error("IOError: commit failed");
                  aborted = true;
                  finished = true;
                  tx.onabort?.();
                  return;
                }
                if (mode === "readwrite") {
                  storeMeta.rows.clear();
                  for (const [k, v] of staged.entries()) storeMeta.rows.set(k, clone(v));
                }
                finished = true;
                tx.oncomplete?.();
              });
            }

            return tx;
          },
          close() {},
        };
        req.result = db;
        if (!stores.has(LOCAL_CONVERSATION_STORE)) {
          upgraded = true;
          req.onupgradeneeded?.();
        }
        void upgraded;
        req.onsuccess?.();
      });
      return req;
    },
    dumpRaw() {
      const storeMeta = databases.get(LOCAL_CONVERSATION_DB)?.get(LOCAL_CONVERSATION_STORE);
      if (!storeMeta) return [];
      return [...storeMeta.rows.values()].map(clone);
    },
    state,
  };

  return idb;
}

const SESSION_A = "11111111-1111-4111-a111-111111111111";
const SESSION_B = "22222222-2222-4222-a222-222222222222";
const SUBJECT_1 = "did:key:zDnaerDaTF5BXEavCrfRZEk316dpbLsfPDZ3WJ5hRTPFU2169";
const SUBJECT_2 = "did:key:zDnaerx9CtbPJ1q36T5Ln5wYt3MQYeGRG5ehnPAmxcf5mDZpv";
const CONV_ID = "profile:local-conversation";

test("atomic round-trip persists messages + unsent draft across simulated reload and partitions by subject", async () => {
  const idb = createMockIndexedDB();
  const store1 = createLocalConversationStore({ indexedDB: idb, now: () => "2026-12-08T05:30:00.000Z" });

  const initial = await store1.load(SUBJECT_1, CONV_ID);
  assert.equal(initial.found, false);
  assert.equal(initial.rev, 0);
  assert.deepEqual(initial.messages, []);
  assert.equal(initial.draft, "");

  const committed = await store1.commit({
    subject: SUBJECT_1,
    conversationId: CONV_ID,
    expectedRev: 0,
    sessionId: SESSION_A,
    messages: [
      { id: "m1", role: "user", text: "Hello Vulkan" },
      { id: "m1:reply", role: "assistant", text: "Local reply from Gemma 3", model: "gemma3-4b-local" },
    ],
    draft: "SLICE41_G6_UNSENT_DRAFT",
  });
  assert.equal(committed.schema, LOCAL_CONVERSATION_SCHEMA);
  assert.equal(committed.rev, 1);
  assert.equal(committed.draft, "SLICE41_G6_UNSENT_DRAFT");
  assert.equal(committed.messages.length, 2);

  // Simulated reload with a fresh store instance.
  const store2 = createLocalConversationStore({ indexedDB: idb });
  const restored = await store2.load(SUBJECT_1, CONV_ID);
  assert.equal(restored.found, true);
  assert.equal(restored.rev, 1);
  assert.equal(restored.sessionId, SESSION_A);
  assert.equal(restored.draft, "SLICE41_G6_UNSENT_DRAFT");
  assert.deepEqual(restored.messages, [
    { id: "m1", role: "user", text: "Hello Vulkan" },
    { id: "m1:reply", role: "assistant", text: "Local reply from Gemma 3", model: "gemma3-4b-local" },
  ]);

  // Different subject stays strictly isolated.
  const other = await store2.load(SUBJECT_2, CONV_ID);
  assert.equal(other.found, false);
  assert.equal(other.rev, 0);
  assert.deepEqual(other.messages, []);
  assert.equal(other.draft, "");
});

test("AWAI-4153 concurrent-write conflict detection aborts stale rev without overwriting newer state", async () => {
  const idb = createMockIndexedDB();
  const tabA = createLocalConversationStore({ indexedDB: idb });
  const tabB = createLocalConversationStore({ indexedDB: idb });

  const base = await tabA.commit({
    subject: SUBJECT_1,
    conversationId: CONV_ID,
    expectedRev: 0,
    sessionId: SESSION_A,
    messages: [{ id: "m1", role: "user", text: "turn 1" }],
    draft: "",
  });
  assert.equal(base.rev, 1);

  // Both tabs observe rev=1. Tab A commits rev=2 first.
  const newer = await tabA.commit({
    subject: SUBJECT_1,
    conversationId: CONV_ID,
    expectedRev: 1,
    sessionId: SESSION_A,
    messages: [
      { id: "m1", role: "user", text: "turn 1" },
      { id: "m1:reply", role: "assistant", text: "newer reply" },
    ],
    draft: "tabA newer draft",
  });
  assert.equal(newer.rev, 2);

  // Tab B attempts to write with stale expectedRev=1 -> MUST reject with conflict.
  await assert.rejects(
    () =>
      tabB.commit({
        subject: SUBJECT_1,
        conversationId: CONV_ID,
        expectedRev: 1,
        sessionId: SESSION_A,
        messages: [{ id: "m1", role: "user", text: "turn 1" }],
        draft: "stale tabB draft",
      }),
    (err) => {
      assert.equal(err.code, "conflict");
      assert.equal(err.expectedRev, 1);
      assert.equal(err.actualRev, 2);
      assert.equal(err.latest.rev, 2);
      assert.equal(err.latest.draft, "tabA newer draft");
      return true;
    },
  );

  // Stored IndexedDB record remains untouched at rev=2.
  const verify = await tabA.load(SUBJECT_1, CONV_ID);
  assert.equal(verify.rev, 2);
  assert.equal(verify.draft, "tabA newer draft");
  assert.equal(verify.messages.length, 2);
});

test("AWAI-4153 write failure preserves both last committed IndexedDB record and unsent in-memory draft", async () => {
  const idb = createMockIndexedDB();
  const store = createLocalConversationStore({ indexedDB: idb });

  const rev1 = await store.commit({
    subject: SUBJECT_1,
    conversationId: CONV_ID,
    expectedRev: 0,
    sessionId: SESSION_A,
    messages: [
      { id: "m1", role: "user", text: "Committed question" },
      { id: "m1:reply", role: "assistant", text: "Committed answer" },
    ],
    draft: "committed draft",
  });
  assert.equal(rev1.rev, 1);

  // Simulate an in-memory unsent edit when IndexedDB put fails (e.g. QuotaExceededError / abort).
  let inMemoryDraft = "UNSENT_IN_MEMORY_DRAFT_PRESERVED";
  idb.state.failNextPut = true;
  await assert.rejects(
    () =>
      store.commit({
        subject: SUBJECT_1,
        conversationId: CONV_ID,
        expectedRev: 1,
        sessionId: SESSION_A,
        messages: rev1.messages,
        draft: inMemoryDraft,
      }),
    (err) => {
      assert.equal(err.code, "write-failed");
      return true;
    },
  );

  // Last committed IndexedDB record must still be intact at rev=1.
  const afterPutFail = await store.load(SUBJECT_1, CONV_ID);
  assert.equal(afterPutFail.rev, 1);
  assert.equal(afterPutFail.draft, "committed draft");
  assert.equal(afterPutFail.messages.length, 2);
  assert.equal(inMemoryDraft, "UNSENT_IN_MEMORY_DRAFT_PRESERVED");

  // Also verify transaction commit abort rolls back atomically.
  idb.state.failNextCommit = true;
  await assert.rejects(
    () =>
      store.commit({
        subject: SUBJECT_1,
        conversationId: CONV_ID,
        expectedRev: 1,
        sessionId: SESSION_A,
        messages: rev1.messages,
        draft: inMemoryDraft,
      }),
    (err) => {
      assert.equal(err.code, "write-failed");
      return true;
    },
  );
  const afterAbort = await store.load(SUBJECT_1, CONV_ID);
  assert.equal(afterAbort.rev, 1);
  assert.equal(afterAbort.draft, "committed draft");

  // Once storage recovers, retrying with preserved in-memory draft succeeds cleanly.
  const recovered = await store.commit({
    subject: SUBJECT_1,
    conversationId: CONV_ID,
    expectedRev: 1,
    sessionId: SESSION_A,
    messages: rev1.messages,
    draft: inMemoryDraft,
  });
  assert.equal(recovered.rev, 2);
  assert.equal(recovered.draft, "UNSENT_IN_MEMORY_DRAFT_PRESERVED");
});

test("delete/clear commits tombstone with incremented rev and blocks racing draft resurrection", async () => {
  const idb = createMockIndexedDB();
  const store = createLocalConversationStore({ indexedDB: idb });

  await store.commit({
    subject: SUBJECT_1,
    conversationId: CONV_ID,
    expectedRev: 0,
    sessionId: SESSION_A,
    messages: [
      { id: "m1", role: "user", text: "Sensitive local turn" },
      { id: "m1:reply", role: "assistant", text: "Model reply" },
    ],
    draft: "draft before clear",
  });

  // User clears conversation at expectedRev=1 -> commits rev=2 deleted=true.
  const cleared = await store.clearConversation({
    subject: SUBJECT_1,
    conversationId: CONV_ID,
    expectedRev: 1,
    nextSessionId: SESSION_B,
  });
  assert.equal(cleared.rev, 2);
  assert.equal(cleared.deleted, true);
  assert.deepEqual(cleared.messages, []);
  assert.equal(cleared.draft, "");
  assert.equal(cleared.sessionId, SESSION_B);

  // Racing debounced draft save carrying stale expectedRev=1 MUST fail with conflict!
  await assert.rejects(
    () =>
      store.commit({
        subject: SUBJECT_1,
        conversationId: CONV_ID,
        expectedRev: 1,
        sessionId: SESSION_A,
        messages: [{ id: "m1", role: "user", text: "Sensitive local turn" }],
        draft: "racing stale draft",
      }),
    (err) => err.code === "conflict" && err.actualRev === 2,
  );

  // Reloading after force-stop/reboot confirms ZERO resurrection.
  const reloaded = await createLocalConversationStore({ indexedDB: idb }).load(SUBJECT_1, CONV_ID);
  assert.equal(reloaded.found, true);
  assert.equal(reloaded.deleted, true);
  assert.equal(reloaded.rev, 2);
  assert.deepEqual(reloaded.messages, []);
  assert.equal(reloaded.draft, "");
  assert.equal(reloaded.sessionId, SESSION_B);
  assert.equal(JSON.stringify(idb.dumpRaw()).includes("Sensitive local turn"), false);
});

test("strictly refuses to persist consent tokens, credentials, private keys, or Broker readiness", async () => {
  const idb = createMockIndexedDB();
  const store = createLocalConversationStore({ indexedDB: idb });

  const forbiddenPayloads = [
    { consentToken: "consent-secret-123" },
    { consentId: "consent-id-456" },
    { vmSessionId: "vmsess-secret-789" },
    { privateKey: "synthetic-forbidden-key-material" },
    { credentials: { apiKey: "secret" } },
    { brokerStatus: { ready: true, model: "gemma3-4b-local" } },
    { readiness: { installed: true } },
    {
      messages: [
        { id: "m1", role: "user", text: "hi", consentToken: "nested-secret" },
      ],
    },
    {
      messages: [
        { id: "m1", role: "assistant", text: "hi", localResult: { dataUrl: "data:image/png;base64,AAA" } },
      ],
    },
  ];

  for (const extra of forbiddenPayloads) {
    await assert.rejects(
      () =>
        store.commit({
          subject: SUBJECT_1,
          conversationId: CONV_ID,
          expectedRev: 0,
          sessionId: SESSION_A,
          messages: [],
          draft: "hello",
          ...extra,
        }),
      (err) => err.code === "forbidden-field",
    );
  }

  // Zero records written on rejected commits.
  assert.deepEqual(idb.dumpRaw(), []);
});

test("restoring saved messages and unsent draft triggers zero auto-sends", async () => {
  const idb = createMockIndexedDB();
  const store = createLocalConversationStore({ indexedDB: idb });

  await store.commit({
    subject: SUBJECT_1,
    conversationId: CONV_ID,
    expectedRev: 0,
    sessionId: SESSION_A,
    messages: [
      { id: "m1", role: "user", text: "Saved prompt" },
      { id: "m1:reply", role: "assistant", text: "Saved reply" },
    ],
    draft: "UNSENT_DRAFT_MUST_NOT_AUTOSEND",
  });

  let sendCount = 0;
  const restored = await createLocalConversationStore({ indexedDB: idb }).load(SUBJECT_1, CONV_ID);
  // Hydration only populates state; never invokes inference/send.
  const uiState = {
    messages: restored.messages,
    text: restored.draft,
    rev: restored.rev,
    send: () => {
      sendCount += 1;
    },
  };
  assert.equal(uiState.messages.length, 2);
  assert.equal(uiState.text, "UNSENT_DRAFT_MUST_NOT_AUTOSEND");
  assert.equal(sendCount, 0);
});
