import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
 describeGpuEngine,
 describeLoadedSummary,
 describeThisDeviceCard,
 selectGenerationRoute,
 describeGenerationEngine,
 describeBrokerError,
 describeOutcome,
 invalidateBrokerStatus,
 reconcileBrokerStatus,
 createBrokerStatusController,
} from '../client/broker-status.js';

const enLabels = {
 noModel: 'No model loaded',
 loadedDetail: 'ctx {context} · {state} · since {since}',
 state: { idle: 'idle', busy: 'generating', loading: 'loading', unknown: 'state shown in Murakumo' },
};
const jaLabels = {
 noModel: '読み込み中のモデルなし',
 loadedDetail: 'ctx {context} · {state} · {since} から',
 state: { idle: '待機中', busy: '生成中', loading: '読み込み中', unknown: '状態は Murakumo で確認' },
};
const fakeTimeFmt = { format: () => '12:00' };

test('broker-connected GPU status displays truthful In-VM Vulkan engine (EN + JA)', () => {
 const status = {
  engine: 'in-vm-ollama-vulkan-qa',
  loaded: false,
  broker: {
   available: true,
   connected: true,
   remote: false,
   transport: 'android-binder',
   backend: 'in-vm-ollama-vulkan-qa',
   accelerator: 'In-VM Vulkan (Apple M4 via Binder)',
   allowedModels: ['gemma3-4b-local'],
  },
 };
 const en = describeGpuEngine(status, 'en');
 assert.equal(en.active, true);
 assert.equal(en.remote, false);
 assert.equal(en.transport, 'android-binder');
 assert.equal(en.text, 'In-VM Vulkan (Apple M4 via Binder)');
 assert.doesNotMatch(en.text, /Unknown/i);
 assert.deepEqual(en.models, ['gemma3-4b-local']);

 const ja = describeGpuEngine(status, 'ja');
 assert.equal(ja.active, true);
 assert.match(ja.text, /VM 内 Vulkan/);
 assert.match(ja.text, /Apple M4 via Binder/);

 const loadedEn = describeLoadedSummary(null, status, [], 'en', enLabels, fakeTimeFmt);
 assert.match(loadedEn.name, /In-VM Vulkan ready/);
 assert.match(loadedEn.name, /gemma3-4b-local/);
 assert.match(loadedEn.detail, /Authenticated Binder/);

 const loadedJa = describeLoadedSummary(null, status, [], 'ja', jaLabels, fakeTimeFmt);
 assert.match(loadedJa.name, /VM 内 Vulkan 接続済み/);
 assert.match(loadedJa.detail, /認証済み Binder/);
});

test('broker-connected without accelerator label still shows backend via Binder truthfully', () => {
 const status = {
  broker: {
   available: true,
   connected: true,
   remote: false,
   transport: 'android-binder',
   backend: 'in-vm-ollama-vulkan',
   accelerator: '',
   allowedModels: [],
  },
 };
 const en = describeGpuEngine(status, 'en');
 assert.equal(en.active, true);
 assert.equal(en.text, 'In-VM Vulkan (in-vm-ollama-vulkan via Binder)');
});

test('broker-unavailable falls back honestly to Local CPU engine (never faking GPU or cloud)', () => {
 for (const status of [
  null,
  {},
  { broker: { available: false, connected: false, remote: false, reason: 'broker-unavailable' } },
 ]) {
  const en = describeGpuEngine(status, 'en');
  assert.equal(en.active, false);
  assert.equal(en.remote, false);
  assert.equal(en.text, 'Local CPU engine (Broker unavailable)');
  assert.equal(en.backend, 'llama.cpp-cpu');

  const ja = describeGpuEngine(status, 'ja');
  assert.equal(ja.active, false);
  assert.equal(ja.text, 'ローカル CPU エンジン（ブローカー未接続）');
 }
});

test('broker-connected with unreachable in-VM runtime reports runtime unavailable honestly', () => {
 const status = {
  broker: {
   available: false,
   connected: true,
   remote: false,
   transport: 'android-binder',
   backend: 'in-vm-ollama-vulkan',
   reason: 'runtime-unavailable',
  },
 };
 const en = describeGpuEngine(status, 'en');
 assert.equal(en.active, false);
 assert.equal(en.connected, true);
 assert.equal(en.text, 'Local CPU engine (In-VM Vulkan runtime unavailable)');
});

