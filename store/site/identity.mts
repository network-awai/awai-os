// AWAI-4208: is what https://store.itonami.app returns the release that was published?
//   node store/site/identity.mts <root CID from the publication record> [--json]
// The expected bytes come from the root: a UnixFS directory names every file by its SHA-256, so the block is checked
// against the root and nothing the site itself says is trusted. The rules: docs/contracts/distribution-byte-identity.md
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readbackAll, storeChecks} from './verify-publication.mjs';

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
export type Expected = Record<string, {sha256: string; bytes: number}>;

function cidBytes(cid: string): Buffer {
  if (!/^b[a-z2-7]+$/.test(cid)) throw Error('root-cid');
  const out: number[] = [];
  let bits = 0, value = 0;
  for (const c of cid.slice(1)) {
    value = (value << 5 | BASE32.indexOf(c)) & 0xffff; bits += 5;
    if (bits >= 8) { bits -= 8; out.push(value >> bits & 0xff); }
  }
  return Buffer.from(out);
}
// CIDv1, SHA-256, 32 bytes, with the given codec: the digest is the last 32 bytes.
function sha256Of(cid: Buffer, codec: number): string {
  if (cid.length !== 36 || cid[0] !== 1 || cid[1] !== codec || cid[2] !== 0x12 || cid[3] !== 0x20) throw Error('cid-kind');
  return cid.subarray(4).toString('hex');
}
function* fields(bytes: Buffer): Generator<[number, Buffer | number]> {
  let at = 0;
  const varint = () => {
    let n = 0, scale = 1;
    for (;;) {
      if (at >= bytes.length || scale > 2 ** 42) throw Error('block-shape');
      const b = bytes[at++]; n += (b & 0x7f) * scale; scale *= 128;
      if (b < 0x80) return n;
    }
  };
  while (at < bytes.length) {
    const key = varint(), wire = key & 7;
    if (wire === 0) { yield [key >> 3, varint()]; continue; }
    if (wire !== 2) throw Error('block-shape');
    const size = varint();
    if (at + size > bytes.length) throw Error('block-shape');
    yield [key >> 3, bytes.subarray(at, at += size)];
  }
}

/** The files a published root names. Throws when the block is not that root, or a file is more than one raw block. */
export function filesOfRoot(root: string, block: Buffer): Expected {
  if (createHash('sha256').update(block).digest('hex') !== sha256Of(cidBytes(root), 0x70)) throw Error('root-digest');
  const files: Expected = {};
  for (const [field, link] of fields(block)) {
    if (field !== 2 || typeof link === 'number') continue;
    const part = new Map(fields(link));
    const name = String(part.get(2)), cid = part.get(1), size = part.get(3);
    if (!Buffer.isBuffer(cid) || typeof size !== 'number' || Object.hasOwn(files, name)) throw Error('block-shape');
    files[name] = {sha256: sha256Of(cid, 0x55), bytes: size};
  }
  for (const name of ['index.html', 'site-manifest.json', 'style.css', 'logo.png'])
    if (!files[name]) throw Error(`root-file ${name}`);
  return files;
}

async function main(argv: string[]): Promise<number> {
  const [root, flag, ...rest] = argv;
  if (!root || (flag && flag !== '--json') || rest.length) {
    console.error('usage: node store/site/identity.mts <root CID> [--json]');
    return 2;
  }
  const answer = await fetch(`https://yataverse.com/ipfs/${root}?format=raw`, {signal: AbortSignal.timeout(30_000)});
  if (answer.status !== 200) throw Error(`root-block ${answer.status}`);
  const expected = filesOfRoot(root, Buffer.from(await answer.arrayBuffer()));
  const startedAt = new Date().toISOString();
  const results = await readbackAll(storeChecks(expected));
  const receipt = {schema: 'awai.distribution-identity.v1', root, ok: results.every(r => r.ok), startedAt,
    finishedAt: new Date().toISOString(), expected, results};
  if (flag) console.log(JSON.stringify(receipt, null, 2));
  else {
    for (const r of results) console.log(r.ok ? 'ok  ' : 'FAIL', r.target, r.profile ?? '-', r.requestedEncoding, '->',
      r.contentEncoding, r.reason ?? '');
    console.log(`${results.filter(r => r.ok).length}/${results.length} responses are the bytes of ${root}`);
  }
  return receipt.ok ? 0 : 1;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2)).then(code => { process.exitCode = code; },
    error => { console.error((error as Error).message); process.exitCode = 2; });
