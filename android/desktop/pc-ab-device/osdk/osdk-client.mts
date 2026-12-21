// Official @osdk/client connection to the Yataverse loopback OSDK server
// (Kanji #512). Identical copies live in the three ontology workspaces
// (bot-execution, pc-7735hs-shipment, storage-worktree); only the caller's
// ontology apiName and generated SDK differ.
//
// Routing is explicit and never silent:
//   - YATAVERSE_OSDK_URL unset            -> route "local" (reason not-configured)
//   - ONTOLOGY_OSDK_MODE=off              -> route "local" (reason disabled)
//   - URL is not 127.0.0.1/localhost      -> route "local" (reason non-loopback-refused)
//   - no token (env or Keychain)          -> route "local" (reason no-token)
//   - /healthz unreachable / ontology missing -> route "local" (reason unreachable|ontology-missing)
//   - otherwise                           -> route "osdk" through createClient(baseUrl, ontologyRid, auth)
// ONTOLOGY_OSDK_MODE=require turns every fallback reason into an error (used
// by the isolated switch tests so a dead server cannot pass as "local").
//
// The token is read from YATAVERSE_OSDK_TOKEN or the login Keychain item
// yataverse-osdk-loopback / 127.0.0.1:<port>. It is held in memory only and is
// never logged, written, or put in argv.
import { execFileSync } from "node:child_process";
import { ActionValidationError, createClient } from "@osdk/client";
import type { Client } from "@osdk/client";

export const KEYCHAIN_SERVICE = "yataverse-osdk-loopback";

export type OsdkMode = "auto" | "off" | "require";
export type FallbackReason =
  | "not-configured"
  | "disabled"
  | "non-loopback-refused"
  | "no-token"
  | "unreachable"
  | "ontology-missing";

export type OsdkRoute =
  | { route: "osdk"; client: Client; baseUrl: string; ontologyRid: string; ontology: string }
  | { route: "local"; reason: FallbackReason; detail: string; ontology: string };

export class OsdkRequiredError extends Error {
  readonly code = "OSDK_REQUIRED";
  readonly reason: FallbackReason;
  constructor(reason: FallbackReason, detail: string) {
    super(`ONTOLOGY_OSDK_MODE=require but the OSDK route is unavailable (${reason}): ${detail}`);
    this.name = "OsdkRequiredError";
    this.reason = reason;
  }
}

export function osdkMode(env: NodeJS.ProcessEnv = process.env): OsdkMode {
  const raw = (env.ONTOLOGY_OSDK_MODE ?? "auto").trim();
  if (raw === "off" || raw === "require" || raw === "auto") return raw;
  return "auto";
}

export function isLoopbackUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return undefined;
    if (url.username || url.password) return undefined;
    return url;
  } catch {
    return undefined;
  }
}

function keychainToken(port: string): string | undefined {
  try {
    const out = execFileSync(
      "/usr/bin/security",
      ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", `127.0.0.1:${port}`, "-w"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 },
    );
    return out.trim() || undefined;
  } catch {
    return undefined;
  }
}

export type ResolveOptions = {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  tokenLookup?: (port: string) => string | undefined;
};

const routeCache = new Map<string, Promise<OsdkRoute>>();

