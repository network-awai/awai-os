#!/usr/bin/env node
// AWAI-4309 §2 fail-closed build-time verifier for Murakumo's git-tracked
// apps/murakumo/app-descriptor.json, shipping dist bundle, native host IPC
// operations, and packages/awai-inference-broker operation scopes.
//
// Any missing descriptor, closed-world schema drift, VM metadata injection into
// kotoba.app.client-runtime.v1, dist drift, undeclared host operation, or
// Broker operation scope mismatch fails closed (G1 FAIL).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clientRuntimeProblems } from '../../../otehon/shell/vendor/kotoba-client-runtime.js';
import { runtimeFor } from '../client/download-contract.js';

export const EXPECTED_TOP_LEVEL_KEYS = Object.freeze([
  'schema',
  'target',
  'profile',
  'entry',
  'local-state',
  'workers',
  'operations',
]);

export const EXPECTED_HOST_TAURI_COMMANDS = Object.freeze([
  'inference_operation',
]);

export const EXPECTED_PLUGIN_COMMANDS = Object.freeze([
  'generateViaBroker',
  'operation',
]);

export const EXPECTED_PLUGIN_ACTIONS = Object.freeze([
  'cancel',
  'catalog',
  'generate',
  'generate-via-broker',
  'import',
  'load',
  'open-net',
  'release',
  'status',
  'usage',
]);

export const EXPECTED_PROVIDER_METHODS = Object.freeze([
  'admit',
  'cancel',
  'manimani-readiness-v1',
  'status',
  'usage',
]);

export const EXPECTED_BROKER_OPERATIONS = Object.freeze({
  MODELS_LIST: 'inference.models.list',
  LOADED_MODELS_LIST: 'inference.models.loaded',
  MODEL_UNLOAD: 'inference.model.unload',
  GENERATE: 'inference.generate',
});

export const EXPECTED_BROKER_AIDL_METHODS = Object.freeze([
  'generate',
  'getBrokerStatus',
  'getLoadedModels',
  'listModels',
  'unloadModel',
]);

export const CANONICAL_BROKER_OP_RE = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/;

const FORBIDDEN_VM_META_KEY_RE = /^(?:vm|vm[-_]|broker|vulkan|ollama|accelerator|uds|binder|runtime[-_]backend)/i;

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function stripXmlComments(xml) {
  return xml.replace(/<!--[\s\S]*?-->/g, '');
}

function stripCComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function readTextIfExists(filePath, failures, label) {
  if (!existsSync(filePath)) {
    failures.push(`${label}: missing (${filePath})`);
    return null;
  }
  return readFileSync(filePath, 'utf8');
}

function findVmMetadataKeys(value, prefix = '') {
  const hits = [];
  if (!value || typeof value !== 'object') return hits;
  if (Array.isArray(value)) {
    value.forEach((item, idx) => hits.push(...findVmMetadataKeys(item, `${prefix}[${idx}]`)));
    return hits;
  }
  for (const [k, v] of Object.entries(value)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (FORBIDDEN_VM_META_KEY_RE.test(k)) hits.push(p);
    hits.push(...findVmMetadataKeys(v, p));
  }
  return hits;
}

function extractTauriCommands(libRs) {
  const m = libRs.match(/tauri::generate_handler!\s*\[\s*([^\]]*)\]/s);
  if (!m) return null;
  return m[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .sort();
}

function extractPluginCommands(pluginKt) {
  const clean = stripCComments(pluginKt);
  const out = new Set();
  for (const m of clean.matchAll(/@Command\s+fun\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    out.add(m[1]);
  }
  return [...out].sort();
}

function extractPluginActions(pluginKt) {
  const clean = stripCComments(pluginKt);
  const out = new Set();
  for (const m of clean.matchAll(/action\s*==\s*"([a-z0-9-]+)"/g)) {
    out.add(m[1]);
  }
  const setMatch = clean.match(/action\s*!in\s*setOf\s*\(([^)]+)\)/);
  if (setMatch) {
    for (const m of setMatch[1].matchAll(/"([a-z0-9-]+)"/g)) {
      out.add(m[1]);
    }
  }
  return [...out].sort();
}

