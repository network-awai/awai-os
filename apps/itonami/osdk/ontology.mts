// Itonami Android host in this repository (itonami-android-host), AWAI-4687.
//
// cloud-itonami/itonami owns the product, its app catalog and its domains; apps/itonami/operations/owner is a locked
// copy of that source. This describes the host around it: setup, screen tools, speech, the hand-offs to on-device
// inference, and the library state that the owner's operations read and write.
import { readFileSync } from "node:fs";
import { appOntology } from "../../../android/desktop/pc-ab-device/osdk/app-ontology-kit.mts";

const RUST = "apps/itonami/src-tauri/src/lib.rs";
const KOTLIN = "apps/itonami/src-tauri/gen/android/app/src/main/java/network/itonami/app";
const SCREEN = `${KOTLIN}/ScreenToolsPlugin.kt`;
const SPEECH = "packages/awai-speech/android/network/awai/speech/SpeechPlugin.kt";
const INFERENCE = "packages/awai-inference/android/network/awai/inference/InferenceClientPlugin.kt";
const OWNER = "apps/itonami/operations/owner";
const DESCRIPTOR = "apps/itonami/app-descriptor.json";

export const app = appOntology({
  name: "itonami-android-host", directory: "apps/itonami", packageId: "network.itonami.app",
  manifest: { file: "apps/itonami/src-tauri/gen/android/app/src/main/AndroidManifest.xml" }, owner: "cloud-itonami/itonami",
});

const setup = app.object("ItonamiSetupState", "Setup state", "Whether the first-run screen was completed. One record in the app's local data.",
  { schema: "string", complete: "boolean" });
const library = app.object("ItonamiLibraryState", "Library state",
  "Pinned apps and one shared note per app, schema itonami.library.v1. Every write names the revision it was based on.",
  { schema: "string", revision: "long" });
const workspace = app.object("ItonamiWorkspace", "Workspace", "The shared note, its type and the pin of one app of the owner's catalog.",
  { appId: "string", librarySchema: "string", note: "string", kind: "string", pinned: "boolean" });
const cell = app.object("ItonamiReplicaCell", "Replica cell", "One field of the library as merged between devices: the higher clock wins, then the higher actor.",
  { cellKey: "string", librarySchema: "string", clock: "long", actor: "string", value: "string" });
const record = app.object("ItonamiAppRecord", "App record", "One record of a catalog app's own local store, kept per app on the host.",
  { recordKey: "string", appId: "string", stamp: "long", author: "string", payload: "string" });
const recording = app.object("ItonamiScreenRecording", "Screen recording", "A recording the user approved in Android, saved to Movies when it stops.",
  { recordingId: "string", state: "string", savedUri: "string" });
const speech = app.object("ItonamiSpeechSession", "Speech session", "One local voice conversation with one Bot session. At most 12 listens and 24 spoken replies.",
  { token: "string", botId: "string", sessionId: "string", listens: "integer", speaks: "integer" });
const inference = app.object("ItonamiInferenceRequest", "Inference request", "One text or image request handed to Murakumo or to the inference broker on this device.", {
  requestId: "string",
  /** murakumo | broker */
  route: "string",
  /** text | image */
  modality: "string",
  state: "string",
});
const image = app.object("ItonamiGeneratedImage", "Generated image", "An image a finished request produced, bound to its conversation.", { imageId: "string", requestId: "string", savedUri: "string" });

app.link("library-workspaces", library, "workspaces", workspace, "library", "librarySchema");
app.link("library-cells", library, "cells", cell, "library", "librarySchema");
app.link("workspace-records", workspace, "records", record, "workspace", "appId");
app.link("inference-request-images", inference, "images", image, "request", "requestId");

