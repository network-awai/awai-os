/** Awai Shell host v1. Local storage is app-scoped; no remote or OS command authority. */
export const API = 'awai.shell.host.v1';
export const WORKTREES_READ = Object.freeze({
  schema: 'awai.shell.worktrees.read.v0.1.1',
  operation: 'worktrees.read',
  binding: 'yataverse.worktrees.loopback.8788.v1',
});
const worktreesMounts = new WeakSet();
const consentLifetimeMs = 30_000;
const sha256 = /^[a-f0-9]{64}$/;
const limit = 131072;
export class HostError extends Error { constructor(code){super(code);this.code=code;} }
const fail = code => { throw new HostError(code); };

/** @typedef {{worktreeId: string, path: string, branch: string|null, headSha: string|null, active: boolean|null}} Worktree */
/** @typedef {{worktrees: Worktree[], hasMore: boolean}} WorktreePage */
/** @typedef {typeof WORKTREES_READ} WorktreesDeclaration */
/** @typedef {{descriptorSha256: string, runtimeSha256: string, adapterSha256: string}} WorktreesCandidate */
/** @typedef {{supportsRead(): boolean, readWorktrees(): Promise<WorktreePage>}} WorktreesMount */
/**
 * Trusted host only. Supply the existing each-operation confirmation bridge and
 * verified candidate metadata from the host's loader. Keep the controller and
 * native adapter outside the guest. The mount facade is the session boundary.
 * @param {{confirmEachOperation: (details: object, signal: AbortSignal) => Promise<boolean>}} options
 */
export function createWorktreesHost({confirmEachOperation} = {}) {
  let current;
  let pending;

  function close() {
    current = undefined;
    pending?.controller.abort();
  }

  /**
   * Replaces the current session/mount. Digests refer to already verified bytes.
   * @param {{candidate: WorktreesCandidate, descriptor: {sha256: string, worktrees: WorktreesDeclaration}, runtime: {sha256: string, worktrees: WorktreesDeclaration}, adapter: {sha256: string, binding: string, readWorktrees(): Promise<WorktreePage>}}} registration
   * @returns {WorktreesMount}
   */
  function mount({candidate, descriptor, runtime, adapter} = {}) {
    close();
    const pins = Object.freeze({
      descriptorSha256: candidate?.descriptorSha256,
      runtimeSha256: candidate?.runtimeSha256,
      adapterSha256: candidate?.adapterSha256,
    });
    const declarationEntries = Object.entries(WORKTREES_READ);
    const declaresRead = value => value && Object.keys(value).length === declarationEntries.length &&
      declarationEntries.every(([key, expected]) => Object.hasOwn(value, key) && value[key] === expected);
    const dispatch = typeof confirmEachOperation === 'function' &&
      Object.values(pins).every(value => typeof value === 'string' && sha256.test(value)) &&
      descriptor?.sha256 === pins.descriptorSha256 && declaresRead(descriptor.worktrees) &&
      runtime?.sha256 === pins.runtimeSha256 && declaresRead(runtime.worktrees) &&
      adapter?.sha256 === pins.adapterSha256 && adapter.binding === WORKTREES_READ.binding &&
      typeof adapter.readWorktrees === 'function' ? adapter.readWorktrees.bind(adapter) : null;
    const scope = Object.freeze({pins, dispatch});
    current = scope;
    const supportsRead = () => current === scope && scope.dispatch !== null;

    async function readWorktrees(...args) {
      if (args.length) fail('invalid-worktrees-arguments');
      if (!supportsRead()) fail('unsupported-operation');
      if (pending) fail('worktrees-busy');

      const controller = new AbortController();
      const request = {scope, controller, expiresAt: performance.now() + consentLifetimeMs};
      pending = request;
      const expired = () => performance.now() >= request.expiresAt;
      const timer = setTimeout(() => controller.abort('expired'), consentLifetimeMs);
      const cancelled = new Promise(resolve => {
        controller.signal.addEventListener('abort', () => resolve(false), {once: true});
      });

      try {
        const details = Object.freeze({
          ...WORKTREES_READ,
          consent: 'each-operation',
          frequency: 'one-time',
          target: 'Yataverse resident on this device (127.0.0.1:8788, v1)',
          purpose: 'List Git worktrees',
          dataCategories: Object.freeze(['Git worktree read query', 'Native resident authentication']),
        });
        let approved;
        try {
          approved = await Promise.race([confirmEachOperation(details, controller.signal), cancelled]);
        } catch {
          fail('worktrees-consent-unavailable');
        }
        if (controller.signal.reason === 'expired' || expired()) fail('worktrees-consent-expired');
        if (pending !== request || current !== request.scope || controller.signal.aborted) {
          fail('worktrees-consent-cancelled');
        }
        if (approved !== true) fail('worktrees-consent-denied');

        // This one continuation consumes the approval. Keep the slot until the
        // native read settles so another request cannot overlap the dispatch.
        clearTimeout(timer);
        try {
          const page = await request.scope.dispatch();
          if (current === request.scope) return page;
        } catch {
          fail('worktrees-read-unavailable');
        }
        fail('worktrees-consent-cancelled');
      } finally {
        clearTimeout(timer);
        pending = undefined;
      }
    }

    const facade = Object.freeze({supportsRead, readWorktrees});
    worktreesMounts.add(facade);
    return facade;
  }

  return Object.freeze({mount, close});
}

