// Truthful GPU / execution-engine status & generation routing for Murakumo's normal entrypoint (AWAI-4309 v0.2).
// Never fabricates GPU availability when the authenticated in-VM Binder broker is absent,
// refuses any remote/cloud flag, never fabricates unmeasured GPU utilization percentages,
// and never leaks raw internal error traces to the UI.

export function describeGpuEngine(status, lang = 'en') {
 const ja = lang === 'ja';
 const broker = status && typeof status === 'object' ? status.broker : null;
 if (
  broker &&
  broker.available === true &&
  broker.connected === true &&
  broker.remote === false
 ) {
  const backend = typeof broker.backend === 'string' && broker.backend.trim()
   ? broker.backend.trim()
   : 'in-vm-ollama-vulkan';
  const accelerator = typeof broker.accelerator === 'string' && broker.accelerator.trim()
   ? broker.accelerator.trim()
   : '';
  const models = Array.isArray(broker.allowedModels)
   ? broker.allowedModels.filter(m => typeof m === 'string' && m.trim()).map(m => m.trim())
   : [];
  const text = accelerator
   ? (ja ? `VM 内 Vulkan · ${accelerator}` : accelerator)
   : (ja ? `VM 内 Vulkan（${backend} · Binder）` : `In-VM Vulkan (${backend} via Binder)`);
  return {
   active: true,
   connected: true,
   remote: false,
   transport: typeof broker.transport === 'string' && broker.transport ? broker.transport : 'android-binder',
   backend,
   accelerator,
   models,
   reason: '',
   text,
  };
 }

 if (broker && broker.connected === true && broker.remote === false) {
  return {
   active: false,
   connected: true,
   remote: false,
   transport: typeof broker.transport === 'string' && broker.transport ? broker.transport : 'android-binder',
   backend: 'llama.cpp-cpu',
   accelerator: '',
   models: [],
   reason: typeof broker.reason === 'string' && broker.reason ? broker.reason : 'runtime-unavailable',
   text: ja
    ? 'ローカル CPU エンジン（VM 内 Vulkan ランタイム未接続）'
    : 'Local CPU engine (In-VM Vulkan runtime unavailable)',
  };
 }

 return {
  active: false,
  connected: false,
  remote: false,
  transport: 'none',
  backend: 'llama.cpp-cpu',
  accelerator: '',
  models: [],
  reason: typeof broker?.reason === 'string' && broker.reason ? broker.reason : 'broker-unavailable',
  text: ja
   ? 'ローカル CPU エンジン（ブローカー未接続）'
   : 'Local CPU engine (Broker unavailable)',
 };
}

export function describeLoadedSummary(usage, status, catalog, lang, labels, timeFmt) {
 if (usage?.loaded) {
  const label = (catalog || []).find(m => m.id === usage.loaded.model)?.label ?? labels.noModel;
  const detail = labels.loadedDetail
   .replace('{context}', String(usage.loaded.context))
   .replace('{state}', labels.state[usage.loaded.state] ?? '')
   .replace('{since}', timeFmt.format(new Date(usage.loaded['since-ms'])));
  return { name: label, detail };
 }
 const gpu = describeGpuEngine(status, lang);
 if (gpu.active) {
  const ja = lang === 'ja';
  const modelList = gpu.models.join(', ');
  const name = modelList
   ? (ja ? `VM 内 Vulkan 接続済み · ${modelList}` : `In-VM Vulkan ready · ${modelList}`)
   : (ja ? 'VM 内 Vulkan 接続済み' : 'In-VM Vulkan ready');
  const detail = ja
   ? `認証済み Binder · ${gpu.backend}`
   : `Authenticated Binder · ${gpu.backend}`;
  return { name, detail };
 }
 return { name: labels.noModel, detail: '' };
}

/**
 * Selects the execution route for Murakumo's Generate button:
 * - If a local in-process GGUF model is loaded, use the local engine.
 * - Otherwise, if the authenticated Binder broker reports a ready pinned model, route via Binder.
 * - Otherwise, report broker-unavailable (fail-closed, zero implicit cloud fallback).
 */
export function selectGenerationRoute(status, lang = 'en') {
 if (status && status.loaded === true) {
  return {
   route: 'local',
   model: typeof status.loadedModel === 'string' ? status.loadedModel : '',
   reason: '',
  };
 }
 const gpu = describeGpuEngine(status, lang);
 if (gpu.active && gpu.models.length > 0) {
  return {
   route: 'broker',
   model: gpu.models[0],
   reason: '',
   gpu,
  };
 }
 return {
  route: 'broker-unavailable',
  model: '',
  reason: gpu.active ? 'model-not-allowed' : gpu.reason,
  gpu,
 };
}