test('spoofed remote=true broker status is rejected fail-closed', () => {
 const spoofed = {
  broker: {
   available: true,
   connected: true,
   remote: true,
   backend: 'cloud-spoof',
   accelerator: 'Cloud GPU',
  },
 };
 const en = describeGpuEngine(spoofed, 'en');
 assert.equal(en.active, false);
 assert.equal(en.remote, false);
 assert.equal(en.text, 'Local CPU engine (Broker unavailable)');
});

test('app.css enforces 1280x800 landscape scroll reachability and bottom clearance', () => {
 const css = fs.readFileSync(new URL('../client/app.css', import.meta.url), 'utf8');
 assert.match(css, /overflow-y:\s*auto/);
 assert.match(css, /scroll-padding-bottom:/);
 assert.match(css, /@media\s*\(min-width:\s*761px\)\s*and\s*\(max-height:\s*860px\)/);
 assert.match(css, /padding-block-end:\s*max\(/);
 assert.match(css, /\.track\.active/);
 assert.match(css, /\.result-engine/);
});

test('selectGenerationRoute prefers loaded local model, else authenticated Binder broker, else fail-closed', () => {
 const localLoaded = {
  loaded: true,
  loadedModel: 'qwen3-0.6b-q8_0',
  broker: {
   available: true,
   connected: true,
   remote: false,
   allowedModels: ['gemma3-4b-local'],
  },
 };
 const localPlan = selectGenerationRoute(localLoaded, 'en');
 assert.equal(localPlan.route, 'local');
 assert.equal(localPlan.model, 'qwen3-0.6b-q8_0');

 const brokerReady = {
  loaded: false,
  broker: {
   available: true,
   connected: true,
   remote: false,
   backend: 'in-vm-ollama-vulkan-qa',
   accelerator: 'In-VM Vulkan (Apple M4 via Binder)',
   allowedModels: ['gemma3-4b-local'],
  },
 };
 const brokerPlan = selectGenerationRoute(brokerReady, 'en');
 assert.equal(brokerPlan.route, 'broker');
 assert.equal(brokerPlan.model, 'gemma3-4b-local');

 const brokerDown = {
  loaded: false,
  broker: {
   available: false,
   connected: false,
   remote: false,
   reason: 'broker-unavailable',
  },
 };
 const downPlan = selectGenerationRoute(brokerDown, 'en');
 assert.equal(downPlan.route, 'broker-unavailable');
 assert.equal(downPlan.reason, 'broker-unavailable');

 const spoofedRemote = {
  loaded: false,
  broker: {
   available: true,
   connected: true,
   remote: true,
   allowedModels: ['cloud-model'],
  },
 };
 const spoofPlan = selectGenerationRoute(spoofedRemote, 'en');
 assert.equal(spoofPlan.route, 'broker-unavailable');
 assert.equal(spoofPlan.model, '');
});

test('describeGenerationEngine renders truthful In-VM Vulkan Binder badge (EN + JA) and rejects remote spoof', () => {
 const status = {
  broker: {
   available: true,
   connected: true,
   remote: false,
   accelerator: 'In-VM Vulkan (Apple M4 via Binder)',
  },
 };
 const binderResult = {
  text: 'hello',
  engine: 'in-vm-ollama-vulkan-qa',
  accelerator: 'In-VM Vulkan (Apple M4 via Binder)',
  transport: 'android-binder',
  remote: false,
 };
 assert.equal(
  describeGenerationEngine(binderResult, status, 'en'),
  'Generated via In-VM Vulkan (Apple M4 via Binder)'
 );
 assert.match(
  describeGenerationEngine(binderResult, status, 'ja'),
  /VM 内 Vulkan で生成 · In-VM Vulkan \(Apple M4 via Binder\)/
 );

 const binderNoAccel = {
  text: 'hello',
  engine: 'in-vm-ollama-vulkan',
  accelerator: '',
  transport: 'android-binder',
  remote: false,
 };
 assert.equal(
  describeGenerationEngine(binderNoAccel, null, 'en'),
  'Generated via In-VM Vulkan (in-vm-ollama-vulkan via Binder)'
 );

 const cpuResult = { text: 'hello', engine: 'llama.cpp' };
 assert.equal(
  describeGenerationEngine(cpuResult, null, 'en'),
  'Generated via Local CPU engine (llama.cpp)'
 );
 assert.match(describeGenerationEngine(cpuResult, null, 'ja'), /ローカル CPU エンジン/);

 assert.equal(
  describeGenerationEngine({ ...binderResult, remote: true }, status, 'en'),
  ''
 );
});

test('describeBrokerError maps all AWAI-4309 refusal codes honestly (EN + JA) and hides unknown raw traces', () => {
 const codes = [
  ['broker-unavailable', /Broker unavailable/, /ブローカー未接続/],
  ['runtime-unavailable', /runtime unavailable/i, /ランタイム未接続/],
  ['RUNTIME_UNAVAILABLE', /runtime unavailable/i, /ランタイム未接続/],
  ['broker-consent-required', /Consent required/, /許可が必要/],
  ['CONSENT_REQUIRED', /Consent required/, /許可が必要/],
  ['broker-session-expired', /VM session expired/, /VM セッション/],
  ['SESSION_EXPIRED', /VM session expired/, /VM セッション/],
  ['caller-denied', /not authorized/i, /呼び出し元の認証/],
  ['UNAUTHORIZED_CALLER', /not authorized/i, /呼び出し元の認証/],
  ['model-not-allowed', /pinned allowlist/i, /許可リスト/],
  ['MODEL_NOT_ALLOWED', /pinned allowlist/i, /許可リスト/],
 ];
 for (const [code, enRe, jaRe] of codes) {
  assert.match(describeBrokerError(code, 'en'), enRe, `en:${code}`);
  assert.match(describeBrokerError(code, 'ja'), jaRe, `ja:${code}`);
 }
 assert.equal(describeBrokerError('java.lang.SecurityException: secret stack trace', 'en'), null);
 assert.equal(describeBrokerError('secret-prompt-leak', 'ja'), null);
});

test('consent activity resume re-verification succeeds: GPU stays In-VM Vulkan on both panels and never flashes Unknown', async () => {
 const verifiedStatus = {
  engine: 'in-vm-ollama-vulkan',
  loaded: false,
  broker: {
   available: true,
   connected: true,
   remote: false,
   transport: 'android-binder',
   backend: 'in-vm-ollama-vulkan',
   accelerator: 'In-VM Vulkan (Ollama · Apple M4 via Binder)',
   allowedModels: ['gemma3-4b-local'],
  },
 };
 let probeCount = 0;
 const observedTexts = [];
 const controller = createBrokerStatusController({
  initialStatus: verifiedStatus,
  probeStatus: async () => {
   probeCount += 1;
   // Simulate async Binder round-trip on Activity resume.
   await new Promise(resolve => setTimeout(resolve, 5));
   return verifiedStatus;
  },
  onUpdate: next => {
   observedTexts.push(describeGpuEngine(next, 'en').text);
  },
 });

 // Before probe settles, current status must still reflect verified GPU (no flash to Unknown).
 const duringProbe = describeGpuEngine(controller.getStatus(), 'en');
 assert.equal(duringProbe.active, true);
 assert.doesNotMatch(duringProbe.text, /Unknown/i);

 const resumed = await controller.verifyLive();
 assert.equal(probeCount, 1, 'resume must perform a live broker probe instead of blindly reusing cache');
 const gpu = describeGpuEngine(resumed, 'en');
 assert.equal(gpu.active, true);
 assert.equal(gpu.text, 'In-VM Vulkan (Ollama · Apple M4 via Binder)');
 assert.doesNotMatch(gpu.text, /Unknown/i);

 // Both This device panel and All devices -> This device card show In-VM Vulkan (never Unknown).
 const card = describeThisDeviceCard(null, resumed, [], 'en', enLabels, fakeTimeFmt);
 assert.equal(card.gpu.active, true);
 assert.equal(card.gpu.text, 'In-VM Vulkan (Ollama · Apple M4 via Binder)');
 assert.match(card.loaded.name, /In-VM Vulkan ready · gemma3-4b-local/);
 assert.deepEqual(observedTexts, ['In-VM Vulkan (Ollama · Apple M4 via Binder)']);
});

test('broker disconnect or failed resume probe immediately invalidates GPU to Local CPU engine (Broker unavailable)', async () => {
 const verifiedStatus = {
  engine: 'in-vm-ollama-vulkan',
  loaded: false,
  broker: {
   available: true,
   connected: true,
   remote: false,
   transport: 'android-binder',
   backend: 'in-vm-ollama-vulkan',
   accelerator: 'In-VM Vulkan (Ollama · Apple M4 via Binder)',
   allowedModels: ['gemma3-4b-local'],
  },
 };

 // Case 1: Immediate disconnect invalidation (onServiceDisconnected / onBindingDied)
 // also supersedes an in-flight positive probe so stale GPU state can never resurrect.
 let resolveInFlight;
 const updates = [];
 const controller = createBrokerStatusController({
  initialStatus: verifiedStatus,
  probeStatus: () => new Promise(resolve => { resolveInFlight = resolve; }),
  onUpdate: next => updates.push(describeGpuEngine(next, 'en')),
 });

 const pendingProbe = controller.verifyLive();
 const invalidated = controller.invalidateDisconnected('broker-unavailable');
 const gpuAfterDisconnect = describeGpuEngine(invalidated, 'en');
 assert.equal(gpuAfterDisconnect.active, false);
 assert.equal(gpuAfterDisconnect.connected, false);
 assert.equal(gpuAfterDisconnect.text, 'Local CPU engine (Broker unavailable)');
 assert.equal(
  describeThisDeviceCard(null, invalidated, [], 'en', enLabels, fakeTimeFmt).gpu.text,
  'Local CPU engine (Broker unavailable)'
 );

 // Resolve the stale in-flight positive probe after disconnect; state MUST remain invalidated.
 resolveInFlight(verifiedStatus);
 await pendingProbe;
 assert.equal(describeGpuEngine(controller.getStatus(), 'en').active, false);
 assert.equal(describeGpuEngine(controller.getStatus(), 'en').text, 'Local CPU engine (Broker unavailable)');
 assert.equal(updates.length, 1);

 // Case 2: Resume re-verification probe throws (broker dead/disabled) -> immediate invalidation.
 const failController = createBrokerStatusController({
  initialStatus: verifiedStatus,
  probeStatus: async () => { throw new Error('broker-unavailable'); },
  onUpdate: () => {},
 });
 const afterFailedResume = await failController.verifyLive();
 const failGpuEn = describeGpuEngine(afterFailedResume, 'en');
 const failGpuJa = describeGpuEngine(afterFailedResume, 'ja');
 assert.equal(failGpuEn.active, false);
 assert.equal(failGpuEn.text, 'Local CPU engine (Broker unavailable)');
 assert.equal(failGpuJa.text, 'ローカル CPU エンジン（ブローカー未接続）');

 // Case 3: Pure helpers strip stale GPU claims on null or spoofed remote=true probes.
 assert.equal(
  describeGpuEngine(invalidateBrokerStatus(verifiedStatus), 'en').text,
  'Local CPU engine (Broker unavailable)'
 );
 assert.equal(
  describeGpuEngine(reconcileBrokerStatus(verifiedStatus, null), 'en').text,
  'Local CPU engine (Broker unavailable)'
 );
 assert.equal(
  describeGpuEngine(
   reconcileBrokerStatus(verifiedStatus, { broker: { available: true, connected: true, remote: true } }),
   'en'
  ).text,
  'Local CPU engine (Broker unavailable)'
 );
});

test('going back from the file picker or stopping a generation is a cancel, not an error (JUN-1338)', () => {
 assert.deepEqual(describeOutcome('cancelled', 'import', 'ja'), {
  state: 'cancelled',
  code: 'cancelled',
  text: 'ファイルの選択をやめました。モデルは変更していません。',
 });
 assert.equal(describeOutcome('cancelled', 'import', 'en').text, 'No file was chosen. Your models are unchanged.');
 assert.equal(describeOutcome('cancelled', 'generate', 'ja').text, '生成を止めました。');
 assert.equal(describeOutcome(new Error('cancelled'), 'generate', 'en').state, 'cancelled');
 for (const action of ['load', 'release', undefined]) assert.equal(describeOutcome('cancelled', action, 'en').text, 'Cancelled.');
});

test('a real failure stays an error and keeps its code (JUN-1338)', () => {
 for (const code of ['native-operation-rejected', 'model-import-rejected', 'file-picker-unavailable', 'busy', 'broker-unavailable'])
  assert.deepEqual(describeOutcome(code, 'import', 'ja'), { state: 'error', code, text: null });
 assert.equal(describeOutcome(undefined, 'import', 'en').state, 'error');
});

test('the page shows both rejections through describeOutcome and names the missing picker (JUN-1338)', () => {
 const app = fs.readFileSync(new URL('../client/app.js', import.meta.url), 'utf8');
 assert.match(app, /outcomeOf\(e,request\.action\)/);
 assert.match(app, /outcomeOf\(err,'generate'\)/);
 assert.equal(app.split("'file-picker-unavailable':").length - 1, 2);
});