function extractMurakumoUiActions(appJs) {
  const clean = stripCComments(appJs);
  const out = new Set();
  // Capture direct invoke({action:'...'}) and run({action:'...'}) and request literals
  // while excluding the NET-only open-murakumo button branch (`if(NET&&imported[m.id])...`).
  for (const line of clean.split('\n')) {
    if (/\bNET\s*&&/.test(line)) continue;
    for (const m of line.matchAll(/action\s*:\s*['"]([a-z0-9-]+)['"]/g)) {
      out.add(m[1]);
    }
  }
  return [...out].sort();
}

function extractProviderMethods(providerKt) {
  const clean = stripCComments(providerKt);
  const out = new Set();
  for (const m of clean.matchAll(/method\s*(?:==|!=)\s*"([a-z0-9-]+)"/g)) {
    out.add(m[1]);
  }
  return [...out].sort();
}

function extractBrokerEnumOps(enumJava) {
  const clean = stripCComments(enumJava);
  const ops = {};
  for (const m of clean.matchAll(/\b([A-Z][A-Z0-9_]*)\s*\(\s*"([^"]+)"\s*\)/g)) {
    ops[m[1]] = m[2];
  }
  return ops;
}

function extractAidlMethods(aidl) {
  const clean = stripCComments(aidl);
  const bodyMatch = clean.match(/interface\s+IAwaiInferenceBroker\s*\{([\s\S]*?)\}/);
  if (!bodyMatch) return null;
  const out = [];
  for (const m of bodyMatch[1].matchAll(/\b[A-Za-z0-9_<>\[\]]+\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\)\s*;/g)) {
    out.push(m[1]);
  }
  return out.sort();
}

function extractBridgeBrokerOps(bridgeKt) {
  const clean = stripCComments(bridgeKt);
  const refs = new Set();
  for (const m of clean.matchAll(/InferenceOperation\.([A-Z][A-Z0-9_]*)\.wireName/g)) {
    refs.add(m[1]);
  }
  const rawWireOps = new Set();
  for (const m of clean.matchAll(/"(inference\.[a-z0-9.-]+)"/g)) {
    rawWireOps.add(m[1]);
  }
  return { enumRefs: [...refs].sort(), rawWireOps: [...rawWireOps].sort() };
}

function setsEqual(a, b) {
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

/**
 * Verifies apps/murakumo/app-descriptor.json against:
 *  1) closed-world kotoba.app.client-runtime.v1 schema (zero VM metadata, operations: []),
 *  2) runtimeFor({models: []}) canonical contract,
 *  3) optional shipping dist/ bundle parity (dist/app-descriptor.json, dist/descriptor.json, role/devices/disclosures, entry),
 *  4) tauri.conf.json CSP + AndroidManifest.xml + build.gradle.kts offline/zero-INTERNET invariants,
 *  5) Murakumo UI + Rust Tauri + Android InferencePlugin + InferenceStatusProvider host operations,
 *  6) packages/awai-inference-broker InferenceOperation + IAwaiInferenceBroker.aidl + AwaiInferenceBrokerService + BinderBrokerBridge + Broker manifest scopes.
 *
 * Returns { ok, failures, descriptor, descriptorSha256, brokerOperations, hostActions }.
 */
export function verifyMurakumoDescriptor({
  repoRoot,
  appDir = null,
  brokerDir = null,
  checkDist = false,
} = {}) {
  const resolvedApp = appDir ?? path.join(repoRoot, 'apps/murakumo');
  const resolvedBroker = brokerDir ?? path.join(repoRoot, 'packages/awai-inference-broker');
  const failures = [];

  // 1. Git-tracked canonical app-descriptor.json
  const descriptorPath = path.join(resolvedApp, 'app-descriptor.json');
  const descriptorRaw = readTextIfExists(descriptorPath, failures, 'app-descriptor.json');
  let descriptor = null;
  let descriptorSha256 = '';
  if (descriptorRaw !== null) {
    descriptorSha256 = sha256Hex(Buffer.from(descriptorRaw, 'utf8'));
    try {
      descriptor = JSON.parse(descriptorRaw);
    } catch (err) {
      failures.push(`app-descriptor.json: invalid JSON (${err.message})`);
    }
  }

  const expectedDescriptor = { ...runtimeFor({ models: [] }), operations: [] };

  if (descriptor !== null) {
    if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor)) {
      failures.push('app-descriptor.json: root must be a JSON object');
    } else {
      const vmKeys = findVmMetadataKeys(descriptor);
      if (vmKeys.length) {
        failures.push(`app-descriptor.json: VM metadata forbidden in closed client-runtime.v1 (${vmKeys.join(', ')})`);
      }

      const actualKeys = Object.keys(descriptor).sort();
      const expectedKeys = [...EXPECTED_TOP_LEVEL_KEYS].sort();
      if (!setsEqual(actualKeys, expectedKeys)) {
        failures.push(`app-descriptor.json: unexpected closed-world keys (got [${actualKeys.join(', ')}], expected [${expectedKeys.join(', ')}])`);
      }

      const problemsTauri = clientRuntimeProblems(descriptor, [], 'https://tauri.localhost');
      if (problemsTauri.length) {
        failures.push(`app-descriptor.json: clientRuntimeProblems(tauri) failed (${JSON.stringify(problemsTauri)})`);
      }
      const problemsNoOrigin = clientRuntimeProblems(descriptor, [], []);
      if (problemsNoOrigin.length) {
        failures.push(`app-descriptor.json: clientRuntimeProblems([]) failed (${JSON.stringify(problemsNoOrigin)})`);
      }

      if (!Array.isArray(descriptor.operations) || descriptor.operations.length !== 0) {
        failures.push('app-descriptor.json: offline Murakumo must keep operations: []');
      }
      if (!Array.isArray(descriptor.workers) || descriptor.workers.length !== 0) {
        failures.push('app-descriptor.json: offline Murakumo must keep workers: []');
      }

      if (JSON.stringify(descriptor) !== JSON.stringify(expectedDescriptor)) {
        failures.push('app-descriptor.json: drifted from runtimeFor({models: []}) canonical contract');
      }

      if (typeof descriptor.entry === 'string') {
        const entryClient = path.join(resolvedApp, 'client', descriptor.entry);
        if (!existsSync(entryClient)) {
          failures.push(`app-descriptor.json: entry client/${descriptor.entry} is missing`);
        }
      }
    }
  }

  // 2. Shipping bundle (dist/) parity
  if (checkDist && descriptor !== null) {
    const distDir = path.join(resolvedApp, 'dist');
    const distAppDescRaw = readTextIfExists(path.join(distDir, 'app-descriptor.json'), failures, 'dist/app-descriptor.json');
    if (distAppDescRaw !== null) {
      try {
        if (JSON.stringify(JSON.parse(distAppDescRaw)) !== JSON.stringify(descriptor)) {
          failures.push('dist/app-descriptor.json: drifted from apps/murakumo/app-descriptor.json');
        }
      } catch (err) {
        failures.push(`dist/app-descriptor.json: invalid JSON (${err.message})`);
      }
    }

    const distDescRaw = readTextIfExists(path.join(distDir, 'descriptor.json'), failures, 'dist/descriptor.json');
    if (distDescRaw !== null) {
      try {
        if (JSON.stringify(JSON.parse(distDescRaw)) !== JSON.stringify(descriptor)) {
          failures.push('dist/descriptor.json: drifted from apps/murakumo/app-descriptor.json');
        }
      } catch (err) {
        failures.push(`dist/descriptor.json: invalid JSON (${err.message})`);
      }
    }

    if (typeof descriptor.entry === 'string' && !existsSync(path.join(distDir, descriptor.entry))) {
      failures.push(`dist/${descriptor.entry}: missing entry file in shipping bundle`);
    }

    const roleJs = readTextIfExists(path.join(distDir, 'role.js'), failures, 'dist/role.js');
    if (roleJs !== null && roleJs.trim() !== 'export default "murakumo";') {
      failures.push(`dist/role.js: expected offline murakumo role (got ${JSON.stringify(roleJs.trim())})`);
    }
    const devicesJs = readTextIfExists(path.join(distDir, 'devices.js'), failures, 'dist/devices.js');
    if (devicesJs !== null && devicesJs.trim() !== 'export default [];') {
      failures.push(`dist/devices.js: expected empty devices for offline murakumo (got ${JSON.stringify(devicesJs.trim())})`);
    }
    const disclosuresJs = readTextIfExists(path.join(distDir, 'disclosures.js'), failures, 'dist/disclosures.js');
    if (disclosuresJs !== null && disclosuresJs.trim() !== 'export default {};') {
      failures.push(`dist/disclosures.js: expected empty disclosures for offline murakumo (got ${JSON.stringify(disclosuresJs.trim())})`);
    }
  }

  // 3. Tauri CSP & Android offline invariants
  const tauriConfRaw = readTextIfExists(path.join(resolvedApp, 'src-tauri/tauri.conf.json'), failures, 'src-tauri/tauri.conf.json');
  if (tauriConfRaw !== null) {
    try {
      const conf = JSON.parse(tauriConfRaw);
      if (conf.identifier !== 'network.awai.murakumo') {
        failures.push(`tauri.conf.json: identifier mismatch (${conf.identifier})`);
      }
      const csp = conf?.app?.security?.csp ?? '';
      if (!csp.includes('connect-src ipc: http://ipc.localhost;')) {
        failures.push('tauri.conf.json: CSP must pin connect-src ipc: http://ipc.localhost;');
      }
      if (/(?:https:|wss?:|127\.0\.0\.1|10\.0\.2\.2)/i.test(csp)) {
        failures.push(`tauri.conf.json: offline Murakumo CSP must not allow external/loopback network origins (${csp})`);
      }
    } catch (err) {
      failures.push(`tauri.conf.json: invalid JSON (${err.message})`);
    }
  }

  const murakumoManifest = readTextIfExists(
    path.join(resolvedApp, 'src-tauri/gen/android/app/src/main/AndroidManifest.xml'),
    failures,
    'AndroidManifest.xml',
  );
  if (murakumoManifest !== null) {
    const cleanXml = stripXmlComments(murakumoManifest);
    if (/android\.permission\.INTERNET/.test(cleanXml)) {
      failures.push('AndroidManifest.xml: offline Murakumo must not declare android.permission.INTERNET');
    }
    if (!/android:allowBackup\s*=\s*"false"/.test(cleanXml)) {
      failures.push('AndroidManifest.xml: allowBackup must be false');
    }
    if (!/android:usesCleartextTraffic\s*=\s*"\$\{usesCleartextTraffic\}"/.test(cleanXml)
      && !/android:usesCleartextTraffic\s*=\s*"false"/.test(cleanXml)) {
      failures.push('AndroidManifest.xml: usesCleartextTraffic must be bound to false');
    }
  }

  const gradleKts = readTextIfExists(
    path.join(resolvedApp, 'src-tauri/gen/android/app/build.gradle.kts'),
    failures,
    'build.gradle.kts',
  );
  if (gradleKts !== null) {
    if (!/manifestPlaceholders\["usesCleartextTraffic"\]\s*=\s*"false"/.test(gradleKts)
      || /manifestPlaceholders\["usesCleartextTraffic"\]\s*=\s*"true"/.test(gradleKts)) {
      failures.push('build.gradle.kts: usesCleartextTraffic must be strictly false');
    }
  }

  // 4. Host / native IPC operations cross-check (Rust <-> Kotlin plugin <-> UI <-> ContentProvider)
  const libRs = readTextIfExists(path.join(resolvedApp, 'src-tauri/src/lib.rs'), failures, 'src-tauri/src/lib.rs');
  if (libRs !== null) {
    const commands = extractTauriCommands(libRs);
    if (!commands || !setsEqual(commands, [...EXPECTED_HOST_TAURI_COMMANDS])) {
      failures.push(`src-tauri/src/lib.rs: Tauri command allowlist drift (got ${JSON.stringify(commands)}, expected ${JSON.stringify(EXPECTED_HOST_TAURI_COMMANDS)})`);
    }
    if (!libRs.includes('register_android_plugin("network.awai.murakumo","InferencePlugin")')) {
      failures.push('src-tauri/src/lib.rs: must register network.awai.murakumo.InferencePlugin');
    }
    if (libRs.includes('model_download')) {
      failures.push('src-tauri/src/lib.rs: offline Murakumo must not expose model_download commands');
    }
  }

  const pluginKt = readTextIfExists(
    path.join(resolvedApp, 'src-tauri/gen/android/app/src/main/java/network/awai/murakumo/InferencePlugin.kt'),
    failures,
    'InferencePlugin.kt',
  );
  let hostActions = [];
  if (pluginKt !== null) {
    const pluginCommands = extractPluginCommands(pluginKt);
    if (!setsEqual(pluginCommands, [...EXPECTED_PLUGIN_COMMANDS])) {
      failures.push(`InferencePlugin.kt: @Command set drift (got ${JSON.stringify(pluginCommands)}, expected ${JSON.stringify(EXPECTED_PLUGIN_COMMANDS)})`);
    }
    hostActions = extractPluginActions(pluginKt);
    if (!setsEqual(hostActions, [...EXPECTED_PLUGIN_ACTIONS])) {
      failures.push(`InferencePlugin.kt: host operation action allowlist drift (got ${JSON.stringify(hostActions)}, expected ${JSON.stringify(EXPECTED_PLUGIN_ACTIONS)})`);
    }
    if (!pluginKt.includes('invoke.reject("unknown-operation")')) {
      failures.push('InferencePlugin.kt: must fail closed with invoke.reject("unknown-operation")');
    }
  }

  const appJs = readTextIfExists(path.join(resolvedApp, 'client/app.js'), failures, 'client/app.js');
  if (appJs !== null) {
    const uiActions = extractMurakumoUiActions(appJs);
    const pluginSet = new Set(hostActions);
    const undeclaredUi = uiActions.filter((a) => !pluginSet.has(a));
    if (undeclaredUi.length) {
      failures.push(`client/app.js: UI invokes undeclared host actions (${undeclaredUi.join(', ')})`);
    }
    if (!/function\s+setupBroker\s*\(\s*\)\s*\{\s*if\s*\(\s*!NET\s*\)\s*return\s*;/.test(appJs)) {
      failures.push('client/app.js: setupBroker() must remain strictly gated to NET role (offline Murakumo has operations: [])');
    }
  }

  const providerKt = readTextIfExists(
    path.join(resolvedApp, 'src-tauri/gen/android/app/src/main/java/network/awai/murakumo/InferenceStatusProvider.kt'),
    failures,
    'InferenceStatusProvider.kt',
  );
  if (providerKt !== null) {
    const providerMethods = extractProviderMethods(providerKt);
    if (!setsEqual(providerMethods, [...EXPECTED_PROVIDER_METHODS])) {
      failures.push(`InferenceStatusProvider.kt: provider method allowlist drift (got ${JSON.stringify(providerMethods)}, expected ${JSON.stringify(EXPECTED_PROVIDER_METHODS)})`);
    }
  }

  // 5. packages/awai-inference-broker operation scopes cross-check
  const brokerOpJava = readTextIfExists(
    path.join(resolvedBroker, 'android/src/network/awai/inference/broker/InferenceOperation.java'),
    failures,
    'InferenceOperation.java',
  );
  let brokerOperations = {};
  if (brokerOpJava !== null) {
    brokerOperations = extractBrokerEnumOps(brokerOpJava);
    const actualEntries = Object.entries(brokerOperations).sort(([a], [b]) => a.localeCompare(b));
    const expectedEntries = Object.entries(EXPECTED_BROKER_OPERATIONS).sort(([a], [b]) => a.localeCompare(b));
    if (JSON.stringify(actualEntries) !== JSON.stringify(expectedEntries)) {
      failures.push(`InferenceOperation.java: broker operation scope drift (got ${JSON.stringify(brokerOperations)}, expected ${JSON.stringify(EXPECTED_BROKER_OPERATIONS)})`);
    }
    for (const [enumName, wireName] of actualEntries) {
      if (!CANONICAL_BROKER_OP_RE.test(wireName) || wireName.includes('-')) {
        failures.push(`InferenceOperation.java: non-canonical broker wire operation ${enumName}="${wireName}"`);
      }
    }
  }

  const aidlSrc = readTextIfExists(
    path.join(resolvedBroker, 'android/aidl/network/awai/inference/broker/IAwaiInferenceBroker.aidl'),
    failures,
    'IAwaiInferenceBroker.aidl',
  );
  if (aidlSrc !== null) {
    const aidlMethods = extractAidlMethods(aidlSrc);
    if (!aidlMethods || !setsEqual(aidlMethods, [...EXPECTED_BROKER_AIDL_METHODS])) {
      failures.push(`IAwaiInferenceBroker.aidl: AIDL RPC method drift (got ${JSON.stringify(aidlMethods)}, expected ${JSON.stringify(EXPECTED_BROKER_AIDL_METHODS)})`);
    }
  }

  const brokerServiceJava = readTextIfExists(
    path.join(resolvedBroker, 'android/src/network/awai/inference/broker/android/AwaiInferenceBrokerService.java'),
    failures,
    'AwaiInferenceBrokerService.java',
  );
  if (brokerServiceJava !== null) {
    for (const enumName of Object.keys(EXPECTED_BROKER_OPERATIONS)) {
      if (!brokerServiceJava.includes(`InferenceOperation.${enumName}`)) {
        failures.push(`AwaiInferenceBrokerService.java: missing dispatch for InferenceOperation.${enumName}`);
      }
    }
  }

  const bridgeKt = readTextIfExists(
    path.join(resolvedApp, 'src-tauri/gen/android/app/src/main/java/network/awai/murakumo/BinderBrokerBridge.kt'),
    failures,
    'BinderBrokerBridge.kt',
  );
  if (bridgeKt !== null) {
    const { enumRefs, rawWireOps } = extractBridgeBrokerOps(bridgeKt);
    const declaredBrokerEnums = Object.keys(brokerOperations).sort();
    if (!setsEqual(enumRefs, declaredBrokerEnums)) {
      failures.push(`BinderBrokerBridge.kt: broker operation references drift from InferenceOperation.java (bridge=${JSON.stringify(enumRefs)}, broker=${JSON.stringify(declaredBrokerEnums)})`);
    }
    if (rawWireOps.length) {
      failures.push(`BinderBrokerBridge.kt: must reference InferenceOperation.<ENUM>.wireName rather than raw strings (${rawWireOps.join(', ')})`);
    }
    if (!bridgeKt.includes('createVerifiedConsentIntent(InferenceOperation.GENERATE.wireName')) {
      failures.push('BinderBrokerBridge.kt: must request explicit per-operation consent via InferenceOperation.GENERATE.wireName');
    }
  }

  const brokerManifest = readTextIfExists(
    path.join(resolvedBroker, 'android/AndroidManifest.xml'),
    failures,
    'packages/awai-inference-broker/android/AndroidManifest.xml',
  );
  if (brokerManifest !== null) {
    const cleanBrokerXml = stripXmlComments(brokerManifest);
    if (/android\.permission\.INTERNET/.test(cleanBrokerXml)) {
      failures.push('broker AndroidManifest.xml: broker must not declare android.permission.INTERNET');
    }
    if (!/android:usesCleartextTraffic\s*=\s*"false"/.test(cleanBrokerXml)) {
      failures.push('broker AndroidManifest.xml: usesCleartextTraffic must be false');
    }
    if (!/android:allowBackup\s*=\s*"false"/.test(cleanBrokerXml)) {
      failures.push('broker AndroidManifest.xml: allowBackup must be false');
    }
  }

  return {
    ok: failures.length === 0,
    failures,
    descriptor,
    descriptorSha256,
    brokerOperations,
    hostActions,
  };
}

export function assertMurakumoDescriptor(options) {
  const result = verifyMurakumoDescriptor(options);
  if (!result.ok) {
    throw new Error(`Murakumo app-descriptor cross-check failed (G1 FAIL):\n- ${result.failures.join('\n- ')}`);
  }
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const rootIdx = args.indexOf('--root');
  const repoRoot = rootIdx >= 0 && args[rootIdx + 1]
    ? path.resolve(args[rootIdx + 1])
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const checkDist = args.includes('--check-dist');
  const res = verifyMurakumoDescriptor({ repoRoot, checkDist });
  if (!res.ok) {
    for (const f of res.failures) console.error('FAIL', f);
    process.exitCode = 1;
  } else {
    console.log(
      `Murakumo app-descriptor verified (sha256=${res.descriptorSha256}, operations=0, hostActions=${res.hostActions.length}, brokerOps=${Object.values(res.brokerOperations).join(',')})`,
    );
  }
}
