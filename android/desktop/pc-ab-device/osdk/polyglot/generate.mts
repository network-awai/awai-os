// polyglot/generate.mts: typed Java and Python ontology clients from awai-os's compiled ontology JSON
// (codex:awaios-polyglot-osdk).
//
//   node polyglot/generate.mts           write the generated sources
//   node polyglot/generate.mts --check   fail (exit 1) when a generated source differs from what is committed
//
// The source is the @osdk/maker JSON that the TypeScript side already compiles and serves (ontology.json,
// home-ontology.json, ...). The output follows the public Palantir OSDK shape, the reference model until
// Kotoba conforms to it:
//   Python  FoundryClient(backend=...).ontology.objects.<Type>.get(pk) / .where(<Type>.object_type.<prop> == v)
//           .ontology.objects.<Type>.pivot_to(<link>) / .ontology.links.<Type>(obj_or_pk).<link>()
//           .ontology.actions.<action>(..., action_config=ActionConfig(mode=ActionMode.VALIDATE_ONLY))
//   Java    FoundryClient.builder().backend(...).build().ontology().objects().<Type>().fetch(pk) / .where(<Type>Filter.<prop>().eq(v))
//           .ontology().objects().<Type>().pivotTo(<Type>Links.<LINK>) / .ontology().links().<Type>(obj).<link>() / obj.$link(client).<link>()
//           .ontology().actions().<action>().validate(<Action>ActionRequest.builder()...build()) / .apply(...)
// Python is stdlib only (awai_osdk/_query.py, _links.py, _runtime.py); Java is plain Java 8 with no dependency beyond the JDK / Android
// framework (android/shared/src/network/awai/osdk/runtime), so it builds in the APK javac step and in Soong.
// The output is deterministic: no timestamps, inputs in a fixed order, each file names its source and its SHA-256.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, "../../../../..");
const GENERATOR = "android/desktop/pc-ab-device/osdk/polyglot/generate.mts";
export const PYTHON_DIR = "android/desktop/pc-ab-device/osdk/polyglot/python/awai_osdk";
/** Generated Java for host-side ontologies; compiled against the shared runtime by the polyglot test. */
export const JAVA_HOST_DIR = "android/desktop/pc-ab-device/osdk/polyglot/java";
/** Generated Java that the Home and Store APKs compile (android/build.py collects android/shared/src). */
export const JAVA_APP_DIR = "android/shared/src";
export const JAVA_RUNTIME_PACKAGE = "network.awai.osdk.runtime";

export type Target = {
  /** Compiled ontology JSON, repo-relative. */
  source: string;
  /** The ontology apiName the TypeScript side uses for the loopback server. */
  apiName: string;
  /** Python module name in awai_osdk and Java package suffix under network.awai.osdk. */
  python: string;
  java: string;
  /** Where the Java goes: the APK source set or the host tree. */
  javaRoot: string;
  /**
   * True when the source .mts file passed parent/child metadata backwards to @osdk/maker defineLink
   * (putting the singular parent name in one.metadata -> oneToManyLinkMetadata and plural child name
   * in toMany.metadata -> manyToOneLinkMetadata). Normalizing here preserves all 52 links without
   * modifying out-of-scope source ontologies; remove once the upstream .mts definitions are fixed.
   */
  swappedLinkMetadata?: boolean;
};

export const TARGETS: Target[] = [
  { source: "android/desktop/pc-ab-device/osdk/ontology.json", apiName: "awai-7735hs-fleet", python: "fleet", java: "fleet", javaRoot: JAVA_HOST_DIR },
  { source: "android/desktop/pc-ab-device/osdk/decision-ontology.json", apiName: "awai-7735hs-decisions", python: "decision", java: "decision", javaRoot: JAVA_HOST_DIR },
  { source: "android/desktop/pc-ab-device/osdk/device-inventory-ontology.json", apiName: "awai-device-inventory", python: "device_inventory", java: "deviceinventory", javaRoot: JAVA_HOST_DIR },
  { source: "android/desktop/pc-ab-device/osdk/disk-ontology.json", apiName: "awai-build-host-disk", python: "disk", java: "disk", javaRoot: JAVA_HOST_DIR, swappedLinkMetadata: true },
  { source: "android/desktop/pc-ab-device/osdk/emulator-ontology.json", apiName: "awai-test-environments", python: "emulator", java: "emulator", javaRoot: JAVA_HOST_DIR },
  { source: "android/desktop/pc-ab-device/osdk/maturity-ontology.json", apiName: "awai-os-maturity", python: "maturity", java: "maturity", javaRoot: JAVA_HOST_DIR, swappedLinkMetadata: true },
  { source: "android/desktop/pc-ab-device/osdk/ownership-ontology.json", apiName: "awai-ownership", python: "ownership", java: "ownership", javaRoot: JAVA_HOST_DIR, swappedLinkMetadata: true },
  { source: "android/desktop/pc-ab-device/osdk/pipeline-ontology.json", apiName: "awai-os-cicscd-toc", python: "pipeline", java: "pipeline", javaRoot: JAVA_HOST_DIR, swappedLinkMetadata: true },
  { source: "android/agent-home/home-ontology.json", apiName: "awai-home", python: "home", java: "home", javaRoot: JAVA_APP_DIR },
  { source: "android/agent-home/design/agent-os-ontology.json", apiName: "awai-agent-os", python: "agent_os", java: "agentos", javaRoot: JAVA_HOST_DIR },
  { source: "android/agent-home/design/dapp-package-ontology.json", apiName: "awai-dapp-package", python: "dapp_package", java: "dapppackage", javaRoot: JAVA_HOST_DIR, swappedLinkMetadata: true },
];

// ------------------------------------------------------------------------------------------------ model

const SCALARS = new Set(["string", "integer", "long", "double", "boolean", "timestamp"]);
const PARAMETER_KINDS = new Set([...SCALARS, "objectReference", "interfaceReference"]);

