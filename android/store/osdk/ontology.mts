// Itonami Store app (itonami-store-app), AWAI-4687.
//
// What the Store app on the device holds and does: the admitted catalog, staged APKs, the update approval, install
// sessions and pending installer records. Which apps exist is in the signed Store catalog and is not repeated here.
import { appOntology, kikenSaitoPull } from "../../desktop/pc-ab-device/osdk/app-ontology-kit.mts";

const SHARED = "android/shared/src/network/awai/platform";
const HOST = `${SHARED}/HostActivity.java`;
const UPDATER = `${SHARED}/AutoUpdater.java`;
const POINTER = `${SHARED}/LatestPointer.java`;
const STORE = "android/store/src/network/awai/store";
const ONLINE = "android/client/online.js";

export const app = appOntology({
  name: "itonami-store-app", directory: "android/store", packageId: "network.awai.store",
  manifest: { buildKind: "store" }, owner: "network-awai/awai-os",
});

const catalog = app.object("StoreAdmittedCatalog", "Admitted catalog",
  "The signed catalog this device accepted last. Its revision is the floor for the next one.",
  { revision: "string", expiresAt: "timestamp", online: "boolean" });
const staged = app.object("StoreStagedApk", "Staged APK", "A downloaded APK whose size and SHA-256 match the admitted catalog, waiting to be installed.",
  { appId: "string", catalogRevision: "string", sha256: "string", bytes: "long" });
const approval = app.object("StoreUpdateApproval", "Update approval",
  "The user's standing approval for background updates. It lasts 90 days at most.",
  { approvalId: "string", enabled: "boolean", grantedAt: "timestamp", expiresAt: "timestamp", unmeteredOnly: "boolean", excludedApps: "string" });
const install = app.object("StoreInstallSession", "Install session", "One Android install session the Store committed.", {
  sessionId: "string", appId: "string", sha256: "string",
  /** user-confirmed | auto-update */
  route: "string",
});
const run = app.object("StoreUpdateLogEntry", "Update log entry", "One line of the background update log.",
  { entryId: "string", kind: "string", appId: "string", detail: "string" });
const baseline = app.object("StorePendingBaseline", "Pending installer record",
  "Signed repository metadata kept after a confirmed install until the privileged installer has taken it.",
  { appId: "string", versionCode: "long", expiresAt: "timestamp" });

app.link("catalog-staged-apks", catalog, "stagedApks", staged, "catalog", "catalogRevision");

app.action("create", catalog, {
  name: "admit-online-catalog", approval: "each-operation", source: `${HOST}#admitOnlineCatalog`,
  description: "Accept a downloaded catalog after checking its signature, expiry, revision floor and pinned APK digests. An older revision is refused.",
});
app.action("create", catalog, {
  name: "refresh-repository-catalog", approval: "dialog-each-time", source: `${STORE}/StoreActivity.java#confirmProductCatalogRefresh`,
  description: "Fetch the signed catalog from the configured F-Droid repository after a dialog that shows its address.",
});
app.action("create", staged, {
  name: "stage-apk", approval: "each-operation", source: `${HOST}#stageOnlineApk`,
  description: "Store a downloaded APK if its size, SHA-256 and signer match the catalog.",
});
app.action("create", install, {
  name: "install-app", approval: "android-confirmation", source: `${HOST}#commitConfirmedApk`,
  description: "Hand a verified APK to Android's installer after the Store's own dialog. Android asks the user again.",
});
app.action("create", install, {
  name: "install-from-repository", approval: "dialog-each-time", source: `${STORE}/StoreActivity.java#installProduct`,
  description: "Download one app from the F-Droid repository after a dialog and install it: an update goes to the privileged installer, anything else to Android's confirmation.",
});
app.action("modify", approval, {
  name: "allow-auto-update", sets: ["enabled", "grantedAt", "expiresAt", "unmeteredOnly"], approval: "dialog-each-time", source: `${HOST}#confirmAutoUpdate`,
  description: "Turn on background updates from a native dialog that names the source, network and end date. The page can only ask for it.",
});
app.action("modify", approval, { name: "revoke-auto-update", sets: ["enabled"], approval: "user-gesture", source: `${HOST}#revokeAutoUpdate`, description: "Turn background updates off and cancel the job." });
app.action("modify", approval, { name: "exclude-from-auto-update", sets: ["excludedApps"], approval: "user-gesture", source: `${HOST}#excludeFromAutoUpdate`, description: "Leave one app out." });
app.action("modify", approval, { name: "include-in-auto-update", sets: ["excludedApps"], approval: "dialog-each-time", source: `${HOST}#confirmAutoUpdateFor`, description: "Put one app back after a native dialog." });
app.action("create", run, {
  name: "run-auto-update", approval: "standing-approval", source: `${UPDATER}#run`,
  description: "Background run: read the signed pointer, admit its catalog, then stage and install allowed updates. The approval is checked again before each step.",
});
app.action("create", baseline, {
  name: "remember-installer-record", approval: "none", source: `${STORE}/PendingBaselines.java#remember`,
  description: "Keep the signed metadata of a confirmed repository install.",
});
app.action("delete", baseline, {
  name: "deliver-installer-record", approval: "none", source: `${STORE}/PendingBaselines.java#reconcile`,
  description: "Give waiting metadata to the privileged installer once the app is installed, and drop expired records.",
});

