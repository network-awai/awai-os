// Awai release manifests (AWAI-3067, AWAI-3062). Verification uses only the committed
// public key, never Keychain.
//
//   node manifest.mts make <image-dir> <build-report.json> <source-revision> <out.json>
//   node manifest.mts verify <manifest.json> <manifest.sig> <public-key-file> [image-dir]
//   node manifest.mts make-pc <image-file> <source-revision> <out.json>
//   node manifest.mts verify-pc <manifest.json> <manifest.sig> <public-key-file> <image-dir>
//   node manifest.mts make-ota <ota.zip> <source-revision> <out.json> [policy.json]
//   node manifest.mts make-ota-rehearsal <ota.zip> <source-revision> <out.json> [policy.json]   marked "rehearsal": true (item 1341)
//   node manifest.mts verify-ota <manifest.json> <manifest.sig> <public-key-file>
//   node manifest.mts make-iso <installer.iso> <device> <source-revision> <out.json>
//   node manifest.mts verify-iso <manifest.json> <manifest.sig> <public-key-file> [image-dir]
import {createHash, createPublicKey, verify} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat, readFile, readdir, stat, writeFile} from 'node:fs/promises';
import {basename, join} from 'node:path';
import assert from 'node:assert/strict';

const sha256 = async path => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
};
const imageNames = ['kernel', 'ramdisk-all-combined.img', 'system.img', 'system_dlkm.img', 'vendor.img', 'vendor_dlkm.img', 'firmware.img'];
const schema = 'awai.os.release-manifest.v1';
const pcKind = 'source-built-pc-image';
const otaKind = 'pc-ab-ota';
const isoKind = 'pc-install-iso';
// New manifests name the current key. Manifests signed with an earlier key still verify with that key's public file.
const keyId = 'release-2026-12';
const keyIds = ['release-2026-11', keyId];
const revisionPattern = /^[0-9a-f]{40}$/;
const filenamePattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const devicePattern = /^[A-Za-z0-9_-]{1,64}$/;
// AWAI-4294: update policy signed with an OTA. Every field is optional; the device reads them only from a
// manifest whose signature it verified, never from the unsigned feed.
//   minimumBuild: installed builds below this incremental must take the update
//   deadline:     UTC time after which the update is no longer deferred
//   mandatory:    the update cannot be switched off in settings, and its restart window is the important one
//   deferHours:   AWAI-4295, hours the restart may wait after the update is ready (1..720)
// make-ota always signs deferHours: from the policy file, or else from ota-restart-window.json
// (normalDeferHours, or importantDeferHours for a mandatory update).
const policyKeys = ['minimumBuild', 'deadline', 'mandatory', 'deferHours'];
const restartWindowPath = new URL('./ota-restart-window.json', import.meta.url);
const deadlinePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function checkPolicy(policy) {
  assert(policy && typeof policy === 'object' && !Array.isArray(policy), 'policy object required');
  for (const key of Object.keys(policy)) assert(policyKeys.includes(key), `unknown policy field ${key}`);
  assert(Object.keys(policy).length > 0, 'empty policy');
  if ('minimumBuild' in policy) assert.match(policy.minimumBuild, /^[0-9]{1,20}$/, 'minimumBuild must be a build incremental');
  if ('deadline' in policy) {
    assert(typeof policy.deadline === 'string' && deadlinePattern.test(policy.deadline)
      && new Date(policy.deadline).toISOString().replace('.000Z', 'Z') === policy.deadline, 'deadline must be a UTC time like 2027-01-31T00:00:00Z');
  }
  if ('mandatory' in policy) assert.equal(typeof policy.mandatory, 'boolean', 'mandatory must be true or false');
  if ('deferHours' in policy) assert(checkHours(policy.deferHours), 'deferHours must be a whole number of hours, 1..720');
  return policy;
}

function checkHours(hours) {
  return Number.isInteger(hours) && hours >= 1 && hours <= 720;
}

