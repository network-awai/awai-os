import definition from '../definition.ts';

export const ORIGIN = 'https://bengoshi-ontology.invalid';
export const { rid: RID, appScope: APP_SCOPE, digest: DEFINITION_DIGEST } = definition;

type ObjectType = keyof typeof definition.objectTypes;
export type Row = Readonly<Record<string, string | number | boolean | readonly string[] | undefined>>;
export type ReadRows = (type: ObjectType) => readonly Row[];
type ActionName = keyof typeof definition.actionTypes;
type ActionArguments = Record<string, unknown>;
type LocalAction = (name: ActionName, parameters: ActionArguments) => Promise<void>;
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const exact = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).every(key => keys.includes(key));
const primaryKeys = { PublicDirectoryGuide: 'id', LawyerProfile: 'registrationNumber', CredentialAttestation: 'id',
  AdRuleComplianceExport: 'id', SoudanImportPackage: 'id', AuditRecord: 'id' } as const;
const neutralOrder = ['kana', 'registrationNumber', 'regionCode'];
const links = {
  'LawyerProfile/attestations': ['CredentialAttestation', 'registrationNumber', 'registrationNumber'],
  'LawyerProfile/complianceExports': ['AdRuleComplianceExport', 'registrationNumber', 'registrationNumber'],
  'CredentialAttestation/lawyer': ['LawyerProfile', 'registrationNumber', 'registrationNumber'],
  'AdRuleComplianceExport/lawyer': ['LawyerProfile', 'registrationNumber', 'registrationNumber'],
  'PublicDirectoryGuide/links': ['PublicDirectoryGuide', 'id', 'directoryId'],
  'PublicDirectoryGuide/directory': ['PublicDirectoryGuide', 'directoryId', 'id'],
  'SoudanImportPackage/audits': ['AuditRecord', 'sessionId', 'sessionId'],
  'AuditRecord/session': ['SoudanImportPackage', 'sessionId', 'sessionId'],
} as const;

const response = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
function reject(status: number, name: string) {
  const errorCode = { 400: 'INVALID_ARGUMENT', 401: 'UNAUTHENTICATED', 404: 'NOT_FOUND', 413: 'INVALID_ARGUMENT' }[status];
  return response({ errorCode, errorName: name, parameters: {} }, status);
}

// Full metadata: the properties are under objectType.
const propertiesOf = (type: ObjectType) => definition.objectTypes[type].objectType.properties;

function isObjectType(type: string): type is ObjectType { return Object.hasOwn(primaryKeys, type); }

function wire(type: ObjectType, row: Row, select: readonly string[] = []) {
  const key = row[primaryKeys[type]];
  const properties = Object.keys(propertiesOf(type));
  if (select.some(field => !properties.includes(field))) throw new Error('selection');
  const values = Object.fromEntries(properties.filter(field => !select.length || select.includes(field)).map(field => [field, row[field]]));
  return { ...values, __apiName: type, __primaryKey: key,
    __rid: `ri.phonograph2-objects.yataverse.object.bengoshi.${type}.${encodeURIComponent(JSON.stringify(key))}` };
}

function filter(where: unknown, type: ObjectType, depth = 0): (row: Row) => boolean {
  if (where === undefined) return () => true;
  if (!record(where) || depth > 8) throw new Error('filter');
  if (where.type === 'and' || where.type === 'or') {
    if (!exact(where, ['type', 'value']) || !Array.isArray(where.value) || !where.value.length || where.value.length > 16) throw new Error('filter');
    const predicates = where.value.map(clause => filter(clause, type, depth + 1));
    return where.type === 'and' ? row => predicates.every(p => p(row)) : row => predicates.some(p => p(row));
  }
  const { field, value } = where;
  if (!exact(where, ['type', 'field', 'value']) || typeof field !== 'string' ||
      !Object.hasOwn(propertiesOf(type), field) || typeof value !== 'string' || value.length > 256) throw new Error('filter');
  if (where.type === 'eq') return row => row[field] === value;
  if (where.type === 'contains') return row => {
    const item = row[field];
    return typeof item === 'string' ? item.includes(value) : Array.isArray(item) && item.includes(value);
  };
  throw new Error('filter');
}

function order(rows: readonly Row[], type: ObjectType, orderBy: unknown) {
  if (orderBy === undefined) return rows;
  if (type !== 'LawyerProfile' || !record(orderBy) || !exact(orderBy, ['fields']) ||
      !Array.isArray(orderBy.fields) || orderBy.fields.length !== 1) throw new Error('sort');
  const field = orderBy.fields[0];
  if (!record(field) || !exact(field, ['field', 'direction']) || typeof field.field !== 'string' ||
      !neutralOrder.includes(field.field) || !['asc', 'ASC'].includes(String(field.direction))) throw new Error('sort');
  const key = field.field;
  return [...rows].sort((a, b) => String(a[key]).localeCompare(String(b[key]), 'ja') ||
    String(a.registrationNumber).localeCompare(String(b.registrationNumber), 'ja'));
}

function readSet(value: unknown): { type: ObjectType; where?: unknown } {
  if (!record(value)) throw new Error('object set');
  const base = value.type === 'filter' && exact(value, ['type', 'objectSet', 'where']) ? value.objectSet : value;
  if (!record(base) || !exact(base, ['type', 'objectType']) || base.type !== 'base' ||
      typeof base.objectType !== 'string' || !isObjectType(base.objectType)) throw new Error('object set');
  return { type: base.objectType, where: value.where };
}

