// Package the owning NixOS shell build; no second UI or consent implementation.
import {cp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const app = fileURLToPath(new URL('../', import.meta.url));
const repo = path.resolve(app, '../..');
const shell = path.join(repo, 'otehon/shell');
await import(new URL('../../../packages/awai-speech/prepare.mjs',import.meta.url));
const sha = b => createHash('sha256').update(b).digest('hex');
const pins = JSON.parse(await readFile(path.join(shell, 'vendor/PINS.json'), 'utf8'));
for (const [name,digest] of Object.entries(pins.files)) {
  if (sha(await readFile(path.join(shell,'vendor',name))) !== digest) throw Error('canonical broker digest mismatch: '+name);
}
// AWAI-4309 §2 (AwaiSpec 8aa8b9d5): fail-closed verification of git-tracked
// apps/itonami/app-descriptor.json against closed-world schema, canonical noun.verb
// naming (zero legacy hyphenated names), and 1:1 parity with otehon/shell runtime.
const { clientRuntimeProblems } = await import(new URL('../../../otehon/shell/vendor/kotoba-client-runtime.js', import.meta.url));
await import(new URL('../../../otehon/shell/scripts/sync-vendor.mjs', import.meta.url));
const { CANONICAL_OPERATION_RE, DEFAULT_RELAY_ORIGIN, LEGACY_OPERATION_ALIASES, osOperations, runtimeDescriptor } =
  await import(new URL('../../../otehon/shell/src/runtime.js', import.meta.url));
const descriptorPath = path.join(app, 'app-descriptor.json');
const descriptorBytes = await readFile(descriptorPath);
const descriptor = JSON.parse(descriptorBytes.toString('utf8'));
const expectedDescriptor = runtimeDescriptor('index.html', osOperations(DEFAULT_RELAY_ORIGIN));
const descriptorCaps = [...new Set((descriptor.operations ?? []).map(o => o.capability))];
const descriptorProblems = clientRuntimeProblems(descriptor, descriptorCaps, ['https://tauri.localhost']);
if (descriptorProblems.length) throw Error('app-descriptor.json schema invalid: ' + JSON.stringify(descriptorProblems));
const legacyNames = new Set(Object.keys(LEGACY_OPERATION_ALIASES).map(k => k.split('/')[2]));
for (const op of descriptor.operations) {
  if (!CANONICAL_OPERATION_RE.test(op.operation) || op.operation.includes('-') || legacyNames.has(op.operation)) {
    throw Error('app-descriptor.json contains non-canonical or legacy operation: ' + op.operation);
  }
}
if (JSON.stringify(descriptor) !== JSON.stringify(expectedDescriptor)) {
  throw Error('app-descriptor.json drifted from otehon/shell runtimeDescriptor(osOperations)');
}
const descriptorSha256 = sha(descriptorBytes);
const source = path.join(shell, 'dist');
const dest = path.join(app, 'dist');
// Provenance: refuse dirty or stale shell inputs before attributing the bundle.
// dist/ is gitignored, so cleanliness covers tracked sources and the mtime
// check below covers staleness against the prebuilt shell bundle.
if (execFileSync('git', ['status', '--porcelain', '--', 'otehon/shell'], {cwd: repo, encoding: 'utf8'}).trim() !== '')
  throw Error('uncommitted owning shell sources; commit or discard first');
const shellMtime = Math.max(...execFileSync('git', ['ls-files', '-z', 'otehon/shell'], {cwd: repo, encoding: 'utf8'}).split('\0').filter(Boolean)
  .map(f => statSync(path.join(repo, f)).mtimeMs));
const distMtime = statSync(path.join(source, 'index.html')).mtimeMs;
if (!(distMtime >= shellMtime)) throw Error('stale owning shell bundle; rebuild the Nix shell first');
async function files(root, rel='') {
  let result=[];
  for (const e of await readdir(path.join(root,rel),{withFileTypes:true})) {
    const name=path.join(rel,e.name);
    if(e.isSymbolicLink())throw Error('bundle symlink refused');
    if(e.isDirectory())result.push(...await files(root,name));
    else if(e.isFile())result.push(name);
    else throw Error('non-file bundle entry');
  }
  return result.sort();
}
const input=await files(source);
if(!input.includes('index.html') || !input.includes('assets/main.js'))throw Error('build owning Nix shell first');
// Recreate dest from empty: an incremental copy would keep files the owning
// shell has since removed, shipping obsolete assets at a stable WebView origin.
await rm(dest,{recursive:true,force:true});
await mkdir(dest,{recursive:true});
await cp(source,dest,{recursive:true});
// App-owned offline capability contract (awai.itonami.offline-capabilities.v1),
// shipped as a pinned static asset next to the unchanged shell bundle.
await cp(path.join(app,'src','offline-capabilities.js'),path.join(dest,'offline-capabilities.js'));
// Stage verified git-tracked app-descriptor.json on the shipping surface.
await writeFile(path.join(dest, 'app-descriptor.json'), descriptorBytes);
const original=await readFile(path.join(dest,'index.html'),'utf8');
if(/__(CONNECT_SRC|SCRIPT_SRC|STYLE_SRC|IMAGE_SRC|DAPPS_JSON|RELAY_ORIGIN)__/.test(original))throw Error('unresolved shell template');
const html=original.replace("<head>", '<head>\n    <meta name="viewport" content="width=device-width, initial-scale=1">').replace(/(connect-src[^;"\n]*)/, '$1 ipc: http://ipc.localhost').replace(/(img-src[^;"\n]*)/, '$1 data:');
const csp=html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
if(!csp || !csp.includes("default-src 'none'") || !csp.includes("script-src 'self'"))throw Error('HTTP/self shell CSP required');
await writeFile(path.join(dest,'index.html'),html);
const nativeSecurity = {app: {security: {csp: csp + "; object-src 'none'; base-uri 'none'; form-action 'none'"}}};
for (const platform of ['android', 'macos']) {
  await writeFile(path.join(app, `src-tauri/tauri.${platform}.conf.json`), JSON.stringify(nativeSecurity, null, 2) + '\n');
}
const artifacts={};
for (const name of await files(dest)) if(name!=='itonami-bundle.json') {
  const b=await readFile(path.join(dest,name));artifacts[name]={bytes:b.length,sha256:sha(b)};
}
const revision=execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).trim();
const shellTree=execFileSync('git',['rev-parse','HEAD:otehon/shell'],{cwd:repo,encoding:'utf8'}).trim();
await writeFile(path.join(dest,'itonami-bundle.json'),JSON.stringify({schema:'awai.itonami.tauri-bundle.v1',revision,shellTree,broker:pins,descriptorSha256,ui:'otehon/shell/dist; unchanged composition',htmlChange:'device viewport and local Tauri IPC CSP transport',artifacts},null,2)+'\n');
console.log('Packaged owning NixOS shell:',Object.keys(artifacts).length,'files');