/** Resolve the route for one ontology. Never throws unless mode=require. */
export async function resolveOsdk(ontology: string, options: ResolveOptions = {}): Promise<OsdkRoute> {
  const env = options.env ?? process.env;
  const mode = osdkMode(env);
  const local = (reason: FallbackReason, detail: string): OsdkRoute => {
    if (mode === "require") throw new OsdkRequiredError(reason, detail);
    return { route: "local", reason, detail, ontology };
  };
  if (mode === "off") return { route: "local", reason: "disabled", detail: "ONTOLOGY_OSDK_MODE=off", ontology };
  const rawUrl = env.YATAVERSE_OSDK_URL?.trim();
  if (!rawUrl) return local("not-configured", "YATAVERSE_OSDK_URL is not set");
  const url = isLoopbackUrl(rawUrl);
  if (!url) return local("non-loopback-refused", `only http(s)://127.0.0.1|localhost is accepted, got ${rawUrl}`);
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const token = env.YATAVERSE_OSDK_TOKEN || (options.tokenLookup ?? keychainToken)(port);
  if (!token) return local("no-token", `no YATAVERSE_OSDK_TOKEN and no Keychain ${KEYCHAIN_SERVICE}/127.0.0.1:${port}`);
  const baseUrl = `${url.protocol}//${url.host}/`;
  const doFetch = options.fetchImpl ?? fetch;
  let ontologies: Array<{ apiName: string; rid: string }>;
  try {
    const health = await doFetch(`${baseUrl}healthz`, { signal: AbortSignal.timeout(options.timeoutMs ?? 3_000) });
    if (!health.ok) return local("unreachable", `healthz HTTP ${health.status}`);
    const list = await doFetch(`${baseUrl}api/v2/ontologies`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(options.timeoutMs ?? 3_000),
    });
    if (!list.ok) return local("unreachable", `ontologies HTTP ${list.status}`);
    ontologies = ((await list.json()) as { data: Array<{ apiName: string; rid: string }> }).data;
  } catch (error) {
    return local("unreachable", (error as Error).message);
  }
  const found = ontologies.find((entry) => entry.apiName === ontology);
  if (!found) return local("ontology-missing", `${ontology} is not served at ${baseUrl}`);
  const client = createClient(baseUrl, found.rid, async () => token, { logger: undefined }, doFetch);
  return { route: "osdk", client, baseUrl, ontologyRid: found.rid, ontology };
}

/** Cached per ontology + env URL for one process. */
export function osdkRoute(ontology: string): Promise<OsdkRoute> {
  const key = `${ontology}|${process.env.YATAVERSE_OSDK_URL ?? ""}|${osdkMode()}`;
  let hit = routeCache.get(key);
  if (!hit) {
    hit = resolveOsdk(ontology);
    routeCache.set(key, hit);
  }
  return hit;
}

export function describeRoute(route: OsdkRoute): string {
  return route.route === "osdk"
    ? `osdk ${route.ontology} @ ${route.baseUrl}`
    : `local-fallback ${route.ontology} (${route.reason}: ${route.detail})`;
}

// ---------------------------------------------------------------- actions

export type ApplyOutcome =
  | { status: "applied"; action: string; edits?: unknown; params: Record<string, unknown>; dropped: string[] }
  | { status: "rejected"; action: string; validation: unknown; message: string; params: Record<string, unknown>; dropped: string[] }
  | { status: "error"; action: string; message: string; params: Record<string, unknown>; dropped: string[] };

type AnyActionDef = { apiName: string; type: "action"; unsanitizedApiName?: string };

const paramCache = new WeakMap<object, Map<string, Promise<Set<string>>>>();

/** Parameter names the server declares for an action (from fetchMetadata). */
export async function actionParameterNames(client: Client, action: AnyActionDef): Promise<Set<string>> {
  let perClient = paramCache.get(client);
  if (!perClient) paramCache.set(client, (perClient = new Map()));
  let hit = perClient.get(action.apiName);
  if (!hit) {
    hit = (async () => {
      const meta = (await client.fetchMetadata(action as never)) as { parameters?: Record<string, unknown> };
      return new Set(Object.keys(meta.parameters ?? {}));
    })();
    perClient.set(action.apiName, hit);
  }
  return hit;
}

const availabilityCache = new WeakMap<object, Map<string, Promise<boolean>>>();

/**
 * Whether the connected server declares this action. A server built from an
 * older model (for example the resident one before Yataverse recompiles its
 * fixtures) lacks newer actions; callers then use the older path and say so.
 */
export async function actionAvailable(client: Client, action: AnyActionDef): Promise<boolean> {
  let perClient = availabilityCache.get(client);
  if (!perClient) availabilityCache.set(client, (perClient = new Map()));
  let hit = perClient.get(action.apiName);
  if (!hit) {
    hit = actionParameterNames(client, action).then(
      () => true,
      () => false,
    );
    perClient.set(action.apiName, hit);
  }
  return hit;
}

