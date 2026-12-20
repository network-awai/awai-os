import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AG_UI_PROTOCOL_VERSION,
  buildAgUiActionEvents,
  buildAgUiActionResult,
  buildAgUiRunFinished,
  buildAgUiRunStarted,
  buildAgUiStateDelta,
  buildAgUiStateSnapshot,
  buildAgUiTools,
  mapAgUiModule,
  validateAgUiEvent,
  applyAgUiEvent,
} from "../ag-ui-adapter.mts";
import {
  A2UI_BASIC_CATALOG_ID,
  A2UI_PROTOCOL_VERSION,
  buildA2UiAction,
  buildA2UiError,
  buildA2UiSurface,
  buildA2UiToolMetadata,
  mapA2UiModule,
  validateA2UiMessage,
} from "../a2ui-adapter.mts";

const fixtureModule = {
  app: { appId: "fixture.app", title: "Fixture" },
  operations: [
    { name: "read_state", readOnly: true, destructive: false, openWorld: false, input: { type: "object", properties: {} } },
    { name: "write_state", readOnly: false, destructive: true, openWorld: false, input: { type: "object", properties: { value: { type: "string" } }, required: ["value"] } },
  ],
};

test("AG-UI adapter pins 1.0 and maps operations to state, tools, and actions", () => {
  assert.equal(AG_UI_PROTOCOL_VERSION, "1.0");
  const mappings = mapAgUiModule(fixtureModule, "operations.mts", "fixture");
  assert.deepEqual(mappings.map((mapping) => [mapping.eventName, mapping.direction, mapping.mappingStatus]), [
    ["STATE_SNAPSHOT", "state", "implemented"],
    ["TOOL_CALL_START", "action", "implemented"],
  ]);
  assert.deepEqual(buildAgUiTools(fixtureModule, "fixture").map((tool) => tool.name), ["fixture_read_state", "fixture_write_state"]);
  const snapshot = buildAgUiStateSnapshot("fixture.app", { value: "ready" }, 1);
  assert.deepEqual(validateAgUiEvent(snapshot), []);
  assert.deepEqual(applyAgUiEvent({ appId: "fixture.app", state: {} }, snapshot).state, { appId: "fixture.app", value: "ready" });
  const delta = buildAgUiStateDelta([{ op: "replace", path: "/value", value: "next" }], 2);
  assert.deepEqual(validateAgUiEvent(delta), []);
  assert.equal(applyAgUiEvent({ appId: "fixture.app", state: { value: "ready" } }, delta).state.value, "next");
  const action = buildAgUiActionEvents("fixture", "write_state", { value: "next" }, "call-1", 3);
  assert.equal(action.length, 3);
  assert.deepEqual(action.map(validateAgUiEvent), [[], [], []]);
  assert.deepEqual(validateAgUiEvent(buildAgUiActionResult("call-1", "ok", "message-1", 4)), []);
  assert.deepEqual(validateAgUiEvent(buildAgUiRunStarted("thread-1", "run-1", 5)), []);
  assert.deepEqual(validateAgUiEvent(buildAgUiRunFinished("thread-1", "run-1", 6)), []);
});

test("A2UI adapter pins 1.0 and emits valid surfaces, data updates, and actions", () => {
  assert.equal(A2UI_PROTOCOL_VERSION, "1.0");
  const mappings = mapA2UiModule(fixtureModule, "operations.mts", "fixture");
  assert.deepEqual(mappings.map((mapping) => [mapping.componentType, mapping.actionName, mapping.mappingStatus]), [
    ["Text", "", "implemented"],
    ["Button", "fixture_write_state", "implemented"],
  ]);
  const surface = buildA2UiSurface(fixtureModule, "fixture");
  assert.equal(surface[0].createSurface.catalogId, A2UI_BASIC_CATALOG_ID);
  assert.deepEqual(surface.map((message) => validateA2UiMessage(message)), [[], []]);
  assert.equal(surface[1].updateComponents?.components.find((component) => component.component === "Button")?.action.event.name, "fixture_write_state");
  const metadata = buildA2UiToolMetadata(fixtureModule, "fixture", { value: "ready" });
  assert.equal(metadata["org.a2ui/ui"].mimeType, "application/a2ui+json");
  assert.equal(metadata["org.a2ui/ui"].messages.length, 3);
  const action = buildA2UiAction("fixture_write_state", "fixture-fixture.app", "op_1", { value: "next" }, "2026-12-20T00:00:00.000Z");
  assert.deepEqual(validateA2UiMessage(action), []);
  assert.equal(action.action.name, "fixture_write_state");
  assert.deepEqual(validateA2UiMessage(buildA2UiError("fixture-fixture.app", "VALIDATION_FAILED", "bad input", "/value")), []);
});

test("the adapters reject malformed protocol envelopes before they reach a host", () => {
  assert.ok(validateAgUiEvent({ type: "STATE_SNAPSHOT" }).length > 0);
  assert.ok(validateAgUiEvent({ type: "STATE_DELTA", delta: [{ op: "unknown", path: "/x" }] }).length > 0);
  assert.ok(validateAgUiEvent({ type: "TOOL_CALL_START", toolCallId: "c1" }).length > 0);
  assert.ok(validateA2UiMessage({ version: "0.9", createSurface: { surfaceId: "x" } }).length > 0);
  assert.ok(validateA2UiMessage({ version: "1.0", updateComponents: { surfaceId: "x", components: [{ id: "root", component: "Surface" }] } }).length > 0);
  assert.ok(validateA2UiMessage({ version: "1.0", action: { name: "submit" } }).length > 0);
});