/**
 * Produces a truthful engine badge for the Result section based on the actual execution result.
 * Refuses remote=true results and never fabricates GPU execution for CPU results.
 */
export function describeGenerationEngine(result, status, lang = 'en') {
 if (!result || typeof result !== 'object' || result.remote === true) {
  return '';
 }
 const ja = lang === 'ja';
 if (result.transport === 'android-binder') {
  const gpu = describeGpuEngine(status, lang);
  const accelerator = typeof result.accelerator === 'string' && result.accelerator.trim()
   ? result.accelerator.trim()
   : gpu.accelerator;
  if (accelerator) {
   return ja
    ? `VM 内 Vulkan で生成 · ${accelerator}`
    : `Generated via ${accelerator}`;
  }
  const engine = typeof result.engine === 'string' && result.engine.trim()
   ? result.engine.trim()
   : 'in-vm-ollama-vulkan';
  return ja
   ? `VM 内 Vulkan（${engine} · Binder）で生成`
   : `Generated via In-VM Vulkan (${engine} via Binder)`;
 }
 if (result.engine === 'llama.cpp') {
  return ja
   ? 'ローカル CPU エンジン（llama.cpp）で生成'
   : 'Generated via Local CPU engine (llama.cpp)';
 }
 return '';
}

const BROKER_ERROR_MESSAGES = {
 en: {
  'broker-unavailable': 'Broker unavailable. No local model is loaded, and cloud fallback is disabled.',
  'runtime-unavailable': 'In-VM Vulkan runtime unavailable. No local model is loaded, and cloud fallback is disabled.',
  'broker-consent-required': 'Consent required. Generation was cancelled and nothing was executed.',
  'broker-session-expired': 'VM session expired. Refresh and try again.',
  'caller-denied': 'Caller not authorized by the inference broker.',
  'model-not-allowed': 'Requested model is not in the broker’s pinned allowlist.',
  'unknown-model': 'Requested model is not available.',
  'model-not-loaded': 'No local model is loaded.',
  'invalid-request': 'Check the prompt and token limit.',
  'empty-result': 'The model returned an empty result. Try again.',
 },
 ja: {
  'broker-unavailable': 'ブローカー未接続のため生成できません。ローカルモデルも未読み込みです（クラウドへの自動切替は行いません）。',
  'runtime-unavailable': 'VM 内 Vulkan ランタイム未接続のため生成できません（クラウドへの自動切替は行いません）。',
  'broker-consent-required': '許可が必要なため生成を中止しました。何も実行していません。',
  'broker-session-expired': 'VM セッションの有効期限が切れました。更新してからもう一度お試しください。',
  'caller-denied': '推論ブローカーにより呼び出し元の認証が拒否されました。',
  'model-not-allowed': '指定されたモデルはブローカーの許可リストに含まれていません。',
  'unknown-model': '指定されたモデルは利用できません。',
  'model-not-loaded': 'ローカルモデルが読み込まれていません。',
  'invalid-request': '入力内容を確認してください。',
  'empty-result': '生成結果が空でした。もう一度お試しください。',
 },
};

const WIRE_TO_LOCAL_CODE = {
 CONSENT_REQUIRED: 'broker-consent-required',
 UNAUTHORIZED_CALLER: 'caller-denied',
 SESSION_EXPIRED: 'broker-session-expired',
 MODEL_NOT_ALLOWED: 'model-not-allowed',
 RUNTIME_UNAVAILABLE: 'runtime-unavailable',
 INVALID_REQUEST: 'invalid-request',
};

/**
 * Maps a fixed native or broker error code to an honest localized user-facing message.
 * Returns null for unrecognized strings so raw internal traces are never shown.
 */
export function describeBrokerError(errorCode, lang = 'en') {
 if (typeof errorCode !== 'string') return null;
 const trimmed = errorCode.trim();
 const canonical = WIRE_TO_LOCAL_CODE[trimmed] ?? trimmed;
 const table = lang === 'ja' ? BROKER_ERROR_MESSAGES.ja : BROKER_ERROR_MESSAGES.en;
 return table[canonical] ?? null;
}