function condition(value: unknown): boolean {
  if (!record(value)) throw new Error('condition');
  if (value.type === 'true') return true;
  if (value.type === 'false') return false;
  if (value.type === 'not' && record(value.not)) return !condition(value.not.condition);
  if ((value.type === 'and' || value.type === 'or') && record(value[value.type])) {
    const inner = value[value.type] as Record<string, unknown>;
    if (!Array.isArray(inner.conditions)) throw new Error('condition');
    // Visit all children before reducing so an unknown condition cannot hide in a short-circuited branch.
    const results = inner.conditions.map(condition);
    return value.type === 'and' ? results.every(Boolean) : results.some(Boolean);
  }
  throw new Error('condition');
}

export function createInProcessFetch({ binding, token, rows, apply }: {
  binding: { appScope: string; rid: string; digest: string }; token: string; rows: ReadRows; apply?: LocalAction;
}): typeof fetch {
  if (binding?.appScope !== APP_SCOPE || binding.rid !== RID || binding.digest !== DEFINITION_DIGEST || !token) {
    throw new Error('untrusted-ontology-binding');
  }
  return async (input, init) => {
    try {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.origin !== ORIGIN || url.username || url.password || url.hash) return reject(404, 'RouteNotFound');
      const [, api, version, ontologies, rid, collection, name, key, linkSegment, link, extra] = url.pathname.split('/');
      if (api !== 'api' || version !== 'v2' || ontologies !== 'ontologies' || rid !== RID || extra !== undefined) return reject(404, 'RouteNotFound');
      if (request.headers.get('authorization') !== `Bearer ${token}`) return reject(401, 'LocalAuthorizationRequired');
      if (request.signal.aborted) return reject(400, 'Aborted');

      // The client loads the generated metadata of what it queries or applies.
      if (request.method === 'GET' && collection === 'objectTypes' && name && isObjectType(name) &&
          key === 'fullMetadata' && linkSegment === undefined && url.search === '?preview=true') {
        return response(definition.objectTypes[name]);
      }
      if (request.method === 'GET' && collection === 'actionTypes' && name && Object.hasOwn(definition.actionMetadata, name) &&
          key === undefined && !url.search) {
        return response(definition.actionMetadata[name as ActionName]);
      }
      if (request.method === 'GET' && collection === 'objects' && name && isObjectType(name) && key &&
          exact(Object.fromEntries(url.searchParams), ['select', 'excludeRid', 'pageSize'])) {
        const row = rows(name).find(item => item[primaryKeys[name]] === decodeURIComponent(key));
        if (!row) return reject(404, 'ObjectNotFound');
        const select = url.searchParams.getAll('select').flatMap(item => item.split(','));
        if (!linkSegment && !link) return response(wire(name, row, select));
        if (linkSegment === 'links' && link && Object.hasOwn(links, `${name}/${link}`)) {
          const [target, sourceField, targetField] = links[`${name}/${link}` as keyof typeof links];
          return response({ data: rows(target).filter(item => row[sourceField] !== undefined && item[targetField] === row[sourceField])
            .map(item => wire(target, item, select)) });
        }
      }
      if (request.method !== 'POST' || url.search || linkSegment) return reject(404, 'RouteNotFound');
      const objectLoad = collection === 'objectSets' && name === 'loadObjects' && key === undefined;
      const objectSearch = collection === 'objects' && name && isObjectType(name) && key === 'search';
      const actionApply = collection === 'actions' && name && Object.hasOwn(definition.actionTypes, name) && key === 'apply';
      if (!objectLoad && !objectSearch && !actionApply) return reject(404, 'RouteNotFound');
      const bodyText = await request.text();
      if (bodyText.length > 2_000_000) return reject(413, 'RequestTooLarge');
      const body: unknown = JSON.parse(bodyText);
      if (!record(body)) return reject(400, 'InvalidRequest');
      if (actionApply) {
        const action = name as ActionName;
        const block = definition.actionTypes[action];
        const criteria = block.actionType.actionTypeLogic.validation.actionTypeLevelValidation.rules;
        const accepted = Object.values(criteria).map(rule => condition(rule.condition)).every(Boolean);
        const invalid = () => response({ validation: { result: 'INVALID', submissionCriteria: [], parameters: {} } });
        if (!accepted || !apply || !exact(body, ['parameters', 'options']) || !record(body.parameters)) return invalid();
        if (record(body.options) && body.options.mode === 'VALIDATE_ONLY') {
          return response({ validation: { result: 'VALID', submissionCriteria: [], parameters: {} } });
        }
        await apply(action, body.parameters);
        return response({ validation: { result: 'VALID', submissionCriteria: [], parameters: {} } });
      }
      // The pinned @osdk/client always sends the last three fields; only their inert values are accepted.
      if (!exact(body, ['objectSet', 'where', 'select', 'pageSize', 'pageToken', 'orderBy', 'excludeRid',
        'selectV2', 'loadPropertySecurities', 'snapshot']) ||
          (body.selectV2 !== undefined && (!Array.isArray(body.selectV2) || body.selectV2.length !== 0)) ||
          (body.loadPropertySecurities !== undefined && body.loadPropertySecurities !== false) ||
          (body.snapshot !== undefined && body.snapshot !== false) ||
          body.pageToken !== undefined || (body.select !== undefined && (!Array.isArray(body.select) ||
          !body.select.every(field => typeof field === 'string')))) return reject(400, 'InvalidRequest');
      const set = objectLoad ? readSet(body.objectSet) : { type: name as ObjectType, where: body.where };
      const matches = filter(set.where, set.type);
      const selected = order(rows(set.type).filter(matches), set.type, body.orderBy);
      const limit = body.pageSize ?? 100;
      if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < selected.length || limit > 1000) {
        return reject(400, 'UnsupportedPageSize');
      }
      return response({ data: selected.map(row => wire(set.type, row, body.select as string[] | undefined)), totalCount: selected.length });
    } catch {
      return reject(400, 'InvalidLocalRequest');
    }
  };
}
