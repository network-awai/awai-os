// Tanaoroshi's operations (AWAI-4392): read the ledgers the collector made and say where any file or directory came from.
// Loaded by the Itonami MCP app, by scripts/serve.mts and by operations/osdk.mts. Node 24, no dependencies. Ledgers are opened
// read-only. The one write, record, adds the user's own words to notes.jsonl. Nothing here can delete or change a file on a disk.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir, platform } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as domain from "../src/domain.js";
import { buildScreen } from "./screen.mts";
import * as dc from "../supervisor/consumers.mts";
import * as placement from "../supervisor/placement.mts";
import { spawnSync } from "node:child_process";

export const app = { appId: "network.itonami.tanaoroshi", title: "Tanaoroshi", version: "0.1.0",
  description: "Inventory of disks: where every file and directory came from, and the evidence. Stays on this device." };

const dataDir = platform() === "darwin" ? join(homedir(), "Library", "Application Support") : process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
export const home = () => process.env.TANAOROSHI_HOME ?? join(dataDir, app.appId);
const iso = (t: unknown) => (typeof t === "number" ? new Date(t * 1000).toISOString().replace(".000Z", "Z") : null);
const fail = (code: string, message: string): never => { throw Object.assign(new Error(message), { code }); };

type Vol = { id: string; host: string; display_root: string; size: number; free: number; scanned_at: string; entries: number; errors: number; container: string | null; db: DatabaseSync };
let opened: { key: string; vols: Map<string, Vol> } | undefined;
/** Every ledger in <home>/ledger, opened once. A new or replaced file is picked up on the next call. */
function volumes(): Map<string, Vol> {
  const dir = join(home(), "ledger");
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".db")).sort() : [];
  const key = dir + files.join("|");
  if (opened?.key === key) return opened.vols;
  for (const v of opened?.vols.values() ?? []) v.db.close();
  const vols = new Map<string, Vol>();
  for (const f of files) {
    const db = new DatabaseSync(join(dir, f), { readOnly: true });
    const row = db.prepare("SELECT * FROM volume").get() as any;
    // a scan that did not finish, or a ledger an older collector made
    if (!row || !db.prepare("SELECT 1 FROM sqlite_master WHERE name='summary'").get()) { db.close(); continue; }
    vols.set(row.id, { ...row, db });
  }
  opened = { key, vols };
  return vols;
}
const volume = (id: unknown): Vol => volumes().get(String(id)) ?? fail("no-volume", `no ledger for volume ${id}`);

const IMAGE = /\.(ext4|btrfs|img|qcow2|raw|vhdx|vmdk|vdi|dmg|iso|squashfs|erofs)$/i, ENCRYPTED = /\.(age|gpg)$/i, UNOPENED_MIN = 64 * 1024 ** 2;
export type Unopened = { path: string; bytes: number; reason: "image" | "encrypted" };
const unopenedOf = new WeakMap<DatabaseSync, Unopened[]>();
/** Large images and encrypted files whose contents no ledger holds: the ledger knows the file, not what is inside it. */
function unopened(v: Vol): Unopened[] {
  let all = unopenedOf.get(v.db);
  if (!all) {
    const rows = v.db.prepare("SELECT id,name,alloc FROM entry WHERE kind='f' AND alloc>=? ORDER BY alloc DESC").all(UNOPENED_MIN) as any[];
    all = rows.filter((r) => IMAGE.test(r.name) || ENCRYPTED.test(r.name)).map((r) => ({ path: pathOf(v, r.id), bytes: r.alloc, reason: ENCRYPTED.test(r.name) ? "encrypted" as const : "image" as const }));
    unopenedOf.set(v.db, all);
  }
  const containers = new Set([...volumes().values()].map((x) => x.container));
  return all.filter((u) => !containers.has(u.path));
}

