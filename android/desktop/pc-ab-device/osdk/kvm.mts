// KVM screen-operation playbooks (AWAI-4381): data in, PiKVM API calls out, cut at checkpoints.
//
// A playbook is a list of steps. compile() turns it into segments: each segment is the API calls to send, then
// the checkpoint the operator (agent) must confirm on a fresh frame before sending the next segment. The mouse is
// relative (usb_rel), so every move starts from a park in the top-left corner and the compiler tracks the pointer.
// Secret steps carry a name only; the value is supplied at run time and never appears in the output.
//
//   node kvm.mts list
//   node kvm.mts compile --playbook settings-open-wireless-debugging
import { readFileSync } from "node:fs";

export type Step =
  | { op: "park" } | { op: "move"; x: number; y: number } | { op: "click" }
  | { op: "key"; key: string; repeat?: number } | { op: "combo"; keys: string[] }
  | { op: "wheel"; dy: number; repeat?: number } | { op: "wait"; ms: number }
  | { op: "secret"; name: string } | { op: "checkpoint"; name: string; expect: string[] };
export type Playbook = { id: string; purpose: string; verifiedOn: string; steps: (Step & { note?: string })[] };
export type Book = { schema: string; frame: { width: number; height: number }; playbooks: Playbook[] };
export type Call = { path: string } | { waitMs: number } | { secret: string };
export type Segment = { calls: Call[]; checkpoint?: { name: string; expect: string[] } };

const MAX = 127;
const PARK = 25; // 25 x 127 counts > 1920 px: the pointer is pinned in the corner
const KEY_GAP = 350;

export function validate(b: Book): string[] {
  const errs: string[] = [];
  const seen = new Set<string>();
  for (const p of b.playbooks) {
    if (seen.has(p.id)) errs.push(`duplicate playbook ${p.id}`);
    seen.add(p.id);
    if (!p.verifiedOn) errs.push(`${p.id}: verifiedOn is required`);
    if (p.steps[0]?.op !== "checkpoint") errs.push(`${p.id}: must start with a checkpoint`);
    if (p.steps.at(-1)?.op !== "checkpoint") errs.push(`${p.id}: must end with a checkpoint`);
    let parked = false;
    for (const s of p.steps) {
      if (s.op === "park") parked = true;
      if (s.op === "move") {
        if (!parked) errs.push(`${p.id}: move before park`);
        if (s.x < 0 || s.y < 0 || s.x > b.frame.width || s.y > b.frame.height) errs.push(`${p.id}: move (${s.x},${s.y}) outside the frame`);
      }
      if (s.op === "secret" && !/^[a-z][a-z0-9-]*$/.test(s.name)) errs.push(`${p.id}: secret step must name a secret, not hold a value`);
    }
    const digits = p.steps.reduce((n, s) => n + (s.op === "key" && /^Digit\d$/.test(s.key) ? (s.repeat ?? 1) : 0), 0);
    if (digits >= 4) errs.push(`${p.id}: ${digits} digit keys look like a PIN; use a secret step`);
  }
  return errs;
}

/** Relative mouse moves from (fx,fy) to (tx,ty), each axis at most 127 counts per call. */
export function moves(fx: number, fy: number, tx: number, ty: number): Call[] {
  const out: Call[] = [];
  let dx = tx - fx, dy = ty - fy;
  while (dx !== 0 || dy !== 0) {
    const sx = Math.max(-MAX, Math.min(MAX, dx)), sy = Math.max(-MAX, Math.min(MAX, dy));
    out.push({ path: `/api/hid/events/send_mouse_relative?delta_x=${sx}&delta_y=${sy}` });
    dx -= sx; dy -= sy;
  }
  return out;
}

const press = (key: string, state: boolean): Call => ({ path: `/api/hid/events/send_key?key=${key}&state=${state}` });

export function compile(p: Playbook): Segment[] {
  const segs: Segment[] = [];
  let cur: Call[] = [];
  let x = 0, y = 0;
  for (const s of p.steps) {
    switch (s.op) {
      case "checkpoint": segs.push({ calls: cur, checkpoint: { name: s.name, expect: s.expect } }); cur = []; break;
      case "park": for (let i = 0; i < PARK; i++) cur.push({ path: `/api/hid/events/send_mouse_relative?delta_x=-${MAX}&delta_y=-${MAX}` }); x = 0; y = 0; break;
      case "move": cur.push(...moves(x, y, s.x, s.y)); x = s.x; y = s.y; break;
      case "click": cur.push({ path: "/api/hid/events/send_mouse_button?button=left&state=true" }, { waitMs: 100 }, { path: "/api/hid/events/send_mouse_button?button=left&state=false" }); break;
      case "key": for (let i = 0; i < (s.repeat ?? 1); i++) cur.push({ path: `/api/hid/events/send_key?key=${s.key}` }, { waitMs: KEY_GAP }); break;
      case "combo": for (const k of s.keys) cur.push(press(k, true), { waitMs: 120 }); for (const k of [...s.keys].reverse()) cur.push(press(k, false)); break;
      case "wheel": for (let i = 0; i < (s.repeat ?? 1); i++) cur.push({ path: `/api/hid/events/send_mouse_wheel?delta_x=0&delta_y=${s.dy}` }, { waitMs: 150 }); break;
      case "wait": cur.push({ waitMs: s.ms }); break;
      case "secret": cur.push({ secret: s.name }); break;
    }
  }
  if (cur.length) segs.push({ calls: cur });
  return segs;
}

function main(argv: string[]) {
  const i = argv.indexOf("--in");
  const b: Book = JSON.parse(readFileSync(i >= 0 ? argv[i + 1] : "kvm-playbooks.json", "utf8"));
  const errs = validate(b);
  for (const e of errs) console.error(`error: ${e}`);
  if (errs.length) { process.exitCode = 1; return; }
  if (argv[0] === "list") { for (const p of b.playbooks) console.log(`${p.id}  (${p.verifiedOn})  ${p.purpose}`); return; }
  if (argv[0] === "compile") {
    const id = argv[argv.indexOf("--playbook") + 1];
    const p = b.playbooks.find(x => x.id === id);
    if (!p) { console.error(`no playbook ${id}`); process.exitCode = 2; return; }
    console.log(JSON.stringify(compile(p), null, 1));
    return;
  }
  console.error("usage: kvm.mts list | compile --playbook ID");
  process.exitCode = 2;
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
