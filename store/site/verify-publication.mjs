#!/usr/bin/env node
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {get} from 'node:https';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import zlib from 'node:zlib';
import {requireReleasePath} from './release-input.mjs';

const SITE = 'https://store.itonami.app';
const FILES = ['index.html', 'style.css', 'logo.png'];
const SHA256 = /^[0-9a-f]{64}$/;
const ENTITY_TAG = /^(?:W\/)?"[!#-~\x80-\xff]*"$/;
const RUM_BEACON = Buffer.from('static.cloudflareinsights.com/beacon.min.js');
const BROWSER_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const CHROME_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/jxl,image/avif,' +
  'image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7';
const CHROME_ENCODINGS = 'gzip, deflate, br, zstd';
const DECODERS = new Map([
  ['gzip', zlib.createGunzip], ['deflate', zlib.createInflate],
  ['br', zlib.createBrotliDecompress], ['zstd', zlib.createZstdDecompress],
]);

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hasHeaderToken = (value, token) =>
  (value ?? '').split(',').some(part => part.trim().toLowerCase() === token);
const hasNoTransform = value =>
  hasHeaderToken((value ?? '').replace(/"(?:[^"\\]|\\.)*"/g, '""'), 'no-transform');

function downloadChecks(manifest) {
  if (manifest.schema !== 'awai.store-site.v1' || manifest.development !== false ||
      !/^[0-9a-f]{40}$/.test(manifest.sourceRevision) ||
      !Array.isArray(manifest.apps) || manifest.apps.length < 1 ||
      !FILES.every(file => SHA256.test(manifest.files?.[file] ?? ''))) {
    throw new Error('production site-manifest.json required');
  }
  const prefix = `https://raw.githubusercontent.com/network-awai/awai-os/${manifest.sourceRevision}/`;
  const ids = new Set();
  return manifest.apps.map(app => {
    if (typeof app.id !== 'string' || !app.id || ids.has(app.id) ||
        !Number.isSafeInteger(app.bytes) || app.bytes < 1 ||
        !SHA256.test(app.sha256 ?? '') || !SHA256.test(app.signerSha256 ?? '') ||
        typeof app.url !== 'string' || !app.url.startsWith(prefix)) {
      throw new Error('invalid production APK entry');
    }
    const path = app.url.slice(prefix.length);
    if (!/^[A-Za-z0-9._/-]+$/.test(path) || path.includes('..')) {
      throw new Error('invalid production APK path');
    }
    requireReleasePath(path);
    ids.add(app.id);
    return {target: app.id, url: app.url, sha256: app.sha256, bytes: app.bytes};
  });
}

function siteChecks(manifest, manifestBytes, localFiles) {
  for (const file of FILES) {
    const bytes = localFiles?.[file];
    if (!Buffer.isBuffer(bytes) || digest(bytes) !== manifest.files[file]) {
      throw new Error(`local production file differs from manifest: ${file}`);
    }
  }
  return storeChecks({
    'site-manifest.json': {sha256: digest(manifestBytes), bytes: manifestBytes.length},
    ...Object.fromEntries(FILES.map(file => [file, {sha256: manifest.files[file], bytes: localFiles[file].length}])),
  });
}

// Every Store response that must equal a fixed file: `expected` maps a file name to its SHA-256 and byte length.
export function storeChecks(expected) {
  const files = [['site-manifest.json', 'application/json'], ['style.css', 'text/css'], ['logo.png', 'image/png']]
    .map(([file, mediaType]) => ({target: '/' + file, ...expected[file], mediaType}));
  const profiles = [
    {profile: 'default-accept', accept: '*/*'},
    {profile: 'no-accept'},
    {profile: 'browser-accept', accept: BROWSER_ACCEPT},
    {profile: 'html-accept', accept: 'text/html'},
  ];
  const variants = profiles.flatMap(profile =>
    ['identity', 'gzip'].map(encoding => ({...profile, encoding})));
  variants.push({profile: 'chrome-navigation', accept: CHROME_ACCEPT, encoding: CHROME_ENCODINGS});
  const html = ['/', '/index.html'].flatMap(target => variants.map(variant => ({
    target, ...expected['index.html'],
    mediaType: 'text/html', ...variant,
  })));
  return [
    ...files.flatMap(file => ['identity', 'gzip'].map(encoding => ({...file, encoding}))),
    ...html,
  ].map(check => ({...check, url: SITE + check.target}));
}

function request(url, headers) {
  return new Promise((resolve, reject) => {
    get(url, {headers, signal: AbortSignal.timeout(60_000)}, resolve).once('error', reject);
  });
}

