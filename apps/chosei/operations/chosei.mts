// Chosei's operations for the single Itonami MCP app (AWAI-4388/4389, item 1380).
// The app ships this module; the Itonami MCP app loads it via packages/itonami-mcp-app/apps.json.
// Tool metadata comes from the generated descriptor/catalog. Reads expose the local ontology
// object collections. Writes map one-to-one to ontology actions and use the same local runtime
// and validation rules as the app. The bridge owns operation-specific consent and refuses writes
// when the host cannot ask. The screen is the app's own production React body.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import ir from "../osdk/ontology.json" with { type: "json" };
import { createOntologyStore, runQuery } from "../osdk/ontology-runtime.mts";
import { RULES } from "../osdk/domain-rules.mts";
import { QUERY_TYPES } from "../osdk/functions.mts";
import { buildScreen } from "./screen.mts";

const root = resolve(import.meta.dirname, "..");
const descriptor = JSON.parse(readFileSync(resolve(import.meta.dirname, "descriptor.json"), "utf8"));
const conf = JSON.parse(readFileSync(resolve(root, "ui/src-tauri/tauri.conf.json"), "utf8"));
const HOST = "awai.shell.host.v1";
const JOURNAL = "awai.ontology-journal.v1";

export const APP = Object.freeze({
  ...descriptor.app,
  appId: conf.identifier as string,
  title: conf.productName as string,
  version: conf.version as string,
  screenId: descriptor.screen.id,
  resourceUri: descriptor.screen.resourceUri,
});
export const app = APP;
export const screens = [{
  ...descriptor.screen,
  html: () => buildScreen("mcp"),
  displayModes: ["inline", "fullscreen"],
  connectDomains: [] as string[],
}];

const consent: Record<string, string> = {
  create_chosei_request: "Chosei の日程調整を作成します。この端末の日程調整だけが変わります。",
  add_candidate_slot: "Chosei に候補日時を追加します。この端末の日程調整だけが変わります。",
  answer_availability: "Chosei に都合を回答します。この端末の日程調整だけが変わります。",
  decide_chosei_slot: "Chosei の日程を確定します。この端末の日程調整だけが変わります。",
  send_chosei_invitation: "Chosei の案内を記録します。この端末の日程調整だけが変わります。",
  cancel_chosei_request: "Chosei の日程調整を取り消します。この端末の日程調整だけが変わります。",
};

export interface Operation {
  name: string;
  operationId: string;
  title: string;
  readOnly: boolean;
  destructive: boolean;
  openWorld: boolean;
  screen: string;
  resourceUri: string;
  sourceKind: "object" | "action" | "function";
  sourceApiName: string;
  consentRequired?: boolean;
  visibility?: readonly string[];
  input: Record<string, unknown>;
  consent?: (args: Record<string, unknown>) => string;
}

export const modelOperations: readonly Operation[] = Object.freeze(descriptor.operations.map((operation: Operation) => ({
  ...operation,
  ...(operation.name in consent ? { consent: (_args: Record<string, unknown>) => consent[operation.name] } : {}),
})));

export interface Mapping {
  mappingId: string;
  packageId: string;
  operationId: string;
  eventName?: string;
  stateField?: string;
  actionName?: string;
  sourceKind: "object" | "action" | "function";
  sourceApiName: string;
  direction?: "input" | "output" | "state" | "action";
  surfaceId?: string;
  componentType?: "List" | "Button" | "Text";
  dataField?: string;
  payloadSchema?: string;
  mappingStatus: "implemented" | "planned";
  evidencePath: string;
}

const stateOperations: readonly Operation[] = Object.freeze(descriptor.screenTools.map((operation: Operation) => ({
  ...operation,
  operationId: operation.name,
  resourceUri: APP.resourceUri,
  sourceKind: operation.readOnly ? "function" as const : "action" as const,
  sourceApiName: operation.name,
  input: operation.name === "put_state"
    ? { type: "object", properties: { expectedRevision: { type: "integer", minimum: 0 }, data: { type: "object" } }, required: ["expectedRevision", "data"], additionalProperties: false }
    : { type: "object", properties: {}, additionalProperties: false },
  ...(operation.name === "put_state" ? { consent: () => "Chosei の画面の状態を保存します。この端末の日程調整だけが変わります。" } : {}),
})));

/** The Itonami MCP server loads this list. State tools stay hidden from the model via visibility. */
export const operations: readonly Operation[] = Object.freeze([...modelOperations, ...stateOperations]);

const dataDir = platform() === "darwin" ? join(homedir(), "Library", "Application Support") : process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
const statePath = () => process.env.CHOSEI_STATE ?? join(dataDir, APP.appId, "operations-state.json");
const envelope = (): { schema: string; revision: number; data: Record<string, unknown> } => {
  if (!existsSync(statePath())) return { schema: HOST, revision: 0, data: { schema: JOURNAL, entries: [] } };
  const parsed = JSON.parse(readFileSync(statePath(), "utf8"));
  if (parsed?.schema === HOST && Number.isSafeInteger(parsed.revision)) return parsed;
  return { schema: HOST, revision: 1, data: parsed };
};
const saveEnvelope = (data: Record<string, unknown>, expectedRevision = envelope().revision) => {
  const current = envelope();
  if (current.revision !== expectedRevision) throw Object.assign(new Error("state-conflict"), { code: "state-conflict" });
  const next = { schema: HOST, revision: current.revision + 1, data };
  const path = statePath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path + ".tmp", JSON.stringify(next) + "\n");
  renameSync(path + ".tmp", path);
  return next;
};

