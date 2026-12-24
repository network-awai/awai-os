// Murakumo (awai-murakumo), AWAI-4687.
//
// Runs language and image models on the device for its own screen and for a few signed apps. The models are listed in
// apps/murakumo/catalog.json; downloads belong to Murakumo Net, because this app has no INTERNET permission.
import { appOntology } from "../../../android/desktop/pc-ab-device/osdk/app-ontology-kit.mts";

const KOTLIN = "apps/murakumo/src-tauri/gen/android/app/src/main/java/network/awai/murakumo";
const PLUGIN = `${KOTLIN}/InferencePlugin.kt`;
const MODELS = `${KOTLIN}/Models.kt`;
const PROVIDER = `${KOTLIN}/InferenceStatusProvider.kt`;
const REQUEST = `${KOTLIN}/InferenceRequestActivity.kt`;

export const app = appOntology({
  name: "awai-murakumo", directory: "apps/murakumo", packageId: "network.awai.murakumo",
  manifest: { file: "apps/murakumo/src-tauri/gen/android/app/src/main/AndroidManifest.xml" }, owner: "network-awai/awai-os",
});

const model = app.object("MurakumoModel", "Model", "A model of the pinned catalog and what this device has of it.", {
  modelId: "string", label: "string", repo: "string", revision: "string", file: "string", quant: "string", bytes: "long", sha256: "string", license: "string",
  imported: "boolean",
  /** none | loading | loaded */
  loadState: "string",
}, "label");
const request = app.object("MurakumoInferenceRequest", "Inference request",
  "One request, from the app's own screen or from a signed app. Prompt and answer are not stored.", {
    requestId: "string", modelId: "string", callerPackage: "string",
    /** text | image */
    modality: "string",
    /** engine | broker */
    route: "string",
    maxTokens: "integer",
    /** running | finished | cancelled | refused */
    state: "string",
  });
const usage = app.object("MurakumoUsageReading", "Usage reading", "Memory, storage, CPU and the loaded model at one moment. Other apps get a coarser copy without the running job.",
  { readingId: "string", loadedModelId: "string", state: "string" });
const broker = app.object("MurakumoBrokerSession", "Inference broker", "The device's shared inference service as this app sees it.",
  { epoch: "string", available: "boolean", backend: "string", loadedModel: "string" });

app.link("model-requests", model, "requests", request, "model", "modelId");
app.link("model-usage-readings", model, "usageReadings", usage, "loadedModel", "loadedModelId");

app.action("modify", model, {
  name: "import-model", sets: ["imported"], approval: "android-confirmation", source: `${MODELS}#import`,
  description: "Copy a model file the user picked and accept it only when its size and SHA-256 match the catalog.",
});
app.action("modify", model, {
  name: "import-model-part", sets: ["imported"], approval: "android-confirmation", source: `${MODELS}#importPart`,
  description: "The same for one part of a model that comes in several files.",
});
app.action("modify", model, {
  name: "admit-model", sets: ["imported"], approval: "signed-caller", source: `${PROVIDER}#call`, literal: 'method!="admit"',
  description: "Take a downloaded file from Murakumo Net and check it again by size and SHA-256.",
});
app.action("modify", model, { name: "load-model", sets: ["loadState"], approval: "user-gesture", source: `${MODELS}#load`, description: "Check the file and load it, on the GPU when the catalog says so. A loaded model is released first." });
app.action("modify", model, { name: "release-model", sets: ["loadState"], approval: "user-gesture", source: `${MODELS}#release`, description: "Free the loaded model." });
app.action("create", request, { name: "generate", approval: "user-gesture", source: `${MODELS}#generate`, description: "Run one prompt of the app's own screen: at most 8192 bytes and 256 tokens." });
app.action("create", request, { name: "generate-with-broker", approval: "dialog-each-time", source: `${PLUGIN}#startBrokerGenerate`, description: "Run one prompt through the device's inference broker with its consent screen." });
app.action("create", request, {
  name: "answer-app-request", approval: "dialog-each-time", source: `${REQUEST}#runJob`,
  description: "Run a request from a signed app after showing it in a protected window. Karute may send text only.",
});
app.action("modify", request, { name: "decline-app-request", sets: ["state"], approval: "user-gesture", source: `${REQUEST}#decline`, description: "Refuse the shown request." });
app.action("modify", request, { name: "cancel-request", sets: ["state"], approval: "signed-caller", source: `${MODELS}#cancelJob`, description: "Stop the running request by its ID. Another app can stop only its own." });
app.action("modify", broker, { name: "unload-broker-model", sets: ["loadedModel"], approval: "dialog-each-time", source: `${PLUGIN}#startBrokerUnload`, description: "Ask the broker to unload a model, with its consent screen." });

const read = (name: string, returns: string, source: `${string}#${string}`, description: string, approval: "none" | "signed-caller" = "none") =>
  app.read({ name, returns, source, description, approval });
read("read-catalog", "MurakumoModel", `${MODELS}#catalog`, "The pinned model catalog in the APK.");
read("read-status", "MurakumoModel", `${MODELS}#status`, "Imported and loaded models and the engine in use. Signed apps may read it.", "signed-caller");
read("read-usage", "MurakumoUsageReading", `${MODELS}#usage`, "This device's usage. Murakumo Net may read the coarser copy.", "signed-caller");
read("read-readiness", "loaded, stored or missing", `${MODELS}#manimaniReadiness`, "Whether the model for Manimani is ready. Only Itonami may ask.", "signed-caller");
read("read-image-status", "image model status", `${KOTLIN}/ImageModels.kt#status`, "Whether the image model is present.");
read("read-broker-status", "MurakumoBrokerSession", `${KOTLIN}/BinderBrokerBridge.kt#probeStatus`, "Whether the broker answers and with which engine.");
read("list-broker-models", "model names", `${KOTLIN}/BinderBrokerBridge.kt#listModels`, "Models the broker offers.");
read("list-loaded-broker-models", "model names", `${KOTLIN}/BinderBrokerBridge.kt#getLoadedModels`, "Models the broker has loaded.");

app.handoff({ name: "open-murakumo-net", opens: "network.awai.murakumo.net", approval: "user-gesture", source: `${PLUGIN}#operation`, literal: '"open-net"', description: "Open Murakumo Net to download a model." });

app.fact("The app declares no external operation.", "apps/murakumo/app-descriptor.json", '"operations"');
app.fact("A model file with another size or digest is refused.", MODELS, '"model-digest-mismatch"');
app.fact("Only Murakumo Net's own file provider can hand over a model.", PROVIDER, 'uri.authority!=Models.NET_PACKAGE+".fileprovider"');
app.refersTo("The list of models", "network-awai/awai-os", "apps/murakumo/catalog.json");
app.refersTo("Model downloads", "awai-murakumo-net", "apps/murakumo-net/osdk/ontology.mts");
