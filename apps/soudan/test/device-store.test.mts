import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryStorage} from '../src/storage.ts';
import {createDeviceStore} from '../src/device-store.ts';

const ENTRY = 'awai.shell.host.v1:network.itonami.soudan';

// A device: localStorage and Web Locks outlive each page load, the app's store does not.
function device() {
  const localStorage = createMemoryStorage();
  const locks = {request: async (_name: string, run: () => Promise<unknown>) => run()};
  return {localStorage, open: async () => {
    const app = createDeviceStore({win: {localStorage, navigator: {locks}}, locale: 'ja'});
    await app.load();
    return app;
  }};
}
type App = Awaited<ReturnType<ReturnType<typeof device>['open']>>;
const edit = (app: App, summary: string) => app.store.execute('soudan.draft.update',
  {id: app.store.getActiveDraft().id, patch: {summary}}, {actor: {kind: 'human'}});

test('a saved draft survives a reload and can be saved again', async () => {
  const {open, localStorage} = device();
  const first = await open();
  assert.equal((await edit(first, '保存した概要')).ok, true);
  assert.match(localStorage.getItem(ENTRY)!, /保存した概要/);

  const second = await open();
  assert.equal(second.store.getActiveDraft().draft.summary, '保存した概要');
  assert.equal((await second.store.listAudit()).data.length, 1);
  assert.equal((await edit(second, '二度目')).ok, true);
  assert.equal((await open()).store.getActiveDraft().draft.summary, '二度目');
});

test('a draft saved by the app before the OSDK move loads', async () => {
  const {open, localStorage} = device();
  localStorage.setItem(ENTRY, JSON.stringify({schema: 'awai.shell.host.v1', revision: 7, data: {
    schema: 'itonami.soudan.state.v2', activeDraftId: 'draft-2', audit: [],
    drafts: [{id: 'draft-2', title: '前の下書き', createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z',
      draft: {jurisdiction: 'JPN', category: 'money', summary: '以前の版で書いた概要'}}],
  }}));
  const app = await open();
  assert.equal(app.store.getActiveDraft().title, '前の下書き');
  assert.equal(app.store.getActiveDraft().draft.summary, '以前の版で書いた概要');
  assert.equal((await edit(app, '続き')).ok, true);
  assert.equal(JSON.parse(localStorage.getItem(ENTRY)!).revision, 8);
});

test('a second tab that saved first is reported as a conflict, not overwritten', async () => {
  const {open} = device();
  const a = await open(), b = await open();
  assert.equal((await edit(a, 'A')).ok, true);
  const res = await edit(b, 'B');
  assert.equal(res.ok, false);
  assert.equal((await open()).store.getActiveDraft().draft.summary, 'A');
});
