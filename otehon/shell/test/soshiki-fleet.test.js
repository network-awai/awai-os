import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importFleet} from '../src/soshiki-fleet.js';
import {blankState} from '../src/soshiki.js';
const catalog = {schema: 'awai.bot-fleet.v1', 'registry-revision': 'a'.repeat(40), organization: {
  circles: [{id:'fleet',name:'Fleet',purpose:'Work','parent-id':null}],
  roles: [{id:'r',name:'Role',purpose:'Work','circle-id':'fleet',assignee:{name:'Bot'}}],
  bots: [{id:'b',name:'Bot',purpose:'Work','circle-ids':['fleet'],'role-ids':['r'],
    approval:'auto',profile:{repository:'cloud-itonami/a',commit:'a'.repeat(40),checksum:'sha256-tree:'+'b'.repeat(64)},
    runtime:{state:'running',grants:['shell']}}]}};
test('imports without granting authority; retry preserves existing work',()=>{
  const original={...blankState(),proposals:[{id:'local',title:'Keep'}]};
  const first=importFleet(original,catalog);
  assert.equal(first.state.bots[0].approval,'ask');
  assert.deepEqual(first.state.bots[0].fleet.runtime,{state:'not-started',grants:[],
    substrate:'itonami-distributed',adapter:'awai-node',authority:'per-occurrence'});
  assert.deepEqual(first.state.proposals,original.proposals);
  assert.deepEqual(importFleet(first.state,catalog),first);
  const changed=structuredClone(first.state); changed.bots[0].purpose='Local edit';
  assert.equal(importFleet(changed,catalog).error,'fleet-conflict');
  assert.equal(changed.bots[0].purpose,'Local edit');
});
test('rejects cycles, foreign references and mutable source pins',()=>{
  for(const mutate of [x=>x.organization.circles[0]['parent-id']='fleet',
    x=>x.organization.bots[0]['role-ids']=['foreign'],
    x=>x.organization.bots[0].profile.commit='main']){
    const bad=structuredClone(catalog);mutate(bad);assert.equal(importFleet(blankState(),bad).error,'bad-fleet');
  }
});

test('imports Orca identity and retains it through local persistence', async () => {
  const { loadSoshiki, saveSoshiki } = await import('../src/soshiki.js');
  const exportFile = { schema: 'awai.orca-bot-directory.v1', host: 'jacob', bots: [
    { id: 'ad45f581-3245-4279-8cc3-5abd46869b58', name: 'Organizer', profile: 'organizer', agent: 'codex',
      grants: ['shell'], runtime: 'running' },
  ]};
  const source = blankState();
  const first = importFleet(source, exportFile);
  assert.equal(first.source, 'orca');
  const bot = first.state.bots[0];
  assert.equal(bot.id, 'orca:' + exportFile.bots[0].id);
  assert.equal(bot.orca.id, exportFile.bots[0].id);
  assert.equal(bot.orca.host, 'jacob');
  assert.equal(bot.approval, 'ask');
  assert.equal(bot.runtime, undefined);
  assert.equal(bot.grants, undefined);
  const data = new Map();
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  saveSoshiki(storage, first.state);
  assert.deepEqual(importFleet(loadSoshiki(storage), exportFile), first);
  const conflicting = structuredClone(exportFile);
  conflicting.host = 'other-host';
  assert.equal(importFleet(first.state, conflicting).error, 'fleet-conflict');
  const ambiguous = structuredClone(exportFile);
  ambiguous.bots.push(structuredClone(ambiguous.bots[0]));
  assert.equal(importFleet(source, ambiguous).error, 'bad-fleet');
});
