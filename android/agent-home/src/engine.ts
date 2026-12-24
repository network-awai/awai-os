import {msg} from "./messages.ts";
import {sites} from "./web.ts";
// In-process Foundry v2 engine for the Awai Home ontology (AWAI-4357).
//
// @osdk/client talks to it through a fetch function, the same way Syachi's local-inprocess route does
// (cloud-itonami/app-itonami-syachi src/lib/local-foundry-v2.ts). The objects come only from the host
// snapshot passed in; the engine never makes a network request, and any URL outside its own origin or
// ontology fails closed. It is read-only: Home's actions are host operations (launch an app, open the
// store), not ontology edits.
import {toolCatalog,type AppSupport} from "./app-tools.ts";
import { type Session, type Providers, project } from "./session.ts";
import ontologyBundle from "../session-ontology.json" with { type: "json" };

export const HOME_OSDK_URL = "https://awai-home.invalid";
export const HOME_ONTOLOGY_RID = "ri.awai-home";
const HOME_ONTOLOGY_API_NAME = "awai-home";
const HOME_PACKAGE = "network.awai.home";
// Home's own Store tile opens this package (HostActivity.openStore), so the Apps grid does not list it again (D14).
export const STORE_PACKAGE = "network.awai.store";

/** Milliseconds until just after the next local minute boundary (D18: Home's clock changes with the status bar). */
export function msToNextMinute(d: Date, slackMs = 20): number {
  return 60_000 - (d.getSeconds() * 1000 + d.getMilliseconds()) + slackMs;
}

/** Agents Home knows how to reach, by the app that hosts them. */
export const KNOWN_AGENTS = [
  { agentId: "manimani", displayName: "Manimani", appId: "network.itonami.app", provider: "Itonami" },
] as const;

export interface HostApp { id: string; label: string; icon?: string; paused?: boolean }
export interface HostEvent { id?: string; title: string; at: number | string }
/** The subset of AwaiHost.snapshot() Home reads. */
export interface HostSnapshot {
  platform?: string;
  locale?: string;
  apps?: HostApp[];
  agenda?: HostEvent[];
  isPC?: boolean;
  isDefaultHome?: boolean;
  hasEthernet?: boolean;
  hasWifi?: boolean;
  storageKind?: string;
  motionReduced?: boolean;
  is24Hour?: boolean;
}

/** The HostSnapshot fields Home reads; anything else in AwaiHost.snapshot() (for example a one-off `message`) is ignored. */
export const HOME_SNAPSHOT_FIELDS = [
  "platform", "locale", "apps", "agenda", "isPC", "isDefaultHome", "hasEthernet", "hasWifi", "storageKind", "motionReduced", "is24Hour",
] as const satisfies readonly (keyof HostSnapshot)[];

/**
 * AWAI-4358 (D9): identity of the snapshot for Home's OSDK client. Only the fields Home reads count, so a host
 * refresh that only adds a transient field (a launch-failure `message`) keeps the client and the loaded objects.
 */
export function homeSnapshotKey<T extends HostSnapshot>(s: T): string {
  return JSON.stringify(HOME_SNAPSHOT_FIELDS.map((k) => [k, s[k] ?? null]));
}

type Row = Record<string, unknown>;
type Rows = Record<string, Row[]>;

const tri = (v: unknown): string => (v === true ? "true" : v === false ? "false" : "unknown");

export function snapshotApps(s:HostSnapshot) {
  return (Array.isArray(s.apps)?s.apps:[]).filter(a=>typeof a?.label==="string")
    .map(a=>({appId:a.id,label:a.label,paused:tri(a.paused)}));
}