app.action("modify", setup, {
  name: "complete-setup", sets: ["complete"], approval: "user-gesture", source: "apps/itonami/src-tauri/src/setup_state.rs#complete",
  description: "Record that setup is done. An unknown or damaged record is kept and refused.",
});
const mcp = { source: `${OWNER}/mcp.mts#createLibraryOperations`, approval: "user-gesture" } as const;
app.action("modify", workspace, { ...mcp, name: "set-pin", literal: '"set_pin"', sets: ["pinned"], description: "Pin or unpin one app at an expected revision." });
app.action("modify", workspace, { ...mcp, name: "put-workspace", literal: '"put_workspace"', sets: ["note", "kind", "pinned"], description: "Save the note, type and pin of one app at an expected revision." });
app.action("modify", library, { ...mcp, name: "merge-sync", literal: '"merge_sync"', sets: ["revision"], description: "Merge an exported library code from another device at an expected revision." });
app.action("create", record, {
  name: "run-app-record-action", approval: "user-gesture", source: `${OWNER}/records.mts#run`,
  description: "Run one action that a catalog app declares on its own records. Unknown actions and fields are refused.",
});
app.action("modify", record, {
  name: "pair-app-records", sets: ["stamp", "author", "payload"], approval: "user-gesture", source: `${OWNER}/pair.mts#pairHost`,
  description: "Exchange and merge one app's records with a paired device until it is stopped.",
});
const screen = { source: `${SCREEN}#operation` } as const;
app.action("create", recording, {
  ...screen, name: "start-screen-recording", literal: '"record-start"', sets: ["state"], approval: "android-confirmation",
  description: "Start recording once the user allows it in Android's own screen capture dialog. The app must be in front.",
});
app.action("modify", recording, {
  name: "stop-screen-recording", sets: ["state", "savedUri"], approval: "user-gesture", source: `${KOTLIN}/ScreenRecordingService.kt#requestStop`,
  description: "Stop the recording and save it to Movies.",
});
const voice = { source: `${SPEECH}#operation` } as const;
app.action("create", speech, { ...voice, name: "begin-speech", literal: 'action=="begin"', approval: "android-confirmation", description: "Open a voice session for one Bot session. Android asks for the microphone." });
app.action("modify", speech, { ...voice, name: "listen", literal: '"listen"->', sets: ["listens"], approval: "user-gesture", description: "Record one utterance and turn it into text on the device. The app must be in front." });
app.action("modify", speech, { ...voice, name: "speak", literal: '"speak"->', sets: ["speaks"], approval: "user-gesture", description: "Speak a text on the device." });
app.action("delete", speech, { ...voice, name: "stop-speech", literal: 'action=="stop"', approval: "user-gesture", description: "End the voice session." });
app.action("create", inference, {
  name: "generate-with-murakumo", approval: "dialog-each-time", source: `${INFERENCE}#operation`, literal: '"awai.inference.request.v1"',
  description: "Hand one text or image request to Murakumo, which shows it and asks before it runs.",
});
app.action("create", inference, {
  name: "generate-with-broker", approval: "dialog-each-time", source: `${KOTLIN}/InferenceBrokerPlugin.kt#startBrokerGenerate`,
  description: "Hand one request to the device's inference broker with a fresh consent.",
});
app.action("modify", inference, { name: "cancel-inference", sets: ["state"], approval: "user-gesture", source: `${INFERENCE}#operation`, literal: 'action=="cancel"', description: "Cancel this app's own running request." });
app.action("modify", image, { name: "save-image", sets: ["savedUri"], approval: "dialog-each-time", source: `${INFERENCE}#saveImage`, description: "Save a generated image after a dialog that shows its name, size and digest." });
app.action("create", inference, {
  name: "answer-home-turn", approval: "dialog-each-time", source: `${KOTLIN}/ManimaniTurnActivity.java#relay`,
  description: "Pass a text that Home handed over on to Murakumo and return the answer to Home. The caller must be Home with the expected signer.",
});

const read = (name: string, returns: string, source: `${string}#${string}`, description: string, literal?: string) =>
  app.read({ name, returns, source, description, approval: "none", ...(literal ? { literal } : {}) });
