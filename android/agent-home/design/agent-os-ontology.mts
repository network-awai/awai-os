// Awai Home as an agent-OS home: design ontology (AWAI-4385, under AWAI-3770). Status: PROPOSAL.
//
// AWAI-4534 imports this schema through session-ontology.mts. A type alone implies no provider. RC 130 does
// not contain it. It maps the Figma design of the fixed pages (AWAI-3773, file umqCqP5KSjLWh9fhCI1HaN, page
// 908:216, nodes 917:89 / 917:138 / 917:200 / 917:260 / 917:330) and the responsibility split in
// docs/otehon/home-itonami-manimani-responsibilities-20261122.md onto OSDK object, action and link types.
// The design record with the comparison table is docs/otehon/agent-home-osdk-design-20261210.md.
//
// Split of ownership (responsibilities §0, §3.2):
// - Home owns the frame: the fixed pages and their order, app launch, the classic home, account link, the
//   agent endpoint the user sets (decision 7, 2026-12-08) and the bot status it reads (decision 6, 2026-12-08).
// - The conversation itself (voice, text, memory, inference) belongs to Manimani, a bot on Itonami (営). Home
//   does not model turns or messages; the Manimani page is a surface provided by network.itonami.app.
// Types whose owner or shape waits on an open owner decision say which one ("waits on decision N").
//
// Every value comes from the device or from a declared, consented operation. A value nobody reported is
// "unknown", never false or 0 (same rule as home-ontology.mts).
import { defineCreateObjectAction, defineLink, defineModifyObjectAction, defineObject } from "@osdk/maker";
import { agent, app } from "../home-ontology.mts";

// Maker adds display metadata in place. Give every property its own descriptor.
const textField = () => ({ type: "string" } as const);
const integerField = () => ({ type: "integer" } as const);
const timeField = () => ({ type: "timestamp" } as const);

// ---------------------------------------------------------------- pages (Figma: Home / ページ位置)

/**
 * A page of Home. Owner decision 2026-12-10 (AWAI-3770): responsive. One Home, two layouts chosen by window width:
 * - compact (phone, pattern A): fixed pages 営 ← Manimani (default) → classic home, moved by swiping.
 * - expanded (PC, pattern B): a left rail with 会話 / アプリ; beside it a side panel with the bot list and the
 *   conversation history. Owner decision 2026-12-10 (AWAI-4387): the side panel starts with every bot and its state
 *   (running / waiting / needs you), always visible; choosing a bot makes it the conversation partner.
 * The breakpoint is 840dp (start of Android's expanded window size class); that number is this design's reading of
 * "responsive に", not part of the owner's words. The user cannot remove a page, and no other app can replace it
 * (responsibilities §3.5). Decision 10 selects an embedded surface after a prototype (AWAI-3770, Dec 11).
 */
export const page = defineObject({
  apiName: "HomePage",
  displayName: "Home Page",
  pluralDisplayName: "Home Pages",
  description: "A page of Awai Home. Phone: Itonami, Manimani (default), classic home. PC: chat, apps.",
  primaryKeyPropertyApiName: "pageId",
  titlePropertyApiName: "title",
  properties: {
    /** compact: itonami | manimani | classic. expanded: chat | apps. */
    pageId: textField(),
    /** compact | expanded: the layout this page belongs to. */
    layout: textField(),
    title: textField(),
    /** 0-based position, left to right. */
    position: integerField(),
    /** true for the page Home opens on (manimani in compact, chat in expanded). */
    isDefault: textField(),
    /** Package that draws the page: network.awai.home or network.itonami.app. */
    providerAppId: textField(),
    /** home-drawn | embedded | unknown. Show not-connected until the provider attaches. */
    surface: textField(),
    /** ready | not-connected | unknown. not-connected: the provider is not running; swiping away still works. */
    status: textField(),
  },
});

