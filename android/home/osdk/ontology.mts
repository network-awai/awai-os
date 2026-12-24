// Awai Home's native host (awai-home-host), AWAI-4687.
//
// What the Home APK stores and does on the native side: setup, account preferences, the encrypted conversation store,
// launcher watches, the hand-off to Manimani, account proofs and the threat list. What the Home page shows (agents,
// apps, sessions, saved sessions, plans) is defined by awai-home and the session ontology in android/agent-home and is
// not repeated here.
import { appOntology, kikenSaitoPull } from "../../desktop/pc-ab-device/osdk/app-ontology-kit.mts";

const HOME = "android/home/src/network/awai/home";
const SHARED = "android/shared/src/network/awai/platform";
const HOST = `${SHARED}/HostActivity.java`;
const BRIDGE = `${HOME}/SessionBridge.java`;
const VAULT = `${HOME}/SessionVault.java`;
const PAGES = `${HOME}/AppPages.java`;
const SOCIAL = `${SHARED}/AwaiSocialAccountVerifier.java`;
const LINK = "android/client/identity-entry.js";

export const app = appOntology({
  name: "awai-home-host", directory: "android/home", packageId: "network.awai.home",
  manifest: { buildKind: "home" }, owner: "network-awai/awai-os",
});

const setup = app.object("HomeSetupState", "Setup state",
  "Progress of the first-run setup, one record for a phone and one for a PC. The account value is a flow marker, not proof of identity.", {
    /** android | pc */
    surface: "string",
    /** 0 to 7 */
    stage: "integer",
    complete: "boolean",
    /** unlinked | deferred | linked */
    account: "string",
  });
const profile = app.object("HomeAccountProfile", "Account preferences",
  "Self-declared age band and country for the linked account, in the no-backup directory. The key is the SHA-256 of the account DID.", {
    profileKey: "string", ageScheme: "string",
    /** under-13 | 13-17 | 18-plus */
    ageBand: "string",
    /** ISO country code or earth */
    country: "string",
  });
const vault = app.object("HomeVaultEntry", "Encrypted store entry",
  "One saved conversation in the AES-GCM file whose key stays in AndroidKeyStore. Its content is a HomeSavedSession; this is the stored record around it.",
  { savedId: "string", revision: "string", title: "string", savedAt: "timestamp" }, "title");
const watch = app.object("HomeVaultWatch", "Stored launcher watch",
  "The launcher watch kept inside a store entry: a sample of launcher-visible package IDs and versions, and the difference found since. It holds no prompt.", {
    watchId: "string", savedId: "string", events: "boolean", checkedAt: "timestamp", reportId: "string",
    /** periodic | package-event */
    trigger: "string",
  });
const planner = app.object("HomePlannerBinding", "Planner hand-off scope",
  "In-memory permission for the open Home page to hand fixed planning texts to one reviewed route without asking again. Closing the page clears it.", {
    bindingId: "string",
    /** ask | active | revoked */
    mode: "string",
    route: "string", sent: "integer", approved: "integer", declined: "integer",
  });
const turn = app.object("HomeTurnRequest", "Hand-off request",
  "One text handed to Manimani, or one local text file opened or saved. Only one can be pending.", {
    requestId: "string",
    /** turn | context | open | save */
    operation: "string",
    /** reviewed | delegated | not-sent */
    decision: "string",
  });
const proof = app.object("HomeAccountProof", "Account proof",
  "A short-lived proof signed with the linked device key for one named app. Nothing about it is stored here.", {
    requestId: "string", callerPackage: "string",
    /** bind-wnfs-key | sign-wnfs-share | itonami-session-v1 */
    purpose: "string",
    recipient: "string",
  });
const egress = app.object("HomeEgressSetting", "Lookup setting",
  "Whether the threat checks may ask reviewed outside services (reviewed-hybrid, the default) or only the list on the device (local-only).",
  { settingId: "string", mode: "string" });
const receipt = app.object("HomeLookupReceipt", "Lookup receipt",
  "Record of one outside lookup by the threat checks: a digest of what was asked, never the text itself. Kept in memory.", {
    receiptCid: "string", configId: "string", domain: "string", indicatorKind: "string", indicatorDigest: "string",
    egressMode: "string", result: "string", httpStatus: "integer", latencyMs: "long", fallbackToLocal: "boolean",
  });
const threats = app.object("HomeThreatList", "Threat list", "The active snapshot of dangerous sites, updated by deltas.",
  { snapshotId: "string", compiledAt: "timestamp", updates: "boolean" });