/**
 * Apply one action through the official client. Keys of `record` that are not
 * declared parameters are dropped (and reported), `undefined` values are
 * omitted. A server-side validation failure comes back as status "rejected";
 * it is never swallowed into "applied".
 */
export async function applyActionChecked(
  client: Client,
  action: AnyActionDef,
  record: Record<string, unknown>,
  options: { filterToDeclared?: boolean } = {},
): Promise<ApplyOutcome> {
  const name = action.unsanitizedApiName ?? action.apiName;
  let params: Record<string, unknown> = {};
  const dropped: string[] = [];
  try {
    if (options.filterToDeclared ?? true) {
      const declared = await actionParameterNames(client, action);
      for (const [key, value] of Object.entries(record)) {
        if (value === undefined) continue;
        if (declared.has(key)) params[key] = value;
        else dropped.push(key);
      }
    } else {
      params = Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
    }
    const edits = await (client(action as never) as { applyAction: (p: unknown, o: unknown) => Promise<unknown> })
      .applyAction(params, { $returnEdits: true });
    return { status: "applied", action: name, edits, params, dropped };
  } catch (error) {
    if (error instanceof ActionValidationError) {
      return { status: "rejected", action: name, validation: error.validation, message: error.message, params, dropped };
    }
    return { status: "error", action: name, message: (error as Error).message, params, dropped };
  }
}

/** Short one-line status for stderr: never contains parameter values. */
export function summarizeOutcome(outcome: ApplyOutcome): string {
  const extra = outcome.dropped.length ? ` dropped=${outcome.dropped.join(",")}` : "";
  if (outcome.status === "applied") return `[osdk] ${outcome.action}: applied${extra}`;
  return `[osdk] ${outcome.action}: ${outcome.status} (${outcome.message.split("\n")[0].slice(0, 200)})${extra}`;
}

// ---------------------------------------------------------------- reads

/** Fetch every page of an object set (bounded). */
export async function fetchAll<T>(
  set: { fetchPage: (args?: { $pageSize?: number; $nextPageToken?: string }) => Promise<{ data: T[]; nextPageToken?: string }> },
  limit = 10_000,
): Promise<T[]> {
  const out: T[] = [];
  let token: string | undefined;
  do {
    const page = await set.fetchPage({ $pageSize: 1_000, ...(token ? { $nextPageToken: token } : {}) });
    out.push(...page.data);
    token = page.nextPageToken;
  } while (token && out.length < limit);
  return out.slice(0, limit);
}

/**
 * Run `viaOsdk` when the route is osdk, otherwise `viaLocal`. The returned
 * `route` always says which path produced the value.
 */
export async function withFallback<T>(
  ontology: string,
  viaOsdk: (client: Client) => Promise<T>,
  viaLocal: () => T | Promise<T>,
): Promise<{ route: "osdk" | "local"; reason?: FallbackReason; value: T }> {
  const route = await osdkRoute(ontology);
  if (route.route === "osdk") return { route: "osdk", value: await viaOsdk(route.client) };
  return { route: "local", reason: route.reason, value: await viaLocal() };
}

// ---------------------------------------------------------------- reconcile / backfill

export type ReconcileGroup = {
  /** Object type apiName, for the report */
  type: string;
  /** Generated SDK object type definition */
  def: object;
  /** Primary key property */
  key: string;
  /**
   * Local rows: `props` is the expected stored object (compared), `action`
   * creates a missing row from `createProps ?? props` (e.g. a job created as
   * planned and then moved by replayed transitions).
   */
  rows: Array<{ props: Record<string, unknown>; action: AnyActionDef; createProps?: Record<string, unknown> }>;
  /** Properties not compared (e.g. state that the server's model cannot modify) */
  ignore?: string[];
  /**
   * Optional modify action for late fields: after creation, a row whose
   * listed fields differ is updated through it (objectToModifyParameter = key).
   */
  update?: { action: AnyActionDef; fields: string[] };
};
export type Diff = { type: string; id: string; issue: "missing" | "mismatch"; fields?: string[] };