/** Disks hold volumes: an image file on a disk is a volume too, and its bytes are already counted in the file. */
function describe(v: Vol) {
  const rows = (v.db.prepare("SELECT grade,entries,bytes FROM summary ORDER BY grade DESC").all() as any[]).map((r) => [r.grade, r.entries, r.bytes ?? 0]);
  return { id: v.id, host: v.host, root: v.display_root, container: v.container, size: v.size, free: v.free, scannedAt: v.scanned_at, unreadable: v.errors,
    grades: rows.map(([grade, entries, bytes]) => ({ grade, label: domain.label(grade), entries, bytes })), coverage: domain.coverage(rows), unopened: unopened(v) };
}

/** The share of a volume whose origin is known, as the ProvenanceReading object of supervisor/ontology.mts. */
export function provenanceReading(v: Pick<ReturnType<typeof describe>, "id" | "host" | "scannedAt" | "unreadable" | "grades" | "unopened">) {
  const sum = (key: "entries" | "bytes", from = 0) => v.grades.filter((g) => g.grade >= from).reduce((s, g) => s + g[key], 0);
  const share = (key: "entries" | "bytes", from: number) => (sum(key) > 0 ? sum(key, from) / sum(key) : null);
  return { provenanceReadingId: `${v.id}@${v.scannedAt}`, volumeId: v.id, host: v.host, scannedAt: v.scannedAt, entries: sum("entries"), bytes: sum("bytes"),
    knownByteShare: share("bytes", domain.inferred), evidencedByteShare: share("bytes", domain.inherited), recordedByteShare: share("bytes", domain.recorded),
    knownEntryShare: share("entries", domain.inferred), evidencedEntryShare: share("entries", domain.inherited), recordedEntryShare: share("entries", domain.recorded),
    unreadable: v.unreadable, unopenedFiles: v.unopened.length, unopenedBytes: v.unopened.reduce((s, u) => s + u.bytes, 0) };
}

function lookup(v: Vol, path: unknown): { row: any; chain: any[]; path: string } {
  const root = v.display_root.replace(/\/$/, ""), p = String(path ?? v.display_root).replace(/(.)\/+$/, "$1");
  if (p !== v.display_root && !p.startsWith(root + "/")) fail("outside", `${p} is not on ${v.id} (${v.display_root})`);
  const at = v.db.prepare("SELECT * FROM entry WHERE parent=? AND name=?");
  let row = v.db.prepare("SELECT * FROM entry WHERE id=1").get() as any;
  const chain = [{ row, path: v.display_root }];
  let here = root;
  for (const part of p.slice(root.length).split("/").filter(Boolean)) {
    row = at.get(row.id, part) ?? fail("not-found", `${here}/${part} は台帳にありません`);
    here += "/" + part;
    chain.push({ row, path: here });
  }
  return { row, chain, path: chain.at(-1)!.path };
}
function pathOf(v: Vol, id: number): string {
  const q = v.db.prepare("SELECT parent,name FROM entry WHERE id=?"), parts: string[] = [];
  for (let r = q.get(id) as any; r?.parent; r = q.get(r.parent) as any) parts.unshift(r.name);
  return v.display_root.replace(/\/$/, "") + "/" + parts.join("/");
}
const claimRow = (c: any) => ({ grade: c.grade, label: domain.label(c.grade), source: c.source, origin: c.origin, evidence: c.evidence, actor: c.actor, issue: c.issue, at: c.at });
const KINDS: Record<string, string> = { d: "フォルダー", f: "ファイル", l: "リンク", m: "別のディスクの入り口", o: "その他" };
const brief = (v: Vol, r: any, path: string) => ({ path, name: r.name, kind: r.kind, bytes: r.kind === "d" ? r.tree_alloc : r.alloc, files: r.kind === "d" ? r.tree_files : 1,
  unknownBytes: r.kind === "d" ? r.tree_unknown : r.grade === 0 ? r.alloc : 0, grade: r.grade, label: domain.label(r.grade), origin: r.origin ?? null, modified: iso(r.mtime),
  inside: [...volumes().values()].find((x) => x.container === path && x.id !== v.id)?.id ?? null });

