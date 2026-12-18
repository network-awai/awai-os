import { ACTIONS, DRAFT_LINKS, OBJECT_TYPES, ONTOLOGY_RID, VIRTUAL_ORIGIN } from "./ontology-contract.ts";
import metadata from "../sdk/metadata.json" with { type: "json" };

export type ActionName = keyof typeof ACTIONS;
export type ObjectName = typeof OBJECT_TYPES[number];
export type Row = Record<string, string | number | null> & { id: string };
type RecordSource = (name: ObjectName) => Row[];
type ActionHandler = (name: ActionName, parameters: Record<string, unknown>, validateOnly: boolean) => Promise<boolean>;

const prefix = `/api/v2/ontologies/${ONTOLOGY_RID}/`;
const objects = new Set<string>(OBJECT_TYPES);
const links = new Map<string, ObjectName>(Object.values(DRAFT_LINKS));
const idPattern = /^[a-zA-Z0-9_-]{1,100}$/;
const bodyLimit = 65536;
const objectSetKeys = new Set(["objectSet", "select", "selectV2", "loadPropertySecurities", "excludeRid", "snapshot", "pageSize"]);

function objectLike(data: unknown): data is Record<string, unknown> {
  return typeof data === "object" && data !== null && !Array.isArray(data);
}

function getRows(data: unknown, source: RecordSource): [ObjectName, Row[]] {
  if (!objectLike(data)) throw Error("object-set");
  if (data.type === "base" && typeof data.objectType === "string" && objects.has(data.objectType)
      && Object.keys(data).length === 2) {
    const name = data.objectType as ObjectName;
    return [name, source(name)];
  }
  if (data.type === "searchAround" && typeof data.link === "string" && Object.keys(data).length === 3 &&
      objectLike(data.objectSet) && data.objectSet.type === "filter" && Object.keys(data.objectSet).length === 3 &&
      objectLike(data.objectSet.objectSet) && data.objectSet.objectSet.type === "base" &&
      data.objectSet.objectSet.objectType === "ConsultationDraft" && Object.keys(data.objectSet.objectSet).length === 2 &&
      objectLike(data.objectSet.where) && data.objectSet.where.type === "eq" && data.objectSet.where.field === "id" &&
      Object.keys(data.objectSet.where).length === 3) {
    const id = data.objectSet.where.value;
    const name = links.get(data.link);
    if (name && typeof id === "string" && idPattern.test(id)) return [name, source(name).filter(row => row.draftId === id)];
  }
  throw Error("object-set");
}

function wireRow(name: ObjectName, row: Row) {
  return { __apiName: name, __primaryKey: row.id, ...row };
}

function acceptedQuery(url: URL, allowed: Readonly<Record<string, string>>) {
  const seen = new Set<string>();
  for (const [key, value] of url.searchParams) {
    if (!Object.hasOwn(allowed, key) || allowed[key] !== value || seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

// This is a Fetch-compatible function used by the SDK. It has no ambient transport delegate.
export function createInProcessFetch(source: RecordSource, apply: ActionHandler): typeof fetch {
  return async function inProcessFetch(input, init) {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const refuse = () => Response.json({ errorCode: "INVALID_ARGUMENT", errorName: "SoudanRequestDenied" }, { status: 400 });
    if (url.origin !== VIRTUAL_ORIGIN || url.username || url.password || url.hash ||
        !url.pathname.startsWith(prefix) || request.headers.has("cookie") ||
        ![null, "Bearer soudan-local"].includes(request.headers.get("authorization"))) return refuse();

    const route = url.pathname.slice(prefix.length).split("/");
    const [kind, name, detail] = route;
    if (request.method === "GET" && kind === "objectTypes" && route.length === 3 &&
        detail === "fullMetadata" && objects.has(name) && acceptedQuery(url, { preview: "true" })) {
      return Response.json(metadata.objectTypes[name as ObjectName]);
    }
    if (request.method === "GET" && kind === "actionTypes" && route.length === 2 &&
        Object.hasOwn(ACTIONS, name) && acceptedQuery(url, {})) {
      return Response.json(metadata.actionTypes[name as ActionName]);
    }
    if (request.method === "GET" && kind === "objects" && route.length === 3 &&
        objects.has(name) && idPattern.test(detail) && acceptedQuery(url, {})) {
      const objectName = name as ObjectName;
      const row = source(objectName).find(item => item.id === detail);
      return row ? Response.json(wireRow(objectName, row)) : Response.json({
        errorCode: "NOT_FOUND", errorName: "ObjectNotFound",
      }, { status: 404 });
    }
    if (request.method !== "POST" || !acceptedQuery(url, {})) return refuse();
    if (!["actions", "objectSets"].includes(kind)) return refuse();
    let body: unknown;
    try {
      const payload = await request.arrayBuffer();
      if (payload.byteLength > bodyLimit) return refuse();
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload));
    } catch {
      return refuse();
    }
    if (!objectLike(body)) return refuse();
    if (kind === "objectSets" && route.length === 2 && name === "loadObjects") {
      const pageSize = body.pageSize ?? 100;
      if (typeof pageSize !== "number" || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100 ||
          Object.keys(body).some(key => !objectSetKeys.has(key)) || body.snapshot !== false ||
          body.loadPropertySecurities !== false || body.excludeRid !== true ||
          !Array.isArray(body.select) || body.select.length !== 0 ||
          !Array.isArray(body.selectV2) || body.selectV2.length !== 0) return refuse();
      try {
        const [objectName, rows] = getRows(body.objectSet, source);
        if (rows.length > pageSize) return refuse();
        return Response.json({ data: rows.map(row => wireRow(objectName, row)), totalCount: rows.length });
      } catch {
        return refuse();
      }
    }
    if (kind === "actions" && route.length === 3 && detail === "apply" && Object.hasOwn(ACTIONS, name) &&
        Object.keys(body).length === 2 && objectLike(body.parameters) && objectLike(body.options) &&
        Object.keys(body.options).length === 2 && body.options.returnEdits === "NONE") {
      const mode = body.options.mode;
      if (mode !== "VALIDATE_ONLY" && mode !== "VALIDATE_AND_EXECUTE") return refuse();
      const ok = await apply(name as ActionName, body.parameters, mode === "VALIDATE_ONLY");
      return Response.json({ validation: { result: ok ? "VALID" : "INVALID", submissionCriteria: [], parameters: {} } });
    }
    return refuse();
  };
}
