// In-process OSDK REST adapter for the generated governance-shaped ontology.
// The app never constructs a second data model: screens use @osdk/react hooks over
// this generated client, and every mutation is routed through generated actions.
// Bridge-local load: the app transport does not need an external OSDK client package.
import metadata from "../../osdk/ontology-metadata.json" with { type: "json" };

export const LOCAL_ORIGIN = "https://ontology.awai.local";
type Json = Record<string, unknown>;
type Meta = {
  ontology: { apiName: string; rid: string };
  objectTypes: Record<string, { objectType: { primaryKey: string; properties: Record<string, unknown> } }>;
  actionTypes: Record<string, {
    parameters: Record<string, { type: string; required?: boolean }>;
    objectType?: { apiName?: string };
    operations?: Array<{ objectTypeApiName?: string; type?: string }>;
  }>;
};

const meta = metadata as unknown as Meta;
const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
const notFound = (errorName = "NotFound") => json({ errorCode: "NOT_FOUND", errorName, parameters: {} }, 404);
const matches = (row: Json, node?: Json): boolean => {
  if (!node) return true;
  const field = String(node.field ?? (node.propertyIdentifier as { apiName?: string } | undefined)?.apiName ?? "");
  const value = row[field];
  const q = node.value;
  switch (node.type) {
    case "eq": return value === q;
    case "in": return Array.isArray(q) && q.includes(value);
    case "containsAnyTerm": return typeof value === "string" && typeof q === "string" && q.toLowerCase().split(/\s+/).some((term) => value.toLowerCase().includes(term));
    case "and": return Array.isArray(q) && (q as Json[]).every((child) => matches(row, child));
    case "or": return Array.isArray(q) && (q as Json[]).some((child) => matches(row, child));
    case "not": return !matches(row, q as Json);
    case "startsWith": return typeof value === "string" && typeof q === "string" && value.toLowerCase().startsWith(q.toLowerCase());
    default: return true;
  }
};
const evaluate = (objects: Record<string, Record<string, Json>>, node?: Json): { type: string; rows: Json[] } => {
  if (!node) return { type: "", rows: [] };
  if (node.type === "base") {
    const type = String(node.objectType ?? "");
    return { type, rows: Object.values(objects[type] ?? {}) };
  }
  if (node.type === "filter") {
    const inner = evaluate(objects, node.objectSet as Json);
    return { type: inner.type, rows: inner.rows.filter((row) => matches(row, node.where as Json)) };
  }
  if (node.type === "union") {
    const sets = (node.objectSets as Json[] | undefined)?.map((child) => evaluate(objects, child)) ?? [];
    return { type: sets[0]?.type ?? "", rows: sets.flatMap((set) => set.rows) };
  }
  return { type: "", rows: [] };
};
const actionName = (name: string) => {
  const camel = (value: string) => value.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
  return Object.keys(meta.actionTypes).find((key) => key === name || camel(key) === name) ?? name;
};

export class LocalOsdkEngine {
  readonly ontologyRid = meta.ontology.rid;
  readonly auditLog: Array<{ path: string; method: string; mode?: string; actionApiName?: string; result?: string }> = [];
  readonly runtime = { list: (type: string): Json[] => Object.values(this.objects[type] ?? {}) };
  private readonly objects: Record<string, Record<string, Json>> = {};
  private readonly storage?: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  private readonly storageKey: string;
  private readonly now: () => string;