const notesFile = () => join(home(), "notes.jsonl");
function notes(volumeId: string, path: string): any[] {
  if (!existsSync(notesFile())) return [];
  return readFileSync(notesFile(), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((n) => n.volume === volumeId && (path === n.path || path.startsWith(n.path.replace(/\/$/, "") + "/")));
}

/** Everything known about one path: what it is, its own evidence, its ancestors' evidence, and what changed between scans. */
function why(v: Vol, path: unknown) {
  const { row, chain, path: p } = lookup(v, path);
  const q = v.db.prepare("SELECT * FROM claim WHERE entry=? ORDER BY grade DESC, id");
  const own = (q.all(row.id) as any[]).map(claimRow);
  const above = chain.slice(0, -1).reverse().flatMap((a) => (q.all(a.row.id) as any[]).filter((c) => c.inherit).map((c) => ({ path: a.path, ...claimRow(c) })));
  const said = notes(v.id, p).map((n) => ({ path: n.path, at: n.at, origin: n.origin }));
  const owner = (v.db.prepare("SELECT name FROM owner WHERE uid=?").get(row.uid) as any)?.name ?? (row.uid === null ? null : `uid ${row.uid}`);
  const events = (v.db.prepare("SELECT at,kind,was FROM event WHERE path=? ORDER BY at").all(p) as any[]).map((e) => ({ ...e }));
  return { volume: v.id, path: p, kind: KINDS[row.kind], bytes: row.kind === "d" ? row.tree_alloc : row.alloc, files: row.kind === "d" ? row.tree_files : 1,
    unknownBytes: row.tree_unknown ?? (row.grade === 0 ? row.alloc : 0), grade: row.grade, label: domain.label(row.grade), meaning: domain.meaning(row.grade),
    created: iso(row.btime), modified: iso(row.mtime), owner, mode: (row.mode & 0o7777).toString(8), links: row.nlink, said, own, above: above.slice(0, 12), events, scannedAt: v.scanned_at };
}

/** The largest places with no evidence: directories that are almost all unknown while their parent is not. */
function gaps(v: Vol, limit: number) {
  const rows = v.db.prepare(`SELECT e.* FROM entry e JOIN entry p ON p.id=e.parent WHERE e.tree_unknown>0 AND e.kind='d' AND e.tree_unknown>=0.9*e.tree_alloc AND p.tree_unknown<0.9*p.tree_alloc
    UNION ALL SELECT e.* FROM entry e JOIN entry p ON p.id=e.parent WHERE e.grade=0 AND e.kind='f' AND e.alloc>=67108864 AND p.tree_unknown<0.9*p.tree_alloc`).all() as any[];
  return rows.sort((a, b) => (b.tree_unknown ?? b.alloc) - (a.tree_unknown ?? a.alloc)).slice(0, limit).map((r) => brief(v, r, pathOf(v, r.id)));
}

export const screens = [{ id: "app", title: "Tanaoroshi", html: () => buildScreen("mcp"), displayModes: ["inline", "fullscreen"], connectDomains: [] as string[] }];
const text = (max: number) => ({ type: "string", minLength: 1, maxLength: max });
const read = { readOnly: true, destructive: false, openWorld: false, screen: "app" };
const obj = (properties: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties });
export const operations = [
  { ...read, name: "volumes", title: "ディスクの棚卸しを見る", input: obj({}) },
  { ...read, name: "supervise", title: "worktree と空き容量の状態を見る", input: obj({}) },
  { ...read, name: "activity", title: "Mac の CPU・メモリ・ディスク・ネットワーク・エネルギーを見る", input: obj({}) },
  // Placement and disk-consumer rules (codex:folder-worktree-ontology): callers use these instead of ad-hoc scripts. All read
  // only; creating or removing a worktree runs only through supervisor/placement.mts create --execute and supervisor.mts finish --execute.
  { ...read, name: "zones", title: "フォルダーの置き場所の規則を見る", input: obj({}) },
  { ...read, name: "placement", title: "パスの置き場所を判定する", input: obj({ host: text(80), path: text(4096), kind: text(40) }, ["path"]) },
  { ...read, name: "placement-report", title: "worktree とフォルダーの配置を見る", input: obj({}) },
  { ...read, name: "create-worktree", title: "新しい worktree を作れるか確かめる（VALIDATE_ONLY）",
    input: obj({ host: text(80), org: text(80), repo: text(100), branch: text(200), agent: text(80), task: text(80) }, ["org", "repo", "branch", "agent", "task"]) },
  { ...read, name: "finish-check", title: "worktree を片付けられるか見る", input: obj({ path: text(4096) }, ["path"]) },
  { ...read, name: "shipPlan", title: "worktree の push・PR・finish の判定を見る", input: obj({ path: text(4096), action: text(20) }, ["path"]) },
  { ...read, name: "shipState", title: "branch と PR の状態を見る", input: obj({ path: text(4096) }, ["path"]) },
  { ...read, name: "cleanupPlan", title: "finish-worktree に進める worktree を見る", input: obj({}) },
  { ...read, name: "ship-plan", title: "worktree の push・PR・merge・finish の判定を見る", input: obj({ path: text(4096), action: text(20) }, ["path"]) },
  { ...read, name: "ship-state", title: "branch と PR の状態を見る", input: obj({ path: text(4096) }, ["path"]) },
  { ...read, name: "cleanup-plan", title: "finish-worktree に進める worktree を見る", input: obj({}) },
  { ...read, name: "classify-consumer", title: "ディスクを使うものの種類と置き場所を見る", input: obj({ host: text(80), path: text(4096) }, ["path"]) },
  { ...read, name: "decide-consumer", title: "ディスクを使うものの判定を見る", input: obj({ id: text(4200) }, ["id"]) },
  { ...read, name: "list", title: "フォルダーの中を見る", input: obj({ volume: text(200), path: text(4096) }, ["volume"]) },
  { ...read, name: "why", title: "来歴を調べる", input: obj({ volume: text(200), path: text(4096) }, ["volume", "path"]) },
  { ...read, name: "find", title: "名前で探す", input: obj({ volume: text(200), name: text(200) }, ["volume", "name"]) },
  { ...read, name: "provenance", title: "来歴の判明率を見る", input: obj({}) },
  { ...read, name: "gaps", title: "来歴が不明な場所を見る", input: obj({ volume: text(200) }, ["volume"]) },
  { ...read, name: "history", title: "前回からの変化を見る", input: obj({ volume: text(200) }, ["volume"]) },
  { name: "record", title: "来歴を書き足す", readOnly: false, destructive: false, openWorld: false, screen: "app",
    input: obj({ volume: text(200), path: text(4096), origin: text(400) }, ["volume", "path", "origin"]),
    consent: (a: any) => `Tanaoroshi の台帳に、「${a.path}」の来歴として「${a.origin}」を書き足します。ディスクのファイルは変わりません。` },
];