/** The one Home view: which page is in front. */
export const view = defineObject({
  apiName: "HomeView",
  displayName: "Home View",
  pluralDisplayName: "Home Views",
  description: "Home's own navigation state. Crossing the breakpoint keeps the conversation and any open confirmation.",
  primaryKeyPropertyApiName: "viewId",
  titlePropertyApiName: "viewId",
  properties: {
    viewId: textField(),
    /** compact | expanded, from the current window width (840dp breakpoint). */
    layout: textField(),
    /** Window width in dp the layout was chosen from. */
    widthDp: integerField(),
    /** HomeBotStatus.botId of the conversation partner (expanded: chosen in the side panel). */
    currentBotId: textField(),
    /** Bots in state needs-you, from the latest read; drawn as a badge on 会話 in the expanded rail. */
    needsYouCount: integerField(),
    currentPageId: textField(),
    updatedAt: timeField(),
  },
});

// ---------------------------------------------------------------- host requests (today's buttons)

/**
 * One request Home sent to its host. Home v1's buttons (AgentHome.tsx HomeActions: launch, launchCategory,
 * openAllApps, openStore, openSettings, openAgenda, chooseHome, linkAccount) become OSDK actions instead of
 * callbacks outside the ontology; search-device is new (Figma classic home 917:330, not in v1). Nothing here
 * reaches the network; the host carries it out on the device.
 */
export const hostRequest = defineObject({
  apiName: "HomeHostRequest",
  displayName: "Home Host Request",
  pluralDisplayName: "Home Host Requests",
  description: "A device operation Home asked its host for (launch an app, open Store or Settings, and so on).",
  primaryKeyPropertyApiName: "requestId",
  titlePropertyApiName: "kind",
  properties: {
    requestId: textField(),
    /** launch-app | launch-category | open-all-apps | open-store | open-settings | open-agenda | choose-default-home |
     *  link-account | search-device (new, not in v1) */
    kind: textField(),
    /** appId for launch-app; phone | browser | camera for launch-category; query text is not stored for search-device. */
    target: textField(),
    /** ok | failed | unknown, as the host reports it. */
    result: textField(),
    requestedAt: timeField(),
  },
});

// ---------------------------------------------------------------- Itonami page (Figma 917:260)

/**
 * One read of the bot status artifact. Decision 6 (2026-12-08): read the distributor's signed artifact as a
 * declared external operation after each-operation consent; when it cannot be read, show "unknown" and do not
 * switch to another source.
 */
export const botStatusRead = defineObject({
  apiName: "HomeBotStatusRead",
  displayName: "Bot Status Read",
  pluralDisplayName: "Bot Status Reads",
  description: "One consented read of the signed bot-status artifact.",
  primaryKeyPropertyApiName: "readId",
  titlePropertyApiName: "readId",
  properties: {
    readId: textField(),
    /** sha256 of the artifact as fetched, or "unknown". */
    artifactDigest: textField(),
    /** verified | unverified | unreachable | denied (the user declined; no request was sent). */
    result: textField(),
    readAt: timeField(),
  },
});

/** One bot as the signed artifact lists it. Created and managed in Itonami (営), not in Home. */
export const botStatus = defineObject({
  apiName: "HomeBotStatus",
  displayName: "Bot Status",
  pluralDisplayName: "Bot Statuses",
  description: "A bot's state: on the Itonami page (phone) and at the top of the side panel (PC).",
  primaryKeyPropertyApiName: "statusId",
  titlePropertyApiName: "botName",
  properties: {
    /** readId + ":" + botId */
    statusId: textField(),
    readId: textField(),
    botId: textField(),
    botName: textField(),
    /** running | waiting | needs-you | unknown */
    state: textField(),
    /** The agent that hosts the bot (HomeAgent.agentId, normally Itonami). */
    hostAgentId: textField(),
  },
});

// ---------------------------------------------------------------- agent endpoint (decision 7)

