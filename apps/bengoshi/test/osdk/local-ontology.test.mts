// Runs the local ontology module through the pinned @osdk/client. Needs `pnpm install` and
// `pnpm generate:sdk`, so it is outside the install-free test/*.test.mts of CI (`pnpm test` runs it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { SYNTHETIC_CATALOG_BUNDLE } from '../../src/fixtures.js';
import { PUBLIC_SEARCH_GUIDE_LINKS } from '../../src/legal-notices.js';

const lawyers = SYNTHETIC_CATALOG_BUNDLE.lawyers;
const now = '2026-11-27T00:00:00Z';
const dir = await mkdtemp(join(tmpdir(), 'bengoshi-osdk-'));
await writeFile(join(dir, 'package.json'), '{"type":"module"}');
test.after(() => rm(dir, { recursive: true, force: true }));
async function bundled(entry: string) {
  const outfile = join(dir, entry.replace('.ts', '.js'));
  await build({ entryPoints: [fileURLToPath(new URL(`../../src/${entry}`, import.meta.url))], outfile,
    bundle: true, platform: 'browser', format: 'esm', target: 'es2022' });
  return import(pathToFileURL(outfile).href);
}
const ontology = await bundled('local-ontology.ts');
const { createInProcessFetch, ORIGIN, RID, APP_SCOPE, DEFINITION_DIGEST } = await bundled('in-process-fetch.ts');
const binding = { appScope: APP_SCOPE, rid: RID, digest: DEFINITION_DIGEST };

test('readPublicGuide returns the official guide links, with no network', async t => {
  t.mock.method(globalThis, 'fetch', () => { throw new Error('network'); });
  assert.deepEqual(await ontology.readPublicGuide(), PUBLIC_SEARCH_GUIDE_LINKS.map(item =>
    ({ id: item.id, url: item.url, title: item.title, summary: item.summary, usageSteps: item.usageSteps })));
});

test('searchLawyers filters and keeps a neutral order', async () => {
  for (const sort of ['kana_asc', 'reg_no_asc', 'prefecture_asc']) {
    const found = await ontology.searchLawyers(lawyers, { sort, nowIso: now });
    assert.ok(found.length > 1 && found.every(lawyer => lawyer.synthetic === true), sort);
  }
  const byNumber = (await ontology.searchLawyers(lawyers, { sort: 'reg_no_asc', nowIso: now })).map(l => l.registration_number);
  assert.deepEqual(byNumber, [...byNumber].sort());
  const { prefecture_code: prefectureCode } = lawyers[0];
  const here = await ontology.searchLawyers(lawyers, { prefectureCode, nowIso: now });
  assert.ok(here.length && here.every(lawyer => lawyer.prefecture_code === prefectureCode));
});

test('a record that is not synthetic is never served', async () => {
  const real = { ...lawyers[0], synthetic: false };
  assert.deepEqual(await ontology.searchLawyers([real], { nowIso: now }), []);
  assert.equal(await ontology.findLawyer([real], real.id, now), undefined);
  assert.equal((await ontology.findLawyer(lawyers, lawyers[0].id, now)).registration_number, lawyers[0].registration_number);
});

test('manual actions reach the host, and the contact and conflict actions stay closed', async () => {
  const calls: unknown[] = [];
  const apply = async (name: string, parameters: unknown) => { calls.push([name, parameters]); };
  const actions = ontology.createManualActions(apply);
  await actions.importMemo('{}');
  await actions.exportCompliance('990001');
  assert.deepEqual(calls, [['import-soudan-memo-manual', { packageJson: '{}' }],
    ['export-ad-compliance-record', { registrationNumber: '990001' }]]);

  const local = createInProcessFetch({ binding, token: 't', rows: () => [], apply });
  for (const name of ['open-direct-contact', 'record-conflict-check']) {
    const response = await local(`${ORIGIN}/api/v2/ontologies/${RID}/actions/${name}/apply`, { method: 'POST',
      headers: { authorization: 'Bearer t' }, body: JSON.stringify({ parameters: {}, options: {} }) });
    assert.equal((await response.json()).validation.result, 'INVALID', name);
  }
  assert.equal(calls.length, 2);
});

test('a request outside the allowlist is refused', async () => {
  const local = createInProcessFetch({ binding, token: 't', rows: () => [] });
  const status = async (url: string, init: RequestInit = {}) => (await local(url, init)).status;
  const base = `${ORIGIN}/api/v2/ontologies/${RID}`, headers = { authorization: 'Bearer t' };
  assert.equal(await status(`${base}/objectTypes/LawyerProfile/fullMetadata?preview=true`), 401);
  assert.equal(await status('https://example.invalid/', { headers }), 404);
  assert.equal(await status(`${base}/objectTypes/Unknown/fullMetadata?preview=true`, { headers }), 404);
  const load = (extra: object) => status(`${base}/objectSets/loadObjects`, { method: 'POST', headers,
    body: JSON.stringify({ objectSet: { type: 'base', objectType: 'LawyerProfile' }, ...extra }) });
  assert.equal(await load({}), 200);
  for (const extra of [{ snapshot: true }, { loadPropertySecurities: true }, { selectV2: ['x'] }, { other: 1 }]) {
    assert.equal(await load(extra), 400, JSON.stringify(extra));
  }
});
