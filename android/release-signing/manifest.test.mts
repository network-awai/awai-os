import assert from 'node:assert/strict';
import {generateKeyPairSync, sign} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const script = fileURLToPath(new URL('./manifest.mts', import.meta.url));
const cli = (...args) => spawnSync(process.execPath, [script, ...args], {encoding:'utf8'});
const revision = 'a'.repeat(40);

test('PC manifest verification requires authentic metadata and matching image bytes', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'awai-pc-manifest-'));
  t.after(() => rm(folder, {recursive:true, force:true}));
  const image = join(folder, 'candidate.iso');
  const manifest = join(folder, 'manifest.json');
  const signature = join(folder, 'manifest.sig');
  const publicKeyPath = join(folder, 'key.pub');
  const {publicKey, privateKey} = generateKeyPairSync('ed25519');
  const publicKeyBytes = publicKey.export({format:'der', type:'spki'}).subarray(-32);
  await writeFile(publicKeyPath, publicKeyBytes.toString('base64'));
  await writeFile(image, 'candidate bytes');
  const made = cli('make-pc', image, revision, manifest);
  assert.equal(made.status, 0, made.stderr);
  const original = await readFile(manifest);
  const signManifest = bytes => writeFile(signature, sign(null, bytes, privateKey).toString('base64'));
  const run = () => cli('verify-pc', manifest, signature, publicKeyPath, folder);
  await signManifest(original);
  const valid = run();
  assert.equal(valid.status, 0, valid.stderr);
  assert.deepEqual(JSON.parse(valid.stdout), {signatureVerified:true, filesVerified:true, files:1});

  await writeFile(image, 'candidate byteZ');
  assert.match(run().stderr, /digest candidate\.iso/);
  await rm(image);
  assert.match(run().stderr, /missing candidate\.iso/);

  const derived = {...JSON.parse(original), kind:'derived-development-image'};
  const derivedBytes = Buffer.from(JSON.stringify(derived));
  await writeFile(manifest, derivedBytes);
  assert.match(run().stderr, /signature does not verify/);
  await signManifest(derivedBytes);
  assert.match(run().stderr, /source-built PC manifest required/);

  const ota = join(folder, 'candidate.zip');
  await writeFile(ota, 'abc');
  await rm(manifest);
  const madeOta = cli('make-ota', ota, revision, manifest);
  assert.equal(madeOta.status, 0, madeOta.stderr);
  await signManifest(await readFile(manifest));
  const verifiedOta = cli('verify-ota', manifest, signature, publicKeyPath);
  assert.equal(verifiedOta.status, 0, verifiedOta.stderr);
  assert.deepEqual(JSON.parse(verifiedOta.stdout).files, {
    'candidate.zip': {bytes:3, sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'},
  });
  // AWAI-4295: every OTA manifest signs its restart window; without a policy file it is the normal one.
  assert.deepEqual(JSON.parse(verifiedOta.stdout).policy, {deferHours: 168});
});

test('historical derived manifest still verifies with the existing public key', () => {
  const path = relative => fileURLToPath(new URL(relative, import.meta.url));
  const result = cli('verify',
    path('../desktop/derived-image/evidence/awai-manifest.json'),
    path('../desktop/derived-image/evidence/awai-manifest.json.sig'),
    path('./keys/release-2026-11.pub'));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {signatureVerified:true, filesVerified:false, files:7});
});

test('OTA manifest pins a ZIP and requires an authentic OTA manifest', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'awai-ota-manifest-'));
  t.after(() => rm(folder, {recursive:true, force:true}));
  const zip = join(folder, 'test.zip');
  const manifest = join(folder, 'ota-manifest.json');
  const signature = join(folder, 'ota-manifest.sig');
  const publicKeyPath = fileURLToPath(new URL('./keys/release-2026-11.pub', import.meta.url));
  await writeFile(zip, 'abc');
  const made = cli('make-ota', zip, revision, manifest);
  assert.equal(made.status, 0, made.stderr);
  const bytes = JSON.parse(await readFile(manifest));
  assert.equal(bytes.kind, 'pc-ab-ota');
  assert.deepEqual(bytes.files, {
    'test.zip': {bytes:3, sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'},
  });

  await writeFile(signature, 'invalid');
  assert.match(cli('verify-ota', manifest, signature, publicKeyPath).stderr, /signature does not verify/);
  assert.match(cli('make-ota', manifest, revision, join(folder, 'invalid.json')).stderr, /OTA ZIP required/);

  const path = relative => fileURLToPath(new URL(relative, import.meta.url));
  const wrongKind = cli('verify-ota',
    path('../desktop/derived-image/evidence/awai-manifest.json'),
    path('../desktop/derived-image/evidence/awai-manifest.json.sig'),
    publicKeyPath);
  assert.match(wrongKind.stderr, /PC A\/B OTA manifest required/);
});

