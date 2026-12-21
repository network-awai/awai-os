// In-process OSDK transport for Burauza's generated ontology.
// The UI uses only @osdk/react hooks over the generated client. This file answers
// the Foundry v2 subset those hooks need from app-private storage and never
// performs a network request.
// Bridge-local load: the app transport does not need an external OSDK client package.
import metadata from "../../osdk/ontology-metadata.json" with { type: "json" };
import { ACTION_BINDINGS, ONTOLOGY_API_NAME, ONTOLOGY_RID, type ActionApiName } from "../../osdk/constants.mts";

export const LOCAL_ORIGIN = "https://ontology.awai.invalid";
export const STORAGE_KEY = "network.awai.burauza:ontology-react";

export type Row = Record<string, unknown>;
type JsonRecord = Record<string, unknown>;
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
export interface EngineAuditEntry {
  readonly method: string;
  readonly path: string;
  readonly mode?: string;
  readonly actionApiName?: string;
  readonly result?: "VALID" | "INVALID";
}
interface MetaObject {
  objectType: { apiName: string; primaryKey: string; titleProperty?: string; properties: Record<string, unknown> };
  linkTypes: Array<{ apiName: string; cardinality: string; foreignKeyPropertyApiName?: string; objectTypeApiName: string }>;
}
interface MetaAction {
  apiName: string;
  parameters?: Record<string, { required?: boolean; dataType?: { type?: string; objectTypeApiName?: string } }>;
  operations?: Array<{ objectTypeApiName?: string; type?: string }>;
}
interface MetadataFile {
  ontology: { apiName: string; rid: string; displayName: string };
  objectTypes: Record<string, MetaObject>;
  actionTypes: Record<string, MetaAction>;
}
interface WhereNode {
  type: string;
  field?: string;
  propertyIdentifier?: { type?: string; apiName?: string };
  value?: unknown;
}
interface ObjectSetNode {
  type: string;
  objectType?: string;
  objectSet?: ObjectSetNode;
  objectSets?: ObjectSetNode[];
  where?: WhereNode;
  link?: string;
}
interface Snapshot {
  schema: string;
  objects: Record<string, Row[]>;
}