export type Prop = { api: string; type: string; description: string };
export type ObjType = { api: string; pk: string; title: string; description: string; props: Prop[] };
export type Param = { api: string; type: string; required: boolean; target?: string; description: string };
export type Rule = { kind: "addObject" | "modifyObject" | "modifyInterface"; target: string; objectParameter?: string; primaryKey?: string; values: [string, string][] };
export type Action = { api: string; description: string; params: Param[]; rules: Rule[] };
export type LinkType = {
  id: string;
  oneSide: string;
  manySide: string;
  onePk: string;
  manyFk: string;
  forwardApi: string;
  reverseApi: string;
  metadataSwapped: boolean;
};
export type OutgoingLink = {
  linkId: string;
  apiName: string;
  sourceType: string;
  targetType: string;
  cardinality: "ONE_TO_MANY" | "MANY_TO_ONE";
};
export type Model = { target: Target; sha256: string; objects: ObjType[]; actions: Action[]; links: LinkType[]; interfaces: string[] };

type Json = Record<string, any>;

function fail(message: string): never {
  throw new Error(`polyglot-osdk: ${message}`);
}

/** Reads one compiled ontology; anything the generators cannot express exactly is refused, never dropped. */
export function readModel(target: Target, raw = readFileSync(path.join(REPO, target.source))): Model {
  const ontology = (JSON.parse(raw.toString("utf8")) as Json).ontology as Json;
  if (!ontology?.objectTypes) fail(`${target.source} is not @osdk/maker output`);
  const objects: ObjType[] = Object.values(ontology.objectTypes as Json).map((wrapper: Json) => {
    const t = wrapper.objectType as Json;
    if (t.primaryKeys.length !== 1) fail(`${t.apiName}: composite primary keys are not supported`);
    const props = Object.entries(t.propertyTypes as Json).map(([api, p]: [string, Json]) => {
      if (!SCALARS.has(p.type.type)) fail(`${t.apiName}.${api}: property type ${p.type.type} is not supported`);
      return { api, type: p.type.type as string, description: String(p.displayMetadata?.description ?? "") };
    });
    return { api: t.apiName, pk: t.primaryKeys[0], title: t.titlePropertyTypeRid ?? t.primaryKeys[0], description: String(t.displayMetadata?.description ?? ""), props };
  });
  const byName = new Map(objects.map((o) => [o.api, o]));
  const actions: Action[] = Object.values((ontology.actionTypes ?? {}) as Json).map((wrapper: Json) => {
    const a = wrapper.actionType as Json;
    const md = a.metadata as Json;
    const validations = a.actionTypeLogic.validation.parameterValidations as Json;
    const params: Param[] = (md.parameterOrdering as string[]).map((api) => {
      const p = md.parameters[api] as Json;
      const kind = p.type.type as string;
      if (!PARAMETER_KINDS.has(kind)) fail(`${md.apiName}.${api}: parameter type ${kind} is not supported`);
      const required = validations[api]?.defaultValidation?.validation?.required?.type === "required";
      const targetType = kind === "objectReference" ? p.type.objectReference.objectTypeId : kind === "interfaceReference" ? p.type.interfaceReference.interfaceTypeRid : undefined;
      return { api, type: kind, required, ...(targetType ? { target: targetType as string } : {}), description: String(p.displayMetadata?.description ?? "") };
    });
    const paramNames = new Set(params.map((p) => p.api));
    const rules: Rule[] = (a.actionTypeLogic.logic.rules as Json[]).map((r) => {
      const body = r[r.type] as Json;
      const pairs = (values: Json): [string, string][] => Object.entries(values ?? {}).map(([prop, v]: [string, Json]) => {
        if (v.type !== "parameterId" || !paramNames.has(v.parameterId)) fail(`${md.apiName}: rule value for ${prop} is not a parameter`);
        return [prop, v.parameterId as string];
      });
      if (r.type === "addObjectRule") {
        const t = byName.get(body.objectTypeId) ?? fail(`${md.apiName}: unknown object type ${body.objectTypeId}`);
        return { kind: "addObject", target: t.api, primaryKey: t.pk, values: pairs(body.propertyValues) };
      }
      if (r.type === "modifyObjectRule") {
        const param = params.find((p) => p.api === body.objectToModify) ?? fail(`${md.apiName}: no parameter ${body.objectToModify}`);
        const t = byName.get(param.target ?? "") ?? fail(`${md.apiName}: ${param.api} references no object type`);
        return { kind: "modifyObject", target: t.api, objectParameter: param.api, primaryKey: t.pk, values: pairs(body.propertyValues) };
      }
      if (r.type === "modifyInterfaceRule") {
        // The interface's own property values use logic rule values; the local engines refuse interface edits.
        return { kind: "modifyInterface", target: body.interfaceApiName, objectParameter: body.interfaceObjectToModifyParameter, values: pairs(body.sharedPropertyValues) };
      }
      return fail(`${md.apiName}: rule ${r.type} is not supported`);
    });
    return { api: md.apiName, description: String(md.displayMetadata?.description ?? ""), params, rules };
  });
  const links = parseLinks(target, ontology.linkTypes as Json | undefined, byName);
  return { target, sha256: createHash("sha256").update(raw).digest("hex"), objects, actions, links, interfaces: Object.keys(ontology.interfaceTypes ?? {}) };
}