export const sameValue = (a: unknown, b: unknown): boolean => {
  if (a === undefined || a === null || a === "") return b === undefined || b === null || b === "";
  if (typeof a === "string" && typeof b === "string" && /^\d{4}-\d{2}-\d{2}T/.test(a)) {
    // timestamps compare as instants; a string that only looks like one (e.g. a file name) compares as text
    const [ta, tb] = [Date.parse(a), Date.parse(b)];
    if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta === tb;
  }
  return String(a) === String(b);
};

/** The group's late fields that the connected server's update action actually declares. */
async function updateFields(client: Client, group: ReconcileGroup): Promise<string[]> {
  if (!group.update || !(await actionAvailable(client, group.update.action))) return [];
  const declared = await actionParameterNames(client, group.update.action);
  return group.update.fields.filter((field) => declared.has(field));
}

/** Server rows by primary key, fetched with where({ key: { $in } }) in chunks. */
export async function serverRowsByKey(client: Client, def: object, key: string, ids: string[]): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const set = (client(def as never) as { where: (w: unknown) => unknown }).where({ [key]: { $in: chunk } });
    for (const row of (await fetchAll(set as never)) as Record<string, unknown>[]) out.set(String(row[key]), row);
  }
  return out;
}

/**
 * Diff local rows against the server. With `apply`, every group is applied
 * first, in order (rows missing on the server are created through
 * applyAction; `update` fixes late fields through a modify action), and only
 * then is everything compared, so later groups (transitions) can move earlier
 * rows (jobs). A row that exists but differs is otherwise reported, never
 * overwritten. Only fields the row's action declares are compared: a server
 * on an older model has no column for a newer property.
 */
export async function reconcileRows(client: Client, groups: ReconcileGroup[], options: { apply?: boolean } = {}) {
  const diffs: Diff[] = [];
  const applied: Array<{ action: string; status: ApplyOutcome["status"]; id?: string; message?: string }> = [];
  const counts: Record<string, { local: number; server: number; matched: number }> = {};
  const idsOf = (group: ReconcileGroup) => group.rows.map((row) => String(row.props[group.key]));
  if (options.apply) {
    for (const group of groups) {
      const remote = await serverRowsByKey(client, group.def, group.key, idsOf(group));
      for (const row of group.rows) {
        const id = String(row.props[group.key]);
        if (remote.has(id)) continue;
        const outcome = await applyActionChecked(client, row.action, row.createProps ?? row.props);
        applied.push({ action: outcome.action, status: outcome.status, id, ...(outcome.status === "applied" ? {} : { message: outcome.message.split("\n")[0].slice(0, 200) }) });
      }
    }
    for (const group of groups) {
      const fields = await updateFields(client, group);
      if (!group.update || !fields.length) continue;
      const remote = await serverRowsByKey(client, group.def, group.key, idsOf(group));
      for (const row of group.rows) {
        const id = String(row.props[group.key]);
        const server = remote.get(id);
        if (!server) continue;
        const stale = fields.filter((field) => row.props[field] !== undefined && !sameValue(row.props[field], server[field]));
        if (!stale.length) continue;
        const params = Object.fromEntries([["objectToModifyParameter", id], ...stale.map((field) => [field, row.props[field]])]);
        const outcome = await applyActionChecked(client, group.update.action, params);
        applied.push({ action: outcome.action, status: outcome.status, id, ...(outcome.status === "applied" ? {} : { message: outcome.message.split("\n")[0].slice(0, 200) }) });
      }
    }
  }
  for (const group of groups) {
    const remote = await serverRowsByKey(client, group.def, group.key, idsOf(group));
    let matched = 0;
    const declaredCache = new Map<string, Set<string>>();
    const comparable = async (row: ReconcileGroup["rows"][number]) => {
      let declared = declaredCache.get(row.action.apiName);
      if (!declared) {
        declared = new Set(await actionParameterNames(client, row.action).catch(() => new Set<string>()));
        for (const field of await updateFields(client, group)) declared.add(field);
        declaredCache.set(row.action.apiName, declared);
      }
      return declared;
    };
    for (const row of group.rows) {
      const id = String(row.props[group.key]);
      const server = remote.get(id);
      if (!server) {
        diffs.push({ type: group.type, id, issue: "missing" });
        continue;
      }
      const declared = await comparable(row);
      const fields = Object.keys(row.props).filter(
        (field) => declared.has(field) && !(group.ignore ?? []).includes(field) && !sameValue(row.props[field], server[field]),
      );
      if (fields.length) diffs.push({ type: group.type, id, issue: "mismatch", fields });
      else matched += 1;
    }
    counts[group.type] = { local: group.rows.length, server: remote.size, matched };
  }
  return { counts, diffs, applied };
}