/** Maps a host snapshot to rows per object type. Missing host values become "unknown". */
export function rowsFromSnapshot(s: HostSnapshot,support?:AppSupport): Rows {
  const apps = Array.isArray(s.apps) ? s.apps : [];
  const installed = new Set(apps.map((a) => a.id));
  const agentApps = new Set<string>(KNOWN_AGENTS.map((a) => a.appId));
  return {
    HomeWebSource: sites.map(s=>({...s,consent:"each-operation"})),
    HomeAppTool: toolCatalog(snapshotApps(s),support).map(t=>t.row),
    HomePage: ["itonami","manimani","classic","chat","apps"].map((pageId,i)=>({
      pageId,layout:i<3?"compact":"expanded",position:i%3,title:msg((["brand.itonami","nav.chat","nav.apps","nav.chat","nav.apps"] as const)[i]),
      isDefault:tri(i===1||i===3),providerAppId:i===1||i===3?"network.itonami.app":HOME_PACKAGE,
      surface:i===1||i===3?"embedded":"home-drawn",status:i===1||i===3?"not-connected":"ready"
    })),
    HomeAgent: KNOWN_AGENTS.map((a) => ({
      ...a,
      availability: installed.has(a.appId) ? "ready" : "not-installed",
      activity: "unknown",
    })),
    HomeApp: apps
      // Home is where the list is shown; it does not list itself.
      .filter((a) => typeof a?.id === "string" && typeof a?.label === "string" && a.id !== HOME_PACKAGE)
      .map((a) => ({ appId: a.id, label: a.label, icon: typeof a.icon === "string" ? a.icon : "", role: agentApps.has(a.id) ? "agent" : "app", paused: tri(a.paused) })),
    HomeDevice: [{
      deviceId: "this-device",
      platform: s.platform ?? "unknown",
      locale: s.locale ?? "unknown",
      isPC: tri(s.isPC),
      isDefaultHome: tri(s.isDefaultHome),
      hasEthernet: tri(s.hasEthernet),
      hasWifi: tri(s.hasWifi),
      storageKind: s.storageKind ?? "unknown",
      motionReduced: tri(s.motionReduced),
      is24Hour: tri(s.is24Hour),
    }],
    HomeAgendaEvent: (Array.isArray(s.agenda) ? s.agenda : [])
      .map((e, i) => ({ eventId: String(e.id ?? i), title: String(e.title ?? ""), at: new Date(e.at).toISOString() }))
      .filter((e) => !Number.isNaN(Date.parse(e.at))),
  };
}

type MakerObjectType = {
  objectType: {
    apiName: string;
    primaryKeys: string[];
    titlePropertyTypeRid?: string;
    displayMetadata: { displayName: string; pluralDisplayName: string; description?: string };
    propertyTypes: Record<string, { type: { type: string }; displayMetadata?: { displayName?: string } }>;
  };
};
const OBJECT_TYPES = (ontologyBundle as unknown as { ontology: { objectTypes: Record<string, MakerObjectType> } }).ontology.objectTypes;

function fullMetadata(name: string) {
  const t = OBJECT_TYPES[name]?.objectType;
  if (!t) return null;
  const properties: Record<string, unknown> = {};
  for (const [p, def] of Object.entries(t.propertyTypes)) {
    properties[p] = {
      displayName: def.displayMetadata?.displayName ?? p,
      rid: `ri.${name}.${p}`,
      status: { type: "active" },
      visibility: "NORMAL",
      dataType: { type: def.type.type },
      typeClasses: [],
    };
  }
  return {
    objectType: {
      apiName: name,
      displayName: t.displayMetadata.displayName,
      pluralDisplayName: t.displayMetadata.pluralDisplayName,
      description: t.displayMetadata.description,
      primaryKey: t.primaryKeys[0],
      titleProperty: t.titlePropertyTypeRid ?? t.primaryKeys[0],
      icon: { type: "blueprint", color: "#2D72D2", name: "cube" },
      status: "ACTIVE",
      rid: `ri.${name}`,
      properties,
    },
    linkTypes: [],
    implementsInterfaces: [],
    implementsInterfaces2: {},
    sharedPropertyTypeMapping: {},
  };
}

const notFound = (path: string) => ({ status: 404, body: { errorCode: "NOT_FOUND", errorName: "EndpointNotFound", parameters: { path } } });