test('OTA manifest signs an optional update policy and returns the signed bytes (AWAI-4294)', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'awai-ota-policy-'));
  t.after(() => rm(folder, {recursive:true, force:true}));
  const zip = join(folder, 'test.zip');
  const policy = join(folder, 'policy.json');
  const manifest = join(folder, 'ota-manifest.json');
  const signature = join(folder, 'ota-manifest.sig');
  const key = join(folder, 'key.pub');
  await writeFile(zip, 'abc');
  await writeFile(policy, JSON.stringify({minimumBuild: '1796450130', deadline: '2027-01-31T00:00:00Z', mandatory: true}));
  const made = cli('make-ota', zip, revision, manifest, policy);
  assert.equal(made.status, 0, made.stderr);
  const bytes = await readFile(manifest);
  assert.deepEqual(JSON.parse(bytes).policy, {minimumBuild: '1796450130', deadline: '2027-01-31T00:00:00Z', mandatory: true, deferHours: 72});
  const pair = generateKeyPairSync('ed25519');
  await writeFile(key, pair.publicKey.export({format: 'der', type: 'spki'}).subarray(-32).toString('base64'));
  await writeFile(signature, sign(null, bytes, pair.privateKey).toString('base64'));
  const verified = cli('verify-ota', manifest, signature, key);
  assert.equal(verified.status, 0, verified.stderr);
  const out = JSON.parse(verified.stdout);
  assert.deepEqual(out.policy, {minimumBuild: '1796450130', deadline: '2027-01-31T00:00:00Z', mandatory: true, deferHours: 72});
  assert.equal(Buffer.from(out.manifest, 'base64').toString(), bytes.toString());
  assert.equal(out.signature, (await readFile(signature, 'utf8')).trim());

  for (const [bad, message] of [
    [{minimumBuild: 1796450130}, /minimumBuild/],
    [{deadline: '2027-01-31'}, /deadline/],
    [{deadline: '2027-02-30T00:00:00Z'}, /deadline/],
    [{mandatory: 'yes'}, /mandatory/],
    [{forceReboot: true}, /unknown policy field/],
    [{deferHours: 0}, /deferHours/],
    [{deferHours: 721}, /deferHours/],
    [{deferHours: 1.5}, /deferHours/],
    [{deferHours: '72'}, /deferHours/],
    [{}, /empty policy/],
  ]) {
    await writeFile(policy, JSON.stringify(bad));
    assert.match(cli('make-ota', zip, revision, join(folder, `bad-${Math.random()}.json`), policy).stderr, message);
  }
});

test('a signed deferHours from the policy file is kept (AWAI-4295)', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'awai-ota-defer-'));
  t.after(() => rm(folder, {recursive:true, force:true}));
  const zip = join(folder, 'test.zip');
  const policy = join(folder, 'policy.json');
  const manifest = join(folder, 'ota-manifest.json');
  await writeFile(zip, 'abc');
  await writeFile(policy, JSON.stringify({mandatory: true, deferHours: 24}));
  const made = cli('make-ota', zip, revision, manifest, policy);
  assert.equal(made.status, 0, made.stderr);
  assert.deepEqual(JSON.parse(await readFile(manifest, 'utf8')).policy, {mandatory: true, deferHours: 24});
  const window = JSON.parse(await readFile(new URL('./ota-restart-window.json', import.meta.url), 'utf8'));
  assert.deepEqual(window, {normalDeferHours: 168, importantDeferHours: 72});
});

test('installer manifests authenticate the device and exact ISO bytes', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'awai-iso-manifest-'));
  t.after(() => rm(folder, {recursive:true, force:true}));
  const iso = join(folder, 'installer.iso');
  const manifest = join(folder, 'manifest.json');
  const signature = join(folder, 'manifest.sig');
  const key = join(folder, 'release.pub');
  const {privateKey, publicKey} = generateKeyPairSync('ed25519');
  await writeFile(key, publicKey.export({format:'der', type:'spki'}).subarray(-32).toString('base64'));
  await writeFile(iso, 'abc');
  const made = cli('make-iso', iso, 'Generic_x86_64', revision, manifest);
  assert.equal(made.status, 0, made.stderr);
  const original = await readFile(manifest);
  const detached = sign(null, original, privateKey).toString('base64');
  await writeFile(signature, detached);
  const verified = cli('verify-iso', manifest, signature, key, folder);
  assert.equal(verified.status, 0, verified.stderr);
  assert.deepEqual(JSON.parse(verified.stdout), {
    device: 'Generic_x86_64',
    files: {'installer.iso': {bytes:3, sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'}},
    manifest: original.toString('base64'),
    signature: detached,
  });
  assert.match(cli('verify-ota', manifest, signature, key).stderr, /PC A\/B OTA manifest required/);
  await writeFile(iso, 'abd');
  assert.match(cli('verify-iso', manifest, signature, key, folder).stderr, /digest installer\.iso/);
});

