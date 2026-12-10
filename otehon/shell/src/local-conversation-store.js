// Atomic IndexedDB persistence for Itonami on-device local conversation (AWAI-4309 §4 G6 / AWAI-4153).
//
// Invariants:
// - Stores conversation history (messages) and unsent draft (draft) together in a single
//   atomic IndexedDB readwrite transaction partitioned by [subject, conversationId].
// - Monotonic rev counter checked inside the readwrite transaction before put(): rev mismatch
//   aborts the transaction and rejects with { code: "conflict", expectedRev, actualRev, latest }
//   without overwriting newer committed state.
// - Transaction error/abort preserves the last committed IndexedDB record atomically and rejects
//   with { code: "write-failed" } so callers preserve in-memory unsent edits non-destructively.
// - Delete/clear commits { deleted: true, messages: [], draft: "" } with incremented rev so
//   stale or racing debounced draft saves fail with conflict and never resurrect deleted turns.
// - Strictly refuses to persist consent tokens, credentials, private keys, or Broker readiness.
// - Restoring state never triggers any send/inference operation.

export const LOCAL_CONVERSATION_SCHEMA = "awai.itonami.local-conversation.v1";
export const LOCAL_CONVERSATION_DB = "awai-itonami-local-conversation";
export const LOCAL_CONVERSATION_STORE = "conversations";

const MAX_DRAFT_BYTES = 8192;
const MAX_MESSAGES = 500;
const MAX_MESSAGE_TEXT_BYTES = 65536;
const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;

export const FORBIDDEN_PERSISTENCE_FIELDS = Object.freeze([
  "consenttoken",
  "consentid",
  "vmsessionid",
  "token",
  "credential",
  "credentials",
  "privatekey",
  "secret",
  "brokerstatus",
  "brokerreadiness",
  "readiness",
  "broker",
  "authorization",
  "password",
  "apikey",
  "passphrase",
  "localresult",
  "dataurl",
]);

const FORBIDDEN_SET = new Set(FORBIDDEN_PERSISTENCE_FIELDS);
const encoder = new TextEncoder();

function utf8Bytes(str) {
  return encoder.encode(str).length;
}

function assertNoForbiddenFields(value, depth = 0) {
  if (depth > 8 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) assertNoForbiddenFields(item, depth + 1);
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_SET.has(key.toLowerCase())) {
      const err = new Error(`forbidden-persistence-field:${key}`);
      err.code = "forbidden-field";
      err.field = key;
      throw err;
    }
    assertNoForbiddenFields(nested, depth + 1);
  }
}

function assertSubject(subject) {
  if (typeof subject !== "string" || !subject.trim() || subject.length > 256) {
    throw new Error("invalid-local-conversation-subject");
  }
  return subject.trim();
}

function assertConversationId(conversationId) {
  if (typeof conversationId !== "string" || !conversationId.trim() || conversationId.length > 128) {
    throw new Error("invalid-local-conversation-id");
  }
  return conversationId.trim();
}

function sanitizeImage(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.imageId !== "string" || !UUID_RE.test(raw.imageId)) return null;
  if (typeof raw.sha256 !== "string" || !SHA256_RE.test(raw.sha256)) return null;
  return { imageId: raw.imageId, sha256: raw.sha256 };
}

export function sanitizeLocalMessages(messages) {
  if (!Array.isArray(messages)) {
    throw new Error("invalid-local-conversation-messages");
  }
  if (messages.length > MAX_MESSAGES) {
    throw new Error("local-conversation-message-limit");
  }
  const clean = [];
  for (const item of messages) {
    if (!item || typeof item !== "object") {
      throw new Error("invalid-local-conversation-message");
    }
    assertNoForbiddenFields(item);
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const role = item.role === "user" || item.role === "assistant" ? item.role : "";
    if (!id || id.length > 128 || !role) {
      throw new Error("invalid-local-conversation-message");
    }
    const text = typeof item.text === "string" ? item.text : "";
    if (utf8Bytes(text) > MAX_MESSAGE_TEXT_BYTES) {
      throw new Error("local-conversation-message-size-limit");
    }
    const next = { id, role, text };
    if (item.kind === "local-image") {
      next.kind = "local-image";
      if (typeof item.parentId === "string" && item.parentId.trim()) {
        next.parentId = item.parentId.trim();
      }
      const img = sanitizeImage(item.image);
      if (img) next.image = img;
    }
    if (typeof item.model === "string" && item.model.trim() && item.model.length <= 128) {
      next.model = item.model.trim();
    }
    clean.push(next);
  }
  return clean;
}

function normalizeRecord(raw) {
  if (!raw || typeof raw !== "object" || raw.schema !== LOCAL_CONVERSATION_SCHEMA) {
    return null;
  }
  if (!Number.isSafeInteger(raw.rev) || raw.rev < 1) {
    return null;
  }
  const deleted = raw.deleted === true;
  const draft = deleted ? "" : (typeof raw.draft === "string" ? raw.draft : "");
  let messages = [];
  if (!deleted && Array.isArray(raw.messages)) {
    try {
      messages = sanitizeLocalMessages(raw.messages);
    } catch {
      messages = [];
    }
  }
  return {
    schema: LOCAL_CONVERSATION_SCHEMA,
    subject: typeof raw.subject === "string" ? raw.subject : "",
    conversationId: typeof raw.conversationId === "string" ? raw.conversationId : "",
    sessionId: typeof raw.sessionId === "string" && UUID_RE.test(raw.sessionId) ? raw.sessionId : null,
    rev: raw.rev,
    deleted,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
    draft,
    messages,
  };
}