function enrich(name: string, row: Row): Row {
  const pk = OBJECT_TYPES[name].objectType.primaryKeys[0];
  return { ...row, __apiName: name, __primaryKey: row[pk], __title: row[OBJECT_TYPES[name].objectType.titlePropertyTypeRid ?? pk], __rid: `ri.${name}.${String(row[pk])}` };
}

type Where = { type: string; field?: string; value?: unknown };
type ObjectSet = { type?: string; objectType?: string; objectSet?: ObjectSet; where?: Where };

/** The subset of Foundry v2 where clauses Home's hooks send; anything else is refused, not ignored. */
function matches(row: Row, where: Where): boolean | null {
  const value = where.value;
  switch (where.type) {
    case "and": return (value as Where[]).every((w) => matches(row, w) === true) ? true : (value as Where[]).some((w) => matches(row, w) === null) ? null : false;
    case "or": { const r = (value as Where[]).map((w) => matches(row, w)); return r.includes(null) ? null : r.includes(true); }
    case "not": { const r = matches(row, value as Where); return r === null ? null : !r; }
    case "eq": return String(row[where.field!]) === String(value);
    case "isNull": return (row[where.field!] == null) === Boolean(value);
    default: return null;
  }
}

export class HomeEngine {
  #rows: Rows;
  constructor(snapshot: HostSnapshot, sessions: Session[] = [], ports: Providers = {}, saved: import("./snapshot.ts").SavedEntry[] = [],
    watches: ReturnType<typeof import("./watch.ts").watchRow>[] = []) {
    this.#rows = { ...rowsFromSnapshot(snapshot,ports.appSupport), ...project(sessions, ports),
      HomeLauncherWatch: watches.map(({watchId,savedId,status,checkedAt,scope,pendingChanges,eventMode,reportSource})=>
        ({watchId,savedId,status,checkedAt,scope,pendingChanges,eventMode,reportSource})),
      HomeSavedSession: saved.map(({savedId, revision, title, savedAt, tabCount, updateState}) =>
        ({savedId, revision, title, savedAt, tabCount, updateState})) };
  }

  #resolve(set: ObjectSet | undefined): { name: string; rows: Row[] } | null {
    if (set?.type === "base" && OBJECT_TYPES[String(set.objectType)]) {
      return { name: String(set.objectType), rows: this.#rows[String(set.objectType)] ?? [] };
    }
    if (set?.type === "filter" && set.where) {
      const inner = this.#resolve(set.objectSet);
      if (!inner) return null;
      const out: Row[] = [];
      for (const row of inner.rows) {
        const m = matches(row, set.where);
        if (m === null) return null;
        if (m) out.push(row);
      }
      return { name: inner.name, rows: out };
    }
    return null;
  }

  handle(method: string, url: string, body?: Record<string, unknown>): { status: number; body: unknown } {
    const parsed = new URL(url);
    if (parsed.origin !== HOME_OSDK_URL) return { status: 403, body: { errorCode: "PERMISSION_DENIED", errorName: "RouteMismatchFailClosed" } };
    const parts = parsed.pathname.replace(/^\/+/, "").split("/");
    if (parts[0] !== "api" || parts[1] !== "v2" || parts[2] !== "ontologies") return notFound(parsed.pathname);
    if (parts[3] !== HOME_ONTOLOGY_RID && parts[3] !== HOME_ONTOLOGY_API_NAME) return { status: 404, body: { errorCode: "NOT_FOUND", errorName: "OntologyNotFound" } };
    const tail = parts.slice(4);
    const m = method.toUpperCase();
    if (m === "GET" && tail.length === 0) {
      return { status: 200, body: { apiName: HOME_ONTOLOGY_API_NAME, rid: HOME_ONTOLOGY_RID, displayName: "Awai Home", description: "" } };
    }
    if (m === "GET" && tail.length === 1 && tail[0] === "fullMetadata") {
      const objectTypes = Object.fromEntries(Object.keys(OBJECT_TYPES).map((n) => [n, fullMetadata(n)]));
      return { status: 200, body: { ontology: { apiName: HOME_ONTOLOGY_API_NAME, rid: HOME_ONTOLOGY_RID, displayName: "Awai Home", description: "" }, objectTypes, actionTypes: {}, queryTypes: {}, interfaceTypes: {}, sharedPropertyTypes: {}, valueTypes: {} } };
    }
    if (m === "GET" && tail.length === 3 && tail[0] === "objectTypes" && tail[2] === "fullMetadata") {
      const meta = fullMetadata(decodeURIComponent(tail[1]));
      return meta ? { status: 200, body: meta } : notFound(parsed.pathname);
    }
    if (m === "GET" && tail.length === 2 && tail[0] === "objectTypes") {
      const meta = fullMetadata(decodeURIComponent(tail[1]));
      return meta ? { status: 200, body: meta.objectType } : notFound(parsed.pathname);
    }
    if (m === "POST" && tail.length === 2 && tail[0] === "objectSets" && (tail[1] === "loadObjects" || tail[1] === "aggregate")) {
      const resolved = this.#resolve(body?.objectSet as ObjectSet | undefined);
      if (!resolved) return { status: 400, body: { errorCode: "INVALID_ARGUMENT", errorName: "ObjectSetNotSupported" } };
      const { name } = resolved;
      const rows = [...resolved.rows];
      if (tail[1] === "aggregate") {
        return { status: 200, body: { data: [{ group: {}, metrics: [{ name: "count", value: rows.length }] }], accuracy: "ACCURATE" } };
      }
      const order = (body?.orderBy as { fields?: { field: string; direction?: string }[] } | undefined)?.fields?.[0];
      if (order) {
        const desc = String(order.direction ?? "").toLowerCase() === "desc";
        rows.sort((a, b) => String(a[order.field] ?? "").localeCompare(String(b[order.field] ?? "")) * (desc ? -1 : 1));
      }
      const pageSize = Number(body?.pageSize ?? 1000);
      return { status: 200, body: { data: rows.slice(0, pageSize).map((r) => enrich(name, r)), nextPageToken: undefined, totalCount: String(rows.length) } };
    }
    if (m === "GET" && tail.length === 3 && tail[0] === "objects") {
      const name = decodeURIComponent(tail[1]);
      const pk = OBJECT_TYPES[name]?.objectType.primaryKeys[0];
      const row = pk ? this.#rows[name]?.find((r) => String(r[pk]) === decodeURIComponent(tail[2])) : undefined;
      return row ? { status: 200, body: enrich(name, row) } : notFound(parsed.pathname);
    }
    return notFound(parsed.pathname);
  }

  /** A fetch that answers only this engine's origin. */
  fetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const text = request.method === "GET" ? "" : await request.text();
    const result = this.handle(request.method, request.url, text ? JSON.parse(text) : undefined);
    if (result.status >= 400) console.warn("awai-home engine", request.method, request.url, text, result.status);
    return new Response(JSON.stringify(result.body), { status: result.status, headers: { "Content-Type": "application/json" } });
  };
}

/**
 * AWAI-4358 D24: Home's clock follows the Android 12/24-hour setting, like the status bar. 12-hour time drops the
 * day period ("5:20", not "5:20 PM"), as the status bar does. Unknown (before the host snapshot) keeps 24-hour time.
 */
export function formatClock(d: Date, locale: string, is24Hour: string | boolean | undefined): string {
  if (is24Hour !== false && is24Hour !== "false") return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
  return new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(d)
    .filter((p) => p.type !== "dayPeriod").map((p) => p.value).join("").trim();
}
// AWAI-4358 D48: the Next event card used hour "2-digit" with the locale's default cycle, so it read "01:55 AM" while the
// clock beside it followed Android's 24-hour setting ("01:53"). The card now uses the same setting as formatClock.
export function formatEventTime(d: Date, locale: string, is24Hour: string | boolean | undefined): string {
  const h24 = is24Hour !== false && is24Hour !== "false";
  return new Intl.DateTimeFormat(locale, h24
    ? { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }
    : { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(d);
}