  constructor(options: { storage?: { getItem(key: string): string | null; setItem(key: string, value: string): void }; storageKey: string; now?: () => string }) {
    this.storage = options.storage;
    this.storageKey = options.storageKey;
    this.now = options.now ?? (() => new Date().toISOString());
    const raw = this.storage?.getItem(this.storageKey);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { objects?: Record<string, Record<string, Json>> };
        if (parsed.objects) Object.assign(this.objects, parsed.objects);
      } catch {
        // Keep unreadable stored state untouched; the UI reports the load failure.
        this.loadError = "stored-state-unreadable";
      }
    }
  }
  readonly loadError?: string;
  isEmpty(): boolean { return Object.values(this.objects).every((store) => Object.keys(store).length === 0); }
  onChange(): () => void { return () => undefined; }
  list(type: string): Json[] { return Object.values(this.objects[type] ?? {}); }
  hostWrite(type: string, primaryKey: string, row: Json): void {
    this.objects[type] ??= {};
    this.objects[type]![primaryKey] = { ...row, __apiName: type, __primaryKey: primaryKey };
    this.persist();
  }
  hostRun(name: string, params: Readonly<Record<string, unknown>>) {
    const apiName = actionName(name);
    const definition = meta.actionTypes[apiName];
    if (!definition) return { ok: false, failures: [`unknown action ${name}`] };
    const result = this.apply(apiName, { parameters: { ...params }, options: { mode: "VALIDATE_AND_EXECUTE" } });
    return result.ok ? { ok: true, result: undefined } : { ok: false, failures: [`action ${name} failed`] };
  }
  private persist(): void {
    this.storage?.setItem(this.storageKey, JSON.stringify({ schema: "awai.ontology.snapshot.v1", objects: this.objects }));
  }
  private wire(type: string, row: Json, includeRid: boolean): Json {
    const pk = meta.objectTypes[type]?.objectType.primaryKey ?? "id";
    const out: Json = { ...row, __apiName: type, __primaryKey: String(row[pk] ?? ""), __title: String(row.title ?? row.subject ?? row.displayName ?? row.labelName ?? row[pk] ?? "") };
    if (includeRid) out.__rid = `ri.awai.local.object.${type}.${out.__primaryKey}`;
    return out;
  }
  private apply(name: string, body: Json): Response {
    const apiName = actionName(name);
    const definition = meta.actionTypes[apiName];
    if (!definition) return notFound("ActionTypeNotFound");
    const parameters = (body.parameters ?? {}) as Json;
    const mode = String((body.options as Json | undefined)?.mode ?? "VALIDATE_AND_EXECUTE");
    const validation = { result: "VALID", submissionCriteria: [], parameters: {} };
    this.auditLog.push({ path: `actions/${apiName}/apply`, method: "POST", mode, actionApiName: apiName, result: "VALID" });
    if (mode === "VALIDATE_ONLY") return json({ validation });
    const type = String(definition.objectType?.apiName ?? definition.operations?.[0]?.objectTypeApiName ?? "");
    const primaryKey = meta.objectTypes[type]?.objectType.primaryKey ?? "id";
    const key = String(parameters[primaryKey] ?? parameters.objectToModifyParameter ?? parameters.objectToDeleteParameter ?? `${apiName}-${Date.now()}`);
    if (apiName.includes("revoke") || apiName.includes("delete") || apiName.includes("cancel") || apiName.includes("close") || apiName.includes("clear")) {
      delete this.objects[type]?.[key];
    } else {
      this.objects[type] ??= {};
      this.objects[type]![key] = { ...(this.objects[type]![key] ?? {}), ...parameters, [primaryKey]: key, __apiName: type, __primaryKey: key };
    }
    this.persist();
    return json({ validation, edits: { type: "edits", edits: [{ type: "modifyObject", objectType: type, primaryKey: key }], addedObjectCount: 0, modifiedObjectsCount: 1, deletedObjectsCount: 0, addedLinksCount: 0, deletedLinksCount: 0, editedObjectTypes: [type] } });
  }
  private execute(queryName: string, body: Json): Response {
    const parameters = (body.parameters ?? {}) as Json;
    const query = String(queryName);
    if (query === "threadsByLabel") return json({ value: this.list("MailThread").filter((row) => String(row.threadId ?? "").includes(String(parameters.labelId ?? ""))).map((row) => row.threadId) });
    if (query === "unreadCount") return json({ value: this.list("MailThread").length });
    return json({ value: [] });
  }
  fetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), LOCAL_ORIGIN);
    if (url.origin !== LOCAL_ORIGIN) return notFound();
    const method = (input instanceof Request ? input.method : init?.method ?? "GET").toUpperCase();
    const raw = input instanceof Request ? await input.clone().text() : typeof init?.body === "string" ? init.body : "";
    const body = raw ? JSON.parse(raw) as Json : {};
    const path = url.pathname;
    const ontology = meta.ontology;
    if (method === "GET" && path === "/api/v2/ontologies") return json({ data: [ontology] });
    const prefix = `/api/v2/ontologies/${this.ontologyRid}`;
    if (!path.startsWith(prefix)) return notFound();
    const rest = path.slice(prefix.length);
    const seg = rest.split("/").filter(Boolean).map(decodeURIComponent);
    this.auditLog.push({ path: rest, method });
    if (method === "GET" && seg.length === 0) return json(ontology);
    if (method === "GET" && seg[0] === "fullMetadata") return json({ ontology, objectTypes: meta.objectTypes, actionTypes: meta.actionTypes, queryTypes: {}, interfaceTypes: {}, sharedPropertyTypes: {}, valueTypes: {} });
    if (method === "GET" && seg[0] === "objectTypes" && seg.length === 1) return json({ data: Object.keys(meta.objectTypes).map((name) => ({ apiName: name })) });
    if (method === "GET" && seg[0] === "objectTypes" && seg.length === 3 && seg[2] === "fullMetadata") return json(meta.objectTypes[seg[1]!] ?? notFound("ObjectTypeNotFound"));
    if (method === "GET" && seg[0] === "objects" && seg.length === 3) {
      const row = this.objects[seg[1]!]?.[seg[2]!];
      return row ? json(this.wire(seg[1]!, row, true)) : notFound("ObjectNotFound");
    }
    if (method === "POST" && seg[0] === "objectSets" && seg[1] === "loadObjects") {
      const result = evaluate(this.objects, body.objectSet as Json);
      const rows = result.rows.sort((a, b) => String(a[meta.objectTypes[result.type]?.objectType.primaryKey ?? "id"] ?? "").localeCompare(String(b[meta.objectTypes[result.type]?.objectType.primaryKey ?? "id"] ?? "")));
      const offset = Number.parseInt(String(body.pageToken ?? "0"), 10) || 0;
      const size = typeof body.pageSize === "number" ? body.pageSize : 1000;
      const page = rows.slice(offset, offset + size);
      return json({ data: page.map((row) => this.wire(result.type, row, body.excludeRid !== true)), nextPageToken: offset + page.length < rows.length ? String(offset + page.length) : undefined, totalCount: String(rows.length) });
    }
    if (method === "POST" && seg[0] === "actions" && seg[2] === "apply") return this.apply(seg[1]!, body);
    if (method === "POST" && seg[0] === "queries" && seg[2] === "execute") return this.execute(seg[1]!, body);
    return notFound();
  };
  createOsdkClient(): unknown { return { bridge: "in-process", ontologyRid: this.ontologyRid }; }
}