const LIST_MAX = 500;
export function call(name: string, a: any): { text: string; structured: any } {
  if (name === "volumes") {
    const vols = [...volumes().values()].map(describe);
    return { text: vols.map((v) => `${v.id}: ${domain.size(v.coverage.bytes)}, 来歴判明 ${domain.percent(v.coverage.known)}（根拠あり ${domain.percent(v.coverage.evidenced)}）`).join("\n") || "台帳はまだありません。", structured: { volumes: vols } };
  }
  if (name === "provenance") {
    const readings = [...volumes().values()].map(describe).map(provenanceReading);
    return { text: readings.map((r) => `${r.volumeId}: 来歴判明 容量 ${domain.percent(r.knownByteShare)}・件数 ${domain.percent(r.knownEntryShare)}、開いていないファイル ${r.unopenedFiles} 個（${domain.size(r.unopenedBytes)}）`).join("\n") || "台帳はまだありません。", structured: { readings } };
  }
  if (name === "supervise") {
    const file = join(home(), "supervisor", "latest.json");
    if (!existsSync(file)) return { text: "まだ測定していません。", structured: { reading: null } };
    const r = JSON.parse(readFileSync(file, "utf8")), w = r.levels.worktrees;
    return { text: [`worktree ${w.count} 件（目標 平均 ${r.limits.worktrees.mean}、最大 ${r.limits.worktrees.max}）`, ...r.disks.map((d: any) => `${d.name}: 空き ${d.freeGiB ?? "不明"} GB`), `制約: ${r.constraint ?? "なし"}`, `優先: ${r.priorities.join(" > ")}`].join("\n"), structured: { reading: r } };
  }
  if (name === "activity") {
    const file = join(home(), "supervisor", "activity.json");
    if (!existsSync(file)) return { text: "まだ測定していません。", structured: { reading: null } };
    const r = JSON.parse(readFileSync(file, "utf8")), NAMES: Record<string, string> = { cpu: "CPU", memory: "メモリ", disk: "ディスク", energy: "エネルギー" };
    const top = (k: string) => r.plan.users[k].slice(0, 3).map((g: any) => g.name).join("、") || "なし";
    return { text: [`制約: ${r.plan.constraint ? NAMES[r.plan.constraint] : "なし"}（${r.at}）`, `CPU: 空き ${r.cpu.free === null ? "不明" : domain.percent(r.cpu.free)}。使用の多い順に ${top("cpu")}`,
      `メモリ: ${top("memory")}`, `ディスク: ${top("disk")}`, `ネットワーク: ${top("network")}`].join("\n"), structured: { reading: r } };
  }
  const placed = placementCall(name, a);
  if (placed) return placed;
  const v = volume(a?.volume);
  if (name === "list") {
    const { row, path } = lookup(v, a.path);
    const base = path.replace(/\/$/, "");
    const all = v.db.prepare("SELECT e.*, c.origin FROM entry e LEFT JOIN claim c ON c.id=e.claim WHERE e.parent=? ORDER BY coalesce(e.tree_alloc,e.alloc) DESC LIMIT ?").all(row.id, LIST_MAX) as any[];
    const total = (v.db.prepare("SELECT count(*) n FROM entry WHERE parent=?").get(row.id) as any).n;
    const items = all.map((r) => brief(v, r, `${base}/${r.name}`));
    return { text: items.slice(0, 30).map((i) => `${domain.size(i.bytes)}\t${i.label}\t${i.name}\t${i.origin ?? ""}`).join("\n"), structured: { volume: v.id, path, total, items } };
  }
  if (name === "why") {
    const w = why(v, a.path);
    const lines = [...w.said.map((s) => `本人の記録: ${s.origin}（${s.path}）`), ...w.own.map((c) => `[${c.label}] ${c.origin} — ${c.evidence}`), ...w.above.map((c) => `[${c.path}] ${c.origin}`)];
    return { text: `${w.path}: ${w.label}\n${lines.join("\n") || "根拠は見つかっていません。"}`, structured: w };
  }
  if (name === "find") {
    const like = `%${String(a.name).replace(/[\\%_]/g, "\\$&")}%`;
    const rows = v.db.prepare("SELECT e.*, c.origin FROM entry e LEFT JOIN claim c ON c.id=e.claim WHERE e.name LIKE ? ESCAPE '\\' ORDER BY coalesce(e.tree_alloc,e.alloc) DESC LIMIT 100").all(like) as any[];
    const items = rows.map((r) => brief(v, r, pathOf(v, r.id)));
    return { text: items.map((i) => `${domain.size(i.bytes)}\t${i.label}\t${i.path}`).join("\n") || "見つかりません。", structured: { volume: v.id, items } };
  }
  if (name === "gaps") {
    const items = gaps(v, 50);
    return { text: items.map((i) => `${domain.size(i.unknownBytes)}\t${i.path}`).join("\n") || "不明な場所はありません。", structured: { volume: v.id, items } };
  }
  if (name === "history") {
    const counts = v.db.prepare("SELECT kind,count(*) n FROM event GROUP BY kind").all() as any[];
    const items = v.db.prepare("SELECT at,kind,path,was,size FROM event ORDER BY size DESC LIMIT 200").all() as any[];
    return { text: counts.map((c) => `${c.kind}: ${c.n}`).join("\n") || "比べる前回の棚卸しがまだありません。", structured: { volume: v.id, counts: counts.map((c) => ({ ...c })), items: items.map((i) => ({ ...i })) } };
  }
  if (name === "record") {
    const { path } = lookup(v, a.path), origin = String(a.origin).trim();
    if (!origin) fail("empty", "来歴が空です");
    mkdirSync(home(), { recursive: true });
    appendFileSync(notesFile(), JSON.stringify({ at: new Date().toISOString(), volume: v.id, path, origin: origin.slice(0, 400) }) + "\n", { mode: 0o600 });
    return { text: `書き足しました: ${basename(path)}`, structured: why(v, path) };
  }
  return fail("unknown-operation", `unknown operation ${name}`);
}

