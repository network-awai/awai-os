// Takes a dead vsock address off an adb server on gad (AWAI-4687).
//
// An adb server tries an address it was once connected to four times a second, for ever, and writes a line each time. On
// 2026-12-25 the server of a finished OTA test (4 December, socket /dev/shm/awai-exact-ota.uHNSvgWe/adb.sock) had written
// 1 GB to /tmp/adb.0.log that way. `adb disconnect` ends it; the server and its other devices are not touched.
//
//   node host-ops.mts plan adb-dead-address -- --socket /dev/shm/<folder>/adb.sock --address vsock:<cid>:<port>
//   node host-ops.mts run  adb-dead-address --receipt <digest> -- <the same>
//
// Refused unless the server itself calls the address offline and no process on gad names its guest id.
import { pathToFileURL } from "node:url";
import { gad, q } from "./awai-pr-ci.mts";
import { buildRootOnlyHumanStep, GAD_NON_ROOT_UID, type RootOnlyGuardReceipt } from "./zero-root-host-ops.mts";

const SOCKET = /^\/dev\/shm\/[A-Za-z0-9._-]+\/adb\.sock$/, ADDRESS = /^vsock:(\d{1,10}):(\d{1,5})$/;

export function parseArgs(argv: string[]): { socket: string; address: string; cid: string } {
  const at = (n: string) => argv[argv.indexOf(n) + 1] ?? "";
  if (argv.length !== 4 || !argv.includes("--socket") || !argv.includes("--address")) throw new Error("usage: --socket /dev/shm/<folder>/adb.sock --address vsock:<cid>:<port>");
  const socket = at("--socket"), address = at("--address"), m = ADDRESS.exec(address);
  // the default server (tcp:5037) serves everybody; only a private one is named here
  if (!SOCKET.test(socket) || socket.includes("..")) throw new Error(`not a private adb socket in /dev/shm: ${socket}`);
  if (!m) throw new Error(`not a vsock address: ${address}`);
  return { socket, address, cid: m[1]! };
}

/** Why the address may still be of use, or null. `users` are the arguments of processes that name the guest id. */
export function whyNot(devices: string, address: string, users: string[]): string | null {
  const row = devices.split("\n").map((l) => l.trim().split(/\s+/)).find((f) => f[0] === address);
  if (!row) return "the server does not know this address";
  if (row[1] !== "offline") return `the address is ${row[1]}, not offline`;
  return users.length ? `a process names this guest id: ${users[0]!.slice(0, 120)}` : null;
}

/** Fail-closed ownership gate: uid=0 / unreadable /dev/shm adb sockets isolate as Rule 38 requiresOwner HumanStep (zero sudo). */
export function classifySocketAccess(
  ownerUid: number | null,
  accessible: boolean,
  socket: string,
  address: string,
): { allowed: true } | { allowed: false; gate: RootOnlyGuardReceipt } {
  if (accessible && (ownerUid === null || ownerUid === GAD_NON_ROOT_UID)) {
    return { allowed: true };
  }
  return {
    allowed: false,
    gate: buildRootOnlyHumanStep("root-owned-adb-socket-disconnect", {
      socket,
      address,
      ownerUid: ownerUid === null ? "unknown" : String(ownerUid),
    }),
  };
}

function main(argv: string[]): number {
  const a = parseArgs(argv), adb = `adb -L ${q(`localfilesystem:${a.socket}`)}`;
  const probe = gad(`stat -c '%u' "$(dirname ${q(a.socket)})" 2>/dev/null || echo unknown; test -r ${q(a.socket)} && test -S ${q(a.socket)} && echo READABLE || echo UNREADABLE`);
  const probeLines = probe.stdout.toString("utf8").trim().split("\n");
  const ownerRaw = probeLines[0]?.trim() ?? "";
  const ownerUid = /^\d+$/.test(ownerRaw) ? Number(ownerRaw) : null;
  const accessible = probe.status === 0 && probeLines[1]?.trim() === "READABLE";
  const access = classifySocketAccess(ownerUid, accessible, a.socket, a.address);
  if (!access.allowed) {
    console.error(JSON.stringify(access.gate));
    return 2;
  }
  // adb would start a server when none answers; the socket's own listener must exist first
  const listeners = gad("ss -xl");
  if (listeners.status !== 0 || !listeners.stdout.toString("utf8").includes(a.socket)) { console.error("no adb server listens on this socket"); return 1; }
  const seen = gad(`timeout 20 ${adb} devices`);
  if (seen.status !== 0) { console.error("no adb server answered on this socket"); return 1; }
  const procs = gad(`for p in /proc/[0-9]*; do tr '\\0' ' ' < "$p/cmdline"; echo; done 2>/dev/null`);
  if (procs.status !== 0 || !procs.stdout.length) { console.error("the processes of gad are not readable"); return 1; }
  const cid = new RegExp(`(?:cid|vsock_id|vsock)[ =:]${a.cid}(?!\\d)`);
  const users = procs.stdout.toString("utf8").split("\n").filter((l) => cid.test(l));
  const no = whyNot(seen.stdout.toString("utf8"), a.address, users);
  if (no) { console.error(`refused: ${no}`); return 1; }
  const done = gad(`timeout 20 ${adb} disconnect ${q(a.address)}; timeout 20 ${adb} devices`).stdout.toString("utf8");
  const gone = !done.split("\n").some((l) => l.split(/\s+/)[0] === a.address);
  console.log(JSON.stringify({ address: a.address, socket: a.socket, disconnected: gone, output: done.trim() }));
  return gone ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