const wallpaper = app.object("HomeWallpaper", "Awai wallpaper", "The bundled wallpaper as applied to the home screen, the lock screen or both.",
  { target: "string" });

app.link("vault-entry-watch", vault, "watches", watch, "entry", "savedId");

app.action("modify", setup, {
  name: "advance-setup", sets: ["stage", "complete", "account"], approval: "user-gesture", source: `${HOST}#setupTransition`,
  description: "Move the phone setup: back, next, defer, linked, relink, link-after-setup or finish. Refused when the expected stage is not the current one; finishing needs a screen lock and an account choice.",
});
app.action("modify", setup, {
  name: "advance-pc-setup", sets: ["stage", "complete", "account"], approval: "user-gesture", source: `${HOST}#pcSetupTransition`,
  description: "The same for a PC, where only the account and final stages remain.",
});
app.action("create", profile, {
  name: "save-account-preferences", approval: "user-gesture", source: `${HOME}/AccountProfile.java#save`,
  description: "First save: store the declared age band and country. The device must be unlocked. The age band is fixed from then on.",
});
app.action("modify", profile, {
  name: "change-account-country", sets: ["country"], approval: "user-gesture", source: `${HOME}/AccountProfile.java#save`,
  description: "Later saves: change the country only. A new age declaration is refused.",
});
app.action("create", vault, {
  name: "save-conversation", sets: ["revision", "title", "savedAt"], approval: "user-gesture", source: `${VAULT}#put`,
  description: "Encrypt and store a conversation, then read it back. At most 256 KiB each and 4 MiB together; an update must name the current revision.",
});
app.action("delete", vault, {
  name: "delete-conversation", approval: "user-gesture", source: `${VAULT}#remove`,
  description: "Delete one stored conversation at a named revision, with its watch.",
});
app.action("create", watch, {
  name: "start-launcher-watch", sets: ["savedId", "events", "checkedAt"], approval: "user-gesture", source: `${VAULT}#changeWatch`, literal: '"start-events"',
  description: "Take a first sample and check about every 15 minutes; with events on, also when a package changes.",
});
app.action("delete", watch, {
  name: "stop-launcher-watch", approval: "user-gesture", source: `${VAULT}#changeWatch`, literal: '"stop"', description: "Stop and remove the watch.",
});
app.action("modify", watch, {
  name: "acknowledge-launcher-report", sets: ["reportId"], approval: "user-gesture", source: `${VAULT}#changeWatch`, literal: '"ack"',
  description: "Take the reported state as the new starting point and clear the report.",
});
app.action("modify", watch, {
  name: "check-launcher-watches", sets: ["checkedAt", "reportId", "trigger"], approval: "standing-approval", source: `${VAULT}#checkWatches`,
  description: "Background check of the watches the user started. It compares package IDs and versions and sends nothing.",
});
app.action("create", planner, { name: "begin-planner", sets: ["mode"], approval: "user-gesture", source: `${BRIDGE}#beginPlanner`, description: "Open a scope in ask mode. This permits nothing yet." });
app.action("modify", planner, {
  name: "review-planner", sets: ["mode", "route", "approved", "declined"], approval: "dialog-each-time", source: `${BRIDGE}#reviewPlanner`,
  description: "Ask in a native dialog whether the shown route may receive the fixed planning texts. A change of route cancels the approval.",
});
app.action("modify", planner, { name: "revoke-planner", sets: ["mode", "route"], approval: "user-gesture", source: `${BRIDGE}#revokePlanner`, description: "Withdraw the approval." });
app.action("delete", planner, { name: "end-planner", approval: "user-gesture", source: `${BRIDGE}#endPlanner`, description: "Close the scope and forget it." });
app.action("create", turn, {
  name: "hand-over-turn", sets: ["operation", "decision"], approval: "dialog-each-time", source: `${BRIDGE}#request`,
  description: "Show the text in a native dialog and pass it to Manimani in the Itonami app for this once. At most 6144 bytes. The model's answer comes back on the device.",
});
app.action("create", turn, {
  name: "hand-over-plan", sets: ["operation", "decision"], approval: "standing-approval", source: `${BRIDGE}#requestPlan`,
  description: "Pass a fixed planning text under an approved planner scope. Any other text gets the dialog of hand-over-turn.",
});
app.action("create", turn, {
  name: "open-text-file", sets: ["operation"], approval: "android-confirmation", source: `${BRIDGE}#request`, literal: "Intent.ACTION_OPEN_DOCUMENT",
  description: "Read one text file of up to 64 KiB that the user picks.",
});
app.action("create", turn, {
  name: "save-text-file", sets: ["operation"], approval: "android-confirmation", source: `${BRIDGE}#request`, literal: "Intent.ACTION_CREATE_DOCUMENT",
  description: "Write the text to a Markdown file where the user chooses.",
});
app.action("create", proof, {
  name: "sign-account-proof", approval: "dialog-each-time", source: `${HOME}/AccountBrokerActivity.java#startSigning`,
  description: "Sign a WNFS key binding or share for Hozon, Drive or Yataverse after a dialog that names the app. The caller must have Home's signer and the device must be unlocked.",
});
app.action("create", proof, {
  name: "issue-itonami-session-proof", sets: ["callerPackage", "purpose"], approval: "signed-caller", source: `${HOME}/HostAccountProvider.java#call`, literal: '"itonami-session-v1"',
  description: "Give the Itonami app a proof of the linked account for one nonce. The caller must be network.itonami.app with Home's signer.",
});
app.action("modify", egress, {
  name: "set-lookup-mode", sets: ["mode"], approval: "user-gesture", source: `${HOST}#setSagiBougyoEgressMode`,
  description: "Choose reviewed-hybrid or local-only. No page of this repository calls it yet.",
});
app.action("create", receipt, {
  name: "check-social-profile", approval: "setting", source: `${HOST}#evaluateSagiBougyoSocialProfile`,
  description: "Check whether a social profile belongs to the domain it claims. In reviewed-hybrid mode this asks outside services about the domain and handle and leaves a receipt.",
});
app.action("modify", threats, {
  name: "set-threat-list-updates", sets: ["updates"], approval: "user-gesture", source: `${HOST}#setThreatListUpdates`,
  description: "Turn the updates of the threat list on or off. They are off until the person turns them on.",
});
app.action("modify", threats, {
  name: "pull-threat-list", sets: ["compiledAt"], approval: "setting", source: `${SHARED}/KikenSaitoDeltaPuller.java#pull`,
  description: "Fetch and check the latest delta at start and every 6 hours, once the person turned the updates on and unless the mode is local-only. A failed pull keeps the active list.",
});
app.action("create", wallpaper, {
  name: "apply-wallpaper", approval: "user-gesture", source: `${HOST}#setAwaiWallpaper`,
  description: "Set the bundled wallpaper on the home screen, the lock screen or both.",
});

