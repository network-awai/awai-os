import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {offlineCapabilityReport, readOfflineCapabilityReport, OFFLINE_CAPABILITIES_SCHEMA, OFFLINE_STATES} from '../src/offline-capabilities.js';

// Fixture: the awai_host_info response apps/itonami/src-tauri/src/lib.rs
// returns on Android (inferenceHandoff = cfg!(target_os = "android")).
const ANDROID_HOST = Object.freeze({
  schema: 'awai.shell.host.v1',
  app: 'itonami',
  runtime: 'tauri-3.0.0-alpha.6-wry',
  platform: 'android',
  nixosServices: false,
  localInference: false,
  inferenceHandoff: true,
  hostFilesystem: false,
  externalOperations: 'canonical-browser-broker-each-operation',
});
// Fixture: the same host off-Android (desktop/dev build).
const DESKTOP_HOST = Object.freeze({...ANDROID_HOST, platform: 'macos', inferenceHandoff: false});
// Fixture: awai.shell.host.v1 host.info().capabilities shape (host.js).
const WEB_CAPS = Object.freeze({
  localState: true, atomicWrite: true, agendaProjection: false,
  peerSnapshots: false, notifications: false, sync: false, install: false,
});
// Fixtures for the shared Android plugin's `info` and Murakumo's `status`.
const PROVIDER = Object.freeze({
  schema: 'awai.inference.client.v1',
  provider: 'network.awai.murakumo',
  remote: false,
  modalities: ['text'],
});
const READY = Object.freeze({...PROVIDER, installed: true, status: Object.freeze({
  schema: 'awai.inference.local.v1',
  engine: 'llama.cpp',
  remote: false,
  imported: true,
  loaded: true,
  loadedModel: 'qwen3-0.6b-q8_0',
})});

function handoff(inference) {
  return offlineCapabilityReport({host: ANDROID_HOST, inference}).capabilities['local-inference-handoff'];
}

test('Android host: verified offline entries are available, absent ones are not', () => {
  const r = offlineCapabilityReport({host: ANDROID_HOST, web: WEB_CAPS});
  assert.equal(r.schema, OFFLINE_CAPABILITIES_SCHEMA);
  assert.equal(r.host, 'awai.shell.host.v1');
  const c = r.capabilities;
  // Existing verified-available values stay available offline.
  assert.equal(c['local-state'], 'offline-available');
  assert.equal(c['atomic-write'], 'offline-available');
  assert.equal(c['local-inference-handoff'], 'unverified');
  // Explicit false is unavailable, never shown as available.
  for (const k of ['nixos-services', 'local-inference', 'host-filesystem',
                   'agenda-projection', 'notifications', 'sync', 'install'])
    assert.equal(c[k], 'unavailable', k);
  // External operations go through the canonical broker: network-required.
  assert.equal(c['external-operations'], 'network-required');
  assert.equal(c['peer-snapshots'], 'unavailable');
});

test('desktop host: no Android inference handoff, nothing upgraded', () => {
  const c = offlineCapabilityReport({host: DESKTOP_HOST, web: WEB_CAPS, inference: READY}).capabilities;
  assert.equal(c['local-inference-handoff'], 'unavailable');
  assert.equal(c['local-inference'], 'unavailable');
  assert.equal(c['local-state'], 'offline-available');
});

test('Android provider is absent', () => {
  assert.equal(handoff({...PROVIDER, installed: false}), 'unavailable');
});

test('provider trust rejection cannot be overridden by attached status', () => {
  // Absent and signature-mismatched packages have the same native info shape.
  assert.equal(handoff({...READY, installed: false}), 'unavailable');
  // A rejection by the status provider itself arrives as statusUnavailable.
  assert.equal(handoff({...PROVIDER, installed: true, statusUnavailable: true}), 'unverified');
});

test('provider or status evidence is missing, unreadable or from a different contract', () => {
  for (const inference of [
    undefined, null, 'invalid', {}, PROVIDER,
    {...READY, schema: 'awai.inference.client.v2'},
    {...READY, provider: 'example.other'},
    {...READY, remote: true},
    {...READY, installed: 'true'},
    {...READY, status: undefined},
    {...READY, status: 'invalid'},
    {...READY, statusUnavailable: true},
    {...READY, statusUnavailable: null},
    {...READY, status: {...READY.status, schema: 'awai.inference.local.v2'}},
    {...READY, status: {...READY.status, engine: 'other'}},
    {...READY, status: {...READY.status, remote: true}},
    {...READY, status: {...READY.status, loaded: 'true'}},
  ]) {
    assert.equal(handoff(inference), 'unverified', JSON.stringify(inference));
  }
});

test('trusted Murakumo with a loaded text model reports offline readiness', () => {
  assert.equal(handoff(READY), 'offline-available');
  const unknownHost = {...ANDROID_HOST, platform: 'unknown'};
  assert.equal(offlineCapabilityReport({host: unknownHost, inference: READY})
    .capabilities['local-inference-handoff'], 'unverified');
});

