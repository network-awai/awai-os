// Murakumo Net (awai-murakumo-net), AWAI-4687.
//
// The networked half of Murakumo: it downloads the pinned model files, hands them to Murakumo, and reads usage reports
// of the owner's pinned devices. It runs no inference and receives no prompt. Its page is apps/murakumo/client.
import { readFileSync } from "node:fs";
import { appOntology } from "../../../android/desktop/pc-ab-device/osdk/app-ontology-kit.mts";
import { appRuntime } from "../../murakumo/client/devices-contract.js";

const PLUGIN = "apps/murakumo-net/src-tauri/gen/android/app/src/main/java/network/awai/murakumo/net/NetPlugin.kt";
const RUST = "apps/murakumo-net/src-tauri/src/lib.rs";
const PAGE = "apps/murakumo/client/app.js";
const REPORT = "apps/murakumo/client/usage-report.js";
const DOWNLOAD = "apps/murakumo/client/download-contract.js";
const DEVICES = "apps/murakumo/client/devices-contract.js";

export const app = appOntology({
  name: "awai-murakumo-net", directory: "apps/murakumo-net", packageId: "network.awai.murakumo.net",
  manifest: { file: "apps/murakumo-net/src-tauri/gen/android/app/src/main/AndroidManifest.xml" }, owner: "network-awai/awai-os",
});

const download = app.object("MurakumoNetDownload", "Model download",
  "The one download in progress. The file is deleted after the hand-off, whether or not Murakumo accepts it.", {
    modelId: "string", expectedBytes: "long", writtenBytes: "long", sha256: "string",
    /** downloading | handed-over | aborted */
    state: "string",
  });
const device = app.object("MurakumoNetDevice", "Pinned device", "A device of the owner whose address and public key are fixed in apps/murakumo/devices.json.",
  { deviceId: "string", kind: "string", label: "string", origin: "string", publicKey: "string" }, "label");
const report = app.object("MurakumoNetUsageReport", "Usage report", "A usage report signed by a pinned device. It is shown and not stored.",
  { reportId: "string", deviceId: "string", verified: "boolean" });
app.link("device-usage-reports", device, "usageReports", report, "device", "deviceId");

app.action("create", download, {
  name: "begin-download", approval: "each-operation", source: `${PLUGIN}#begin`,
  description: "Reserve the file for one catalog model. It needs twice the model's size plus 256 MiB free, and no other download.",
});
app.action("modify", download, {
  name: "write-download-chunk", sets: ["writtenBytes"], approval: "each-operation", source: `${RUST}#model_download_write`,
  description: "Append one chunk of at most 8 MiB, never beyond the catalog's size.",
});
app.action("modify", download, {
  name: "finish-download", sets: ["state"], approval: "each-operation", source: `${PLUGIN}#finish`,
  description: "Check size and SHA-256, hand the file to Murakumo with a one-file read grant, then delete it here.",
});
app.action("modify", download, { name: "abort-download", sets: ["state"], approval: "user-gesture", source: `${PLUGIN}#abort`, description: "Stop and delete the partial file." });

app.read({ name: "read-catalog", returns: "MurakumoModel of awai-murakumo", approval: "none", source: `${PLUGIN}#catalog`, description: "The pinned model catalog in the APK." });
app.read({ name: "read-murakumo-status", returns: "MurakumoModel of awai-murakumo", approval: "none", source: `${PLUGIN}#operation`, literal: '"status"->', description: "Ask Murakumo which models it has." });
app.read({ name: "read-this-device-usage", returns: "MurakumoUsageReading of awai-murakumo", approval: "none", source: `${PLUGIN}#operation`, literal: '"usage"->', description: "Ask Murakumo for this device's usage." });
app.read({ name: "read-device-usage", returns: "MurakumoNetUsageReport", approval: "each-operation", source: `${PAGE}#readReports`, description: "Read the usage report of a pinned device." });
app.read({ name: "verify-usage-report", returns: "MurakumoNetUsageReport", approval: "none", source: `${REPORT}#verifyReport`, description: "Check a report's signature against the pinned key before it is shown." });
app.handoff({ name: "open-murakumo", opens: "network.awai.murakumo", approval: "user-gesture", source: `${PLUGIN}#operation`, literal: '"open-murakumo"', description: "Open Murakumo." });

// The page's own contract builds the operations from the pinned catalog and device list, so they are read from it here.
const pinned = (file: string) => JSON.parse(readFileSync(new URL(`../../murakumo/${file}`, import.meta.url), "utf8"));
interface PageOperation {
  capability: string; service: string; operation: string; consent: "each-operation"; "data-categories": string[];
  endpoint: { origin: string; method: string; path: string };
}
for (const o of appRuntime(pinned("catalog.json"), pinned("devices.json")).operations as PageOperation[]) {
  const usage = o.capability === "awai.murakumo.device-usage";
  app.calls({
    capability: o.capability, service: o.service, operation: o.operation, method: o.endpoint.method, origin: o.endpoint.origin, path: o.endpoint.path,
    data: o["data-categories"], consent: o.consent,
    source: usage ? `${DEVICES}#usageOperations` : `${DOWNLOAD}#runtimeFor`,
    declares: usage ? [o.capability, o.operation, o.endpoint.path] : [o.capability, o.service, o.endpoint.origin],
  });
}

app.fact("A file with another digest is refused before the hand-off.", PLUGIN, '"model-digest-mismatch"');
app.fact("The recipients, data and withdrawal of both capabilities are disclosed.", "apps/murakumo-net/disclosures.json", '"awai.murakumo.device-usage"');
app.refersTo("Models and inference", "awai-murakumo", "apps/murakumo/osdk/ontology.mts");
app.refersTo("The list of models", "network-awai/awai-os", "apps/murakumo/catalog.json");
app.refersTo("The list of pinned devices", "network-awai/awai-os", "apps/murakumo/devices.json");
