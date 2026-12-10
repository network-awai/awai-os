// The standalone Web and Tauri app keeps drafts in the app's own localStorage entry
// (awai.shell.host.v1:network.itonami.soudan), the same entry and format as before the OSDK move.
import {createHost} from '../../../packages/awai-shell/host.js';
import {createSoudanSdkStore} from './sdk-store.ts';
import {createStandaloneSafeHost} from './storage.ts';

export const APP_ID = 'network.itonami.soudan';

export function createDeviceStore({win = globalThis, ...options}: Record<string, any> = {}) {
  const host = createStandaloneSafeHost({createHostFn: createHost, appId: APP_ID, win});
  let revision = 0;
  const store = createSoudanSdkStore({
    ...options,
    onPersist: async nextState => {
      try {
        const saved = await host.write({expectedRevision: revision, data: nextState});
        revision = saved.revision;
        return {ok: true};
      } catch (e) {
        if (e?.code === 'state-conflict') {
          try {
            const latest = await host.read();
            revision = latest.revision;
            return {ok: false, conflict: true, code: 'state-conflict', reloadedState: latest.data};
          } catch {
            return {ok: false, conflict: true, code: 'state-conflict'};
          }
        }
        return {ok: false, conflict: false, code: e?.code ?? 'storage-unavailable'};
      }
    },
  });
  return Object.freeze({
    host, store,
    // Loads what is saved on this device. Throws when the entry cannot be read.
    async load() {
      const saved = await host.read();
      revision = saved.revision;
      store.setState(saved.data);
    },
  });
}
