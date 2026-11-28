#!/usr/bin/env node
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {get} from 'node:https';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createGunzip} from 'node:zlib';
import {requireReleasePath} from './release-input.mjs';

const SITE = 'https://store.itonami.app';
const FILES = ['index.html', 'style.css', 'logo.png'];
const SHA256 = /^[0-9a-f]{64}$/;
const BROWSER_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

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

function siteChecks(manifest, manifestBytes) {
  const files = [
    {target: '/site-manifest.json', sha256: digest(manifestBytes), bytes: manifestBytes.length},
    ...FILES.slice(1).map(file => ({target: '/' + file, sha256: manifest.files[file]})),
  ];
  const html = ['/', '/index.html'].flatMap(target => [
    {profile: 'default-accept', accept: '*/*'},
    {profile: 'no-accept'},
    {profile: 'browser-accept', accept: BROWSER_ACCEPT},
    {profile: 'html-accept', accept: 'text/html'},
    {profile: 'html-gzip', accept: 'text/html', encoding: 'gzip'},
  ].map(profile => ({target, sha256: manifest.files['index.html'], ...profile})));
  return [...files, ...html].map(check => ({...check, url: SITE + check.target}));
}

function request(url, headers) {
  return new Promise((resolve, reject) => {
    get(url, {headers, signal: AbortSignal.timeout(60_000)}, resolve).once('error', reject);
  });
}

async function readback(check, open) {
  const {target, url, profile, accept, encoding, sha256, bytes} = check;
  const result = {target, url, ...(profile ? {profile} : {})};
  try {
    const headers = {'accept-encoding': encoding ?? 'identity'};
    if (accept) headers.accept = accept;
    const response = await open(url, headers);
    result.status = response.statusCode;
    if (response.statusCode !== 200) {
      response.destroy();
      return {...result, ok: false, reason: 'status'};
    }
    const transferEncoding = response.headers['content-encoding'] ?? 'identity';
    if (transferEncoding !== 'identity' && transferEncoding !== 'gzip') {
      response.destroy();
      return {...result, ok: false, reason: 'encoding'};
    }
    const body = transferEncoding === 'gzip' ? createGunzip() : response;
    if (body !== response) {
      response.once('error', error => body.destroy(error));
      response.pipe(body);
    }
    const hash = createHash('sha256');
    let actualBytes = 0;
    try {
      for await (const chunk of body) {
        actualBytes += chunk.length;
        if (bytes !== undefined && actualBytes > bytes) {
          return {...result, ok: false, reason: 'size', bytes: actualBytes};
        }
        hash.update(chunk);
      }
    } finally {
      if (body !== response) response.destroy();
    }
    const actualSha256 = hash.digest('hex');
    const reason = bytes !== undefined && actualBytes !== bytes ? 'size' :
      actualSha256 !== sha256 ? 'digest' : null;
    return {...result, bytes: actualBytes, sha256: actualSha256, ok: reason === null,
      ...(reason ? {reason} : {})};
  } catch (error) {
    return {...result, ok: false, reason: 'readback', code: error.code ?? error.name};
  }
}

export async function verifyPublication(manifestBytes, {downloadsOnly = false, open = request} = {}) {
  const manifest = JSON.parse(manifestBytes);
  const downloads = downloadChecks(manifest);
  const checks = downloadsOnly ? downloads : [...siteChecks(manifest, manifestBytes), ...downloads];
  const startedAt = new Date().toISOString();
  const results = [];
  for (const check of checks) results.push(await readback(check, open));
  return {schema: 'awai.store-publication-readback.v1', ok: results.every(result => result.ok),
    mode: downloadsOnly ? 'downloads' : 'published', sourceRevision: manifest.sourceRevision,
    pointerSequence: manifest.pointerSequence, catalogRevision: manifest.catalogRevision,
    manifestSha256: digest(manifestBytes), startedAt, finishedAt: new Date().toISOString(), results};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [directory, mode, ...rest] = process.argv.slice(2);
  if (!directory || (mode && mode !== '--downloads-only') || rest.length) {
    console.error('usage: node store/site/verify-publication.mjs <production output directory> [--downloads-only]');
    process.exitCode = 2;
  } else {
    try {
      const receipt = await verifyPublication(readFileSync(join(directory, 'site-manifest.json')),
        {downloadsOnly: mode === '--downloads-only'});
      console.log(JSON.stringify(receipt, null, 2));
      if (!receipt.ok) process.exitCode = 1;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 2;
    }
  }
}
