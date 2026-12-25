// gad-cutover.mts: the two host steps of docs/otehon/store-site-dns-cutover-runbook.md (AWAI-4412 / AWAI-3758).
// Started through host-ops.mts (store-site-cutover), which adds the receipt.
//
//   activate     asks for the Cloudflare DNS token on this terminal without echo, sends it to gad over ssh stdin,
//                publishes the already uploaded site once and turns the sync timer on
//   stop-timer   turns the sync timer off (rollback)
//
// The token goes from the terminal to one 0600 file on gad. It is never in an argument, a file here or the output.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HOST = "gad";
const ENV_FILE = "/home/gad/.config/awai-store-site-sync.env";
const OUT = "/dev/shm/awai-store-site-sync";
const TIMER = "awai-store-site-sync.timer";
const AS_GAD = "sudo -u gad XDG_RUNTIME_DIR=/run/user/1000";
/** Cloudflare tokens are 40 or more URL-safe characters; anything else would also break the env file. */
const TOKEN = /^[A-Za-z0-9_-]{40,200}$/;

export function envFile(token: string): string {
  if (!TOKEN.test(token)) throw new Error("that is not a Cloudflare API token");
  return [
    "CLOUDFLARE_ZONE_ID=ec18ec8afbbb85f0c0aabaaceeba5890",
    "YATAVERSE_CLI=/home/gad/workspaces/app-itonami-yataverse/bin/yataverse.mts",
    "AWAI_STORE_PUBLISH=1",
    `CLOUDFLARE_API_TOKEN=${token}`,
    "",
  ].join("\n");
}

/**
 * The site that was uploaded for the published pointer. Its address depends on the build time, so activation builds with
 * the same time and finds the upload instead of needing write access. A new pointer needs a new upload and a new line here;
 * gad-cutover.test.mts fails until then.
 */
export const UPLOADED = {
  pointerSequence: 8,
  now: 1798159496,
  rootCid: "bafybeifeqb65behwrfgbbkt5gky7pcp2ehnq4vevdp4drfs6wfatdpiuae",
} as const;

export const ACTIVATE = [
  "set -eu",
  "umask 077",
  `cat > ${ENV_FILE}`,
  `chown gad:gad ${ENV_FILE}`,
  `${AS_GAD} git -C /home/gad/workspaces/awai-os fetch --quiet --depth 1 origin main`,
  `${AS_GAD} git -C /home/gad/workspaces/awai-os checkout --quiet --detach FETCH_HEAD`,
  `${AS_GAD} AWAI_STORE_NOW=${UPLOADED.now} env -C /home/gad/workspaces/awai-os /bin/sh -c "set -a; . ${ENV_FILE}; set +a; /home/gad/.local/bin/node store/site/sync-from-pointer.mts --publish --out ${OUT} --receipt-out /home/gad/.local/state/awai-store-site/last-receipt.json; code=\\$?; rm -rf ${OUT} ${OUT}-cars; exit \\$code"`,
  `${AS_GAD} systemctl --user enable --now ${TIMER}`,
].join("\n");

export const STOP_TIMER = `${AS_GAD} systemctl --user disable --now ${TIMER}`;

function readHidden(prompt: string): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY) throw new Error("run this on a terminal: the token is typed, never passed in");
  process.stderr.write(prompt);
  input.setRawMode(true);
  input.setEncoding("utf8");
  return new Promise((done, fail) => {
    let text = "";
    const stop = () => { input.setRawMode(false); input.pause(); input.off("data", onData); process.stderr.write("\n"); };
    const onData = (chunk: string) => {
      for (const c of chunk) {
        if (c === "\r" || c === "\n") { stop(); done(text); return; }
        if (c === "\u0003") { stop(); fail(new Error("cancelled")); return; }
        text = c === "\u007f" ? text.slice(0, -1) : text + c;
      }
    };
    input.on("data", onData);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode !== "activate" && mode !== "stop-timer") {
    console.error("Usage: gad-cutover.mts activate | stop-timer");
    process.exit(2);
  }
  const input = mode === "activate" ? envFile(await readHidden("Cloudflare DNS token (itonami.app): ")) : "";
  const r = spawnSync("ssh", [HOST, mode === "activate" ? ACTIVATE : STOP_TIMER], { input, stdio: ["pipe", "inherit", "inherit"] });
  if (r.status !== 0) { console.error(`${mode} failed on ${HOST}`); process.exit(1); }
  console.log(JSON.stringify({ ok: true, mode, host: HOST }));
}
