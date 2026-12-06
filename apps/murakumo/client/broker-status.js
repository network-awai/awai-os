// Truthful GPU / execution-engine status mapping for Murakumo's normal entrypoint (AWAI-4309 v0.2).
// Never fabricates GPU availability when the authenticated in-VM Binder broker is absent,
// refuses any remote/cloud flag, and never fabricates unmeasured GPU utilization percentages.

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
