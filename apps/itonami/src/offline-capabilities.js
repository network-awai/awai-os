// Offline capability report for the standalone Itonami Tauri app (AWAI-3001).
//
// Machine-readable contract `awai.itonami.offline-capabilities.v1`. Its inputs:
//
//   host — the `awai_host_info` command response (`awai.shell.host.v1`):
//     nixosServices, localInference, inferenceHandoff, hostFilesystem,
//     externalOperations.
//   inference — the `awai_local_inference` info response
//     (`awai.inference.client.v1`) from the Android inference adapter. The
//     adapter performs the package/signature check and reads Murakumo's status.
//   web  — the Awai Shell host capabilities (`awai.shell.host.v1`,
//     host.info().capabilities): localState, atomicWrite, agendaProjection,
//     peerSnapshots, notifications, sync, install.
//
// States: "offline-available" (verified usable without a network),
// "network-required" (works only through a declared remote endpoint),
// "unavailable" (the source explicitly reports the capability absent),
// "unverified" (missing, unreadable or unknown — never shown as available).
// External operations stay on the canonical Kotoba broker with
// per-operation consent; they are network-required by definition and this
// module introduces no fallback path.

export const OFFLINE_CAPABILITIES_SCHEMA = 'awai.itonami.offline-capabilities.v1';
export const OFFLINE_STATES = Object.freeze([
  'offline-available',
  'network-required',
  'unavailable',
  'unverified',
]);

const HOST_SCHEMA = 'awai.shell.host.v1';
const INFERENCE_CLIENT_SCHEMA = 'awai.inference.client.v1';
const INFERENCE_STATUS_SCHEMA = 'awai.inference.local.v1';
const MURAKUMO = 'network.awai.murakumo';
const HOST = 'host';
const WEB = 'web';
const LOCAL = 'local';
const NETWORK = 'network';
const BROKER = 'broker';
const CANONICAL_BROKER = 'canonical-browser-broker-each-operation';

// key -> [source, host_info field or web capability field, kind]
const CAPABILITIES = Object.freeze([
  ['local-state', WEB, 'localState', LOCAL],
  ['atomic-write', WEB, 'atomicWrite', LOCAL],
  ['agenda-projection', WEB, 'agendaProjection', LOCAL],
  ['peer-snapshots', WEB, 'peerSnapshots', NETWORK],
  ['notifications', WEB, 'notifications', LOCAL],
  ['sync', WEB, 'sync', NETWORK],
  ['install', WEB, 'install', NETWORK],
  ['nixos-services', HOST, 'nixosServices', LOCAL],
  ['local-inference', HOST, 'localInference', LOCAL],
  ['host-filesystem', HOST, 'hostFilesystem', LOCAL],
  ['external-operations', HOST, 'externalOperations', BROKER],
]);

function classify(kind, value) {
  if (kind === BROKER) {
    return value === CANONICAL_BROKER ? 'network-required' : 'unverified';
  }
  if (typeof value !== 'boolean') return 'unverified';
  if (kind === NETWORK) return value ? 'network-required' : 'unavailable';
  return value ? 'offline-available' : 'unavailable';
}

function supportsAndroidHandoff(host) {
  return host?.schema === HOST_SCHEMA && host.platform === 'android' && host.inferenceHandoff === true;
}

function classifyInferenceHandoff(host, inference) {
  if (host?.inferenceHandoff === false) return 'unavailable';
  if (!supportsAndroidHandoff(host) || inference?.schema !== INFERENCE_CLIENT_SCHEMA ||
      inference.provider !== MURAKUMO || inference.remote !== false) return 'unverified';

  // The adapter uses installed=false for an absent or rejected provider.
  if (inference.installed === false) return 'unavailable';
  if (inference.installed !== true ||
      (inference.statusUnavailable !== undefined && inference.statusUnavailable !== false)) return 'unverified';

  // Murakumo reports text readiness after successfully loading a verified model.
  const {status} = inference;
  if (status?.schema !== INFERENCE_STATUS_SCHEMA || status.engine !== 'llama.cpp' ||
      status.remote !== false) return 'unverified';
  return classify(LOCAL, status.loaded);
}

/**
 * Build the offline capability report. `host` is the raw awai_host_info
 * response (or null when the command is unavailable/failed); `web` is the
 * shell host capabilities object (or undefined when there is no host
 * handshake). `inference` is the raw, current native info response. Use
 * readOfflineCapabilityReport to obtain fresh reports in the app.
 */
export function offlineCapabilityReport({ host = null, web = null, inference = null } = {}) {
  const hostOk = host !== null && typeof host === 'object' && host.schema === HOST_SCHEMA;
  const webOk = web !== null && typeof web === 'object';
  const capabilities = {};
  for (const [key, source, field, kind] of CAPABILITIES) {
    const value = source === HOST
      ? (hostOk ? host[field] : undefined)
      : (webOk ? web[field] : undefined);
    capabilities[key] = classify(kind, value);
  }
  capabilities['local-inference-handoff'] = classifyInferenceHandoff(hostOk ? host : null, inference);
  return Object.freeze({
    schema: OFFLINE_CAPABILITIES_SCHEMA,
    host: hostOk ? HOST_SCHEMA : null,
    capabilities: Object.freeze(capabilities),
  });
}

/** Read the app's existing read-only IPC operations for one report. */
export async function readOfflineCapabilityReport({ web, invoke = globalThis.__TAURI_INTERNALS__?.invoke } = {}) {
  let host;
  let inference;
  try {
    host = await invoke?.('awai_host_info');
    if (supportsAndroidHandoff(host)) {
      inference = await invoke('awai_local_inference', {request: {action: 'info'}});
    }
  } catch {
    // Keep the host report if only provider status failed to arrive.
  }
  return offlineCapabilityReport({host, web, inference});
}
