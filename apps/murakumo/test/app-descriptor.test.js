import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { clientRuntimeProblems } from '../../../otehon/shell/vendor/kotoba-client-runtime.js';
import { runtimeFor } from '../client/download-contract.js';
import {
  CANONICAL_BROKER_OP_RE,
  EXPECTED_BROKER_OPERATIONS,
  EXPECTED_PLUGIN_ACTIONS,
  assertMurakumoDescriptor,
  verifyMurakumoDescriptor,
} from '../scripts/verify-app-descriptor.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(testDir, '..');
const repoRoot = path.resolve(appRoot, '../..');
const descriptorPath = path.join(appRoot, 'app-descriptor.json');

function makeFixtureCopy(t) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'murakumo-descriptor-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const appDir = path.join(tmp, 'apps/murakumo');
  const brokerDir = path.join(tmp, 'packages/awai-inference-broker');
  const copyRel = (srcRoot, dstRoot, rel) => {
    cpSync(path.join(srcRoot, rel), path.join(dstRoot, rel), { recursive: true });
  };
  for (const rel of [
    'app-descriptor.json',
    'client/index.html',
    'client/app.js',
    'dist/app-descriptor.json',
    'dist/descriptor.json',
    'dist/index.html',
    'dist/role.js',
    'dist/devices.js',
    'dist/disclosures.js',
    'src-tauri/tauri.conf.json',
    'src-tauri/src/lib.rs',
    'src-tauri/gen/android/app/build.gradle.kts',
    'src-tauri/gen/android/app/src/main/AndroidManifest.xml',
    'src-tauri/gen/android/app/src/main/java/network/awai/murakumo/InferencePlugin.kt',
    'src-tauri/gen/android/app/src/main/java/network/awai/murakumo/InferenceStatusProvider.kt',
    'src-tauri/gen/android/app/src/main/java/network/awai/murakumo/BinderBrokerBridge.kt',
  ]) {
    copyRel(appRoot, appDir, rel);
  }
  for (const rel of [
    'android/AndroidManifest.xml',
    'android/aidl/network/awai/inference/broker/IAwaiInferenceBroker.aidl',
    'android/src/network/awai/inference/broker/InferenceOperation.java',
    'android/src/network/awai/inference/broker/android/AwaiInferenceBrokerService.java',
  ]) {
    copyRel(path.join(repoRoot, 'packages/awai-inference-broker'), brokerDir, rel);
  }
  return { repoRoot: tmp, appDir, brokerDir };
}

test('apps/murakumo/app-descriptor.json exists, conforms to closed-world schema, keeps operations: [], and adds zero VM metadata', () => {
  const raw = readFileSync(descriptorPath, 'utf8');
  const descriptor = JSON.parse(raw);
  const expected = { ...runtimeFor({ models: [] }), operations: [] };

  assert.deepEqual(descriptor, expected);
  assert.deepEqual(clientRuntimeProblems(descriptor, [], 'https://tauri.localhost'), []);
  assert.deepEqual(clientRuntimeProblems(descriptor, [], []), []);
  assert.equal(descriptor.schema, 'kotoba.app.client-runtime.v1');
  assert.equal(descriptor.target, 'browser');
  assert.equal(descriptor.profile, 'trusted-page-v1');
  assert.equal(descriptor.entry, 'index.html');
  assert.deepEqual(descriptor['local-state'], {
    adapter: 'memory',
    schema: 'awai.murakumo.view.v1',
    version: 1,
  });
  assert.deepEqual(descriptor.workers, []);
  assert.deepEqual(descriptor.operations, []);
  assert.deepEqual(Object.keys(descriptor).sort(), [
    'entry',
    'local-state',
    'operations',
    'profile',
    'schema',
    'target',
    'workers',
  ]);
});

test('Murakumo descriptor, shipping dist bundle, host IPC operations, and Broker operation scopes match 1:1', () => {
  const result = assertMurakumoDescriptor({ repoRoot, checkDist: true });
  assert.equal(result.ok, true);
  assert.deepEqual(result.failures, []);
  assert.match(result.descriptorSha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(result.hostActions, [...EXPECTED_PLUGIN_ACTIONS]);
  assert.deepEqual(result.brokerOperations, { ...EXPECTED_BROKER_OPERATIONS });
  for (const wireOp of Object.values(result.brokerOperations)) {
    assert.match(wireOp, CANONICAL_BROKER_OP_RE);
    assert.ok(!wireOp.includes('-'));
  }

  const distAppDesc = JSON.parse(readFileSync(path.join(appRoot, 'dist/app-descriptor.json'), 'utf8'));
  const distDesc = JSON.parse(readFileSync(path.join(appRoot, 'dist/descriptor.json'), 'utf8'));
  assert.deepEqual(distAppDesc, result.descriptor);
  assert.deepEqual(distDesc, result.descriptor);
});

test('missing app-descriptor.json fails closed (G1 FAIL)', (t) => {
  const fx = makeFixtureCopy(t);
  unlinkSync(path.join(fx.appDir, 'app-descriptor.json'));
  const res = verifyMurakumoDescriptor({ ...fx, checkDist: true });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.includes('app-descriptor.json: missing')), res.failures.join('\n'));
  assert.throws(() => assertMurakumoDescriptor({ ...fx, checkDist: true }), /G1 FAIL/);
});

