// local-server.mts: serve the awai-7735hs-fleet ontology on a local loopback OSDK server, for as long as the
// resident Yataverse server does not carry it (AWAI-4331).
//
//   AWAI_FLEET_YATAVERSE=<app-itonami-yataverse checkout with node_modules> \
//     node local-server.mts --data DIR [--port 8790]
//
// It reuses Yataverse's own server (src/osdk/server.mts, Foundry Ontology API v2 on 127.0.0.1 only) and its maker
// IR loader (fromMakerIr) with this folder's compiled ontology.json, profile "full", no synthetic rows. The data
// stays in --data. The bearer token is YATAVERSE_OSDK_TOKEN, or one generated into <data>/token (mode 0600) on
// the first start; it is never printed. Point fleet-ops at it with
//   YATAVERSE_OSDK_URL=http://127.0.0.1:8790 YATAVERSE_OSDK_TOKEN="$(cat <data>/token)" node fleet-ops.mts ...
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ONTOLOGY = "awai-7735hs-fleet";
const HERE = path.dirname(fileURLToPath(import.meta.url));

type Server = { url: string; port: number; close(): Promise<void>; stores: Map<string, { all(type: string): Record<string, unknown>[] }> };

/** Start the server from a Yataverse checkout. The caller owns the token and the data directory. */
export async function startFleetServer(options: { yataverse: string; token: string; dataDir: string; port?: number; also?: { id: string; ir: string }[] }): Promise<Server> {
  const root = path.resolve(options.yataverse);
  const serverFile = path.join(root, "src", "osdk", "server.mts");
  const modelFile = path.join(root, "src", "osdk", "model.mts");
  if (!existsSync(serverFile) || !existsSync(modelFile)) throw new Error(`${root} is not an app-itonami-yataverse checkout (no src/osdk/server.mts)`);
  if (!existsSync(path.join(root, "node_modules"))) throw new Error(`${root} has no node_modules: run pnpm install there`);
  const { startOsdkServer } = await import(pathToFileURL(serverFile).href);
  const { fromMakerIr } = await import(pathToFileURL(modelFile).href);
  const ir = JSON.parse(readFileSync(path.join(HERE, "ontology.json"), "utf8"));
  const model = fromMakerIr(ir, {
    id: ONTOLOGY,
    displayName: "Awai 7735HS fleet operations",
    description: "7735HS fleet units, EFI signing ledger, factory images, gate-admitted fleet operations, install steps and boot observations (local server, AWAI-4330).",
  });
  const also = (options.also ?? []).map(({ id, ir }) => fromMakerIr(JSON.parse(readFileSync(ir, "utf8")), { id, displayName: id, description: id }));
  mkdirSync(options.dataDir, { recursive: true });
  return startOsdkServer({ models: [model, ...also], token: options.token, dataDir: options.dataDir, port: options.port ?? 0, seed: false, profile: "full" });
}

/** YATAVERSE_OSDK_TOKEN, else <data>/token, created with mode 0600 when missing. */
export function tokenFor(dataDir: string): string {
  if (process.env.YATAVERSE_OSDK_TOKEN) return process.env.YATAVERSE_OSDK_TOKEN;
  const file = path.join(dataDir, "token");
  if (!existsSync(file)) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
  }
  return readFileSync(file, "utf8").trim();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const dataDir = flag("data");
  const yataverse = process.env.AWAI_FLEET_YATAVERSE;
  if (!dataDir || !path.isAbsolute(dataDir) || !yataverse) {
    console.error("usage: AWAI_FLEET_YATAVERSE=<yataverse checkout> node local-server.mts --data <absolute dir> [--port 8790]");
    process.exit(64);
  }
  const port = Number(flag("port") ?? 8790);
  // --also ID=IR.json, repeatable: another compiled ontology to serve beside the fleet's.
  const also = args.flatMap((a, i) => { const m = args[i - 1] === "--also" ? /^([a-z0-9-]+)=(.+)$/.exec(a) : null; return m ? [{ id: m[1], ir: path.resolve(m[2]) }] : []; });
  const server = await startFleetServer({ yataverse, token: tokenFor(dataDir), dataDir, port, also });
  console.log(`[fleet-osdk] ${ONTOLOGY} on ${server.url} (data ${dataDir}); token: ${process.env.YATAVERSE_OSDK_TOKEN ? "YATAVERSE_OSDK_TOKEN" : path.join(dataDir, "token")}`);
  const stop = () => server.close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