type JournalEntry = { a: string; p: Record<string, unknown>; t: string };
const loadJournal = (): { schema: string; entries: JournalEntry[] } => {
  const data = envelope().data;
  return data?.schema === JOURNAL && Array.isArray(data.entries) ? data as { schema: string; entries: JournalEntry[] } : { schema: JOURNAL, entries: [] };
};
const appendJournal = (entry: JournalEntry) => {
  const current = loadJournal();
  saveEnvelope({ schema: JOURNAL, entries: [...current.entries, entry] });
};

const createRuntime = (withJournal = true) => {
  const store = createOntologyStore(ir as never, RULES);
  if (withJournal) for (const entry of loadJournal().entries) store.execute(entry.a, entry.p, new Date(entry.t));
  return store;
};

export function snapshot(runtime = createRuntime()) {
  return {
    revision: envelope().revision,
    objects: Object.fromEntries(descriptor.catalog.objects.map((name: string) => [name, runtime.view.list(name)])),
    functions: Object.fromEntries(descriptor.catalog.functions.map((name: string) => [name, runQuery((QUERY_TYPES as any)[name], runtime.view, {})])),
  };
}

const camel = (name: string) => name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
const withEnvelope = (args: Record<string, unknown>) => ({
  ...args,
  egressPermitted: false,
  governanceStatus: "recorded",
  validationDigest: "governed",
});

export function call(name: string, args: Record<string, unknown> = {}, runtime?: ReturnType<typeof createRuntime>) {
  if (name === "get_state") return state.get();
  if (name === "put_state") return state.put(args);
  const operation = modelOperations.find((candidate) => candidate.name === name);
  if (!operation) throw new Error(`unknown operation ${name}`);
  const current = runtime ?? createRuntime();
  if (operation.sourceKind === "object") {
    const rows = current.view.list(operation.sourceApiName);
    const limit = Math.max(1, Math.min(500, Number(args.limit ?? 200)));
    return { text: `${rows.length} 件`, structured: { [operation.sourceApiName]: rows.slice(0, limit), count: rows.length } };
  }
  if (operation.sourceKind === "function") {
    const result = runQuery((QUERY_TYPES as any)[operation.sourceApiName], current.view, args);
    return { text: typeof result === "string" ? result : JSON.stringify(result ?? null), structured: { function: operation.sourceApiName, result } };
  }
  const params = withEnvelope(args);
  const wireName = camel(operation.sourceApiName);
  const validation = current.apply(wireName, { ...params, executionMode: "VALIDATE_ONLY" }, { mode: "VALIDATE_ONLY", now: new Date() });
  if (!validation.ok) throw Object.assign(new Error(String(validation.code)), { code: validation.code });
  const result = current.execute(wireName, { ...params, executionMode: "VALIDATE_AND_EXECUTE" }, new Date());
  if (!result.ok) throw Object.assign(new Error(String(result.code)), { code: result.code });
  if (!runtime) appendJournal({ a: wireName, p: params, t: new Date().toISOString() });
  return { text: `${operation.sourceApiName} を実行しました`, structured: { operation: operation.sourceApiName, result } };
}

export const state = {
  get() {
    const value = envelope();
    return { text: `revision ${value.revision}`, structured: value };
  },
  put(args: { expectedRevision?: unknown; data?: unknown }) {
    if (!args || typeof args !== "object" || typeof args.data !== "object" || args.data === null) throw new Error("invalid-state");
    const next = saveEnvelope(args.data as Record<string, unknown>, Number(args.expectedRevision));
    return { text: `保存しました（revision ${next.revision}）`, structured: next };
  },
};

export const agUiMappings: readonly Mapping[] = Object.freeze(descriptor.agUiMappings.map((mapping: Mapping) => ({ ...mapping, mappingStatus: "implemented" as const, evidencePath: "operations/chosei.mts" })));
export const a2UiMappings: readonly Mapping[] = Object.freeze(descriptor.a2UiMappings.map((mapping: Mapping) => ({ ...mapping, mappingStatus: "implemented" as const, evidencePath: "operations/chosei.mts" })));

export interface Protocol {
  schema: string;
  appId: string;
  packageId: string;
  prefix: string;
  app: typeof APP;
  screen: Record<string, unknown>;
  operationsModule: string;
  catalogPath: string;
  bridgeRegistration: { registry: string; appId: string; prefix: string; operations: string };
  operations: readonly Operation[];
  screenTools: readonly Operation[];
  mcpTools: readonly Record<string, unknown>[];
  agUiMappings: readonly Mapping[];
  a2UiMappings: readonly Mapping[];
  catalog: { source: string; objects: string[]; actions: string[]; functions: string[]; toolCount: number };
  screens: Array<{ id: string; resourceUri: string; sameAsAppBody: boolean }>;
  stateTools: readonly Operation[];
}

export const protocol: Protocol = Object.freeze({
  ...descriptor,
  app: APP,
  agUiMappings,
  a2UiMappings,
  screens: screens.map((screen) => ({ id: screen.id, resourceUri: screen.resourceUri, sameAsAppBody: screen.sameAsAppBody })),
  stateTools: stateOperations as readonly Operation[],
});

export default { app, screens, operations, call, state, protocol };