const supervisorFile = (n: string) => { const f = join(home(), "supervisor", n); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null; };
/** The placement and consumer operations. null when the name is not one of them. */
function placementCall(name: string, a: any): { text: string; structured: any } | null {
  if (name === "zones") {
    const zones = placement.FOLDER_ZONES.map(placement.zoneRow);
    return { text: zones.map((z) => `${z.zoneId}\t${z.status}\t${z.rootPattern}`).join("\n"), structured: { zones, limits: placement.LIMITS } };
  }
  if (name === "placement") {
    const p = placement.classifyPlacement(String(a.host ?? "mac"), String(a.path), a.kind as placement.PlacementKind | undefined);
    return { text: `${p.path}: ${p.zoneId}（${p.verdict}）${p.reason}`, structured: p };
  }
  if (name === "placement-report") {
    const r = supervisorFile("placement.json");
    if (!r) return { text: "まだ配置を調べていません（node supervisor/placement.mts report）。", structured: { report: null } };
    const { items, ...report } = r;
    return { text: [`worktree ${report.worktrees.counted} 件（${report.worktrees.level}）`, ...Object.entries(report.counts).flatMap(([h, z]: any) => Object.entries(z).map(([id, c]: any) => `${h} ${id}: worktree ${c.worktrees}, フォルダー ${c.folders}`)), `移す候補 ${report.migrate.length} 件`].join("\n"), structured: { report } };
  }
  if (name === "create-worktree") {
    // The plan only: VALIDATE_ONLY. Facts come from the last supervisor reading; an old or missing one fails closed.
    const r = supervisorFile("latest.json"), fresh = r && Date.now() - Date.parse(r.at) < 30 * 60000, host = String(a.host ?? "mac");
    const facts = { home: homedir(), worktrees: fresh ? r.levels?.worktrees?.count ?? null : null, freeGiB: fresh ? r.disks?.find((d: any) => d.id === (host === "gad" ? "gad" : "mac"))?.freeGiB ?? null : null,
      exists: false, at: new Date().toISOString() };
    const plan = placement.planCreateWorktree({ host, org: String(a.org), repo: String(a.repo), branch: String(a.branch), agent: String(a.agent), task: String(a.task) }, facts, "VALIDATE_ONLY");
    if (!plan.valid) return { text: `作れません: ${plan.failures.join("、")}`, structured: plan };
    if (host !== "gad" && existsSync(plan.path)) return { text: `作れません: path-exists: ${plan.path}`, structured: { ...plan, valid: false, failures: [`path-exists: ${plan.path}`] } };
    return { text: `作れます: ${plan.path}${plan.warnings.length ? `（${plan.warnings.join("、")}）` : ""}`, structured: plan };
  }
  if (name === "finish-check") {
    const r = supervisorFile("latest.json"), path = String(a.path).replace(homedir(), "~");
    const q = (r?.queue ?? []).find((x: any) => x.path === path) ?? (r?.heldFor ?? []).find((x: any) => x.path === path) ?? null;
    return { text: q ? `${q.path}: ${q.stage}${q.hold ? `（${q.hold}）` : ""}。片付けは node supervisor/supervisor.mts finish <path> で確かめ直してから --execute。` : "最新の測定にこの worktree はありません。",
      structured: { entry: q, at: r?.at ?? null, zone: placement.classifyPlacement("mac", String(a.path), "worktree") } };
  }
  if (name === "shipPlan" || name === "ship-plan") {
    const r = supervisorFile("latest.json"), q = (r?.queue ?? []).find((x: any) => x.path === String(a.path).replace(homedir(), "~")) ?? (r?.heldFor ?? []).find((x: any) => x.path === String(a.path).replace(homedir(), "~")) ?? null;
    if (!q) return { text: "最新の測定にこの worktree はありません。", structured: { entry: null, at: r?.at ?? null, action: String(a.action ?? "push") } };
    let live: any = null;
    const result = spawnSync(process.execPath, [join(import.meta.dirname, "../supervisor/ship.mts"), "plan", String(a.path), "--action", String(a.action ?? "push")], { encoding: "utf8", timeout: 120000 });
    try { live = JSON.parse(result.stdout || ""); } catch { live = null; }
    return { text: live ? `${live.path}: ${live.decision}${live.failures?.length ? `（${live.failures.join("、")}）` : ""}` : "shipPlan を確認できません。", structured: live ?? { entry: q, at: r?.at ?? null, action: String(a.action ?? "push") } };
  }
  if (name === "shipState" || name === "ship-state") {
    const r = supervisorFile("latest.json"), q = (r?.queue ?? []).find((x: any) => x.path === String(a.path).replace(homedir(), "~")) ?? (r?.heldFor ?? []).find((x: any) => x.path === String(a.path).replace(homedir(), "~")) ?? null;
    if (!q) return { text: "最新の測定にこの worktree はありません。", structured: { entry: null, at: r?.at ?? null } };
    let live: any = null;
    const result = spawnSync(process.execPath, [join(import.meta.dirname, "../supervisor/ship.mts"), "state", String(a.path)], { encoding: "utf8", timeout: 120000 });
    try { live = JSON.parse(result.stdout || ""); } catch { live = null; }
    return { text: live ? `${String(a.path)}: ${live.prState}${live.prNumber ? ` #${live.prNumber}` : ""}` : "shipState を確認できません。", structured: live ?? { entry: q, at: r?.at ?? null } };
  }
  if (name === "cleanupPlan" || name === "cleanup-plan") {
    const r = supervisorFile("latest.json"), items = [...(r?.queue ?? []), ...(r?.heldFor ?? [])].filter((x: any) => x.stage === "remove" || x.stage === "merge" || x.stage === "finish-pr");
    return { text: `${items.length} 件が finish-worktree の確認に進めます。`, structured: { at: r?.at ?? null, candidates: items } };
  }
  if (name === "classify-consumer") {
    const host = String(a.host ?? "mac"), path = String(a.path), c = dc.classify(path);
    const out = { ...c, zone: dc.zoneOf({ kind: c.kind, path, host }), placement: placement.classifyPlacement(host, path) };
    return { text: `${path}: ${c.kind}、${out.zone}${c.protectedBy ? `（${c.protectedBy}）` : ""}`, structured: out };
  }
  if (name === "decide-consumer") {
    const s = supervisorFile("consumers.json"), c = s?.consumers?.find((x: any) => x.id === String(a.id));
    if (!c) return { text: "最新の採点にありません（node supervisor/supervisor.mts score）。", structured: { consumer: null } };
    return { text: `${c.id}: ${c.decision?.action ?? "unknown"}（${c.decision?.rule ?? ""}: ${c.decision?.reason ?? ""}）`, structured: { consumer: c, at: s.at } };
  }
  return null;
}