async function readback(check, open, previous = null) {
  const {target, url, profile, accept, encoding, sha256, bytes, mediaType} = check;
  const requestedEncoding = encoding ?? 'identity';
  const result = {target, url, ...(profile ? {profile, accept: accept ?? null} : {}),
    requestedEncoding};
  try {
    const headers = {'accept-encoding': requestedEncoding};
    if (accept) headers.accept = accept;
    if (previous) {
      headers['cache-control'] = 'no-cache';
      if (ENTITY_TAG.test(previous.etag ?? '')) {
        result.ifNoneMatch = headers['if-none-match'] = previous.etag;
      }
    }
    const response = await open(url, headers);
    result.status = response.statusCode;
    const transferEncoding = (response.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
    Object.assign(result, {contentEncoding: transferEncoding, contentType: response.headers['content-type'],
      vary: response.headers.vary, cacheControl: response.headers['cache-control'], etag: response.headers.etag,
      age: response.headers.age, cacheStatus: response.headers['cf-cache-status'],
      ipfsPath: response.headers['x-ipfs-path']});
    if (mediaType) result.noTransform = hasNoTransform(result.cacheControl);
    if (response.statusCode === 304 && previous) {
      const weakTag = tag => tag.replace(/^W\//, '');
      if (!result.ifNoneMatch || !ENTITY_TAG.test(result.etag ?? '') ||
          weakTag(result.etag) !== weakTag(result.ifNoneMatch)) {
        response.destroy();
        return {...result, ok: false, reason: 'revalidation-etag'};
      }
      if (!result.noTransform) {
        response.destroy();
        return {...result, ok: false, reason: 'cache-control-no-transform'};
      }
      for await (const chunk of response) {
        if (chunk.length) return {...result, ok: false, reason: 'revalidation-body'};
      }
      return {...result, ok: true, reusedSha256: previous.sha256};
    }
    if (response.statusCode !== 200) {
      response.destroy();
      return {...result, ok: false, reason: 'status'};
    }
    const [servedType, ...parameters] = (result.contentType ?? '').toLowerCase().split(';').map(value => value.trim());
    if (mediaType && (servedType !== mediaType || (mediaType === 'text/html' &&
        !parameters.some(value => /^charset\s*=\s*"?utf-8"?$/.test(value))))) {
      response.destroy();
      return {...result, ok: false, reason: 'content-type'};
    }
    const decoder = DECODERS.get(transferEncoding);
    if (transferEncoding !== 'identity' && !decoder) {
      response.destroy();
      return {...result, ok: false, reason: 'encoding'};
    }
    const body = decoder ? decoder() : response;
    if (body !== response) {
      response.once('error', error => body.destroy(error));
      response.pipe(body);
    }
    const hash = createHash('sha256');
    let actualBytes = 0;
    let scanTail = Buffer.alloc(0);
    if (profile) result.rumTag = false;
    try {
      for await (const chunk of body) {
        actualBytes += chunk.length;
        hash.update(chunk);
        if (profile && !result.rumTag) {
          const scanned = Buffer.concat([scanTail, chunk]);
          result.rumTag = scanned.includes(RUM_BEACON);
          scanTail = scanned.subarray(-(RUM_BEACON.length - 1));
        }
        if (actualBytes > bytes) {
          return {...result, ok: false, reason: result.rumTag ? 'analytics-tag' : 'size', bytes: actualBytes};
        }
      }
    } finally {
      if (body !== response) response.destroy();
    }
    const actualSha256 = hash.digest('hex');
    let reason = actualBytes !== bytes ? 'size' :
      result.rumTag ? 'analytics-tag' : actualSha256 !== sha256 ? 'digest' : null;
    if (!reason && mediaType) {
      if (!result.noTransform) reason = 'cache-control-no-transform';
      else if (transferEncoding !== 'identity' && !hasHeaderToken(requestedEncoding, transferEncoding)) {
        reason = 'encoding-negotiation';
      }
    }
    return {...result, bytes: actualBytes, sha256: actualSha256, ok: reason === null,
      ...(reason ? {reason} : {})};
  } catch (error) {
    return {...result, ok: false, reason: 'readback', code: error.code ?? error.name};
  }
}

export async function verifyPublication(manifestBytes, {downloadsOnly = false, localFiles, open = request} = {}) {
  const manifest = JSON.parse(manifestBytes);
  const downloads = downloadChecks(manifest);
  const checks = downloadsOnly ? downloads : [...siteChecks(manifest, manifestBytes, localFiles), ...downloads];
  const startedAt = new Date().toISOString();
  const results = await readbackAll(checks, open);
  return {schema: 'awai.store-publication-readback.v1', ok: results.every(result => result.ok),
    mode: downloadsOnly ? 'downloads' : 'published', sourceRevision: manifest.sourceRevision,
    pointerSequence: manifest.pointerSequence, catalogRevision: manifest.catalogRevision,
    manifestSha256: digest(manifestBytes), startedAt, finishedAt: new Date().toISOString(), results};
}

export async function readbackAll(checks, open = request) {
  const results = [];
  const revalidations = [];
  for (const check of checks) {
    const result = await readback(check, open);
    if (result.ok && check.mediaType) {
      result.revalidation = await readback(check, open, result);
      revalidations.push(result.revalidation);
    }
    results.push(result);
  }
  const responses = [...results, ...revalidations];
  // Vary must also be present on identity and 304 responses when this URL serves compressed bytes.
  const compressedPaths = new Set(responses.filter(result => Object.hasOwn(result, 'noTransform') && result.status === 200 &&
    result.contentEncoding !== 'identity' &&
    hasHeaderToken(result.requestedEncoding, result.contentEncoding)).map(result => result.target));
  for (const result of responses) {
    if (result.ok && compressedPaths.has(result.target) &&
        !hasHeaderToken(result.vary, 'accept-encoding')) {
      result.ok = false;
      result.reason = 'vary-accept-encoding';
    }
  }
  for (const result of results) {
    if (result.ok && result.revalidation && !result.revalidation.ok) {
      result.ok = false;
      result.reason = 'cache-revalidation';
    }
  }
  return results;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [directory, mode, ...rest] = process.argv.slice(2);
  if (!directory || (mode && mode !== '--downloads-only') || rest.length) {
    console.error('usage: node store/site/verify-publication.mjs <production output directory> [--downloads-only]');
    process.exitCode = 2;
  } else {
    try {
      const downloadsOnly = mode === '--downloads-only';
      const localFiles = downloadsOnly ? undefined :
        Object.fromEntries(FILES.map(file => [file, readFileSync(join(directory, file))]));
      const receipt = await verifyPublication(readFileSync(join(directory, 'site-manifest.json')),
        {downloadsOnly, localFiles});
      console.log(JSON.stringify(receipt, null, 2));
      if (!receipt.ok) process.exitCode = 1;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 2;
    }
  }
}