function parseLinks(target: Target, rawLinks: Json | undefined, byName: Map<string, ObjType>): LinkType[] {
  if (!rawLinks) return [];
  const swapped = Boolean(target.swappedLinkMetadata);
  const links: LinkType[] = [];
  const seenIds = new Set<string>();
  const seenPy = new Set<string>();
  const seenJava = new Set<string>();
  const seenConst = new Set<string>();
  const seenWire = new Set<string>();
  for (const [key, wrapper] of Object.entries(rawLinks).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const lt = wrapper?.linkType as Json;
    if (!lt || typeof lt.id !== "string" || !lt.id) fail(`${target.source}: link ${key} is missing id`);
    if (key !== lt.id) fail(`${target.source}: link key ${key} does not match id ${lt.id}`);
    if (seenIds.has(lt.id)) fail(`${target.source}: duplicate link id ${lt.id}`);
    seenIds.add(lt.id);
    if (lt.redacted) fail(`${lt.id}: redacted links are not supported`);
    if (lt.status?.type !== "active") fail(`${lt.id}: link status ${lt.status?.type} is not supported`);
    if (lt.definition?.type !== "oneToMany") fail(`${lt.id}: link definition ${lt.definition?.type} is not supported`);
    const body = lt.definition.oneToMany as Json;
    if (body.cardinalityHint !== "ONE_TO_MANY") fail(`${lt.id}: cardinality ${body.cardinalityHint} is not supported`);
    const oneObj = byName.get(body.objectTypeRidOneSide) ?? fail(`${lt.id}: unknown one-side object ${body.objectTypeRidOneSide}`);
    const manyObj = byName.get(body.objectTypeRidManySide) ?? fail(`${lt.id}: unknown many-side object ${body.objectTypeRidManySide}`);
    const mappings = body.oneSidePrimaryKeyToManySidePropertyMapping as Json[];
    if (!Array.isArray(mappings) || mappings.length !== 1) fail(`${lt.id}: composite foreign keys are not supported`);
    const map = mappings[0]!;
    if (map.from?.object !== oneObj.api || map.from?.apiName !== oneObj.pk) {
      fail(`${lt.id}: source mapping must target primary key ${oneObj.api}.${oneObj.pk}`);
    }
    if (map.to?.object !== manyObj.api || typeof map.to?.apiName !== "string") {
      fail(`${lt.id}: target mapping must reference ${manyObj.api}`);
    }
    const pkProp = oneObj.props.find((p) => p.api === oneObj.pk);
    const fkProp = manyObj.props.find((p) => p.api === map.to.apiName);
    if (!pkProp || !fkProp) fail(`${lt.id}: foreign key ${manyObj.api}.${map.to.apiName} not found`);
    if (pkProp.type !== fkProp.type) fail(`${lt.id}: key type mismatch ${pkProp.type} vs ${fkProp.type}`);
    const rawOneToMany = body.oneToManyLinkMetadata?.apiName;
    const rawManyToOne = body.manyToOneLinkMetadata?.apiName;
    if (typeof rawOneToMany !== "string" || !rawOneToMany || typeof rawManyToOne !== "string" || !rawManyToOne) {
      fail(`${lt.id}: link metadata apiName is required on both sides`);
    }
    const forwardApi = swapped ? rawManyToOne : rawOneToMany;
    const reverseApi = swapped ? rawOneToMany : rawManyToOne;
    const checkUnique = (set: Set<string>, label: string, k: string) => {
      if (set.has(k)) fail(`${target.source}: duplicate ${label} link ${k} (on ${lt.id})`);
      set.add(k);
    };
    checkUnique(seenWire, "wire", `${oneObj.api}.${forwardApi}`);
    checkUnique(seenWire, "wire", `${manyObj.api}.${reverseApi}`);
    checkUnique(seenPy, "Python", `${oneObj.api}.${snake(forwardApi)}`);
    checkUnique(seenPy, "Python", `${manyObj.api}.${snake(reverseApi)}`);
    checkUnique(seenJava, "Java", `${oneObj.api}.${camel(forwardApi)}`);
    checkUnique(seenJava, "Java", `${manyObj.api}.${camel(reverseApi)}`);
    checkUnique(seenConst, "Java constant", `${oneObj.api}.${constantName(forwardApi)}`);
    checkUnique(seenConst, "Java constant", `${manyObj.api}.${constantName(reverseApi)}`);
    links.push({
      id: lt.id,
      oneSide: oneObj.api,
      manySide: manyObj.api,
      onePk: oneObj.pk,
      manyFk: fkProp.api,
      forwardApi,
      reverseApi,
      metadataSwapped: swapped,
    });
  }
  return links;
}

function outgoingByType(links: LinkType[]): Map<string, OutgoingLink[]> {
  const map = new Map<string, OutgoingLink[]>();
  const add = (entry: OutgoingLink) => {
    const list = map.get(entry.sourceType) ?? [];
    list.push(entry);
    map.set(entry.sourceType, list);
  };
  for (const l of links) {
    add({ linkId: l.id, apiName: l.forwardApi, sourceType: l.oneSide, targetType: l.manySide, cardinality: "ONE_TO_MANY" });
    add({ linkId: l.id, apiName: l.reverseApi, sourceType: l.manySide, targetType: l.oneSide, cardinality: "MANY_TO_ONE" });
  }
  for (const list of map.values()) list.sort((a, b) => (a.apiName < b.apiName ? -1 : a.apiName > b.apiName ? 1 : 0));
  return map;
}

// ------------------------------------------------------------------------------------------------ naming

const PY_RESERVED = new Set(["False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif",
  "else", "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return",
  "try", "while", "with", "yield", "self", "action_config", "object_type", "to_dict", "from_dict"]);
const JAVA_RESERVED = new Set(["abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const", "continue", "default",
  "do", "double", "else", "enum", "extends", "final", "finally", "float", "for", "goto", "if", "implements", "import", "instanceof", "int",
  "interface", "long", "native", "new", "package", "private", "protected", "public", "return", "short", "static", "strictfp", "super", "switch",
  "synchronized", "this", "throw", "throws", "transient", "try", "void", "volatile", "while", "true", "false", "null", "var", "record", "yield",
  "equals", "hashCode", "toString", "getClass", "notify", "notifyAll", "wait", "clone", "finalize", "builder", "toMap", "build", "toParameters"]);

/** unitId -> unit_id, pcr4Sha256 -> pcr4_sha256, isPC -> is_pc, record-boot-observation -> record_boot_observation */
export function snake(name: string): string {
  const out = name
    .replace(/[-\s]+/g, "_")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase();
  if (!/^[a-z_][a-z0-9_]*$/.test(out)) fail(`${name} has no Python name`);
  return PY_RESERVED.has(out) ? `${out}_` : out;
}

/** record-boot-observation -> recordBootObservation (Java method); upper -> RecordBootObservation (class). */
export function camel(name: string, upper = false): string {
  const parts = name.split(/[-_\s]+/).filter(Boolean);
  const out = parts.map((p, i) => (i === 0 && !upper ? p[0].toLowerCase() + p.slice(1) : p[0].toUpperCase() + p.slice(1))).join("");
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(out)) fail(`${name} has no Java name`);
  return !upper && JAVA_RESERVED.has(out) ? `${out}_` : out;
}

const constantName = (name: string) => snake(name).replace(/_+$/, "").toUpperCase();

