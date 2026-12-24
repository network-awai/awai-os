/**
 * One save at a time over the Awai Shell host (CONTRACT.md, AWAI-4153 / AWAI-4151).
 *
 * Memory follows the disk: `current()` changes only after the host has confirmed the write, so a failed
 * save leaves neither its change nor its audit entry behind, and a later save cannot carry them along.
 * Nothing here retries, overwrites or erases by itself.
 */
const text = new TextEncoder();
const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
const copy = value => structuredClone(value);
const codeOf = error => (typeof error?.code === 'string' && error.code) || 'save-failed';

/** SHA-256 of the exact text. Refuses instead of returning something weaker when Web Crypto is absent. */
export async function sha256(value, subtle = globalThis.crypto?.subtle) {
  if (!subtle) throw Object.assign(new Error('digest-unavailable'), {code: 'digest-unavailable'});
  return hex(await subtle.digest('SHA-256', text.encode(value)));
}

/**
 * @param {{host: {read(): Promise<any>, write(request: {expectedRevision: number, data: any}): Promise<any>},
 *   retained?: (data: any) => any[], now?: () => Date, subtle?: SubtleCrypto}} options
 * `retained` names the records that a reset or a deletion must not lose: audit entries and evidence.
 */
export function createSaver({host, retained = () => [], now = () => new Date(), subtle = globalThis.crypto?.subtle}) {
  let known = null;
  let queue = Promise.resolve();
  const inTurn = task => {
    const run = queue.then(task);
    queue = run.catch(() => undefined);
    return run;
  };
  const refuse = (code, input, change, extra = {}) =>
    ({ok: false, code, input, ...extra, retry: () => save(change, input)});

  async function attempt(change, input) {
    if (!known) return refuse('not-loaded', input, change);
    let next;
    try {
      next = change(copy(known.data));
    } catch (error) {
      return refuse(codeOf(error), input, change);
    }
    try {
      const saved = await host.write({expectedRevision: known.revision, data: next});
      known = {revision: saved.revision, data: copy(saved.data)};
      return {ok: true, revision: known.revision};
    } catch (error) {
      const code = codeOf(error);
      if (code !== 'state-conflict') return refuse(code, input, change);
      // Another screen was first. Take over what it saved; the person's input goes back to the caller.
      try {
        const latest = await host.read();
        known = {revision: latest.revision, data: copy(latest.data)};
        return refuse(code, input, change, {latest: copy(latest.data)});
      } catch (unreadable) {
        known = null;
        return refuse(codeOf(unreadable), input, change);
      }
    }
  }

  /** `change` gets a copy of the saved data and returns the next data, audit entry included. */
  function save(change, input) {
    return inTurn(() => attempt(change, input));
  }

  return Object.freeze({
    /** Reads the stored state. Unreadable bytes throw and stay where they are; saving stays off. */
    load: () => inTurn(async () => {
      known = null;
      const state = await host.read();
      known = {revision: state.revision, data: copy(state.data)};
      return copy(state.data);
    }),
    current: () => (known ? copy(known.data) : null),
    save,
    /** The records a reset must not lose, as text to export, with the digest that `erase` asks for. */
    exportRetained: () => inTurn(async () => {
      if (!known) return {ok: false, code: 'not-loaded'};
      const records = retained(copy(known.data));
      const exported = JSON.stringify(records);
      try {
        return {ok: true, count: records.length, text: exported, sha256: await sha256(exported, subtle)};
      } catch (error) {
        return {ok: false, code: codeOf(error)};
      }
    }),
    /**
     * Reset or deletion. `change` returns the data that stays. Retained records may only go when the person
     * confirmed and `exported` is the digest of exactly the records that exist now; `erasure` then records it.
     */
    erase: ({change, confirmed, exported, record}) => inTurn(async () => {
      const no = code => ({ok: false, code});
      if (!known) return no('not-loaded');
      if (confirmed !== true) return no('confirmation-required');
      const before = retained(copy(known.data));
      let next;
      let digest = null;
      try {
        next = change(copy(known.data));
        const left = new Set(retained(next).map(r => JSON.stringify(r)));
        const lost = before.filter(r => !left.has(JSON.stringify(r)));
        if (lost.length) {
          digest = await sha256(JSON.stringify(before), subtle);
          if (exported !== digest) return no('export-required');
          next = record(next, {at: now().toISOString(), count: lost.length, exportSha256: digest});
        }
      } catch (error) {
        return no(codeOf(error));
      }
      const result = await attempt(() => next);
      return result.ok ? {ok: true, revision: result.revision, exportSha256: digest} : no(result.code);
    }),
  });
}

/**
 * Order of a destructive step (rule KEEP-04). `steps` are the storage effects in the order they were
 * reported complete. Returns the first original that was destroyed before its copy was safe, or null.
 * @param {{op: 'write' | 'sync' | 'sync-directory' | 'destroy', target: string, copyOf?: string}[]} steps
 */
export function destroyedTooEarly(steps) {
  const copies = new Map();
  for (const step of steps) {
    if (step.op === 'write' && step.copyOf) copies.set(step.copyOf, {target: step.target, synced: false, named: false});
    for (const c of copies.values()) {
      if (c.target !== step.target) continue;
      if (step.op === 'sync') c.synced = true;
      if (step.op === 'sync-directory') c.named = c.synced;
    }
    if (step.op === 'destroy') {
      const c = copies.get(step.target);
      if (!c?.synced || !c.named) return step.target;
    }
  }
  return null;
}