test('an imported text or image model alone does not establish text readiness', () => {
  const status = {...READY.status, loaded: false, loadedModel: null, image: {imported: true}};
  assert.equal(handoff({...READY, status}), 'unavailable');
});

test('app reader uses current native info and drops readiness after a failed read', async () => {
  const calls = [];
  const invoke = async (...args) => {
    calls.push(args);
    if (args[0] === 'awai_host_info') return ANDROID_HOST;
    if (calls.length === 2) return READY;
    throw Error('IPC failed');
  };
  const ready = await readOfflineCapabilityReport({web: WEB_CAPS, invoke});
  const unknown = await readOfflineCapabilityReport({web: WEB_CAPS, invoke});
  assert.equal(ready.capabilities['local-inference-handoff'], 'offline-available');
  assert.equal(unknown.capabilities['local-inference-handoff'], 'unverified');
  assert.equal(unknown.capabilities['host-filesystem'], 'unavailable');
  assert.equal(unknown.capabilities['local-state'], 'offline-available');
  assert.deepEqual(calls, [
    ['awai_host_info'], ['awai_local_inference', {request: {action: 'info'}}],
    ['awai_host_info'], ['awai_local_inference', {request: {action: 'info'}}],
  ]);
});

test('app reader skips provider IPC when the desktop host reports no handoff', async () => {
  const calls = [];
  const report = await readOfflineCapabilityReport({invoke: async (...args) => {
    calls.push(args);
    return DESKTOP_HOST;
  }});
  assert.equal(report.capabilities['local-inference-handoff'], 'unavailable');
  assert.deepEqual(calls, [['awai_host_info']]);
});

test('app reader skips provider IPC when host IPC rejects', async () => {
  const calls = [];
  const report = await readOfflineCapabilityReport({web: WEB_CAPS, invoke: async (...args) => {
    calls.push(args);
    throw Error('host IPC failed');
  }});
  assert.equal(report.capabilities['local-inference-handoff'], 'unverified');
  assert.equal(report.capabilities['local-state'], 'offline-available');
  assert.deepEqual(calls, [['awai_host_info']]);
});

test('app reader uses the Tauri WebView bridge by default', async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, '__TAURI_INTERNALS__');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, '__TAURI_INTERNALS__', original);
    else delete globalThis.__TAURI_INTERNALS__;
  });
  Object.defineProperty(globalThis, '__TAURI_INTERNALS__', {configurable: true, value: {
    invoke: async (command) => command === 'awai_host_info' ? ANDROID_HOST : READY,
  }});
  const report = await readOfflineCapabilityReport();
  assert.equal(report.capabilities['local-inference-handoff'], 'offline-available');
});

test('missing or unreadable host degrades to unverified, never available', () => {
  for (const host of [null, undefined, 'x', 42, {}, {schema: 'other.v9'}, {...ANDROID_HOST, schema: 'other.v9'}]) {
    const c = offlineCapabilityReport({host, web: WEB_CAPS}).capabilities;
    for (const k of ['nixos-services', 'local-inference', 'local-inference-handoff',
                     'host-filesystem', 'external-operations'])
      assert.equal(c[k], 'unverified', `${k} host=${JSON.stringify(host)}`);
    // Web-side verified values are unaffected by a missing host report.
    assert.equal(c['local-state'], 'offline-available');
  }
});

test('missing web capabilities degrade to unverified', () => {
  for (const web of [null, undefined, 'x', [], {localState: 'yes', atomicWrite: 1}]) {
    const c = offlineCapabilityReport({host: ANDROID_HOST, web}).capabilities;
    for (const k of ['local-state', 'atomic-write', 'agenda-projection',
                     'peer-snapshots', 'notifications', 'sync', 'install'])
      assert.equal(c[k], 'unverified', `${k} web=${JSON.stringify(web)}`);
    // Host-side values still classify.
    assert.equal(c['local-inference-handoff'], 'unverified');
    assert.equal(c['external-operations'], 'network-required');
  }
});

test('unknown externalOperations value is unverified, never offline', () => {
  const c = offlineCapabilityReport({host: {...ANDROID_HOST, externalOperations: 'direct-socket'}, web: WEB_CAPS}).capabilities;
  assert.equal(c['external-operations'], 'unverified');
});

test('report is frozen and states stay inside the contract', () => {
  const r = offlineCapabilityReport({host: ANDROID_HOST, web: WEB_CAPS});
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.capabilities));
  for (const s of Object.values(r.capabilities)) assert.ok(OFFLINE_STATES.includes(s), s);
});