const read = (name: string, returns: string, source: `${string}#${string}`, description: string) =>
  app.read({ name, returns, source, description, approval: "none" });
read("read-setup", "HomeSetupState", `${HOST}#setupSnapshot`, "Phone setup state with network, lock and language as Android reports them.");
read("read-pc-setup", "HomeSetupState", `${HOST}#pcSetupSnapshot`, "The same for a PC.");
read("read-home-snapshot", "HomeApp, HomeDevice, HomeAgendaEvent of awai-home", `${HOST}#snapshot`, "Launchable apps, device state and the shared agenda for the Home page.");
read("open-conversation", "HomeVaultEntry", `${VAULT}#open`, "Decrypt one stored conversation at a named revision.");
read("list-conversations", "HomeVaultEntry", `${VAULT}#summaries`, "Titles, times and update marks only.");
read("search-conversations", "HomeSavedSearchHit of the session ontology", `${HOME}/SavedSearch.java#search`, "Search the stored conversations on the device.");
read("read-launcher-watch", "HomeVaultWatch", `${VAULT}#watchState`, "State and report of one watch.");
read("has-launcher-updates", "boolean", `${VAULT}#hasUpdates`, "Whether any watch has a report. It names no app or conversation.");
read("read-planner-status", "HomePlannerBinding", `${BRIDGE}#plannerStatusWithReviews`, "Mode, number sent and the user's answers.");
read("read-inference-route", "HomeInferenceRoute of the session ontology", `${BRIDGE}#inferenceRoute`, "Whether Itonami and Murakumo are installed, signed as expected and offline.");
read("check-model", "HomeInferenceRoute of the session ontology", `${BRIDGE}#checkModel`, "Ask whether the on-device model is loaded, stored or missing.");
read("evaluate-account-eligibility", "eligibility result", `${HOME}/AccountEligibility.java#evaluate`, "Compare the account preferences with a reviewed rule for one app version. The list of reviewed apps is empty.");
read("check-url", "threat result", `${HOST}#evaluateKikenSaitoUrl`, "Look a URL up in the threat list on the device.");
read("check-advert", "threat result", `${HOST}#evaluateSagiBougyoAdUrl`, "Judge an advert by its link and text on the device.");
read("list-lookup-receipts", "HomeLookupReceipt", `${HOST}#getGaibuShokaiReceipts`, "Receipts since the page opened.");
read("read-app-page", "HomePageNote of the session ontology", `${PAGES}#read`, "Read the visible page of an app that offers its screen and has Home's signer.");