/** Where an agent connects. Decision 7 (2026-12-08): the user sets it in setup or Settings; no fixed host. */
export const agentEndpoint = defineObject({
  apiName: "HomeAgentEndpoint",
  displayName: "Agent Endpoint",
  pluralDisplayName: "Agent Endpoints",
  description: "The endpoint origin the user set for an agent.",
  primaryKeyPropertyApiName: "endpointId",
  titlePropertyApiName: "origin",
  properties: {
    endpointId: textField(),
    agentId: textField(),
    /** Proposal of this design, not part of decision 7: an origin only (scheme, host, port), no path and no
     *  credentials. Decision 7 says only that the user sets it. */
    origin: textField(),
    /** user (decision 7). account is a later option, not decided. */
    setBy: textField(),
    updatedAt: timeField(),
  },
});

// ---------------------------------------------------------------- operation confirmation (Figma 917:200)

/**
 * The confirmation card before an agent changes a setting or an app: operation, target, endpoint and scope
 * (this one time). Deny changes nothing; an approval does not carry over to the next operation.
 * Waits on decision 3: who executes OS operations. With option (b) the Awai OS layer owns this card and Home
 * shows it; with (a) 営 shows it inside the Manimani page and Home never sees it. Agent external operations
 * (network) keep 営's own each-operation consent either way; this card does not replace it.
 */
export const operationRequest = defineObject({
  apiName: "HomeOperationRequest",
  displayName: "Operation Request",
  pluralDisplayName: "Operation Requests",
  description: "An agent's request to operate the OS or an app, waiting for the user's one-time decision.",
  primaryKeyPropertyApiName: "requestId",
  titlePropertyApiName: "operation",
  properties: {
    requestId: textField(),
    requesterAgentId: textField(),
    /** A closed operation name from the OS interface (decision 3), e.g. settings.wifi.set. */
    operation: textField(),
    target: textField(),
    /** Endpoint origin the operation reaches, or "device" for on-device only. */
    endpoint: textField(),
    /** Data categories the operation sends; "" when none. */
    dataCategories: textField(),
    /** once. Nothing broader exists. */
    scope: textField(),
    /** pending | approved | denied | expired */
    status: textField(),
    createdAt: timeField(),
    expiresAt: timeField(),
  },
});

// ---------------------------------------------------------------- app tools (decision 4)

/**
 * A tool an app declares for agents (responsibilities §3.3). Waits on decision 4 (how MCP travels on the
 * device; the proposal is a signature-permission Android IPC). Calling a tool never substitutes for the app's
 * own consent; a tool's output is data, not instructions.
 */
export const appTool = defineObject({
  apiName: "HomeAppTool",
  displayName: "App Tool",
  pluralDisplayName: "App Tools",
  description: "A tool an installed app declares for agents, as listed on this device.",
  primaryKeyPropertyApiName: "toolId",
  titlePropertyApiName: "name",
  properties: {
    toolId: textField(),
    appId: textField(),
    name: textField(),
    /** read | write | open (open only launches the app, carrying no conversation data). */
    effect: textField(),
    /** true when the app asks the user before it acts. */
    asksUser: textField(),
    /** signed for open with a screen provider and an opt-in launcher. Never evidence of visibility. */
    screenLaunch: textField(),
  },
});

// ---------------------------------------------------------------- links

export const agentBots = defineLink({
  apiName: "home-agent-bot-statuses",
  one: { object: agent, metadata: { apiName: "botStatuses" } },
  toMany: { object: botStatus, metadata: { apiName: "hostAgent" } },
  manyForeignKeyProperty: "hostAgentId",
});

export const readBots = defineLink({
  apiName: "home-bot-status-read-bots",
  one: { object: botStatusRead, metadata: { apiName: "bots" } },
  toMany: { object: botStatus, metadata: { apiName: "read" } },
  manyForeignKeyProperty: "readId",
});

export const agentEndpoints = defineLink({
  apiName: "home-agent-endpoints",
  one: { object: agent, metadata: { apiName: "endpoints" } },
  toMany: { object: agentEndpoint, metadata: { apiName: "agent" } },
  manyForeignKeyProperty: "agentId",
});

export const agentRequests = defineLink({
  apiName: "home-agent-operation-requests",
  one: { object: agent, metadata: { apiName: "operationRequests" } },
  toMany: { object: operationRequest, metadata: { apiName: "requester" } },
  manyForeignKeyProperty: "requesterAgentId",
});