const META = metadata as unknown as MetadataFile;
const LOCAL_TYPES = new Set(Object.keys(META.objectTypes).filter((type) => !type.includes(".")));
const FORBIDDEN_KEYS = new Set(["privatekey", "private_key", "passphrase", "secret", "apikey", "api_key", "password", "token", "accesstoken", "access_token", "authorization", "cookie"]);
const SECRET_PATTERNS = [/\bsk-[A-Za-z0-9_-]{16,}\b/, /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/, /\bgithub_pat_[A-Za-z0-9_]{20,}\b/, /\blin_api_[A-Za-z0-9_]{16,}\b/, /\bAKIA[0-9A-Z]{16}\b/, /-----BEGIN (?:RSA |EC |ED25519 |OPENSSH )?PRIVATE KEY-----/];
const ACTION_SEMANTICS: Record<string, "create" | "modify" | "delete"> = {
  addBookmark: "create",
  cancelDownload: "modify",
  clearBrowsingHistory: "delete",
  closeBrowsingSession: "modify",
  createBookmarkFolder: "create",
  createBrowsingSession: "create",
};
function actionSemantics(apiName: string): "create" | "modify" | "delete" {
  const camel = apiName.replace(/-([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase());
  return ACTION_SEMANTICS[camel] ?? "create";
}

const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
const notFound = (errorName = "NotFound") => json({ errorCode: "NOT_FOUND", errorName, parameters: {} }, 404);
const invalid = (message: string) => json({ validation: { result: "INVALID", submissionCriteria: [{ result: "INVALID", configuredFailureMessage: message }], parameters: {} } });

function compare(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

function matches(row: Row, node?: WhereNode): boolean {
  if (!node) return true;
  const field = node.propertyIdentifier?.type === "primaryKeyProperty" ? META.objectTypes[String(row.__apiName)]?.objectType.primaryKey : (node.field ?? node.propertyIdentifier?.apiName);
  const value = field ? row[field] : undefined;
  const wanted = node.value;
  switch (node.type) {
    case "eq": return value === wanted;
    case "in": return Array.isArray(wanted) && wanted.includes(value);
    case "gt": return value != null && wanted != null && compare(value, wanted) > 0;
    case "gte": return value != null && wanted != null && compare(value, wanted) >= 0;
    case "lt": return value != null && wanted != null && compare(value, wanted) < 0;
    case "lte": return value != null && wanted != null && compare(value, wanted) <= 0;
    case "isNull": return Boolean(wanted) ? value == null : value != null;
    case "startsWith": return typeof value === "string" && typeof wanted === "string" && value.toLowerCase().startsWith(wanted.toLowerCase());
    case "containsAllTermsInOrder": return typeof value === "string" && typeof wanted === "string" && value.toLowerCase().includes(wanted.toLowerCase());
    case "containsAnyTerm":
    case "containsAllTerms": {
      if (typeof value !== "string" || typeof wanted !== "string") return false;
      const terms = wanted.toLowerCase().split(/\s+/).filter(Boolean);
      return node.type === "containsAnyTerm" ? terms.some((term) => value.toLowerCase().includes(term)) : terms.every((term) => value.toLowerCase().includes(term));
    }
    case "and": return Array.isArray(wanted) && (wanted as WhereNode[]).every((child) => matches(row, child));
    case "or": return Array.isArray(wanted) && (wanted as WhereNode[]).some((child) => matches(row, child));
    case "not": return !matches(row, wanted as WhereNode);
    default: return false;
  }
}

export class LocalOntologyEngine {
  readonly ontologyRid = ONTOLOGY_RID;
  readonly ontologyApiName = ONTOLOGY_API_NAME;
  readonly auditLog: EngineAuditEntry[] = [];
  readonly loadError: string | undefined;
  private readonly store: Record<string, Row[]>;
  private readonly storage?: KeyValueStore;
  private readonly now: () => string;
  private readonly listeners = new Set<() => void>();

  constructor(options: { storage?: KeyValueStore; now?: () => string } = {}) {
    this.storage = options.storage;
    this.now = options.now ?? (() => new Date().toISOString());
    this.store = Object.fromEntries([...LOCAL_TYPES].map((type) => [type, []]));
    let loadError: string | undefined;
    const raw = this.storage?.getItem(STORAGE_KEY);
    if (raw) {
      try {
        const snapshot = JSON.parse(raw) as Snapshot;
        if (snapshot.schema !== "awai.ontology.snapshot.v1" || !snapshot.objects) throw new Error("bad snapshot schema");
        for (const [type, rows] of Object.entries(snapshot.objects)) if (this.store[type]) this.store[type] = rows.map((row) => ({ ...row }));
      } catch (error) {
        loadError = error instanceof Error ? error.message : String(error);
      }
    }
    this.loadError = loadError;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  list(objectType: string): Row[] {
    return this.store[objectType] ?? [];
  }

  get(objectType: string, primaryKey: string): Row | undefined {
    const pk = META.objectTypes[objectType]?.objectType.primaryKey;
    return pk ? this.list(objectType).find((row) => String(row[pk]) === primaryKey) : undefined;
  }

  private persist(): void {
    if (this.loadError) throw new Error("stored-state-unreadable");
    this.storage?.setItem(STORAGE_KEY, JSON.stringify({ schema: "awai.ontology.snapshot.v1", objects: this.store } satisfies Snapshot));
  }

  private wire(objectType: string, row: Row): Row {
    const pk = String(row[META.objectTypes[objectType]!.objectType.primaryKey]);
    return { ...row, __apiName: objectType, __primaryKey: pk, __title: pk, __rid: `ri.awai.local.object.${objectType}.${pk}` };
  }

  private evaluate(node?: ObjectSetNode): Array<{ type: string; row: Row }> {
    if (!node) return [];
    const key = (item: { type: string; row: Row }) => `${item.type}:${String(item.row[META.objectTypes[item.type]!.objectType.primaryKey])}`;
    switch (node.type) {
      case "base": {
        const type = node.objectType ?? "";
        return this.list(type).map((row) => ({ type, row }));
      }
      case "filter": return this.evaluate(node.objectSet).filter((item) => matches({ ...item.row, __apiName: item.type }, node.where));
      case "union": {
        const out = new Map<string, { type: string; row: Row }>();
        for (const child of node.objectSets ?? []) for (const item of this.evaluate(child)) out.set(key(item), item);
        return [...out.values()];
      }
      case "intersect": {
        const sets = (node.objectSets ?? []).map((child) => new Set(this.evaluate(child).map(key)));
        return (node.objectSets ?? []).length ? this.evaluate(node.objectSets![0]).filter((item) => sets.slice(1).every((set) => set.has(key(item)))) : [];
      }
      case "subtract": {
        const drop = new Set((node.objectSets ?? []).slice(1).flatMap((child) => this.evaluate(child).map(key)));
        return (node.objectSets ?? []).length ? this.evaluate(node.objectSets![0]).filter((item) => !drop.has(key(item))) : [];
      }
      default: return [];
    }
  }

  private page(items: Row[], body: { orderBy?: { fields?: Array<{ field: string; direction?: string }> }; pageSize?: number; pageToken?: string }) {
    const fields = body.orderBy?.fields ?? [];
    const sorted = [...items].sort((a, b) => {
      for (const { field, direction } of fields) {
        const av = a[field]; const bv = b[field];
        if (av === bv) continue;
        if (av == null) return 1;
        if (bv == null) return -1;
        const order = compare(av, bv);
        if (order !== 0) return direction === "desc" ? -order : order;
      }
      return 0;
    });
    const offset = Math.max(0, Number.parseInt(body.pageToken ?? "0", 10) || 0);
    const size = body.pageSize && body.pageSize > 0 ? body.pageSize : 1000;
    const data = sorted.slice(offset, offset + size);
    return { data, nextPageToken: offset + data.length < sorted.length ? String(offset + data.length) : undefined, totalCount: String(sorted.length) };
  }

  private guard(params: Row): string | undefined {
    if (params.egressPermitted === true) return "外部への送信は止められています。";
    for (const [key, value] of Object.entries(params)) {
      if (FORBIDDEN_KEYS.has(key.toLowerCase())) return "パスワードや鍵のような秘密の情報は入れられません。";
      if (typeof value === "string" && SECRET_PATTERNS.some((pattern) => pattern.test(value))) return "パスワードや鍵のような秘密の情報は入れられません。";
    }
    return undefined;
  }

  validateAction(apiName: string, params: Row): string | undefined {
    const action = META.actionTypes[apiName];
    if (!action) return "この操作はこの端末では使えません。";
    const guarded = this.guard(params);
    if (guarded) return guarded;
    for (const [name, param] of Object.entries(action.parameters ?? {})) {
      if (param.required && (params[name] === undefined || params[name] === null || params[name] === "")) return "必要な項目が空です。";
    }
    const objectType = action.operations?.[0]?.objectTypeApiName;
    const semantics = actionSemantics(apiName);
    if (objectType && semantics === "create") {
      const pkName = META.objectTypes[objectType]?.objectType.primaryKey;
      const pk = pkName ? params[pkName] : undefined;
      if (pkName && pk != null && this.get(objectType, String(pk))) return "同じものがすでにあります。";
    }
    if (objectType && semantics === "modify") {
      const pkName = META.objectTypes[objectType]?.objectType.primaryKey;
      const pk = pkName ? params[pkName] : undefined;
      if (pkName && pk != null && !this.get(objectType, String(pk))) return "見つかりません。";
    }
    return undefined;
  }

  executeAction(apiName: string, params: Row): string | undefined {
    const error = this.validateAction(apiName, params);
    if (error) return error;
    const action = META.actionTypes[apiName]!;
    const objectType = action.operations?.[0]?.objectTypeApiName;
    if (!objectType || !this.store[objectType]) return "この操作はこの端末では使えません。";
    const pkName = META.objectTypes[objectType]!.objectType.primaryKey;
    const pk = params[pkName];
    if (typeof pk !== "string" || !pk.trim()) return "必要な項目が空です。";
    const semantics = actionSemantics(apiName);
    if (semantics === "delete") {
      this.store[objectType] = [];
    } else if (semantics === "modify") {
      const row = this.get(objectType, pk);
      if (!row) return "見つかりません。";
      const updated = { ...row, ...params, [pkName]: pk, __apiName: objectType };
      const index = this.store[objectType]!.findIndex((candidate) => String(candidate[pkName]) === pk);
      if (index >= 0) this.store[objectType]![index] = updated;
    } else {
      this.store[objectType]!.push({ ...params, [pkName]: pk, __apiName: objectType });
    }
    this.persist();
    for (const listener of this.listeners) listener();
    return undefined;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(request.url, LOCAL_ORIGIN);
    if (url.origin !== LOCAL_ORIGIN) throw new Error("ADR-2608130100:EGRESS_REJECTED");
    const method = request.method.toUpperCase();
    const raw = method === "GET" ? "" : await request.text();
    const body = (raw ? JSON.parse(raw) : {}) as JsonRecord;
    const path = url.pathname.replace(/^\/api/, "");
    if (method === "GET" && path === "/v2/ontologies") return json({ data: [{ apiName: ONTOLOGY_API_NAME, rid: ONTOLOGY_RID, displayName: META.ontology.displayName, description: "" }] });
    const prefix = `/v2/ontologies/${ONTOLOGY_RID}`;
    const alternate = `/v2/ontologies/${ONTOLOGY_API_NAME}`;
    const base = path.startsWith(prefix) ? prefix : path.startsWith(alternate) ? alternate : null;
    if (!base) return notFound("OntologyNotFound");
    const seg = path.slice(base.length).split("/").filter(Boolean).map(decodeURIComponent);
    try {
      if (method === "GET" && seg.length === 0) return json({ apiName: ONTOLOGY_API_NAME, rid: ONTOLOGY_RID, displayName: META.ontology.displayName, description: "" });
      if (method === "GET" && seg[0] === "objectTypes") {
        const meta = META.objectTypes[seg[1] ?? ""];
        if (!meta) return notFound("ObjectTypeNotFound");
        if (seg[2] === "fullMetadata") return json(meta);
        if (seg[2] === "outgoingLinkTypes") return json({ data: meta.linkTypes });
        return json(meta.objectType);
      }
      if (method === "GET" && seg[0] === "actionTypes") return META.actionTypes[seg[1] ?? ""] ? json(META.actionTypes[seg[1]!]) : notFound("ActionTypeNotFound");
      if (method === "GET" && seg[0] === "queryTypes") return notFound("QueryTypeNotFound");
      if (method === "GET" && seg[0] === "objects") {
        const type = seg[1] ?? "";
        if (!LOCAL_TYPES.has(type)) return notFound("ObjectTypeNotFound");
        if (seg[2] === undefined) return json(this.page(this.list(type).map((row) => this.wire(type, row)), { pageSize: Number(url.searchParams.get("pageSize")) || undefined, pageToken: url.searchParams.get("pageToken") ?? undefined }));
        const row = this.get(type, seg[2]);
        return row ? json(this.wire(type, row)) : notFound("ObjectNotFound");
      }
      if (method === "POST" && seg[0] === "objectSets" && seg[1] === "loadObjects") {
        const items = this.evaluate(body.objectSet as ObjectSetNode).map((item) => this.wire(item.type, item.row));
        return json(this.page(items, body as never));
      }
      if (method === "POST" && seg[0] === "objectSets" && (seg[1] === "loadObjectsMultipleObjectTypes" || seg[1] === "loadObjectsOrInterfaces")) {
        const items = this.evaluate(body.objectSet as ObjectSetNode).map((item) => this.wire(item.type, item.row));
        return json({ ...this.page(items, body as never), interfaceToObjectTypeMappings: {}, interfaceToObjectTypeMappingsV2: {} });
      }
      if (method === "POST" && seg[0] === "objectSets" && seg[1] === "aggregate") return json({ accuracy: "ACCURATE", data: [{ group: {}, metrics: [{ name: "count", value: this.evaluate(body.objectSet as ObjectSetNode).length }] }] });
      if (method === "POST" && seg[0] === "actions" && (seg[2] === "apply" || seg[2] === "applyBatch")) {
        const apiName = seg[1] ?? "";
        const requests = seg[2] === "applyBatch" ? ((body.requests ?? []) as Array<{ parameters?: Row }>).map((request) => request.parameters ?? {}) : [((body.parameters ?? {}) as Row)];
        const validateOnly = (body.options as { mode?: string } | undefined)?.mode === "VALIDATE_ONLY";
        const edits: Array<{ type: string; objectType: string; primaryKey: string }> = [];
        for (const params of requests) {
          if (this.loadError) return invalid("保存データを読めませんでした。データは残したまま、変更を止めています。");
          const error = validateOnly ? this.validateAction(apiName, params) : this.executeAction(apiName, params);
          this.auditLog.push({ method, path: `actions/${apiName}`, mode: validateOnly ? "VALIDATE_ONLY" : "VALIDATE_AND_EXECUTE", actionApiName: apiName, result: error ? "INVALID" : "VALID" });
          if (error) return invalid(error);
          if (!validateOnly) {
            const objectType = META.actionTypes[apiName]?.operations?.[0]?.objectTypeApiName ?? "";
            const pkName = META.objectTypes[objectType]?.objectType.primaryKey ?? "";
            const semantics = actionSemantics(apiName);
            edits.push({ type: semantics === "delete" ? "deleteObject" : semantics === "modify" ? "modifyObject" : "addObject", objectType, primaryKey: String(params[pkName] ?? "") });
          }
        }
        if (validateOnly) return json({ validation: { result: "VALID", submissionCriteria: [], parameters: {} } });
        return json({ validation: { result: "VALID", submissionCriteria: [], parameters: {} }, edits: { type: "edits", edits, addedObjectCount: edits.length, modifiedObjectsCount: 0, deletedObjectsCount: 0, addedLinksCount: 0, deletedLinksCount: 0, editedObjectTypes: [...new Set(edits.map((edit) => edit.objectType))] } });
      }
    } catch (error) {
      return json({ errorCode: "INVALID_ARGUMENT", errorName: "LocalOntologyError", parameters: { code: error instanceof Error ? error.message : String(error) } }, 400);
    }
    return notFound();
  };

  createClient(): unknown {
    return { bridge: "in-process", ontologyRid: this.config.ontologyRid };
  }
}

export function createBurauzaEngine(options: { storage?: KeyValueStore; now?: () => string } = {}): LocalOntologyEngine {
  return new LocalOntologyEngine(options);
}
