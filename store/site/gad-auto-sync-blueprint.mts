#!/usr/bin/env node
// Typed blueprint for automatic store.itonami.app rebuild + verify + republish
// on bare-metal KVM `gad` (systemd user timer) and Awai VM CI (.awai/ci.json).
// Zero .sh/.mjs scripts and zero GitHub Actions billing (AWAI-3758 / AWAI-4412).
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const GAD_BLUEPRINT_SCHEMA = "awai.store-site.auto-sync-blueprint.v1" as const;

export interface GadStoreSyncBlueprintOptions {
  nodeBin?: string;
  repoDir?: string;
  envFile?: string;
  outDir?: string;
  receiptPath?: string;
  onCalendar?: string;
  randomizedDelaySec?: number;
  warnDays?: number;
  publish?: boolean;
  syncUrl?: string;
}

export interface GadStoreSyncBlueprint {
  schema: typeof GAD_BLUEPRINT_SCHEMA;
  serviceUnitName: string;
  serviceUnitContent: string;
  timerUnitName: string;
  timerUnitContent: string;
  awaiVmCiStep: {
    id: string;
    run: string;
  };
  installCommands: string[];
  notes: string[];
}

export function renderGadStoreSyncBlueprint(
  options: GadStoreSyncBlueprintOptions = {},
): GadStoreSyncBlueprint {
  const nodeBin = options.nodeBin ?? "/home/gad/.local/bin/node";
  const repoDir = options.repoDir ?? "/home/gad/workspaces/awai-os";
  const envFile = options.envFile ?? "%h/.config/awai-store-site-sync.env";
  const outDir = options.outDir ?? "/dev/shm/awai-store-site-sync";
  const receiptPath =
    options.receiptPath ?? "%h/.local/state/awai-store-site/last-receipt.json";
  const onCalendar = options.onCalendar ?? "*:0/30";
  const randomizedDelaySec = options.randomizedDelaySec ?? 120;
  const warnDays = options.warnDays ?? 7;
  const syncUrlFlag = options.syncUrl ? ` --sync-url ${options.syncUrl}` : "";
  // CLI publish flag is omitted by default so AWAI_STORE_PUBLISH=1 inside the 0600 env file
  // activates live publishing without modifying the unit file (dry-run-safe out of the box).
  const modeFlag = options.publish === true ? " --publish" : "";

  const execArgs = [
    nodeBin,
    "store/site/sync-from-pointer.mts",
    "--out",
    outDir,
    "--warn-days",
    String(warnDays),
    "--receipt-out",
    receiptPath,
  ].join(" ");

  const serviceUnitName = "awai-store-site-sync.service";
  const timerUnitName = "awai-store-site-sync.timer";

  const serviceUnitContent = `[Unit]
Description=Itonami Store (store.itonami.app) pointer sync, verify, and republish
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
WorkingDirectory=${repoDir}
# Optional 0600 env file holding CLOUDFLARE_ZONE_ID, AWAI_STORE_PUBLISH=1, and
# CLOUDFLARE_API_TOKEN (Zone:DNS:Read + Zone:DNS:Edit scoped to itonami.app),
# plus optional YATAVERSE_CLI / AWAI_STORE_SYNC_URL. Never commit secrets into Git.
EnvironmentFile=-${envFile}
ExecStartPre=/usr/bin/git -C ${repoDir} fetch --depth 1 origin main
ExecStartPre=/usr/bin/git -C ${repoDir} checkout --detach FETCH_HEAD
ExecStartPre=/bin/rm -rf ${outDir} ${outDir}-cars
ExecStart=${execArgs}${modeFlag}${syncUrlFlag}
ExecStopPost=/bin/rm -rf ${outDir} ${outDir}-cars
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
`;

  const timerUnitContent = `[Unit]
Description=Periodic Itonami Store pointer sync and expiry guard (AWAI-3758 / AWAI-4412)

[Timer]
OnCalendar=${onCalendar}
RandomizedDelaySec=${randomizedDelaySec}
Persistent=true
Unit=${serviceUnitName}

[Install]
WantedBy=timers.target
`;

  return {
    schema: GAD_BLUEPRINT_SCHEMA,
    serviceUnitName,
    serviceUnitContent,
    timerUnitName,
    timerUnitContent,
    awaiVmCiStep: {
      id: "store-site",
      run: "node --test store/site/build.test.mjs store/site/verify-publication.test.mjs store/site/sync-from-pointer.test.mts",
    },
    installCommands: [
      "mkdir -p ~/.config/systemd/user ~/.local/state/awai-store-site",
      "chmod 700 ~/.local/state/awai-store-site",
      `node store/site/gad-auto-sync-blueprint.mts --write-dir ~/.config/systemd/user`,
      "systemctl --user daemon-reload && systemctl --user enable --now awai-store-site-sync.timer",
      "systemctl --user start awai-store-site-sync.service",
    ],
    notes: [
      "Uses /home/gad/.local/bin/node (Node v22.23.3+) because /usr/bin/node on gad is v18 and cannot strip .mts types.",
      "Dry-run-safe by default: set AWAI_STORE_PUBLISH=1 and CLOUDFLARE_API_TOKEN in ~/.config/awai-store-site-sync.env (0600) to activate live cutover and automatic republishing.",
      "Cleans /dev/shm/awai-store-site-sync and its -cars sibling in both ExecStartPre and ExecStopPost.",
      "When CLOUDFLARE_API_TOKEN is absent, sync-from-pointer.mts fails closed with requiresOwner=true and records the uploaded UnixFS CID + rollback DNSLink in last-receipt.json.",
      "Zero GitHub Actions billing: CI step runs on Awai VM CI (awai-repo-ci.mts on gad) via .awai/ci.json.",
    ],
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args[i + 1];
  };
  const blueprint = renderGadStoreSyncBlueprint({
    repoDir: value("--repo-dir"),
    envFile: value("--env-file"),
    syncUrl: value("--sync-url"),
    publish: args.includes("--publish") ? true : undefined,
  });
  const writeDir = value("--write-dir");
  if (writeDir) {
    mkdirSync(writeDir, { recursive: true });
    writeFileSync(join(writeDir, blueprint.serviceUnitName), blueprint.serviceUnitContent, "utf8");
    writeFileSync(join(writeDir, blueprint.timerUnitName), blueprint.timerUnitContent, "utf8");
    console.log(
      JSON.stringify(
        {
          schema: blueprint.schema,
          wrote: [
            join(writeDir, blueprint.serviceUnitName),
            join(writeDir, blueprint.timerUnitName),
          ],
        },
        null,
        2,
      ),
    );
  } else if (args.includes("--json") || args.length === 0) {
    console.log(JSON.stringify(blueprint, null, 2));
  } else {
    console.log(`# ${blueprint.serviceUnitName}\n${blueprint.serviceUnitContent}`);
    console.log(`# ${blueprint.timerUnitName}\n${blueprint.timerUnitContent}`);
  }
}