const read = (name: string, returns: string, source: `${string}#${string}`, description: string) =>
  app.read({ name, returns, source, description, approval: "none" });
read("read-catalog", "StoreAdmittedCatalog", `${HOST}#catalog`, "The catalog in use, bundled or admitted.");
read("read-key-list", "signing keys", `${HOST}#keyList`, "The root key and the root-signed list of signing keys.");
read("has-staged-apk", "boolean", `${HOST}#hasOnlineApk`, "Whether a verified APK of an app is waiting.");
read("compare-permissions", "permission names", `${HOST}#permissionChanges`, "Permissions the catalog's APK adds to the installed app. Unknown when either cannot be read.");
read("read-update-approval", "StoreUpdateApproval", `${HOST}#autoUpdateState`, "The approval, the job state and the update log.");
read("read-repository-address", "string", `${HOST}#productRepository`, "The F-Droid repository of an app, or an empty text.");

app.calls({
  capability: "store-download", service: "itonami-distribution", operation: "download-catalog", method: "GET", origin: "https://raw.githubusercontent.com",
  path: "/network-awai/awai-os/<revision>/store/distribution/<catalog>", data: ["request-ip", "app-version"], consent: "each-operation", source: `${ONLINE}#onlineRuntime`,
});
app.calls({
  capability: "store-download", service: "itonami-distribution", operation: "download-apk-<app id>", method: "GET", origin: "https://raw.githubusercontent.com",
  path: "/network-awai/awai-os/<revision>/store/distribution/<apk>", data: ["request-ip", "app-version"], consent: "each-operation", source: `${ONLINE}#onlineRuntime`,
  declares: ["download-apk-", "https://raw.githubusercontent.com"],
});
app.calls({
  capability: "store-auto-update", service: "itonami-distribution", operation: "read-latest-pointer", method: "GET", origin: "https://raw.githubusercontent.com",
  path: "/network-awai/awai-os/main/store/latest/pointer-envelope.json", data: ["request-ip"], consent: "standing-approval",
  source: `${POINTER}#pointerUrl`, declares: ["raw.githubusercontent.com", "main/store/latest/pointer-envelope.json"],
});
app.calls({
  capability: "store-auto-update", service: "itonami-distribution", operation: "read-latest-keys", method: "GET", origin: "https://raw.githubusercontent.com",
  path: "/network-awai/awai-os/main/store/latest/keys-envelope.json", data: ["request-ip"], consent: "standing-approval",
  source: `${POINTER}#keysUrl`, declares: ["main/store/latest/keys-envelope.json"],
});
app.calls({
  capability: "store-auto-update", service: "itonami-distribution", operation: "download-pinned-files", method: "GET", origin: "https://raw.githubusercontent.com",
  path: "/network-awai/awai-os/<revision>/store/distribution/<file>", data: ["request-ip"], consent: "standing-approval",
  source: `${POINTER}#distribution`, declares: ["/store/distribution/"],
});
app.calls({
  capability: "fdroid-repository", service: "configured-repository", operation: "refresh-catalog", method: "GET", origin: "https://<repository in fdroid-update.json>",
  path: "catalog-envelope.json", data: ["request-ip"], consent: "dialog-each-time", source: `${STORE}/StoreFdroidUpdate.java#refreshCatalog`, declares: ["catalog-envelope.json"],
});
app.calls({
  capability: "fdroid-repository", service: "configured-repository", operation: "download-app", method: "GET", origin: "https://<repository in fdroid-update.json>",
  path: "entry.jar, index-v2.json and the APK", data: ["request-ip"], consent: "dialog-each-time", source: `${STORE}/StoreFdroidUpdate.java#install`, declares: ["index-v2.json"],
});
app.calls(kikenSaitoPull);

app.fact("Android must ask the user before an install the Store commits.", HOST, "PackageInstaller.SessionParams.USER_ACTION_REQUIRED");
app.fact("An update approval lasts 90 days at most.", `${SHARED}/UpdatePolicy.java`, "MAX_APPROVAL_SECONDS = 90L * 24 * 60 * 60");
app.fact("An older catalog revision is refused.", HOST, '"catalog-rollback"');
// The offline Store build has no INTERNET permission; the online and F-Droid builds of the same package add it.
app.refersTo("The list of apps, their versions and digests", "the signed Store catalog", "store/distribution");
app.refersTo("Account eligibility", "awai-home-host", "android/home/osdk/ontology.mts");
