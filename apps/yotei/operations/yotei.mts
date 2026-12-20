// Yotei's operations for the Itonami MCP app (AWAI-4389, owner decision 2026-12-10).
// Yotei is an Awai app: a Tauri APK / desktop app installed from Itonami Store. It does not install into agents itself.
// It declares its local operations and screens here; the Itonami MCP app loads this module and offers them to
// agent hosts as MCP tools and ui:// screens. Operations act on itonami.yotei.state.v1 and are validated by the same
// compiled .cljc core the app uses (android/client/generated/domain.js through src/model.js). Nothing leaves the device.
//
// The screen is Yotei's own UI (screen.mts, AWAI-4390): the same app.js, with its Awai Shell host's storage backed by
// get_state / put_state below, in the same awai.shell.host.v1 envelope the app writes to its own storage.
// Pilot limit: the state is a file next to the app's data ($YOTEI_STATE or <data dir>/network.itonami.yotei/
// operations-state.json), not the app's WebView storage. The device bridge (Android: the signature-protected
// network.itonami.yotei.agenda provider; desktop: local IPC to the running app) is the next unit.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import vm from "node:vm";

const appDir = resolve(import.meta.dirname, "..");
const repo = resolve(appDir, "../..");
const ctx: any = { window: {}, console };
vm.runInNewContext(readFileSync(join(repo, "android/client/generated/domain.js"), "utf8"), ctx);
(globalThis as any).ItonamiDomain = ctx.window.ItonamiDomain;
const { decode, saveEvent } = await import("../src/model.js");
const { buildScreen } = await import("./screen.mts");
const HOST = "awai.shell.host.v1";
const conf = JSON.parse(readFileSync(join(appDir, "src-tauri/tauri.conf.json"), "utf8"));
const androidConf = JSON.parse(readFileSync(join(appDir, "src-tauri/tauri.android.conf.json"), "utf8"));

// The installed Android package is the bridge identity. The Tauri desktop identifier and the
// host storage key remain network.itonami.yotei; see README and tauri.conf.json.
export const app = { appId: androidConf.identifier as string, packageId: androidConf.identifier as string,
  androidAppId: androidConf.identifier as string, tauriAppId: conf.identifier as string,
  title: conf.productName as string, version: (androidConf.version ?? conf.version) as string,
  description: "A local agenda. Events stay on this device; nothing is sent anywhere." };

const dataDir = platform() === "darwin" ? join(homedir(), "Library", "Application Support")
  : process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
const statePath = () => process.env.YOTEI_STATE ?? join(dataDir, app.tauriAppId, "operations-state.json");
/** The stored envelope: { schema: awai.shell.host.v1, revision, data: itonami.yotei.state.v1 | null }. */
function envelope(): { schema: string; revision: number; data: any } {
  if (!existsSync(statePath())) return { schema: HOST, revision: 0, data: null };
  const v = JSON.parse(readFileSync(statePath(), "utf8"));
  if (v?.schema === HOST && Number.isSafeInteger(v.revision)) return { schema: HOST, revision: v.revision, data: v.data === null ? null : decode(v.data) };
  return { schema: HOST, revision: 1, data: decode(v) }; // first pilot wrote the bare state
}
const load = () => decode(envelope().data);
function store(state: unknown, expectedRevision = envelope().revision) {
  const cur = envelope();
  if (cur.revision !== expectedRevision) throw Object.assign(new Error("state-conflict"), { code: "state-conflict" });
  const next = { schema: HOST, revision: cur.revision + 1, data: state };
  const p = statePath(); mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p + ".tmp", JSON.stringify(next) + "\n"); renameSync(p + ".tmp", p);
  return next;
}
const titles = (d: any) => (d?.events ?? []).map((e: any) => e.title);

export const screens = [{ id: "app", title: "Yotei", html: () => buildScreen("mcp"),
  displayModes: ["inline", "fullscreen"], connectDomains: [] as string[] }];

/** readOnly / destructive / openWorld become MCP tool annotations. `consent` names what a write changes. */
export const operations = [
  { name: "list_events", title: "予定を見る", readOnly: true, destructive: false, openWorld: false, screen: "app",
    input: { type: "object", properties: {}, additionalProperties: false } },
  { name: "add_event", title: "予定を足す", readOnly: false, destructive: false, openWorld: false, screen: "app",
    input: { type: "object", additionalProperties: false, required: ["title", "at"], properties: {
      title: { type: "string", minLength: 1, maxLength: 160 },
      at: { type: "string", description: "Start, ISO 8601 with offset, e.g. 2026-12-11T10:00:00+09:00" } } },
    consent: (a: any) => `Yotei に予定「${a.title}」（${a.at}）を足します。この端末の予定だけが変わります。` },
  { name: "delete_event", title: "予定を消す", readOnly: false, destructive: true, openWorld: false, screen: "app",
    input: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string", minLength: 1, maxLength: 80 } } },
    consent: (a: any) => { const e = load().events.find((x: any) => x.id === a.id); return `Yotei の予定「${e?.title ?? a.id}」を消します。元に戻せません。`; } },
  // Used by Yotei's own screen (not by the model): read and replace the whole state, like the app's own storage.
  { name: "get_state", title: "Yotei の画面が状態を読む", readOnly: true, destructive: false, openWorld: false, visibility: ["app"],
    input: { type: "object", properties: {}, additionalProperties: false } },
  { name: "put_state", title: "Yotei の画面が状態を保存する", readOnly: false, destructive: true, openWorld: false, visibility: ["app"],
    input: { type: "object", additionalProperties: false, required: ["expectedRevision", "data"], properties: {
      expectedRevision: { type: "integer", minimum: 0 }, data: { type: "object" } } },
    consent: (a: any) => {
      const before = titles(envelope().data), after = titles(a.data);
      const added = after.filter((t: string) => !before.includes(t)), removed = before.filter((t: string) => !after.includes(t));
      const parts = [added.length ? `足す: ${added.join("、")}` : "", removed.length ? `消す（元に戻せません）: ${removed.join("、")}` : ""].filter(Boolean);
      return `Yotei の予定を保存します。${parts.length ? parts.join(" / ") : "内容の変更"}。この端末の予定だけが変わります。`;
    } },
];

const out = (events: any[], text: string) => ({ text, structured: { events } });
export function call(name: string, a: any) {
  if (name === "list_events") { const s = load(); return out(s.events, `${s.events.length} 件`); }
  if (name === "add_event") {
    const at = Date.parse(String(a?.at ?? ""));
    if (!Number.isFinite(at) || !/([zZ]|[+-]\d\d:?\d\d)$/.test(String(a.at))) throw new Error("at must be ISO 8601 with a time zone offset");
    const id = `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const s = saveEvent(load(), { id, title: String(a.title ?? ""), at }); store(s);
    return out(s.events, `足しました: ${id}`);
  }
  if (name === "delete_event") {
    const s = load(), id = String(a?.id ?? "");
    if (!s.events.some((e: any) => e.id === id)) throw new Error(`no event ${id}`);
    const next = decode({ schema: s.schema, events: s.events.filter((e: any) => e.id !== id) }); store(next);
    return out(next.events, `消しました: ${id}`);
  }
  if (name === "get_state") { const e = envelope(); return { text: `revision ${e.revision}`, structured: e }; }
  if (name === "put_state") {
    const data = decode(a?.data);
    const next = store(data, Number(a?.expectedRevision));
    return { text: `保存しました（${data.events.length} 件）`, structured: next };
  }
  throw new Error(`unknown operation ${name}`);
}
