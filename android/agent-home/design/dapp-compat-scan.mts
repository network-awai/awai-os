// Counts how far each local Tauri app is wrapped for install by the compatibility specs (AWAI-4388).
// Read-only: it lists files, reads small manifests and runs `git grep` for `ui://`. It writes nothing but --out.
//   node dapp-compat-scan.mts [--root ~/github] [--registry packages/itonami-mcp-app/apps.json] [--out scan.json]
// Owner decision 2026-12-10 (AWAI-4389): Awai apps are Tauri APK / desktop apps; the one Itonami MCP app connects
// them to agent hosts. So the measured metric is `connected`: the share of Tauri apps whose operations the Itonami
// MCP app registry (--registry) lists. `installable` (own agent plugin manifest) is kept for history only.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";

export interface AppRow {
  repo: string; tauriConf: string; identifier: string | null; tauriVersion: string | null;
  /** Itonami dapp when a bot profile exists (hermes/profiles/<name>/), else Awai app (distribution index §0). */
  kind: "itonami-dapp" | "awai-app";
  agentPlugin: boolean; mcpConfig: boolean; codexPlugin: boolean; claudePlugin: boolean;
  mcpbManifest: boolean; registryServerJson: boolean; mcpAppsUi: boolean | null;
}

const args = process.argv.slice(2);
const opt = (k: string, d: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const root = opt("--root", join(homedir(), "github"));
const out = opt("--out", "");
const registry = opt("--registry", "");

function findConfs(base: string, depth: number, acc: string[]) {
  if (depth < 0 || !existsSync(base)) return;
  for (const e of readdirSync(base, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name === "node_modules" || e.name === "target" || e.name === ".git") continue;
    const p = join(base, e.name);
    if (e.name === "src-tauri" && existsSync(join(p, "tauri.conf.json"))) acc.push(join(p, "tauri.conf.json"));
    else findConfs(p, depth - 1, acc);
  }
}
function gitRoot(p: string): string {
  try { return execFileSync("git", ["-C", p, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim(); } catch { return p; }
}
const readJson = (p: string) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } };

export function scan(rootDir: string): AppRow[] {
  const confs: string[] = [];
  for (const org of ["network-awai", "cloud-itonami"]) findConfs(join(rootDir, org), 4, confs);
  return confs.sort().map((c) => {
    const repo = gitRoot(dirname(c));
    const conf = readJson(c) ?? {};
    const cargo = existsSync(join(dirname(c), "Cargo.toml")) ? readFileSync(join(dirname(c), "Cargo.toml"), "utf8") : "";
    const tv = cargo.match(/^tauri\s*=\s*(?:\{[^}]*version\s*=\s*)?"([^"]+)"/m);
    const plugin = readJson(join(repo, "plugin.json"));
    const profiles = join(repo, "hermes", "profiles");
    let ui: boolean | null = null;
    try { execFileSync("git", ["-C", repo, "grep", "-q", "-I", "ui://", "--", ":!*.md"], { stdio: "ignore" }); ui = true; }
    catch (e: any) { ui = e?.status === 1 ? false : null; }
    return {
      repo: relative(rootDir, repo), tauriConf: relative(repo, c), identifier: conf.identifier ?? null,
      tauriVersion: tv ? tv[1] : null,
      kind: existsSync(profiles) && readdirSync(profiles).length > 0 ? "itonami-dapp" : "awai-app",
      agentPlugin: !!plugin && String(plugin.$schema ?? "").includes("agent-plugins.org"),
      mcpConfig: existsSync(join(repo, "mcp.json")),
      codexPlugin: existsSync(join(repo, ".codex-plugin", "plugin.json")),
      claudePlugin: existsSync(join(repo, ".claude-plugin", "plugin.json")),
      mcpbManifest: !!readJson(join(repo, "manifest.json"))?.server,
      registryServerJson: existsSync(join(repo, "server.json")),
      mcpAppsUi: ui,
    } as AppRow;
  });
}

export function summarize(rows: AppRow[], registryIds: string[] = []) {
  const n = rows.length, count = (f: (r: AppRow) => boolean) => rows.filter(f).length;
  const ids = new Map<string, number>(); for (const r of rows) if (r.identifier) ids.set(r.identifier, (ids.get(r.identifier) ?? 0) + 1);
  return {
    tauriApps: n, itonamiDapps: count((r) => r.kind === "itonami-dapp"), awaiApps: count((r) => r.kind === "awai-app"),
    agentPlugin: count((r) => r.agentPlugin), mcpConfig: count((r) => r.mcpConfig), codexPlugin: count((r) => r.codexPlugin),
    claudePlugin: count((r) => r.claudePlugin), mcpbManifest: count((r) => r.mcpbManifest),
    registryServerJson: count((r) => r.registryServerJson), mcpAppsUi: count((r) => r.mcpAppsUi === true),
    mcpAppsUiUnknown: count((r) => r.mcpAppsUi === null),
    installable: n ? count((r) => r.agentPlugin && r.mcpConfig) / n : NaN,
    registryApps: registryIds.length,
    connectedApps: new Set(rows.filter((r) => r.identifier && registryIds.includes(r.identifier)).map((r) => r.identifier)).size,
    connected: n ? rows.filter((r) => r.identifier && registryIds.includes(r.identifier)).length / n : NaN,
    duplicateIdentifiers: [...ids].filter(([, k]) => k > 1).map(([id]) => id).sort(),
    tauriVersions: [...new Set(rows.map((r) => r.tauriVersion ?? "unknown"))].sort(),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rows = scan(root);
  const registryIds: string[] = registry ? JSON.parse(readFileSync(registry, "utf8")).apps.map((a: any) => a.appId) : [];
  const summary = summarize(rows, registryIds);
  const doc = { schema: "awai.dapp-compat-scan.v1", scannedAt: new Date().toISOString(), root: "~/github", summary, rows };
  if (out) writeFileSync(out, JSON.stringify(doc, null, 2) + "\n");
  console.log(JSON.stringify(summary, null, 1));
}
