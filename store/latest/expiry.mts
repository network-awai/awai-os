// AWAI-3776: how long the published key list and pointer still hold.
//   node store/latest/expiry.mts [--json]     0: nothing to do   1: sign a new one now   2: a file cannot be read
// It reads dates only. Whether a signature is right is checked by the key-list Actions and on the device.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const DAY = 86_400;
// The key list lasts 180 days and needs the root, so it is due 45 days ahead. The pointer lasts 30 and is due at 10.
export const DUE_DAYS = {keys: 45, pointer: 10} as const;
export type Row = {what: 'keys' | 'pointer'; sequence: number; expiresAt: number; daysLeft: number;
  state: 'ok' | 'due' | 'expired'; next: string};

export function expiry(keysRaw: string, pointerRaw: string, now: number): Row[] {
  const list = /^itonami\.store\.keys\.v1\nsequence (\d+)\nissued (\d+)\nexpires (\d+)\n/.exec(keysRaw);
  const pointer = JSON.parse(pointerRaw);
  if (!list || pointer.schema !== 'itonami.store.latest.v1' || !Number.isSafeInteger(pointer.expiresAt)) throw Error('store-latest-format');
  const listEnds = Number(list[3]);
  const row = (what: Row['what'], sequence: number, expiresAt: number, next: string): Row => {
    const daysLeft = Math.floor((expiresAt - now) / DAY);
    return {what, sequence, expiresAt, daysLeft, state: now >= expiresAt ? 'expired' : daysLeft < DUE_DAYS[what] ? 'due' : 'ok', next};
  };
  return [
    row('keys', Number(list[1]), listEnds, `sign key list sequence ${Number(list[1]) + 1} (store/keys/OPERATIONS.md, "Before it expires")`),
    row('pointer', pointer.sequence, pointer.expiresAt, `sign pointer sequence ${pointer.sequence + 1} (store/latest/README.md)`),
  ];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const raw = (name: string): string => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8')).raw;
    const rows = expiry(raw('keys-envelope.json'), raw('pointer-envelope.json'), Math.floor(Date.now() / 1000));
    if (process.argv.includes('--json')) console.log(JSON.stringify({schema: 'awai.store-expiry.v1', rows}, null, 2));
    else for (const r of rows) console.log(`${r.what} sequence ${r.sequence}: ${r.state}, ${r.daysLeft} days left (${new Date(r.expiresAt * 1000).toISOString().slice(0, 10)})${r.state === 'ok' ? '' : ` -> ${r.next}`}`);
    process.exitCode = rows.some(r => r.state !== 'ok') ? 1 : 0;
  } catch (error) { console.error((error as Error).message); process.exitCode = 2; }
}