test('AWAI-4683: Itonami Android packaging keeps uncompressed JNI and pinned versionCodes', () => {
  const itonamiDir = new URL('../', import.meta.url);
  const murakumoNetConf = JSON.parse(
    fs.readFileSync(new URL('../../murakumo-net/src-tauri/tauri.conf.json', import.meta.url), 'utf8'),
  );
  const itonamiConf = JSON.parse(
    fs.readFileSync(new URL('src-tauri/tauri.conf.json', itonamiDir), 'utf8'),
  );
  const gradle = fs.readFileSync(
    new URL('src-tauri/gen/android/app/build.gradle.kts', itonamiDir),
    'utf8',
  );
  assert.equal(itonamiConf.bundle?.android?.versionCode, 1005);
  assert.equal(murakumoNetConf.bundle?.android?.versionCode, 1000);
  assert.match(gradle, /useLegacyPackaging\s*=\s*false/);
  assert.doesNotMatch(gradle, /useLegacyPackaging\s*=\s*true/);
  const providerJava = fs.readFileSync(
    new URL('src-tauri/gen/android/app/src/main/java/network/itonami/app/ManimaniReadinessProvider.java', itonamiDir),
    'utf8',
  );
  assert.match(providerJava, /catch\s*\(\s*PackageManager\.NameNotFoundException\s*\|\s*RuntimeException\s+unavailable\s*\)/);
  const sdkHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(os.homedir(), 'Library/Android/sdk');
  const androidJar = path.join(sdkHome, 'platforms/android-37.0/android.jar');
  if (fs.existsSync(androidJar)) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'itonami-readiness-'));
    try {
      const javaDir = path.join(fileURLToPath(itonamiDir), 'src-tauri/gen/android/app/src/main/java/network/itonami/app');
      execFileSync(
        'javac',
        [
          '--release', '8',
          '-cp', androidJar,
          '-d', tmp,
          path.join(javaDir, 'SessionPublishers.java'),
          path.join(javaDir, 'ManimaniReadinessProvider.java'),
        ],
        {encoding: 'utf8'},
      );
    } finally {
      fs.rmSync(tmp, {recursive: true, force: true});
    }
  }
});

test('AWAI-4477: Itonami EscDoubleTapPolicy, package visibility, and key-filter capabilities', () => {
  const androidMain = new URL('../src-tauri/gen/android/app/src/main/', import.meta.url);
  const manifest = fs.readFileSync(new URL('AndroidManifest.xml', androidMain), 'utf8');
  const a11yXml = fs.readFileSync(new URL('res/xml/screen_navigation.xml', androidMain), 'utf8');
  assert.match(manifest, /<package\s+android:name="network\.awai\.agentaccess"\s*\/>/);
  assert.match(manifest, /network\.awai\.agentaccess\.action\.ESC_X2_STOP/);
  assert.match(a11yXml, /flagRequestFilterKeyEvents/);
  assert.match(a11yXml, /android:canRequestFilterKeyEvents="true"/);

  const policyJava = fileURLToPath(new URL('java/network/itonami/app/EscDoubleTapPolicy.java', androidMain));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'itonami-esc-policy-'));
  try {
    const testSrc = path.join(tmp, 'EscDoubleTapPolicyJvmTest.java');
    fs.writeFileSync(
      testSrc,
      [
        'package network.itonami.app;',
        'public class EscDoubleTapPolicyJvmTest {',
        '  private static void eq(boolean actual, boolean expected, String msg) {',
        '    if (actual != expected) throw new AssertionError(msg + ": expected=" + expected + " actual=" + actual);',
        '  }',
        '  public static void main(String[] args) {',
        '    EscDoubleTapPolicy p = new EscDoubleTapPolicy();',
        '    eq(p.onKeyEvent(0, 111, 0, 1000L), false, "single Esc");',
        '    eq(p.onKeyEvent(1, 111, 0, 1050L), false, "ACTION_UP ignored");',
        '    eq(p.onKeyEvent(0, 111, 1, 1100L), false, "auto-repeat ignored");',
        '    eq(p.onKeyEvent(0, 111, 0, 1600L), true, "exact 600ms boundary triggers");',
        '    eq(p.onKeyEvent(0, 111, 0, 1700L), false, "resets after trigger");',
        '    eq(p.onKeyEvent(0, 111, 0, 2301L), false, "601ms outside window does not trigger");',
        '    eq(p.onKeyEvent(0, 111, 0, 2600L), true, "fresh window triggers");',
        '    eq(p.onKeyEvent(0, 111, 0, 3000L), false, "first tap");',
        '    eq(p.onKeyEvent(0, 4, 0, 3100L), false, "intervening key resets");',
        '    eq(p.onKeyEvent(0, 111, 0, 3200L), false, "waits for new pair");',
        '    p.reset();',
        '    eq(p.onKeyEvent(0, 111, 0, 3300L), false, "reset clears pending");',
        '    eq(p.onKeyEvent(0, 111, 0, 3200L), false, "non-monotonic does not trigger");',
        '    eq(p.onKeyEvent(0, 111, 0, 3500L), true, "monotonic second tap triggers");',
        '    System.out.println("ESC_POLICY_JVM_OK");',
        '  }',
        '}',
      ].join('\n'),
      'utf8',
    );
    execFileSync('javac', ['--release', '8', '-encoding', 'UTF-8', '-d', tmp, policyJava, testSrc], {encoding: 'utf8'});
    const out = execFileSync('java', ['-cp', tmp, 'network.itonami.app.EscDoubleTapPolicyJvmTest'], {encoding: 'utf8'});
    assert.match(out, /ESC_POLICY_JVM_OK/);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});