async function otaPolicy(policyPath) {
  const policy = policyPath ? checkPolicy(JSON.parse(await readFile(policyPath, 'utf8'))) : {};
  if (!('deferHours' in policy)) {
    const window = JSON.parse(await readFile(restartWindowPath, 'utf8'));
    assert.deepEqual(Object.keys(window).sort(), ['importantDeferHours', 'normalDeferHours'], 'restart window file fields');
    assert(checkHours(window.normalDeferHours) && checkHours(window.importantDeferHours), 'restart window hours 1..720');
    policy.deferHours = policy.mandatory === true ? window.importantDeferHours : window.normalDeferHours;
  }
  return checkPolicy(policy);
}

function checkFilename(filename, kind) {
  assert.match(filename, filenamePattern, 'plain image filename required');
  if (kind === otaKind) assert.match(filename, /\.zip$/, 'OTA ZIP required');
  if (kind === isoKind) assert.match(filename, /\.iso$/, 'installer ISO required');
}

async function make(dir, reportPath, revision, out) {
  assert.match(revision, revisionPattern, 'full source revision required');
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  const files = {};
  for (const name of imageNames) files[name] = {bytes: (await stat(join(dir, name))).size, sha256: await sha256(join(dir, name))};
  const manifest = {
    schema,
    kind: 'derived-development-image',
    releasedAsAwaiOs: false,
    note: 'Derived from a pinned third-party prebuilt PC Live image for development and verification. Not an Awai OS release; see AWAI-3061.',
    issue: 'AWAI-3067',
    keyId,
    base: {
      isoSha256: '63c15c052ff4a9841c680f550c77f1dedaadc6455eca828edd6143f9d5e547e3',
      pins: 'android/desktop/pc-evaluation-pins.json',
      systemSha256: '4c95555125385e1091183d4d8a8b4bdbd8c2a83b34ab56c4a180d9142588ae56',
      vendorSha256: 'de90b3edef88f547e2eab90821764a9eee8c1f528da622284220544d6235b2ca'
    },
    derivation: {
      sourceRevision: revision,
      script: 'fleet-ops:build-derived-images',
      productApps: Object.fromEntries(Object.entries(report.artifacts).map(([name, a]) => [name, {sha256: a.sha256, bytes: a.bytes}])),
      vendorProperties: {'vendor.hwc.drm.primary_display': 'DP-1'},
      unchanged: 'All other files keep content, mode, owner and xattrs; symlink mode bits become 0777 (not checked by Linux or Android).'
    },
    files
  };
  await writeFile(out, JSON.stringify(manifest, null, 2) + '\n', {flag: 'wx'});
  console.log(out);
}

async function makePc(imagePath, revision, out, kind = pcKind, device, policyPath, rehearsal = false) {
  assert.match(revision, revisionPattern, 'full source revision required');
  const filename = basename(imagePath);
  checkFilename(filename, kind);
  if (kind === isoKind) assert.match(device, devicePattern, 'installer device required');
  const image = await lstat(imagePath);
  assert(image.isFile() && image.size > 0, 'non-empty regular image file required');
  const manifest = {
    schema,
    kind,
    target: 'pc-x86_64',
    ...(kind === isoKind ? {device} : {}),
    keyId,
    sourceRevision: revision,
    files: {[filename]: {bytes: image.size, sha256: await sha256(imagePath)}},
    ...(kind === otaKind ? {policy: await otaPolicy(policyPath)} : {}),
    // codex:rehearsal-signing (item 1341): a rehearsal build is marked, and no publish Action puts it on a feed.
    ...(rehearsal ? {rehearsal: true} : {}),
  };
  await writeFile(out, JSON.stringify(manifest, null, 2) + '\n', {flag: 'wx'});
  console.log(out);
}