const open = (name: string, opens: string, source: `${string}#${string}`, description: string) =>
  app.handoff({ name, opens, source, description, approval: "user-gesture" });
open("launch-app", "any launchable app", `${HOST}#launch`, "Open an app from the launcher list.");
open("launch-app-for-session", "any launchable app", `${BRIDGE}#launchApp`, "Open an app from a conversation and report that it came to the front.");
open("launch-category", "phone, browser or camera", `${HOST}#launchCategory`, "Open the default app of a kind.");
open("open-store", "network.awai.store", `${HOST}#openStore`, "Open the Store.");
open("open-setup-settings", "Android settings", `${HOST}#setupSettings`, "Open the Android screen for one setup topic.");
open("open-agent-access", "network.awai.agentaccess", `${HOST}#openAgentAccess`, "Open the agent access screen. Access is turned on there, not here.");
open("choose-home-app", "Android role request", `${HOST}#chooseHome`, "Ask Android to make Home the default launcher.");
open("scroll-app-page", "an app that offers its screen", `${PAGES}#scroll`, "Scroll the page of a signed app by one step.");
open("scroll-app-page-sequence", "an app that offers its screen", `${PAGES}#scrollSequence`, "Scroll 2 to 5 steps; stop-sequence ends it.");
open("scroll-app-page-to-edge", "an app that offers its screen", `${PAGES}#scrollToEdge`, "Scroll to the top or bottom.");
open("stop-scroll-sequence", "an app that offers its screen", `${PAGES}#stopSequence`, "Stop a running scroll sequence.");
open("open-account-link", "the browser at https://awai.network", `${HOST}#openAccountLink`, "Open the account link page after the page's consent dialog.");

app.calls({
  capability: "awai-link", service: "awai-relay", operation: "await-phone-approval", method: "GET", origin: "https://relay.awai.network",
  path: "/v1/:topic/json", data: ["link-topic"], consent: "each-operation", source: `${LINK}#begin`,
});
app.calls({
  capability: "awai-link", service: "awai-identity", operation: "open-link-on-this-device", method: "browser-action", origin: "https://awai.network",
  path: "open-account-link", data: ["link-request"], consent: "each-operation", source: `${LINK}#continueHere`, declares: ["open-link-on-this-device", "LINK_ORIGIN"],
});
app.calls(kikenSaitoPull);
const lookup = { capability: "sagi-bougyo-lookup", method: "GET", consent: "setting", source: `${SOCIAL}#verifyAccount` } as const;
app.calls({ ...lookup, service: "cloudflare-dns", operation: "cloudflare-doh-atproto", origin: "https://cloudflare-dns.com", path: "/dns-query", data: ["request-ip", "public-domain"] });
app.calls({ ...lookup, service: "claimed-domain", operation: "atproto-well-known-https", origin: "https://<claimed domain>", path: "/.well-known/atproto-did", data: ["request-ip", "public-domain"], declares: ["atproto-well-known-https", "/.well-known/atproto-did"] });
app.calls({ ...lookup, service: "claimed-domain", operation: "rel-me-official-https", origin: "https://<claimed domain>", path: "/", data: ["request-ip", "public-domain"], declares: ["rel-me-official-https"] });
app.calls({ ...lookup, service: "chainabuse", operation: "chainabuse-public-lookup", origin: "https://api.chainabuse.com", path: "/v0/reports", data: ["request-ip", "public-handle"], declares: ["chainabuse-public-lookup"] });

app.fact("The page may fetch only the relay from the network; every other request is answered with 403.", HOST, '"relay.awai.network".equals(u.getHost())');
app.fact("The account proof page cannot use the network.", `${HOME}/AccountBrokerActivity.java`, "setBlockNetworkLoads(true)");
app.fact("The conversation key is made in AndroidKeyStore.", VAULT, 'KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")');
app.fact("Outside lookups are on by default.", HOST, "HogoEgressConfig.defaultReviewedHybrid()");
app.refersTo("HomeAgent, HomeApp, HomeDevice, HomeAgendaEvent", "awai-home", "android/agent-home/home-ontology.mts");
app.refersTo("Sessions, saved sessions, watches, plans and page notes as the page shows them", "awai-home sessions", "android/agent-home/session-ontology.mts");