test('verify-ota rejects signed manifests with malformed or tampered policies, and verify-pc/iso reject policies (AWAI-4294)', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'awai-ota-policy-verify-'));
  t.after(() => rm(folder, {recursive:true, force:true}));
  const zip = join(folder, 'update.zip');
  const iso = join(folder, 'installer.iso');
  const policyFile = join(folder, 'policy.json');
  const manifest = join(folder, 'manifest.json');
  const signature = join(folder, 'manifest.sig');
  const key = join(folder, 'key.pub');
  await writeFile(zip, 'ota-bytes');
  await writeFile(iso, 'iso-bytes');
  const {privateKey, publicKey} = generateKeyPairSync('ed25519');
  await writeFile(key, publicKey.export({format:'der', type:'spki'}).subarray(-32).toString('base64'));
  const signBytes = bytes => writeFile(signature, sign(null, bytes, privateKey).toString('base64'));

  // Default deferHours fills in 168 for normal and 72 for mandatory policies.
  await writeFile(policyFile, JSON.stringify({minimumBuild: '1796450140', deadline: '2027-01-31T00:00:00Z'}));
  assert.equal(cli('make-ota', zip, revision, manifest, policyFile).status, 0);
  let bytes = await readFile(manifest);
  await signBytes(bytes);
  let verified = cli('verify-ota', manifest, signature, key);
  assert.equal(verified.status, 0, verified.stderr);
  assert.deepEqual(JSON.parse(verified.stdout).policy, {minimumBuild: '1796450140', deadline: '2027-01-31T00:00:00Z', deferHours: 168});

  const mandatoryManifest = join(folder, 'mandatory.json');
  await writeFile(policyFile, JSON.stringify({minimumBuild: '1796450140', mandatory: true}));
  assert.equal(cli('make-ota', zip, revision, mandatoryManifest, policyFile).status, 0);
  const mandatoryBytes = await readFile(mandatoryManifest);
  await signBytes(mandatoryBytes);
  verified = cli('verify-ota', mandatoryManifest, signature, key);
  assert.equal(verified.status, 0, verified.stderr);
  assert.deepEqual(JSON.parse(verified.stdout).policy, {minimumBuild: '1796450140', mandatory: true, deferHours: 72});

  // Tampering with the signed policy bytes fails signature verification.
  const tampered = Buffer.from(bytes.toString().replace('1796450140', '1796450139'));
  await writeFile(manifest, tampered);
  await signBytes(bytes);
  assert.match(cli('verify-ota', manifest, signature, key).stderr, /signature does not verify/);

  // Even when properly signed, malformed policies must fail verify-ota.
  const base = JSON.parse(bytes.toString());
  for (const [bad, pattern] of [
    [{}, /empty policy/],
    [{forceReboot: true}, /unknown policy field/],
    [{minimumBuild: 'abc'}, /minimumBuild/],
    [{deadline: '2027-02-30T00:00:00Z'}, /deadline/],
    [{deferHours: 0}, /deferHours/],
    [{deferHours: 721}, /deferHours/],
    [{mandatory: 'yes'}, /mandatory/],
  ]) {
    const forged = Buffer.from(JSON.stringify({...base, policy: bad}));
    await writeFile(manifest, forged);
    await signBytes(forged);
    assert.match(cli('verify-ota', manifest, signature, key).stderr, pattern);
  }

  // Non-OTA manifests (pc, iso) must not carry an update policy.
  const pcManifest = join(folder, 'pc.json');
  assert.equal(cli('make-pc', iso, revision, pcManifest).status, 0);
  const pcWithPolicy = Buffer.from(JSON.stringify({...JSON.parse(await readFile(pcManifest, 'utf8')), policy: {deferHours: 24}}));
  await writeFile(pcManifest, pcWithPolicy);
  await signBytes(pcWithPolicy);
  assert.match(cli('verify-pc', pcManifest, signature, key, folder).stderr, /only an OTA manifest carries an update policy/);

  const isoManifest = join(folder, 'iso.json');
  assert.equal(cli('make-iso', iso, 'Generic_x86_64', revision, isoManifest).status, 0);
  const isoWithPolicy = Buffer.from(JSON.stringify({...JSON.parse(await readFile(isoManifest, 'utf8')), policy: {deferHours: 24}}));
  await writeFile(isoManifest, isoWithPolicy);
  await signBytes(isoWithPolicy);
  assert.match(cli('verify-iso', isoManifest, signature, key, folder).stderr, /only an OTA manifest carries an update policy/);
});
