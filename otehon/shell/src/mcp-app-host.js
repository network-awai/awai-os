import {
  createClientOperationBroker,
  mountRestrictedClientApp,
  verifyClientArtifact,
} from './vendor-runtime.gen.js';

const PROTOCOL_VERSION = '2026-01-26';
const DISPLAY_MODES = ['inline', 'fullscreen', 'pip'];
const record = (value) => value !== null && typeof value === 'object'
  && Object.getPrototypeOf(value) === Object.prototype;
const fields = (value, required, optional = []) => record(value)
  && required.every((key) => Object.hasOwn(value, key))
  && Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
const text = (value) => typeof value === 'string' && value.length > 0 && value.length <= 256;
const list = (value, limit, valid) => Array.isArray(value) && value.length <= limit && Array.from(value).every(valid);
const requestId = (value) => text(value) || Number.isSafeInteger(value);

function validIcon(icon) {
  return fields(icon, ['src'], ['mimeType', 'sizes', 'theme']) && text(icon.src)
    && (!Object.hasOwn(icon, 'mimeType') || text(icon.mimeType))
    && (!Object.hasOwn(icon, 'sizes') || list(icon.sizes, 8, text))
    && (!Object.hasOwn(icon, 'theme') || ['light', 'dark'].includes(icon.theme));
}

function validInitialize(params) {
  if (!fields(params, ['appInfo', 'appCapabilities', 'protocolVersion'])
      || params.protocolVersion !== PROTOCOL_VERSION) return false;
  const { appInfo, appCapabilities } = params;
  if (!fields(appInfo, ['name', 'version'], ['title', 'description', 'websiteUrl', 'icons'])
      || !Object.entries(appInfo).every(([key, value]) => key === 'icons' || text(value))) return false;
  if (Object.hasOwn(appInfo, 'icons') && !list(appInfo.icons, 8, validIcon)) return false;
  if (!fields(appCapabilities, [], ['availableDisplayModes', 'tools', 'experimental'])) return false;
  const { availableDisplayModes, tools, experimental } = appCapabilities;
  return (!Object.hasOwn(appCapabilities, 'availableDisplayModes')
      || list(availableDisplayModes, DISPLAY_MODES.length, (mode) => DISPLAY_MODES.includes(mode)))
    && (!Object.hasOwn(appCapabilities, 'tools') || (fields(tools, [], ['listChanged'])
        && (!Object.hasOwn(tools, 'listChanged') || typeof tools.listChanged === 'boolean')))
    && (!Object.hasOwn(appCapabilities, 'experimental') || fields(experimental, []));
}

const sealedRuntime = {
  schema: 'kotoba.app.client-runtime.v1',
  profile: 'restricted-wasm-v1',
  target: 'browser',
  entry: 'index.html',
  'local-state': { adapter: 'memory', schema: 'mcp-app-handshake', version: 1 },
  operations: [],
};

/** Local handshake for a host-admitted, self-contained view. The caller supplies
 * the artifact pin and trusted consent host. Web MCP resource intake requires
 * the separate-origin sandbox proxy and is not connected to this entry point.
 */
export async function mountLocalMcpAppHandshake({ bytes, declaration, container, consentHost }) {
  const artifact = await verifyClientArtifact(bytes, declaration);
  // The restricted mount supplies its legacy MessagePort automatically. Give
  // that port a canonical broker with zero operations and no host-local grants.
  const broker = createClientOperationBroker({ runtime: sealedRuntime, consentHost });
  const document = container.ownerDocument;
  const host = document.defaultView;
  const slot = document.createElement('div');
  container.append(slot);
  let mount;
  let observer;
  let phase = 'new';
  let peerOrigin;
  let frame;

  function close() {
    if (phase === 'closed') return;
    phase = 'closed';
    observer?.disconnect();
    host.removeEventListener('message', receive);
    mount?.close();
    slot.remove();
  }

  function receive(event) {
    // The string "null" describes every opaque origin. Bind each mount to
    // its own WindowProxy and, when available, to the document's opaque origin.
    if (!event.isTrusted || phase === 'closed' || !frame?.isConnected || frame.parentNode !== slot
        || slot.parentNode !== container || event.origin !== 'null' || event.source !== frame.contentWindow
        || event.ports.length !== 0) return;
    let origin;
    if (typeof host.Origin?.from === 'function') {
      try { origin = host.Origin.from(event); } catch { return; }
      if (!origin.opaque || (peerOrigin && !peerOrigin.isSameOrigin(origin))) return;
    }

    const rpc = event.data;
    if (!record(rpc) || rpc.jsonrpc !== '2.0' || !text(rpc.method)) return;
    if (!Object.hasOwn(rpc, 'id')) {
      if (phase === 'awaiting-initialized' && rpc.method === 'ui/notifications/initialized'
          && fields(rpc, ['jsonrpc', 'method'], ['params'])
          && (!Object.hasOwn(rpc, 'params') || fields(rpc.params, []))) phase = 'ready';
      return;
    }
    if (!requestId(rpc.id)) return;
    // An opaque sandbox requires a wildcard target origin. Replies contain
    // fixed host metadata, fixed errors, or the requesting view's own ID.
    const reply = (body) => event.source.postMessage({ jsonrpc: '2.0', id: rpc.id, ...body }, '*');
    const error = (code, message) => reply({ error: { code, message } });
    if (!fields(rpc, ['jsonrpc', 'method', 'id'], ['params'])
        || (Object.hasOwn(rpc, 'params') && !record(rpc.params))) return error(-32600, 'Invalid Request');

    if (rpc.method === 'ui/initialize') {
      if (phase !== 'new') return error(-32000, 'View already initialized');
      if (!validInitialize(rpc.params)) return error(-32602, 'Invalid params');
      peerOrigin = origin;
      phase = 'awaiting-initialized';
      return reply({ result: {
        protocolVersion: PROTOCOL_VERSION,
        hostInfo: { name: 'itonami-mcp-app-host', version: '0.1.0' },
        hostCapabilities: {},
        hostContext: { displayMode: 'inline', availableDisplayModes: ['inline'] },
      } });
    }
    if (phase !== 'ready') return error(-32000, 'View initialization required');
    if (rpc.method !== 'ping') return error(-32601, 'Method not found');
    if (Object.hasOwn(rpc, 'params') && !fields(rpc.params, [])) return error(-32602, 'Invalid params');
    return reply({ result: {} });
  }

  try {
    mount = await mountRestrictedClientApp({ artifact, container: slot, broker });
    frame = slot.firstElementChild;
    if (!frame?.isConnected || !frame.contentWindow) throw new Error('Restricted view unavailable');
    observer = new host.MutationObserver((records) => {
      if (records.some(({ removedNodes }) => Array.from(removedNodes).some((node) => node === frame || node.contains?.(frame)))) close();
    });
    observer.observe(document, { childList: true, subtree: true });
    host.addEventListener('message', receive);
    return Object.freeze({ close });
  } catch (error) {
    close();
    throw error;
  }
}
