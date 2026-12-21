// Awai bridge v1 native adapter (AWAI-4599, Bot item 1443).
//
// Routes read()/write({expectedRevision, data}) through the shared
// tauri-plugin-awai-bridge commands (bridge_read / bridge_write) when the
// native host advertises awai.bridge.v1 via bridge_status. Falls back to
// pilot-local localStorage only on Web (no native at all). A detected
// native host that does not advertise awai.bridge.v1 fails closed with
// bridge-unavailable; it is never silently downgraded to localStorage,
// mirroring host.js initialize() host-version-mismatch behavior.
//
// Holds no secrets (ADR-0093), performs no network I/O, accepts no paths,
// URLs or commands. Consent for writes stays fail-closed in the bridge
// (guardDeviceBridgeWrite in itonami-mcp-app); this adapter only routes.

export const BRIDGE_SCHEMA = 'awai.bridge.v1';
export const BRIDGE_HOST_SCHEMA = 'awai.shell.host.v1';
const limit = 131072;

export class BridgeError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = (code) => { throw new BridgeError(code); };

function boundedData(data) {
  let raw;
  try { raw = JSON.stringify(data); } catch { fail('invalid-data'); }
  if (typeof raw !== 'string' || new TextEncoder().encode(raw).length > limit) {
    fail('data-too-large');
  }
  return raw;
}

function checkEnvelope(value) {
  if (!value || typeof value !== 'object' || value.schema !== BRIDGE_HOST_SCHEMA ||
    !Number.isSafeInteger(value.revision) || value.revision < 0 ||
    !Object.hasOwn(value, 'data')) {
    fail('bridge-version-mismatch');
  }
  boundedData(value);
  return value;
}

/**
 * @typedef {{invoke(command: string, args?: object): Promise<unknown>}} NativeInvoker
 * @typedef {{appId: string, native?: NativeInvoker|null}} BridgeOptions
 */

/**
 * Create a bridge adapter bound to one app id.
 *
 * - No native invoker (Web): read/write use the supplied local fallback
 *   (createHost from host.js) or fail closed if none is supplied. This is
 *   the pilot-local path and is labeled as such via info().
 * - Native invoker present: initialize probed bridge_status. Only a reply
 *   advertising awai.bridge.v1 enables the native path. Any other reply,
 *   an invoke failure, or a malformed envelope fails closed.
 */
export function createBridgeAdapter({ appId, native = null, local = null } = {}) {
  if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(appId || '')) fail('invalid-app-id');
  const hasNative = native !== null && typeof native?.invoke === 'function';
  let nativeReady = false;
  let probed = false;

  async function probe() {
    if (!hasNative) { probed = true; return 'pilot-local'; }
    let status;
    try { status = await native.invoke('bridge_status'); }
    catch { fail('bridge-unavailable'); }
    if (!status || status.schema !== BRIDGE_SCHEMA || status.hostSchema !== BRIDGE_HOST_SCHEMA || status.egress !== 'off') {
      fail('bridge-version-mismatch');
    }
    nativeReady = true;
    probed = true;
    return 'native';
  }

  async function ensureProbed() {
    if (!probed) await probe();
  }

  return Object.freeze({
    info: () => Object.freeze({
      schema: BRIDGE_SCHEMA,
      appId,
      route: hasNative ? (nativeReady ? 'native' : 'native-unprobed') : 'pilot-local',
      maxBytes: limit,
    }),
    async initialize() { return probe(); },
    async read() {
      await ensureProbed();
      if (nativeReady) {
        let envelope;
        try { envelope = await native.invoke('bridge_read'); }
        catch { fail('bridge-read-unavailable'); }
        return checkEnvelope(envelope);
      }
      if (!local) fail('bridge-unavailable');
      return local.read();
    },
    async write({ expectedRevision, data } = {}) {
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        fail('invalid-revision');
      }
      boundedData(data);
      await ensureProbed();
      if (nativeReady) {
        let envelope;
        try {
          envelope = await native.invoke('bridge_write', { expectedRevision, data });
        } catch (e) {
          const code = e && typeof e === 'object' && 'code' in e ? e.code : null;
          if (code === 'state-conflict' || code === 'data-too-large' ||
              code === 'unreadable-state' || code === 'revision-exhausted') {
            fail(code);
          }
          // Rust command errors arrive as strings; normalize the stable codes.
          const message = e instanceof Error ? e.message : String(e ?? '');
          for (const known of ['state-conflict', 'data-too-large', 'unreadable-state', 'revision-exhausted']) {
            if (message.includes(known)) fail(known);
          }
          fail('bridge-write-unavailable');
        }
        return checkEnvelope(envelope);
      }
      if (!local) fail('bridge-unavailable');
      return local.write({ expectedRevision, data });
    },
    async status() {
      await ensureProbed();
      if (nativeReady) return native.invoke('bridge_status');
      return Object.freeze({ schema: BRIDGE_SCHEMA, route: 'pilot-local', egress: 'off' });
    },
  });
}