async function check(manifestPath, sigPath, keyPath, dir, expectedKind) {
  const bytes = await readFile(manifestPath);
  const raw = Buffer.from((await readFile(keyPath, 'utf8')).trim(), 'base64');
  assert.equal(raw.length, 32, 'Ed25519 raw public key expected');
  const key = createPublicKey({key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki'});
  const signature = Buffer.from((await readFile(sigPath, 'utf8')).trim(), 'base64');
  assert(verify(null, bytes, key, signature), 'signature does not verify');
  const manifest = JSON.parse(bytes);
  if (expectedKind) {
    assert.equal(manifest.schema, schema, 'unexpected manifest schema');
    const label = { [pcKind]: 'source-built PC', [otaKind]: 'PC A/B OTA', [isoKind]: 'PC install ISO' };
    assert.equal(manifest.kind, expectedKind, `${label[expectedKind]} manifest required`);
    assert.equal(manifest.target, 'pc-x86_64', 'unexpected PC target');
    if (expectedKind === isoKind) assert.match(manifest.device, devicePattern, 'installer device required');
    assert(keyIds.includes(manifest.keyId), 'unexpected release key id');
    assert.match(manifest.sourceRevision, revisionPattern, 'full source revision required');
    assert(manifest.files && typeof manifest.files === 'object' && !Array.isArray(manifest.files), 'image pins required');
    const entries = Object.entries(manifest.files);
    assert.equal(entries.length, 1, 'exactly one image pin required');
    const [[name, pin]] = entries;
    checkFilename(name, expectedKind);
    assert(Number.isSafeInteger(pin?.bytes) && pin.bytes > 0, 'positive image byte count required');
    assert.match(pin.sha256, /^[0-9a-f]{64}$/, 'SHA-256 image digest required');
    if (expectedKind === otaKind && 'policy' in manifest) checkPolicy(manifest.policy);
    else assert(!('policy' in manifest), 'only an OTA manifest carries an update policy');
  }
  if (dir) {
    const present = new Set(await readdir(dir));
    for (const [name, pin] of Object.entries(manifest.files)) {
      assert(present.has(name), `missing ${name}`);
      const path = join(dir, name);
      const image = await (expectedKind ? lstat(path) : stat(path));
      if (expectedKind) assert(image.isFile(), `regular image file required: ${name}`);
      assert.equal(image.size, pin.bytes, `size ${name}`);
      assert.equal(await sha256(path), pin.sha256, `digest ${name}`);
    }
  }
  if (expectedKind === otaKind) {
    // The exact signed bytes travel with the feed offer so the device can verify them itself.
    console.log(JSON.stringify({
      files: manifest.files, policy: manifest.policy ?? null, rehearsal: manifest.rehearsal === true,
      manifest: bytes.toString('base64'), signature: signature.toString('base64'),
    }));
  } else if (expectedKind === isoKind) {
    console.log(JSON.stringify({
      device: manifest.device, files: manifest.files,
      manifest: bytes.toString('base64'), signature: signature.toString('base64'),
    }));
  } else {
    console.log(JSON.stringify({signatureVerified: true, filesVerified: Boolean(dir), files: Object.keys(manifest.files).length}));
  }
}

const [command, ...args] = process.argv.slice(2);
if (command === 'make' && args.length === 4) await make(...args);
else if (command === 'make-pc' && args.length === 3) await makePc(...args);
else if (command === 'verify' && (args.length === 3 || args.length === 4)) await check(...args);
else if (command === 'verify-pc' && args.length === 4) await check(...args, pcKind);
else if (command === 'make-ota' && (args.length === 3 || args.length === 4)) {
  const [image, revision, out, policy] = args;
  await makePc(image, revision, out, otaKind, undefined, policy);
}
else if (command === 'make-ota-rehearsal' && (args.length === 3 || args.length === 4)) {
  const [image, revision, out, policy] = args;
  await makePc(image, revision, out, otaKind, undefined, policy, true);
}
else if (command === 'verify-ota' && args.length === 3) await check(...args, undefined, otaKind);
else if (command === 'make-iso' && args.length === 4) {
  const [image, device, revision, out] = args;
  await makePc(image, revision, out, isoKind, device);
}
else if (command === 'verify-iso' && (args.length === 3 || args.length === 4)) {
  const [manifest, signature, key, dir] = args;
  await check(manifest, signature, key, dir, isoKind);
} else { console.error('usage: make <dir> <report> <revision> <out> | verify <manifest> <sig> <pubkey> [dir] | make-pc <image> <revision> <out> | verify-pc <manifest> <sig> <pubkey> <dir> | make-ota <zip> <revision> <out> [policy.json] | make-ota-rehearsal <zip> <revision> <out> [policy.json] | verify-ota <manifest> <sig> <pubkey> | make-iso <iso> <device> <revision> <out> | verify-iso <manifest> <sig> <pubkey> [dir]'); process.exit(2); }