function bounded(value){let raw;try{raw=JSON.stringify(value);}catch{fail('invalid-data');}if(typeof raw!=='string'||new TextEncoder().encode(raw).length>limit)fail('data-too-large');return raw;}
function envelope(raw){let v;try{v=JSON.parse(raw);}catch{fail('unreadable-state');}if(v?.schema!==API||!Number.isSafeInteger(v.revision)||v.revision<1||!Object.hasOwn(v,'data'))fail('unreadable-state');bounded(v);return v;}
export function createHost({appId,storage=globalThis.localStorage,locks=globalThis.navigator?.locks,native=globalThis.__TAURI__?.core,worktreesMount,runtime}={}){
  // runtime 'mcp-apps': the same app UI inside an MCP Apps host, with storage and locks backed by the Itonami MCP app (AWAI-4390).
  if(runtime!==undefined&&runtime!=='mcp-apps')fail('invalid-runtime');
  if(!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(appId||''))fail('invalid-app-id');
  const key=API+':'+appId, lock='awai-state:'+appId;let agendaProjection=false,peerSnapshots=false;
  const worktrees = worktreesMounts.has(worktreesMount) ? worktreesMount : null;
  async function read(){let raw;try{raw=storage.getItem(key);}catch{fail('storage-unavailable');}return raw===null?{schema:API,revision:0,data:null}:envelope(raw);}
  return Object.freeze({
    info:()=>Object.freeze({schema:API,appId,runtime:native?'tauri-v3':(runtime??'web'),capabilities:Object.freeze({localState:true,atomicWrite:!!locks?.request,agendaProjection,peerSnapshots,worktreesRead:worktrees?.supportsRead() ?? false,notifications:false,sync:false,install:false})}),
    read,
    async initialize(){if(native){const info=await native.invoke('awai_host_info');if(info?.schema!==API)fail('host-version-mismatch');agendaProjection=info.agendaProjection===true;peerSnapshots=info.peerHost==='awai.shell.peer.v1';}} ,
    async write({expectedRevision,data}){
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0)fail('invalid-revision');
      bounded(data);if(!locks?.request)fail('atomic-write-unavailable');
      return locks.request(lock,async()=>{
        const current=await read();if(current.revision!==expectedRevision)fail('state-conflict');
        if(expectedRevision>=Number.MAX_SAFE_INTEGER)fail('revision-exhausted');
        const next={schema:API,revision:expectedRevision+1,data};const raw=bounded(next);
        try{storage.setItem(key,raw);}catch{fail('storage-unavailable');}return next;
      });
    },
    async legacyAgenda(){if(!native)return null;return native.invoke('awai_legacy_agenda');},
    async projectAgenda(events){if(!native)return;bounded(events);return native.invoke('awai_project_agenda',{events});},
    async readWorktrees(...args) {
      if (!worktrees) fail('unsupported-operation');
      return worktrees.readWorktrees(...args);
    },
    async perform(){fail('unsupported-operation');}
  });
}