function openDatabase(idb) {
  if (!idb || typeof idb.open !== "function") {
    const err = new Error("indexeddb-unavailable");
    err.code = "write-failed";
    return Promise.reject(err);
  }
  return new Promise((resolve, reject) => {
    const request = idb.open(LOCAL_CONVERSATION_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(LOCAL_CONVERSATION_STORE)) {
        db.createObjectStore(LOCAL_CONVERSATION_STORE, {
          keyPath: ["subject", "conversationId"],
        });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      const err = new Error("local-conversation-db-open-failed");
      err.code = "write-failed";
      err.cause = request.error;
      reject(err);
    };
  });
}

export function createLocalConversationStore({
  indexedDB: idbOverride,
  now = () => new Date().toISOString(),
} = {}) {
  const resolveIdb = () => idbOverride ?? globalThis.indexedDB;

  async function load(subjectRaw, conversationIdRaw) {
    const subject = assertSubject(subjectRaw);
    const conversationId = assertConversationId(conversationIdRaw);
    const db = await openDatabase(resolveIdb());
    try {
      const stored = await new Promise((resolve, reject) => {
        const tx = db.transaction(LOCAL_CONVERSATION_STORE, "readonly");
        const store = tx.objectStore(LOCAL_CONVERSATION_STORE);
        const req = store.get([subject, conversationId]);
        let found;
        req.onsuccess = () => {
          found = req.result;
        };
        req.onerror = () => {
          const err = new Error("local-conversation-read-failed");
          err.code = "read-failed";
          err.cause = req.error;
          reject(err);
        };
        tx.oncomplete = () => resolve(found);
        tx.onabort = () => {
          const err = new Error("local-conversation-read-aborted");
          err.code = "read-failed";
          err.cause = tx.error;
          reject(err);
        };
      });
      const normalized = normalizeRecord(stored);
      if (!normalized) {
        return {
          found: false,
          schema: LOCAL_CONVERSATION_SCHEMA,
          subject,
          conversationId,
          sessionId: null,
          rev: 0,
          deleted: false,
          updatedAt: "",
          messages: [],
          draft: "",
        };
      }
      return { found: true, ...normalized };
    } finally {
      db.close();
    }
  }

  async function commit(input) {
    if (!input || typeof input !== "object") {
      throw new Error("invalid-local-conversation-commit");
    }
    assertNoForbiddenFields(input);
    const subject = assertSubject(input.subject);
    const conversationId = assertConversationId(input.conversationId);
    const expectedRev = input.expectedRev;
    if (!Number.isSafeInteger(expectedRev) || expectedRev < 0) {
      throw new Error("invalid-expected-rev");
    }
    const deleted = input.deleted === true;
    const draft = deleted ? "" : (typeof input.draft === "string" ? input.draft : "");
    if (utf8Bytes(draft) > MAX_DRAFT_BYTES) {
      throw new Error("local-conversation-draft-limit");
    }
    const messages = deleted ? [] : sanitizeLocalMessages(input.messages ?? []);
    const sessionId =
      typeof input.sessionId === "string" && UUID_RE.test(input.sessionId)
        ? input.sessionId
        : null;

    const db = await openDatabase(resolveIdb());
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(LOCAL_CONVERSATION_STORE, "readwrite");
        const store = tx.objectStore(LOCAL_CONVERSATION_STORE);
        let conflictError = null;
        let committedRecord = null;
        let settled = false;

        const fail = (err) => {
          if (settled) return;
          settled = true;
          reject(err);
        };
        const succeed = (record) => {
          if (settled) return;
          settled = true;
          resolve(record);
        };

        const getReq = store.get([subject, conversationId]);
        getReq.onsuccess = () => {
          const existing = getReq.result;
          const normalizedExisting = normalizeRecord(existing);
          const actualRev = normalizedExisting ? normalizedExisting.rev : 0;
          if (actualRev !== expectedRev) {
            conflictError = new Error("local-conversation-conflict");
            conflictError.code = "conflict";
            conflictError.expectedRev = expectedRev;
            conflictError.actualRev = actualRev;
            conflictError.latest = normalizedExisting;
            try {
              tx.abort();
            } catch {
              fail(conflictError);
            }
            return;
          }
          committedRecord = {
            schema: LOCAL_CONVERSATION_SCHEMA,
            subject,
            conversationId,
            sessionId,
            rev: actualRev + 1,
            deleted,
            updatedAt: now(),
            draft,
            messages,
          };
          const putReq = store.put(committedRecord);
          putReq.onerror = () => {
            const err = new Error("local-conversation-write-failed");
            err.code = "write-failed";
            err.cause = putReq.error;
            fail(err);
          };
        };
        getReq.onerror = () => {
          const err = new Error("local-conversation-write-failed");
          err.code = "write-failed";
          err.cause = getReq.error;
          fail(err);
        };
        tx.oncomplete = () => {
          if (conflictError) {
            fail(conflictError);
          } else {
            succeed({ found: true, ...committedRecord });
          }
        };
        tx.onabort = () => {
          if (conflictError) {
            fail(conflictError);
          } else {
            const err = new Error("local-conversation-write-aborted");
            err.code = "write-failed";
            err.cause = tx.error;
            fail(err);
          }
        };
        tx.onerror = () => {
          if (conflictError) {
            fail(conflictError);
          } else {
            const err = new Error("local-conversation-write-failed");
            err.code = "write-failed";
            err.cause = tx.error;
            fail(err);
          }
        };
      });
    } finally {
      db.close();
    }
  }

  async function clearConversation({ subject, conversationId, expectedRev, nextSessionId }) {
    return commit({
      subject,
      conversationId,
      expectedRev,
      sessionId: nextSessionId ?? null,
      messages: [],
      draft: "",
      deleted: true,
    });
  }

  return Object.freeze({
    load,
    commit,
    clearConversation,
  });
}

export const localConversationStore = createLocalConversationStore();
