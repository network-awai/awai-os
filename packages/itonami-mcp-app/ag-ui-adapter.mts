// Canonical AG-UI 1.0 adapter for Awai app operations modules.
//
// Upstream contract: https://github.com/ag-ui-protocol/ag-ui/blob/main/spec/1.0/schema.json
// Pinned protocol version: 1.0. The bridge-side contract in protocol-bridge.mts is
// the same source of truth for mappings and the bridge server imports this module
// directly. This module never writes app state: actions are returned to the host
// as AG-UI tool-call events so the existing MCP consent gate remains authoritative.

export const AG_UI_PROTOCOL_VERSION = "1.0";

export interface AgUiOperation {
  name: string;
  readOnly: boolean;
  destructive: boolean;
  openWorld: boolean;
  input?: Record<string, unknown>;
  screen?: string;
  visibility?: string[];
}

export interface AgUiAppModule {
  app: { appId: string; title?: string };
  operations: readonly AgUiOperation[];
}

export interface AgUiToolDescriptor {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** Project the operations module into the AG-UI 1.0 RunAgentInput.tools shape. */
export function buildAgUiTools(mod: AgUiAppModule, prefix: string): AgUiToolDescriptor[] {
  return mod.operations.map((operation) => ({
    name: `${prefix}_${operation.name}`,
    description: `${mod.app.title ?? mod.app.appId}: ${operation.name}`,
    parameters: operation.input ?? { type: "object" },
  }));
}

export interface AgUiMapping {
  mappingId: string;
  packageId: string;
  operationId: string;
  eventName: string;
  stateField: string;
  actionName: string;
  sourceKind: "object" | "action" | "function";
  sourceApiName: string;
  direction: "input" | "output" | "state" | "action";
  payloadSchema: string;
  operationsModule: string;
  bridgeModule: string;
  specVersion: string;
  mappingStatus: "implemented" | "planned";
  evidencePath: string;
}

export interface AgUiEvent {
  type: string;
  timestamp?: number;
  [key: string]: unknown;
}

export interface AgUiRunState {
  appId: string;
  state: Record<string, unknown>;
}

/** Map each operations-module entry to the AG-UI event/state/action contract. */
export function mapAgUiModule(
  mod: AgUiAppModule,
  evidencePath: string,
  prefix: string,
  binding: { operationsModule?: string; bridgeModule?: string; specVersion?: string } = {},
): AgUiMapping[] {
  return mod.operations.map((operation) => {
    const operationId = `${mod.app.appId}:${operation.name}`;
    const base = {
      packageId: mod.app.appId,
      operationId,
      sourceKind: operation.readOnly ? "function" as const : "action" as const,
      sourceApiName: operation.name,
      operationsModule: binding.operationsModule ?? evidencePath,
      bridgeModule: binding.bridgeModule ?? "packages/itonami-mcp-app/ag-ui-adapter.mts",
      specVersion: binding.specVersion ?? AG_UI_PROTOCOL_VERSION,
      mappingStatus: "implemented" as const,
      evidencePath,
    };
    if (operation.readOnly) {
      return {
        ...base,
        mappingId: `${mod.app.appId}:ag-ui:${operation.name}:state`,
        eventName: "STATE_SNAPSHOT",
        stateField: `${prefix}.${operation.name}`,
        actionName: "",
        direction: "state" as const,
        payloadSchema: JSON.stringify(operation.input ?? { type: "object" }),
      };
    }
    return {
      ...base,
      mappingId: `${mod.app.appId}:ag-ui:${operation.name}:action`,
      eventName: "ACTION_REQUEST",
      stateField: "",
      actionName: `${prefix}_${operation.name}`,
      direction: "action" as const,
      payloadSchema: JSON.stringify(operation.input ?? { type: "object" }),
    };
  });
}

/** Build an AG-UI 1.0 STATE_SNAPSHOT for the read-only state operations. */
export function buildAgUiStateSnapshot(
  appId: string,
  state: Record<string, unknown>,
  timestamp = Date.now(),
): AgUiEvent {
  return { type: "STATE_SNAPSHOT", timestamp, snapshot: { appId, ...state } };
}

/** Build an AG-UI 1.0 STATE_DELTA using RFC 6902 operations. */
export function buildAgUiStateDelta(
  delta: Array<{ op: "add" | "remove" | "replace" | "move" | "copy" | "test"; path: string; value?: unknown; from?: string }>,
  timestamp = Date.now(),
): AgUiEvent {
  return { type: "STATE_DELTA", timestamp, delta };
}

/** Build the AG-UI 1.0 tool-call events for a mapped write action. */
export function buildAgUiActionEvents(
  prefix: string,
  operationName: string,
  argumentsValue: Record<string, unknown>,
  toolCallId: string,
  timestamp = Date.now(),
): AgUiEvent[] {
  const name = `${prefix}_${operationName}`;
  return [
    { type: "ACTION_REQUEST", timestamp, toolCallId, toolCallName: name },
    { type: "TOOL_CALL_ARGS", timestamp, toolCallId, delta: JSON.stringify(argumentsValue) },
    { type: "TOOL_CALL_END", timestamp, toolCallId },
  ];
}

/** Build the AG-UI 1.0 result event that carries an MCP tool result back to the host. */
export function buildAgUiActionResult(
  toolCallId: string,
  content: string,
  messageId: string,
  timestamp = Date.now(),
): AgUiEvent {
  return { type: "TOOL_CALL_RESULT", timestamp, messageId, toolCallId, content };
}

/** Build the AG-UI 1.0 run lifecycle event around a mapped operation. */
export function buildAgUiRunStarted(
  threadId: string,
  runId: string,
  timestamp = Date.now(),
): AgUiEvent {
  return { type: "RUN_STARTED", timestamp, threadId, runId, protocolVersion: AG_UI_PROTOCOL_VERSION };
}

/** Build the AG-UI 1.0 run lifecycle completion event. */
export function buildAgUiRunFinished(
  threadId: string,
  runId: string,
  timestamp = Date.now(),
): AgUiEvent {
  return { type: "RUN_FINISHED", timestamp, threadId, runId };
}

/** Validate the AG-UI event types emitted by this adapter against the 1.0 spec. */
export function validateAgUiEvent(event: AgUiEvent): string[] {
  const errors: string[] = [];
  if (!event || typeof event !== "object") return ["AG-UI event must be an object"];
  if (typeof event.type !== "string") return ["AG-UI event type is required"];
  if (!AG_UI_EVENT_TYPES.has(event.type)) errors.push(`unknown AG-UI event type: ${event.type}`);
  if (event.timestamp !== undefined && !Number.isSafeInteger(event.timestamp)) errors.push("AG-UI timestamp must be a safe integer");
  switch (event.type) {
    case "ACTION_REQUEST":
    case "TOOL_CALL_START":
      if (typeof event.toolCallId !== "string" || typeof event.toolCallName !== "string") errors.push(event.type + " requires toolCallId and toolCallName");
      break;
    case "TOOL_CALL_ARGS":
      if (typeof event.toolCallId !== "string" || typeof event.delta !== "string") errors.push("TOOL_CALL_ARGS requires toolCallId and delta");
      break;
    case "TOOL_CALL_END":
      if (typeof event.toolCallId !== "string") errors.push("TOOL_CALL_END requires toolCallId");
      break;
    case "TOOL_CALL_RESULT":
      if (typeof event.toolCallId !== "string" || typeof event.messageId !== "string" || typeof event.content !== "string") errors.push("TOOL_CALL_RESULT requires toolCallId, messageId and content");
      break;
    case "RUN_STARTED":
      if (typeof event.threadId !== "string" || typeof event.runId !== "string") errors.push("RUN_STARTED requires threadId and runId");
      break;
    case "RUN_FINISHED":
      if (typeof event.threadId !== "string" || typeof event.runId !== "string") errors.push("RUN_FINISHED requires threadId and runId");
      break;
    case "STATE_SNAPSHOT":
      if (!("snapshot" in event)) errors.push("STATE_SNAPSHOT requires snapshot");
      break;
    case "STATE_DELTA":
      if (!Array.isArray(event.delta)) errors.push("STATE_DELTA requires delta array");
      else for (const [index, operation] of event.delta.entries()) {
        if (!operation || typeof operation !== "object") errors.push(`STATE_DELTA operation ${index} must be an object`);
        else {
          const op = operation as Record<string, unknown>;
          if (typeof op.op !== "string" || !["add", "remove", "replace", "move", "copy", "test"].includes(op.op)) errors.push(`STATE_DELTA operation ${index} has invalid op`);
          if (typeof op.path !== "string") errors.push(`STATE_DELTA operation ${index} requires path`);
        }
      }
      break;
  }
  return errors;
}

const AG_UI_EVENT_TYPES = new Set([
  "TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END", "TEXT_MESSAGE_CHUNK",
  "ACTION_REQUEST", "TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END", "TOOL_CALL_CHUNK", "TOOL_CALL_RESULT",
  "STATE_SNAPSHOT", "STATE_DELTA", "MESSAGES_SNAPSHOT", "ACTIVITY_SNAPSHOT", "ACTIVITY_DELTA",
  "RAW", "CUSTOM", "RUN_STARTED", "RUN_FINISHED", "RUN_ERROR", "STEP_STARTED", "STEP_FINISHED",
  "REASONING_START", "REASONING_MESSAGE_START", "REASONING_MESSAGE_CONTENT", "REASONING_MESSAGE_END",
  "REASONING_MESSAGE_CHUNK", "REASONING_END", "REASONING_ENCRYPTED_VALUE", "SUBAGENT_STARTED",
  "SUBAGENT_FINISHED", "SUBAGENT_ERROR",
]);

/** Small state reducer for the event types the adapter emits. */
export function applyAgUiEvent(state: AgUiRunState, event: AgUiEvent): AgUiRunState {
  if (event.type === "STATE_SNAPSHOT") {
    const snapshot = event.snapshot;
    return { appId: state.appId, state: snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot as Record<string, unknown> : {} };
  }
  if (event.type === "STATE_DELTA") {
    const next = structuredClone(state.state);
    for (const operation of (event.delta as Array<Record<string, unknown>>)) {
      if (operation.op === "add" || operation.op === "replace") setJsonPointer(next, String(operation.path), operation.value);
      else if (operation.op === "remove") removeJsonPointer(next, String(operation.path));
      else if (operation.op === "copy" || operation.op === "move") {
        const value = getJsonPointer(next, String(operation.from));
        if (operation.op === "move") removeJsonPointer(next, String(operation.from));
        setJsonPointer(next, String(operation.path), value);
      } else if (operation.op === "test") {
        if (JSON.stringify(getJsonPointer(next, String(operation.path))) !== JSON.stringify(operation.value)) throw new Error("AG-UI STATE_DELTA test failed");
      }
    }
    return { appId: state.appId, state: next };
  }
  return state;
}

function pointerParts(pointer: string): string[] {
  if (pointer === "" || pointer === "/") return [];
  if (!pointer.startsWith("/")) throw new Error(`invalid JSON Pointer: ${pointer}`);
  return pointer.slice(1).split("/").map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function getJsonPointer(root: unknown, pointer: string): unknown {
  let current: any = root;
  for (const part of pointerParts(pointer)) current = current?.[part];
  return current;
}

function setJsonPointer(root: Record<string, unknown>, pointer: string, value: unknown): void {
  const parts = pointerParts(pointer);
  if (parts.length === 0) throw new Error("root replacement must use STATE_SNAPSHOT");
  let current: any = root;
  for (const part of parts.slice(0, -1)) {
    if (!current[part] || typeof current[part] !== "object") current[part] = {};
    current = current[part];
  }
  current[parts.at(-1)!] = value;
}

function removeJsonPointer(root: Record<string, unknown>, pointer: string): void {
  const parts = pointerParts(pointer);
  if (parts.length === 0) return;
  let current: any = root;
  for (const part of parts.slice(0, -1)) current = current?.[part];
  if (current && typeof current === "object") delete current[parts.at(-1)!];
}