// ---------------------------------------------------------------- action case kit (tests)

type ParamMeta = { type: string | { type: string; object?: string }; nullable?: boolean; multiplicity?: boolean };

export type ActionCaseKit = {
  name: string;
  createdType?: string;
  modifiedType?: string;
  /** primary key parameter of the created type (create actions) */
  primaryKey?: string;
  params: Record<string, unknown>;
  /** the same params with one non-object parameter given a wrong type */
  wrongType: { param: string; params: Record<string, unknown> } | undefined;
  /** modify actions: the object reference parameter */
  objectParam?: string;
};

const sample = (type: string, name: string, tag: string): unknown => {
  switch (type) {
    case "string": return `${tag}-${name}`;
    case "integer": case "long": case "short": case "byte": return 7;
    case "double": case "float": case "decimal": return 1.25;
    case "boolean": return true;
    case "timestamp": return "2026-12-02T00:00:00.000Z";
    case "date": return "2026-12-02";
    default: return undefined;
  }
};
const wrong = (type: string): unknown => (type === "string" ? 12345 : type === "boolean" ? "not-a-boolean" : "not-a-number");

/**
 * Build valid parameters for any action from its server metadata. Strings
 * carry `tag` so primary keys are unique per run; object parameters take the
 * primary key given in `objectRefs[objectType]`.
 */
export async function actionCaseKit(
  client: Client,
  action: AnyActionDef,
  tag: string,
  objectRefs: Record<string, unknown> = {},
): Promise<ActionCaseKit> {
  const meta = (await client.fetchMetadata(action as never)) as unknown as {
    apiName: string;
    parameters: Record<string, ParamMeta>;
    modifiedEntities?: Record<string, { created: boolean; modified: boolean }>;
  };
  const entities = Object.entries(meta.modifiedEntities ?? {});
  const createdType = entities.find(([, e]) => e.created)?.[0];
  const modifiedType = entities.find(([, e]) => e.modified)?.[0];
  let primaryKey: string | undefined;
  if (createdType) {
    const objectMeta = (await client.fetchMetadata({ type: "object", apiName: createdType } as never)) as unknown as { primaryKeyApiName: string };
    primaryKey = objectMeta.primaryKeyApiName;
  }
  const params: Record<string, unknown> = {};
  let objectParam: string | undefined;
  let wrongType: ActionCaseKit["wrongType"];
  for (const [name, p] of Object.entries(meta.parameters)) {
    if (typeof p.type === "object") {
      objectParam = name;
      params[name] = objectRefs[String(p.type.object)];
      continue;
    }
    const value = sample(p.type, name, tag);
    params[name] = p.multiplicity ? [value] : value;
  }
  const scalar = Object.entries(meta.parameters).find(([name, p]) => typeof p.type === "string" && name !== primaryKey);
  if (scalar) wrongType = { param: scalar[0], params: { ...params, [scalar[0]]: wrong(String(scalar[1].type)) } };
  return { name: meta.apiName, createdType, modifiedType, primaryKey, params, wrongType, objectParam };
}