export const appTools = defineLink({
  apiName: "home-app-tools",
  one: { object: app, metadata: { apiName: "tools" } },
  toMany: { object: appTool, metadata: { apiName: "app" } },
  manyForeignKeyProperty: "appId",
});

// ---------------------------------------------------------------- actions

export const showPageAction = defineModifyObjectAction({
  objectType: view,
  apiName: "show-page",
  displayName: "Show Page",
  description: "Compact: swipe or tap the page indicator. Expanded: choose 会話 or アプリ on the rail.",
  // layout and widthDp follow the window width; the user changes only the page.
  excludedProperties: ["layout", "widthDp", "currentBotId", "needsYouCount"],
});

/** PC side panel (AWAI-4387): choose a bot from the list to make it the conversation partner. */
export const chooseBotAction = defineModifyObjectAction({
  objectType: view,
  apiName: "choose-bot",
  displayName: "Choose Bot",
  description: "Choose a bot in the side panel's bot list; it becomes the conversation partner.",
  // needsYouCount comes from the bot-status read; the user changes only the partner.
  excludedProperties: ["layout", "widthDp", "currentPageId", "needsYouCount"],
});

const hostRequestAction = (apiName: string, displayName: string, description: string) =>
  defineCreateObjectAction({
    objectType: hostRequest,
    apiName,
    displayName,
    description,
    primaryKeyOption: "userInput",
    parameterConfiguration: { requestId: { required: true, displayName: "requestId" } },
  });

export const launchAppAction = hostRequestAction("launch-app", "Launch App", "Open an installed app from the classic home.");
export const launchCategoryAction = hostRequestAction("launch-category", "Launch Category", "Open the default phone, browser or camera app from the dock.");
export const openAllAppsAction = hostRequestAction("open-all-apps", "Open All Apps", "Open the all-apps list.");
export const openStoreAction = hostRequestAction("open-store", "Open Store", "Open Awai Store, for example to install an agent that is not installed.");
export const openSettingsAction = hostRequestAction("open-settings", "Open Settings", "Open Android Settings.");
export const openAgendaAction = hostRequestAction("open-agenda", "Open Agenda", "Open the app that provides the next event (Yotei).");
export const chooseHomeAction = hostRequestAction("choose-default-home", "Choose Default Home", "Ask Android to make Awai Home the default home.");
export const linkAccountAction = hostRequestAction("link-account", "Link Account", "Start the account link Home holds and proves to Itonami (HOST_ACCOUNT).");
export const searchDeviceAction = hostRequestAction("search-device", "Search Device", "New (Figma 917:330, not in v1): search apps on this device from the classic home. The query stays on the device.");

export const readBotStatusAction = defineCreateObjectAction({
  objectType: botStatusRead,
  apiName: "read-bot-status",
  displayName: "Read Bot Status",
  description: "Read the signed bot-status artifact after the user approves this one read (decision 6). Declining sends nothing.",
  primaryKeyOption: "userInput",
  parameterConfiguration: { readId: { required: true, displayName: "readId" } },
  // The host performs the read and records its outcome; the caller cannot claim a verified result.
  excludedProperties: ["artifactDigest", "result", "readAt"],
});

export const setAgentEndpointAction = defineCreateObjectAction({
  objectType: agentEndpoint,
  apiName: "set-agent-endpoint",
  displayName: "Set Agent Endpoint",
  description: "The user sets where an agent connects (decision 7). Setting it sends nothing.",
  primaryKeyOption: "userInput",
  parameterConfiguration: { endpointId: { required: true, displayName: "endpointId" } },
});

export const answerOperationRequestAction = defineModifyObjectAction({
  objectType: operationRequest,
  apiName: "answer-operation-request",
  displayName: "Answer Operation Request",
  description: "Approve this one operation or decline it. Waits on decision 3 for which layer executes it.",
  // Only the answer is a parameter: what was shown (operation, target, endpoint, data, scope, times) cannot change.
  excludedProperties: ["requesterAgentId", "operation", "target", "endpoint", "dataCategories", "scope", "createdAt", "expiresAt"],
});
