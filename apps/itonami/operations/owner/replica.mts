/**
 * Itonami — Deterministic offline replica merge (JUN-1859)
 *
 * Pure function. No packages, no DOM, no network, no secrets.
 * Last-writer-wins per key: higher clock wins; on equal clock,
 * lexicographic codepoint order of actor (lower wins).
 * Rejects: different values at same (clock, actor).
 * Tombstones (value === null) are preserved, never dropped.
 */

export type Cell = {
  clock: number;
  actor: string;
  value: string | null;
};

export type Replica = {
  schema: "itonami.replica.v1";
  cells: Record<string, Cell>;
};

const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;
const MAX_STRING_LENGTH = 2048;
const MAX_KEYS = 1024;
const ACTOR_HEX_RE = /^[0-9a-f]{32}$/;
const KEY_RE = /^[a-zA-Z][a-zA-Z0-9_.:-]{0,127}$/;
const SCHEMA = "itonami.replica.v1";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function isSafeIntegerInRange(n: unknown): n is number {
  return (
    typeof n === "number" &&
    Number.isSafeInteger(n) &&
    n >= 1 &&
    n <= MAX_SAFE_INTEGER
  );
}

function isValidActor(s: unknown): s is string {
  return typeof s === "string" && ACTOR_HEX_RE.test(s);
}

function isValidKey(k: unknown): k is string {
  return typeof k === "string" && KEY_RE.test(k);
}

function isValidValue(v: unknown): v is string | null {
  if (v === null) return true;
  return typeof v === "string" && v.length <= MAX_STRING_LENGTH;
}

function validateCell(cell: unknown, path: string): asserts cell is Cell {
  if (!isPlainObject(cell)) {
    throw new TypeError(`${path}: cell must be a plain object`);
  }

  const keys = Object.keys(cell);
  if (keys.length !== 3) {
    throw new TypeError(
      `${path}: cell must have exactly 3 properties (clock, actor, value), got ${keys.length}`
    );
  }

  if (!("clock" in cell) || !("actor" in cell) || !("value" in cell)) {
    throw new TypeError(`${path}: cell missing required properties`);
  }

  if (!isSafeIntegerInRange(cell.clock)) {
    throw new TypeError(
      `${path}: clock must be a safe integer in [1, ${MAX_SAFE_INTEGER}], got ${String(cell.clock)}`
    );
  }

  if (!isValidActor(cell.actor)) {
    throw new TypeError(
      `${path}: actor must be 32-char lowercase hex, got "${String(cell.actor)}"`
    );
  }

  if (!isValidValue(cell.value)) {
    throw new TypeError(
      `${path}: value must be null or a string <= ${MAX_STRING_LENGTH} chars`
    );
  }
}

function validateReplica(replica: unknown, path: string): asserts replica is Replica {
  if (!isPlainObject(replica)) {
    throw new TypeError(`${path}: replica must be a plain object`);
  }

  if (Object.keys(replica).length!==2 || !("schema" in replica) || replica.schema !== SCHEMA) {
    throw new TypeError(
      `${path}: schema must be "${SCHEMA}", got "${String((replica as any).schema)}"`
    );
  }

  if (!("cells" in replica) || !isPlainObject(replica.cells)) {
    throw new TypeError(`${path}: cells must be a plain object`);
  }

  const cellKeys = Object.keys(replica.cells);

  if (cellKeys.length > MAX_KEYS) {
    throw new TypeError(
      `${path}: cells exceeds ${MAX_KEYS} keys (got ${cellKeys.length})`
    );
  }

  for (const key of cellKeys) {
    if (!isValidKey(key)) {
      throw new TypeError(
        `${path}: invalid key "${key}" — must match /^[a-zA-Z][a-zA-Z0-9_.:-]{0,127}$/`
      );
    }
    validateCell(replica.cells[key], `${path}.cells["${key}"]`);
  }
}

/**
 * Compare two cells for last-writer-wins ordering.
 * Returns:
 *   1  if a wins (a is newer)
 *  -1  if b wins (b is newer)
 *   0  if tie (same clock + same actor — caller must check value equality)
 */
function compareCells(a: Cell, b: Cell): number {
  if (a.clock !== b.clock) {
    return a.clock > b.clock ? 1 : -1;
  }
  // Equal clock: lexicographic codepoint order of actor.
  // Lower codepoint wins (deterministic tiebreak).
  if (a.actor < b.actor) return 1;
  if (a.actor > b.actor) return -1;
  return 0;
}

/**
 * Merge two replicas deterministically.
 *
 * Rules:
 *  - Last writer wins per key (higher clock; tiebreak: lower actor codepoint).
 *  - If same (clock, actor) but different values → throw (collision).
 *  - Tombstones (value === null) are preserved.
 *  - Output keys are sorted lexicographically.
 *  - Input is validated; no prototype pollution possible.
 */
export function mergeReplica(a: Replica, b: Replica): Replica {
  validateReplica(a, "replicaA");
  validateReplica(b, "replicaB");

  const merged: Record<string, Cell> = Object.create(null);

  // Process all keys from both replicas
  const allKeys = new Set<string>();
  for (const k of Object.keys(a.cells)) allKeys.add(k);
  for (const k of Object.keys(b.cells)) allKeys.add(k);

  if (allKeys.size > MAX_KEYS) throw new Error("REPLICA_LIMIT");
  for (const key of Array.from(allKeys).sort()) {
    const left = Object.hasOwn(a.cells,key) ? a.cells[key] : undefined;
    const right = Object.hasOwn(b.cells,key) ? b.cells[key] : undefined;
    if (left && right && compareCells(left,right) === 0 && left.value !== right.value)
      throw new Error("REPLICA_COLLISION");
    const cell = !right || (left && compareCells(left,right) >= 0) ? left! : right;
    merged[key] = { clock:cell.clock, actor:cell.actor, value:cell.value };
  }
  return {schema:SCHEMA,cells:merged};
}
