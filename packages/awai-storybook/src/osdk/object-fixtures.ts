import type { FixtureReply, FixtureResponder, FixtureRoute } from "./fixture-transport.js";

/** Wire property types the object fixture can describe. */
export type FixturePropertyType = "string" | "integer" | "long" | "double" | "boolean" | "timestamp" | "date";

export interface FixtureObjectType {
  readonly apiName: string;
  readonly primaryKey: string;
  readonly titleProperty?: string;
  readonly displayName?: string;
  readonly pluralDisplayName?: string;
  readonly properties: Readonly<Record<string, FixturePropertyType>>;
}

export type FixtureRow = Readonly<Record<string, string | number | boolean | null>>;

export interface ObjectFixtureOptions {
  /** Replaces the default `loadObjects` reply, e.g. `"pending"` or `fixtureError(403, ...)`. */
  readonly list?: FixtureResponder;
}

function wireMetadata(type: FixtureObjectType) {
  const properties = Object.fromEntries(
    Object.entries(type.properties).map(([name, dataType]) => [
      name,
      { dataType: { type: dataType }, rid: `ri.fixture.property.${type.apiName}.${name}`, status: { type: "active" } },
    ]),
  );
  return {
    objectType: {
      apiName: type.apiName,
      displayName: type.displayName ?? type.apiName,
      pluralDisplayName: type.pluralDisplayName ?? type.apiName,
      primaryKey: type.primaryKey,
      titleProperty: type.titleProperty ?? type.primaryKey,
      properties,
      rid: `ri.fixture.object-type.${type.apiName}`,
      status: "EXPERIMENTAL",
      visibility: "NORMAL",
      icon: { type: "blueprint", name: "cube", color: "#1e50a2" },
    },
    linkTypes: [],
    implementsInterfaces: [],
    implementsInterfaces2: {},
    sharedPropertyTypeMapping: {},
  };
}

function wireObject(type: FixtureObjectType, row: FixtureRow) {
  const primaryKey = row[type.primaryKey];
  if (primaryKey === undefined || primaryKey === null) {
    throw new Error(`Fixture row for ${type.apiName} is missing primary key ${type.primaryKey}`);
  }
  for (const key of Object.keys(row)) {
    if (!(key in type.properties)) throw new Error(`Fixture row for ${type.apiName} has undeclared property ${key}`);
  }
  return { ...row, __apiName: type.apiName, __primaryKey: primaryKey };
}

/**
 * Read-only routes for one object type: metadata, `loadObjects` and single
 * object fetch. Rows are returned in the given order and are never mutated.
 * Filters, ordering and paging in the request are not evaluated: seed the rows
 * the story should show.
 */
export function objectFixtureRoutes(type: FixtureObjectType, rows: readonly FixtureRow[], options: ObjectFixtureOptions = {}): FixtureRoute[] {
  const objects = Object.freeze(rows.map((row) => Object.freeze(wireObject(type, row))));
  const page: FixtureReply = { json: { data: objects, totalCount: String(objects.length) } };
  const escaped = type.apiName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [
    { name: `${type.apiName}.metadata`, method: "GET", path: `/objectTypes/${type.apiName}/fullMetadata`, reply: { json: wireMetadata(type) } },
    {
      name: `${type.apiName}.list`,
      method: "POST",
      path: "/objectSets/loadObjects",
      reply: options.list ?? ((request) => {
        const body = request.body as { objectSet?: unknown } | undefined;
        return JSON.stringify(body?.objectSet ?? {}).includes(`"objectType":"${type.apiName}"`) ? page : { status: 404, json: { errorCode: "NOT_FOUND", errorName: "ObjectTypeNotFound", errorInstanceId: "fixture", parameters: {} } };
      }),
    },
    {
      name: `${type.apiName}.get`,
      method: "GET",
      path: new RegExp(`^/objects/${escaped}/[^/]+$`),
      reply: (request) => {
        const key = decodeURIComponent(request.path.split("/").pop() ?? "");
        const found = objects.find((o) => String(o.__primaryKey) === key);
        return found ? { json: found } : { status: 404, json: { errorCode: "NOT_FOUND", errorName: "ObjectNotFound", errorInstanceId: "fixture", parameters: {} } };
      },
    },
  ];
}