read("read-setup-state", "ItonamiSetupState", "apps/itonami/src-tauri/src/setup_state.rs#read", "Whether setup is done.");
read("read-host-info", "host description", `${RUST}#awai_host_info`, "Which native abilities this host has.");
read("read-library-state", "ItonamiLibraryState", `${OWNER}/core.mts#getState`, "Pins and revision.", undefined);
read("read-workspace", "ItonamiWorkspace", `${OWNER}/core.mts#getWorkspace`, "Note, type and pin of one app.");
read("list-applications", "Application of the owner's catalog", `${OWNER}/core.mts#projectApplications`, "The owner's catalog with its declared screens and operations.");
app.read({ name: "export-sync", returns: "string", approval: "dialog-each-time", source: `${OWNER}/core.mts#exportSync`, description: "The whole library as a code for another device. The operation is marked as needing consent." });
read("read-app-records", "ItonamiAppRecord", `${OWNER}/record-host.mts#read`, "Records of one catalog app.");
read("read-recording-state", "ItonamiScreenRecording", `${SCREEN}#operation`, "Whether a recording is running and where the last one was saved.", '"status"');
app.read({ name: "read-screen-hierarchy", returns: "screen description", approval: "dialog-each-time", source: `${KOTLIN}/ScreenNavigationService.kt#hierarchy`, description: "Describe the visible screen through the accessibility service after a dialog." });
read("read-speech-status", "speech status", `${SPEECH}#operation`, "Microphone and engine state.", 'action=="status"');
read("read-inference-info", "inference status", `${INFERENCE}#operation`, "Whether Murakumo is installed and which model is ready.", 'action=="info"');
read("read-broker-status", "broker status", `${KOTLIN}/InferenceBrokerPlugin.kt#operation`, "Whether the inference broker answers.", '"status" ->');
read("read-generated-image", "ItonamiGeneratedImage", `${INFERENCE}#readImage`, "One generated image of the same conversation.");
read("read-agent-transport", "transport status", `${KOTLIN}/AgentTransportPlugin.kt#status`, "State of the agent transport setting.");
read("read-offline-capabilities", "capability report", "apps/itonami/src/offline-capabilities.js#readOfflineCapabilityReport", "What works without a network on this device.");
app.read({ name: "prove-host-account", returns: "HomeAccountProof of awai-home-host", approval: "signed-caller", source: `${KOTLIN}/HostAccountPlugin.kt#proof`, description: "Ask Home for a proof of the linked account for one nonce." });
app.read({ name: "answer-readiness", returns: "loaded, stored or missing", approval: "signed-caller", source: `${KOTLIN}/ManimaniReadinessProvider.java#call`, description: "Tell Home whether the on-device model is ready." });

for (const [name, literal, opens] of [
  ["go-home", '"home" ->', "the launcher"], ["open-settings", '"settings" ->', "Android settings"],
  ["open-accessibility-settings", '"accessibility-settings" ->', "Android accessibility settings"], ["show-recents", '"recents" ->', "recent apps"],
] as const) app.handoff({ ...screen, name, literal, opens, approval: "dialog-each-time", description: `Open ${opens} after a dialog.` });
app.handoff({ name: "open-gaka", opens: "network.awai.gaka", approval: "user-gesture", source: `${SCREEN}#launchGaka`, description: "Open Gaka." });
app.handoff({ name: "open-murakumo", opens: "network.awai.murakumo", approval: "user-gesture", source: `${INFERENCE}#operation`, literal: 'action=="open"', description: "Open Murakumo." });

interface DescriptorOperation {
  capability: string; service: string; operation: string; consent: string; "data-categories": string[];
  endpoint: { origin: string };
}
/**
 * Operations that app-descriptor.json declares for the shared web client. The Android manifest here has no INTERNET
 * permission, so this APK cannot perform them; app.external stays empty for that reason.
 */
export const descriptorOnly = (JSON.parse(readFileSync(new URL("../app-descriptor.json", import.meta.url), "utf8")).operations as DescriptorOperation[])
  .map((o) => ({ capability: o.capability, service: o.service, operation: o.operation, origin: o.endpoint.origin, data: o["data-categories"], consent: o.consent }));

app.fact("The descriptor asks for consent before each declared operation.", DESCRIPTOR, '"each-operation"');
app.fact("A library write at an old revision is refused.", `${OWNER}/core.mts`, 'throw Error("STALE_REVISION")');
app.fact("Only the listed screen operations are accepted.", RUST, '"unsupported-screen-operation"');
app.refersTo("The app catalog", "cloud-itonami/itonami", `${OWNER}/catalog.mts`);
app.refersTo("The operation domains", "cloud-itonami/itonami", `${OWNER}/domains.mts`);
app.refersTo("Which copy of Itonami ships", "network-awai/awai-os", "docs/app-ownership.md");