const PY_TYPE: Record<string, string> = { string: "str", integer: "int", long: "int", double: "float", boolean: "bool", timestamp: "str", objectReference: "str", interfaceReference: "str" };
const JAVA_TYPE: Record<string, string> = { string: "String", integer: "Integer", long: "Long", double: "Double", boolean: "Boolean", timestamp: "String", objectReference: "String", interfaceReference: "String" };
const JAVA_ENUM: Record<string, string> = { string: "STRING", integer: "INTEGER", long: "LONG", double: "DOUBLE", boolean: "BOOLEAN", timestamp: "TIMESTAMP", objectReference: "OBJECT_REFERENCE", interfaceReference: "INTERFACE_REFERENCE" };

const JAVA_VALUES: Record<string, string> = { string: "string", integer: "integer", long: "long_", double: "double_", boolean: "boolean_", timestamp: "string" };

const q = (s: string) => JSON.stringify(s);
/** One line of doc text, safe inside a Python docstring or a Java comment. */
const doc = (s: string) => s.replace(/\s+/g, " ").replace(/\\/g, "\\\\").replace(/"""/g, "'''").replace(/\*\//g, "* /").trim();

function header(model: Model, comment: string): string {
  return `${comment} GENERATED by ${GENERATOR} from ${model.target.source}\n${comment} (sha256 ${model.sha256}). Do not edit; run \`pnpm run polyglot\` in android/desktop/pc-ab-device/osdk.\n`;
}

// ------------------------------------------------------------------------------------------------ Python

export function emitPythonLinks(model: Model): string {
  const byType = outgoingByType(model.links);
  const L: string[] = [];
  L.push(header(model, "#").trimEnd());
  L.push(`"""Link types for ${model.target.apiName}: ${model.links.length} oneToMany links (Palantir Python OSDK shape)."""`);
  L.push("from __future__ import annotations", "", "from typing import Any, Optional", "", "from . import _links as _lk", "", "LINK_TYPES = {");
  for (const l of model.links) {
    L.push(`    ${q(l.id)}: _lk.LinkTypeSpec(${q(l.id)}, ${q(l.oneSide)}, ${q(l.manySide)}, ${q(l.onePk)}, ${q(l.manyFk)}, ${q(l.forwardApi)}, ${q(l.reverseApi)}, ${l.metadataSwapped ? "True" : "False"}),`);
  }
  L.push("}", "");
  const typeNames = [...byType.keys()].sort();
  for (const typeName of typeNames) {
    const outgoing = byType.get(typeName)!;
    L.push(`class ${typeName}LinkDescriptors:`);
    for (const o of outgoing) {
      L.push(`    ${snake(o.apiName)} = _lk.LinkDescriptor(${q(o.apiName)}, ${q(o.sourceType)}, ${q(o.targetType)}, _lk.LinkCardinality.${o.cardinality}, ${q(o.linkId)})`);
    }
    L.push("", `class ${typeName}Links:`);
    L.push("    def __init__(self, client: Any, primary_key: Any):", "        self._client = client", "        self._pk = primary_key");
    for (const o of outgoing) {
      if (o.cardinality === "ONE_TO_MANY") {
        L.push(`    def ${snake(o.apiName)}(self) -> Any:`, `        return self._client._linked_set(${q(o.sourceType)}, self._pk, ${q(o.apiName)})`);
      } else {
        L.push(`    def ${snake(o.apiName)}(self) -> Optional[Any]:`, `        return self._client._linked_one(${q(o.sourceType)}, self._pk, ${q(o.apiName)})`);
      }
    }
    L.push("");
  }
  L.push("class OntologyLinks:", '    """client.ontology.links"""', "    def __init__(self, client: Any):", "        self._client = client");
  for (const typeName of typeNames) {
    L.push(`    def ${typeName}(self, primary_key_or_object: Any) -> ${typeName}Links:`, `        return ${typeName}Links(self._client, primary_key_or_object)`);
  }
  return `${L.join("\n")}\n`;
}

export function emitPython(model: Model): string {
  const hasLinks = model.links.length > 0;
  const byType = outgoingByType(model.links);
  const L: string[] = [];
  L.push(header(model, "#").trimEnd());
  L.push(`"""Ontology ${model.target.apiName}: ${model.objects.length} object types, ${model.actions.length} actions, ${model.links.length} links (Palantir Python OSDK shape)."""`);
  L.push("from __future__ import annotations", "", "import dataclasses", "from typing import Optional",
    "from . import _runtime as _rt");
  if (hasLinks) L.push(`from . import ${model.target.python}_links as _ol`);
  L.push("from ._runtime import (  # noqa: F401", "    ActionConfig, ActionMode, ActionResponse, ActionValidationError, AggregateResponse, Aggregation, AggregationGroup, AggregationType, DirectedLink, JournalBackend, LinkCardinality, LinkDescriptor, LinkTypeSpec, LoopbackBackend, MemoryBackend, MetricResult, ObjectEdit,", "    OrderBy, OrderDirection, OrderField, OsdkError, ReturnEditsMode, ValidateOnlyBackend, ValidationResult,", ")",
    `ONTOLOGY_API_NAME = ${q(model.target.apiName)}`);
  if (hasLinks) L.push("LINK_TYPES = _ol.LINK_TYPES");
  for (const o of model.objects) {
    const pk = o.props.find((p) => p.api === o.pk) ?? fail(`${o.api}: primary key ${o.pk} is not a property`);
    const rest = o.props.filter((p) => p !== pk);
    L.push(`class _${o.api}Properties:`);
    for (const p of o.props) L.push(`    ${snake(p.api)} = _rt.PropertyDescriptor(${q(p.api)}, ${q(p.type)})`);
    L.push("@dataclasses.dataclass(frozen=True)", `class ${o.api}(_rt.OntologyObject):`);
    L.push(`    """${doc(o.description) || o.api} (primary key ${o.pk})."""`);
    L.push(`    ${snake(pk.api)}: ${PY_TYPE[pk.type]}`);
    for (const p of rest) L.push(`    ${snake(p.api)}: Optional[${PY_TYPE[p.type]}] = None`);
    L.push(`    object_type = _${o.api}Properties`);
    if (byType.has(o.api)) L.push(`    link_types = _ol.${o.api}LinkDescriptors`);
    L.push(`    __ontology_object_type__ = _rt.ObjectTypeSpec(${q(o.api)}, ${q(o.pk)}, ${q(o.title)}, (`);
    for (const p of o.props) L.push(`        _rt.PropertySpec(${q(p.api)}, ${q(snake(p.api))}, ${q(p.type)}),`);
    L.push("    ))");
  }
  L.push("OBJECT_TYPES = {");
  for (const o of model.objects) L.push(`    ${q(o.api)}: ${o.api},`);
  L.push("}", "ACTION_TYPES = {");
  for (const a of model.actions) {
    L.push(`    ${q(a.api)}: _rt.ActionTypeSpec(${q(a.api)}, (`);
    for (const p of a.params) L.push(`        _rt.ParameterSpec(${q(p.api)}, ${q(snake(p.api))}, ${q(p.type)}, ${p.required ? "True" : "False"}${p.target ? `, ${q(p.target)}` : ""}),`);
    L.push("    ), (");
    for (const r of a.rules) {
      const values = r.values.map(([prop, param]) => `(${q(prop)}, ${q(param)})`).join(", ");
      L.push(`        _rt.RuleSpec(${q(r.kind)}, ${q(r.target)}, ${r.objectParameter ? q(r.objectParameter) : "None"}, ${r.primaryKey ? q(r.primaryKey) : "None"}, (${values}${r.values.length === 1 ? "," : ""})),`);
    }
    L.push("    )),");
  }
  L.push("}", "class OntologyObjects(_rt.ObjectsBase):", '    """client.ontology.objects"""');
  for (const o of model.objects) L.push("    @property", `    def ${o.api}(self) -> _rt.ObjectSet[${o.api}]:`, `        return self._set(${o.api})`);
  L.push("class OntologyActions(_rt.ActionsBase):", '    """client.ontology.actions"""');
  if (model.actions.length === 0) L.push("    pass");
  for (const a of model.actions) {
    const names = new Set<string>();
    const ordered = [...a.params.filter((p) => p.required), ...a.params.filter((p) => !p.required)];
    const args = ordered.map((p) => {
      const n = snake(p.api);
      if (names.has(n)) fail(`${a.api}: two parameters are named ${n}`);
      names.add(n);
      return p.required ? `${n}: ${PY_TYPE[p.type]}` : `${n}: Optional[${PY_TYPE[p.type]}] = None`;
    });
    L.push(`    def ${snake(a.api)}(self, *, ${[...args, "action_config: Optional[ActionConfig] = None"].join(", ")}) -> ActionResponse:`);
    L.push(`        """${doc(a.description) || a.api}"""`);
    L.push(`        return self._apply(${q(a.api)}, {${a.params.map((p) => `${q(p.api)}: ${snake(p.api)}`).join(", ")}}, action_config)`);
  }
  L.push("class Ontology:", '    """client.ontology"""', "    def __init__(self, client: _rt.FoundryClientBase):",
    "        self.objects = OntologyObjects(client)", "        self.actions = OntologyActions(client)");
  if (hasLinks) L.push("        self.links = _ol.OntologyLinks(client)");
  L.push("class FoundryClient(_rt.FoundryClientBase):", `    """Client of ${model.target.apiName}; backend defaults to an in-process MemoryBackend."""`,
    "    def __init__(self, backend: Optional[_rt.Backend] = None, *, ontology_api_name: str = ONTOLOGY_API_NAME):",
    `        super().__init__(backend, ontology_api_name, [c.__ontology_object_type__ for c in OBJECT_TYPES.values()], OBJECT_TYPES, list(ACTION_TYPES.values())${hasLinks ? ", list(LINK_TYPES.values())" : ""})`,
    "        self.ontology = Ontology(self)",
    `__all__ = ["FoundryClient", "ONTOLOGY_API_NAME"${hasLinks ? ', "LINK_TYPES"' : ""}, ${model.objects.map((o) => q(o.api)).join(", ")}]`);
  return `${L.join("\n")}\n`;
}

// ------------------------------------------------------------------------------------------------ Java

function javaFile(model: Model, pkg: string, imports: string[], body: string[]): string {
  const sorted = [...new Set(imports)].sort();
  return `${header(model, "//")}package ${pkg};\n\n${sorted.map((i) => `import ${i};`).join("\n")}${sorted.length ? "\n\n" : ""}${body.join("\n")}\n`;
}

const rt = (name: string) => `${JAVA_RUNTIME_PACKAGE}.${name}`;

function javaObject(model: Model, pkg: string, o: ObjType, hasLinks: boolean): string {
  const pk = o.props.find((p) => p.api === o.pk)!;
  const B: string[] = [];
  const imports = ["java.util.LinkedHashMap", "java.util.Map", "java.util.Optional", rt("ObjectTypeSpec"), rt("OntologyObject"), rt("PropertySpec"), rt("PropertyType"), rt("Values")];
  if (hasLinks) imports.push(rt("OntologyClient"));
  B.push(`/** ${doc(o.description) || o.api} Primary key {@code ${o.pk}}. */`, `public final class ${o.api} implements OntologyObject {`);
  B.push(`    public static final ObjectTypeSpec SPEC = new ObjectTypeSpec(${q(o.api)}, ${q(o.pk)}, ${q(o.title)},`);
  B.push(o.props.map((p) => `            new PropertySpec(${q(p.api)}, PropertyType.${JAVA_ENUM[p.type]})`).join(",\n") + ");", "");
  for (const p of o.props) B.push(`    private final ${JAVA_TYPE[p.type]} ${camel(p.api)};`);
  B.push("", `    private ${o.api}(Builder b) {`);
  for (const p of o.props) B.push(`        this.${camel(p.api)} = b.${camel(p.api)};`);
  B.push("    }", "");
  for (const p of o.props) {
    if (p.description) B.push(`    /** ${doc(p.description)} */`);
    B.push(p === pk
      ? `    public ${JAVA_TYPE[p.type]} ${camel(p.api)}() { return ${camel(p.api)}; }`
      : `    public Optional<${JAVA_TYPE[p.type]}> ${camel(p.api)}() { return Optional.ofNullable(${camel(p.api)}); }`);
  }
  B.push("", `    @Override public String $apiName() { return ${q(o.api)}; }`, `    @Override public Object $primaryKey() { return ${camel(pk.api)}; }`);
  if (hasLinks) B.push(`    public ${o.api}Links $link(OntologyClient client) { return ${o.api}Links.forObject(client, this); }`);
  B.push("", "    /** The object as ontology JSON: property api names, unset properties omitted. */", "    @Override public Map<String, Object> toMap() {",
    "        Map<String, Object> m = new LinkedHashMap<>();");
  for (const p of o.props) B.push(`        if (${camel(p.api)} != null) m.put(${q(p.api)}, ${camel(p.api)});`);
  B.push("        return m;", "    }", "");
  B.push("    /** An object from ontology JSON; values of the wrong type are refused, unknown keys ignored. */", `    public static ${o.api} fromMap(Map<String, ?> m) {`, "        return builder()");
  for (const p of o.props) B.push(`                .${camel(p.api)}(Values.${JAVA_VALUES[p.type]}(m, ${q(p.api)}))`);
  B.push("                .build();", "    }", "");
  B.push(`    public static Builder builder() { return new Builder(); }`, "");
  B.push(`    public Builder toBuilder() {`, "        Builder b = new Builder();");
  for (const p of o.props) B.push(`        b.${camel(p.api)} = ${camel(p.api)};`);
  B.push("        return b;", "    }", "");
  B.push(`    @Override public boolean equals(Object other) { return other instanceof ${o.api} && toMap().equals(((${o.api}) other).toMap()); }`,
    "    @Override public int hashCode() { return toMap().hashCode(); }",
    `    @Override public String toString() { return ${q(o.api)} + toMap(); }`, "");
  B.push(`    public static final class Builder {`);
  for (const p of o.props) B.push(`        private ${JAVA_TYPE[p.type]} ${camel(p.api)};`);
  B.push("", "        private Builder() {}", "");
  for (const p of o.props) B.push(`        public Builder ${camel(p.api)}(${JAVA_TYPE[p.type]} value) { this.${camel(p.api)} = value; return this; }`);
  B.push("", "        /** Checks the primary key and every property against the ontology; throws OsdkException otherwise. */",
    `        public ${o.api} build() {`, `            ${o.api} o = new ${o.api}(this);`, "            SPEC.validate(o.toMap());", "            return o;", "        }", "    }", "}");
  return javaFile(model, pkg, imports, B);
}

function javaLinks(model: Model, pkg: string, typeName: string, outgoing: OutgoingLink[]): string {
  const imports = [rt("LinkCardinality"), rt("LinkDescriptor"), rt("LinkTypeSpec"), rt("OntologyClient")];
  const hasOneToMany = outgoing.some((o) => o.cardinality === "ONE_TO_MANY");
  const hasManyToOne = outgoing.some((o) => o.cardinality === "MANY_TO_ONE");
  if (hasOneToMany) imports.push(rt("ObjectSet"));
  if (hasManyToOne) {
    imports.push("java.util.Optional", rt("Backend"));
  }
  const B = [`/** Typed link traversal for ${typeName}. */`, `public final class ${typeName}Links {`];
  for (const o of outgoing) {
    B.push(`    public static final LinkDescriptor<${o.sourceType}, ${o.targetType}> ${constantName(o.apiName)} = new LinkDescriptor<>(${q(o.apiName)}, ${q(o.sourceType)}, ${q(o.targetType)}, LinkCardinality.${o.cardinality}, ${q(o.linkId)}, ${o.targetType}.SPEC, ${o.targetType}::fromMap);`);
  }
  B.push("", "    private final OntologyClient client;", "    private final Object primaryKey;", "",
    `    private ${typeName}Links(OntologyClient client, Object primaryKey) {`,
    "        this.client = client;", "        this.primaryKey = primaryKey;", "    }", "",
    `    public static ${typeName}Links forObject(OntologyClient client, Object primaryKey) { return new ${typeName}Links(client, primaryKey); }`,
    `    public static ${typeName}Links forObject(OntologyClient client, ${typeName} object) { return new ${typeName}Links(client, object == null ? null : object.$primaryKey()); }`, "");
  for (const o of outgoing) {
    if (o.cardinality === "ONE_TO_MANY") {
      B.push(`    public ObjectSet<${o.targetType}> ${camel(o.apiName)}() {`,
        `        LinkTypeSpec.Directed directed = client.resolveLink(${q(o.sourceType)}, ${q(o.apiName)}, ${q(o.targetType)});`,
        `        return ObjectSet.forLink(client, ${o.sourceType}.SPEC, primaryKey, directed, ${o.targetType}.SPEC, ${o.targetType}::fromMap);`, "    }");
    } else {
      B.push(`    public Optional<${o.targetType}> ${camel(o.apiName)}() {`,
        `        Backend.Page page = client.backend().listLinkedObjects(client, ${o.sourceType}.SPEC, primaryKey, ${q(o.apiName)}, ${q(o.targetType)}, 1, null);`,
        `        return page.data.isEmpty() ? Optional.<${o.targetType}>empty() : Optional.of(${o.targetType}.fromMap(page.data.get(0)));`, "    }");
    }
  }
  B.push("}");
  return javaFile(model, pkg, imports, B);
}

function javaFilter(model: Model, pkg: string, o: ObjType): string {
  const B = [`/** Filters for {@code where(...)} on ${o.api}. */`, `public final class ${o.api}Filter {`, `    private ${o.api}Filter() {}`, ""];
  for (const p of o.props) B.push(`    public static PropertyFilter<${JAVA_TYPE[p.type]}> ${camel(p.api)}() { return new PropertyFilter<>(${q(p.api)}, PropertyType.${JAVA_ENUM[p.type]}); }`);
  B.push("}");
  return javaFile(model, pkg, [rt("PropertyFilter"), rt("PropertyType")], B);
}

function javaAction(model: Model, pkg: string, a: Action, objectNames: Set<string>): string {
  const cls = `${camel(a.api, true)}ActionRequest`;
  const B: string[] = [];
  B.push(`/** Parameters of ${a.api}${a.description ? `: ${doc(a.description)}` : "."} */`, `public final class ${cls} implements ActionRequest {`);
  B.push(`    public static final ActionTypeSpec SPEC = new ActionTypeSpec(${q(a.api)},`, "            new ParameterSpec[] {");
  B.push(a.params.map((p) => `                new ParameterSpec(${q(p.api)}, PropertyType.${JAVA_ENUM[p.type]}, ${p.required}, ${p.target ? q(p.target) : "null"})`).join(",\n"));
  B.push("            },", "            new RuleSpec[] {");
  B.push(a.rules.map((r) => {
    const pairs = r.values.flatMap(([prop, param]) => [q(prop), q(param)]).join(", ");
    if (r.kind === "addObject") return `                RuleSpec.addObject(${q(r.target)}, ${q(r.primaryKey!)}${pairs ? `, ${pairs}` : ""})`;
    if (r.kind === "modifyObject") return `                RuleSpec.modifyObject(${q(r.target)}, ${q(r.objectParameter!)}, ${q(r.primaryKey!)}${pairs ? `, ${pairs}` : ""})`;
    return `                RuleSpec.modifyInterface(${q(r.target)}, ${q(r.objectParameter!)}${pairs ? `, ${pairs}` : ""})`;
  }).join(",\n"));
  B.push("            });", "");
  for (const p of a.params) B.push(`    private final ${JAVA_TYPE[p.type]} ${camel(p.api)};`);
  B.push("", `    private ${cls}(Builder b) {`);
  for (const p of a.params) B.push(`        this.${camel(p.api)} = b.${camel(p.api)};`);
  B.push("    }", "");
  for (const p of a.params) B.push(`    public Optional<${JAVA_TYPE[p.type]}> ${camel(p.api)}() { return Optional.ofNullable(${camel(p.api)}); }`);
  B.push("", "    @Override public ActionTypeSpec spec() { return SPEC; }", "",
    "    @Override public Map<String, Object> toParameters() {", "        Map<String, Object> m = new LinkedHashMap<>();");
  for (const p of a.params) B.push(`        if (${camel(p.api)} != null) m.put(${q(p.api)}, ${camel(p.api)});`);
  B.push("        return m;", "    }", "", `    @Override public String toString() { return ${q(a.api)} + toParameters(); }`, "",
    "    public static Builder builder() { return new Builder(); }", "", "    public static final class Builder {");
  for (const p of a.params) B.push(`        private ${JAVA_TYPE[p.type]} ${camel(p.api)};`);
  B.push("", "        private Builder() {}", "");
  for (const p of a.params) {
    if (p.description) B.push(`        /** ${doc(p.description)} */`);
    B.push(`        public Builder ${camel(p.api)}(${JAVA_TYPE[p.type]} value) { this.${camel(p.api)} = value; return this; }`);
    if (p.type === "objectReference" && objectNames.has(p.target!))
      B.push(`        public Builder ${camel(p.api)}(${p.target} object) { this.${camel(p.api)} = object == null ? null : (String) object.$primaryKey(); return this; }`);
  }
  B.push("", "        /** Refuses a missing required parameter (MISSING_REQUIRED_PARAMETER); values are checked by validate/apply. */",
    `        public ${cls} build() {`, `            ${cls} r = new ${cls}(this);`, "            SPEC.requireRequired(r.toParameters());", "            return r;", "        }", "    }", "}");
  return javaFile(model, pkg, ["java.util.LinkedHashMap", "java.util.Map", "java.util.Optional", rt("ActionRequest"), rt("ActionTypeSpec"), rt("ParameterSpec"), rt("PropertyType"), rt("RuleSpec")], B);
}

function javaNamespaces(model: Model, pkg: string): Record<string, string> {
  const hasLinks = model.links.length > 0;
  const byType = outgoingByType(model.links);
  const objects = [`/** client.ontology().objects() */`, "public final class OntologyObjects {", "    private final OntologyClient client;", "",
    "    OntologyObjects(OntologyClient client) { this.client = client; }", ""];
  for (const o of model.objects) objects.push(`    public ObjectSet<${o.api}> ${o.api}() { return new ObjectSet<>(client, ${o.api}.SPEC, ${o.api}::fromMap); }`);
  objects.push("}");
  const actions = [`/** client.ontology().actions() */`, "public final class OntologyActions {", "    private final OntologyClient client;", "",
    "    OntologyActions(OntologyClient client) { this.client = client; }", ""];
  for (const a of model.actions) {
    const cls = `${camel(a.api, true)}ActionRequest`;
    actions.push(`    public ActionClient<${cls}> ${camel(a.api)}() { return new ActionClient<>(client, ${cls}.SPEC); }`);
  }
  actions.push("}");
  const ontology = ["/** client.ontology() */", "public final class Ontology {", "    private final OntologyClient client;", "",
    "    Ontology(OntologyClient client) { this.client = client; }", "",
    "    public OntologyObjects objects() { return new OntologyObjects(client); }", "",
    "    public OntologyActions actions() { return new OntologyActions(client); }"];
  if (hasLinks) ontology.push("", "    public OntologyLinks links() { return new OntologyLinks(client); }");
  ontology.push("}");
  const clientImports = ["java.util.Arrays", "java.util.Collections", "java.util.List", rt("ActionTypeSpec"), rt("Backend"), rt("ObjectTypeSpec"), rt("OntologyClient")];
  const client = [`/** Client of ${model.target.apiName}. The backend defaults to an in-process MemoryBackend. */`, "public final class FoundryClient extends OntologyClient {",
    `    public static final String ONTOLOGY_API_NAME = ${q(model.target.apiName)};`,
    `    public static final List<ObjectTypeSpec> OBJECT_TYPES = Collections.unmodifiableList(Arrays.<ObjectTypeSpec>asList(${model.objects.map((o) => `${o.api}.SPEC`).join(", ")}));`,
    `    public static final List<ActionTypeSpec> ACTION_TYPES = Collections.unmodifiableList(Arrays.<ActionTypeSpec>asList(${model.actions.map((a) => `${camel(a.api, true)}ActionRequest.SPEC`).join(", ")}));`];
  if (hasLinks) {
    clientImports.push("java.util.LinkedHashMap", "java.util.Map", rt("LinkTypeSpec"), rt("ObjectFactory"), rt("OntologyObject"));
    client.push("    public static final List<LinkTypeSpec> LINK_TYPES = Collections.unmodifiableList(Arrays.<LinkTypeSpec>asList(");
    client.push(model.links.map((l) => `            new LinkTypeSpec(${q(l.id)}, ${q(l.oneSide)}, ${q(l.manySide)}, ${q(l.onePk)}, ${q(l.manyFk)}, ${q(l.forwardApi)}, ${q(l.reverseApi)}, ${l.metadataSwapped ? "true" : "false"})`).join(",\n") + "));");
    client.push("    private static final Map<String, ObjectFactory<? extends OntologyObject>> OBJECT_FACTORIES = buildFactories();",
      "    private static Map<String, ObjectFactory<? extends OntologyObject>> buildFactories() {",
      "        Map<String, ObjectFactory<? extends OntologyObject>> m = new LinkedHashMap<>();");
    for (const o of model.objects) client.push(`        m.put(${q(o.api)}, ${o.api}::fromMap);`);
    client.push("        return Collections.unmodifiableMap(m);", "    }", "");
    client.push("    private FoundryClient(Builder b) { super(b.backend, b.ontologyApiName, OBJECT_TYPES, ACTION_TYPES, LINK_TYPES, OBJECT_FACTORIES); }", "");
  } else {
    client.push("", "    private FoundryClient(Builder b) { super(b.backend, b.ontologyApiName, OBJECT_TYPES, ACTION_TYPES); }", "");
  }
  client.push("    public Ontology ontology() { return new Ontology(this); }", "",
    "    public static Builder builder() { return new Builder(); }", "",
    "    public static final class Builder {", "        private Backend backend;", "        private String ontologyApiName = ONTOLOGY_API_NAME;", "",
    "        private Builder() {}", "",
    "        public Builder backend(Backend backend) { this.backend = backend; return this; }", "",
    "        public Builder ontologyApiName(String ontologyApiName) { this.ontologyApiName = ontologyApiName; return this; }", "",
    "        public FoundryClient build() { return new FoundryClient(this); }", "    }", "}");
  const files: Record<string, string> = {
    "OntologyObjects.java": javaFile(model, pkg, [rt("ObjectSet"), rt("OntologyClient")], objects),
    "OntologyActions.java": javaFile(model, pkg, [rt("ActionClient"), rt("OntologyClient")], actions),
    "Ontology.java": javaFile(model, pkg, [rt("OntologyClient")], ontology),
    "FoundryClient.java": javaFile(model, pkg, clientImports, client),
  };
  if (hasLinks) {
    const ontoLinks = ["/** client.ontology().links() */", "public final class OntologyLinks {", "    private final OntologyClient client;", "",
      "    OntologyLinks(OntologyClient client) { this.client = client; }", ""];
    for (const typeName of [...byType.keys()].sort()) {
      ontoLinks.push(`    public ${typeName}Links ${typeName}(Object primaryKey) { return ${typeName}Links.forObject(client, primaryKey); }`,
        `    public ${typeName}Links ${typeName}(${typeName} object) { return ${typeName}Links.forObject(client, object); }`);
    }
    ontoLinks.push("}");
    files["OntologyLinks.java"] = javaFile(model, pkg, [rt("OntologyClient")], ontoLinks);
  }
  return files;
}

/** relative path under javaRoot -> source */
export function emitJava(model: Model): Record<string, string> {
  const pkg = `network.awai.osdk.${model.target.java}`;
  const dir = pkg.replace(/\./g, "/");
  const out: Record<string, string> = {};
  const put = (name: string, source: string) => {
    const key = `${dir}/${name}`;
    if (out[key]) fail(`${pkg}: two generated classes are named ${name}`);
    out[key] = source;
  };
  const objectNames = new Set(model.objects.map((o) => o.api));
  const byType = outgoingByType(model.links);
  for (const o of model.objects) {
    put(`${o.api}.java`, javaObject(model, pkg, o, byType.has(o.api)));
    put(`${o.api}Filter.java`, javaFilter(model, pkg, o));
    if (byType.has(o.api)) put(`${o.api}Links.java`, javaLinks(model, pkg, o.api, byType.get(o.api)!));
  }
  for (const a of model.actions) put(`${camel(a.api, true)}ActionRequest.java`, javaAction(model, pkg, a, objectNames));
  for (const [name, source] of Object.entries(javaNamespaces(model, pkg))) put(name, source);
  return out;
}

// ------------------------------------------------------------------------------------------------ files

/** repo-relative path -> content, for every generated file. */
export function generateAll(targets = TARGETS): Map<string, string> {
  const files = new Map<string, string>();
  for (const target of targets) {
    const model = readModel(target);
    if (model.links.length > 0) files.set(`${PYTHON_DIR}/${target.python}_links.py`, emitPythonLinks(model));
    files.set(`${PYTHON_DIR}/${target.python}.py`, emitPython(model));
    for (const [rel, source] of Object.entries(emitJava(model))) files.set(`${target.javaRoot}/${rel}`, source);
  }
  return files;
}

/** The generated directories (one per ontology package) and the Python modules, for stale-file detection. */
function generatedOnDisk(targets = TARGETS): string[] {
  const found: string[] = [];
  for (const target of targets) {
    const dir = path.join(REPO, target.javaRoot, "network/awai/osdk", target.java);
    if (existsSync(dir)) for (const name of readdirSync(dir)) found.push(`${target.javaRoot}/network/awai/osdk/${target.java}/${name}`);
  }
  const py = path.join(REPO, PYTHON_DIR);
  if (existsSync(py)) for (const name of readdirSync(py)) if (name.endsWith(".py") && !name.startsWith("_")) found.push(`${PYTHON_DIR}/${name}`);
  return found;
}

export function check(): string[] {
  const files = generateAll();
  const problems: string[] = [];
  for (const [rel, content] of files) {
    const abs = path.join(REPO, rel);
    if (!existsSync(abs)) problems.push(`missing ${rel}`);
    else if (readFileSync(abs, "utf8") !== content) problems.push(`differs ${rel}`);
  }
  for (const rel of generatedOnDisk()) if (!files.has(rel)) problems.push(`stale ${rel}`);
  return problems;
}

export function write(): number {
  const files = generateAll();
  for (const rel of generatedOnDisk()) if (!files.has(rel)) rmSync(path.join(REPO, rel));
  for (const [rel, content] of files) {
    const abs = path.join(REPO, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    if (!existsSync(abs) || readFileSync(abs, "utf8") !== content) writeFileSync(abs, content);
  }
  return files.size;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--check")) {
    const problems = check();
    if (problems.length) {
      console.error(`polyglot-osdk: generated sources are out of date (run pnpm run polyglot):\n  ${problems.join("\n  ")}`);
      process.exit(1);
    }
    console.log("polyglot-osdk: generated sources match the compiled ontologies");
  } else {
    console.log(`polyglot-osdk: ${write()} files`);
  }
}