test('VM metadata added to closed client-runtime.v1 descriptor fails closed', (t) => {
  const fx = makeFixtureCopy(t);
  const descPath = path.join(fx.appDir, 'app-descriptor.json');
  const mutated = {
    ...JSON.parse(readFileSync(descPath, 'utf8')),
    vm: { instanceId: 'awai-vm-1', accelerator: 'Goldfish GFXStream (Apple M4)' },
  };
  writeFileSync(descPath, JSON.stringify(mutated, null, 2) + '\n');
  const res = verifyMurakumoDescriptor({ ...fx, checkDist: false });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.includes('VM metadata forbidden')), res.failures.join('\n'));
  assert.ok(res.failures.some((f) => f.includes('clientRuntimeProblems')), res.failures.join('\n'));
});

test('non-empty external operations in offline Murakumo descriptor fails closed', (t) => {
  const fx = makeFixtureCopy(t);
  const descPath = path.join(fx.appDir, 'app-descriptor.json');
  const mutated = {
    ...JSON.parse(readFileSync(descPath, 'utf8')),
    operations: [
      {
        capability: 'awai.murakumo.unexpected',
        service: 'example',
        operation: 'prompt.send',
        consent: 'each-operation',
        'data-categories': ['prompt'],
        endpoint: { origin: 'https://example.invalid', method: 'POST', path: '/v1/run' },
      },
    ],
  };
  writeFileSync(descPath, JSON.stringify(mutated, null, 2) + '\n');
  const res = verifyMurakumoDescriptor({ ...fx, checkDist: false });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.includes('operations: []')), res.failures.join('\n'));
});

test('drifted shipping dist bundle fails closed', (t) => {
  const fx = makeFixtureCopy(t);
  const distDescPath = path.join(fx.appDir, 'dist/descriptor.json');
  const drifted = { ...JSON.parse(readFileSync(distDescPath, 'utf8')), entry: 'other.html' };
  writeFileSync(distDescPath, JSON.stringify(drifted, null, 2) + '\n');
  const res = verifyMurakumoDescriptor({ ...fx, checkDist: true });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.includes('dist/descriptor.json: drifted')), res.failures.join('\n'));
});

test('host IPC operation drift between UI and InferencePlugin fails closed', (t) => {
  const fx = makeFixtureCopy(t);
  const appJsPath = path.join(fx.appDir, 'client/app.js');
  writeFileSync(appJsPath, readFileSync(appJsPath, 'utf8') + "\nvoid invoke({action:'undeclared-op'});\n");
  const res = verifyMurakumoDescriptor({ ...fx, checkDist: true });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.includes('undeclared-op')), res.failures.join('\n'));
});

test('Broker operation scope drift between InferenceOperation.java and BinderBrokerBridge.kt fails closed', (t) => {
  const fx = makeFixtureCopy(t);
  const opJavaPath = path.join(
    fx.brokerDir,
    'android/src/network/awai/inference/broker/InferenceOperation.java',
  );
  const mutated = readFileSync(opJavaPath, 'utf8').replace(
    'GENERATE("inference.generate");',
    'GENERATE("inference.generate"),\n    ADMIN_SHELL("inference.admin-shell");',
  );
  writeFileSync(opJavaPath, mutated);
  const res = verifyMurakumoDescriptor({ ...fx, checkDist: true });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.includes('InferenceOperation.java: broker operation scope drift')), res.failures.join('\n'));
  assert.ok(res.failures.some((f) => f.includes('non-canonical broker wire operation')), res.failures.join('\n'));
  assert.ok(res.failures.some((f) => f.includes('BinderBrokerBridge.kt: broker operation references drift')), res.failures.join('\n'));
});

test('apps/murakumo/scripts/build.mjs wires fail-closed app-descriptor verification and dist staging', () => {
  const buildSrc = readFileSync(path.join(appRoot, 'scripts/build.mjs'), 'utf8');
  assert.ok(buildSrc.includes('verify-app-descriptor.js'));
  assert.ok(buildSrc.includes('assertMurakumoDescriptor'));
  assert.ok(buildSrc.includes('app-descriptor.json'));
});
