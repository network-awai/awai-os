// AWAI-4534. Home owns these volatile projections. Private chat turns, credentials and grants
// never enter Home's ontology. A reference cannot be used to read another session's contents.
import { defineObject, defineLink, defineCreateObjectAction } from "@osdk/maker";
export * from "./home-ontology.mts";
export * from "./design/agent-os-ontology.mts";
// Maker adds display metadata in place. Give every property its own descriptor.
const textField = () => ({ type: "string" } as const);
export const session = defineObject({
  apiName: "HomeSession",
  displayName: "Home Session",
  pluralDisplayName: "Home Sessions",
  description: "One live conversation in the unlocked WebView. unreadCount covers verified Manimani answers delivered to inactive conversations. firstUnread is the one-based address of the earliest unopened answer. A history jump consumes one notice only after focus and a matching readRevision. pausedQuestion marks an interrupted question (topic or quotes) requiring explicit re-selection or dismissal. No draft text, sources or permissions. Volatile, independent of tool decisions and saved transcripts.",
  primaryKeyPropertyApiName: "sessionId",
  titlePropertyApiName: "title",
  properties: { sessionId: textField(), botId: textField(), title: textField(), state: textField(), lifetime: textField(), savedId: { type: "string", nullable: true }, messageCount:{type:"integer"},
    pausedQuestion:{type:"string",nullable:true},
    unreadCount:{type:"integer"},firstUnread:{type:"integer",nullable:true},readRevision:{type:"string",nullable:true} },
});
export const recentMessage=defineObject({
  apiName:"HomeRecentMessage", displayName:"Recent message address", pluralDisplayName:"Recent message addresses",
  description:"Newest page of the active conversation, newest first. Absolute one-based ordinal and optional current resource reference only. No text, excerpts, approvals or tool inputs.",
  primaryKeyPropertyApiName:"messageId",titlePropertyApiName:"messageId",
  properties:{messageId:textField(),sessionId:textField(),ordinal:{type:"integer"},speaker:textField(),
    resourceId:{type:"string",nullable:true},page:{type:"integer",nullable:true}}
});
export const recentMessages=defineLink({
  apiName:"session-recent-messages",
  one:{object:session,metadata:{apiName:"recentMessages"}},
  toMany:{object:recentMessage,metadata:{apiName:"session"}},manyForeignKeyProperty:"sessionId"
});
export const sessionFork=defineObject({
  apiName:"HomeSessionFork", displayName:"Conversation branch", pluralDisplayName:"Conversation branches",
  description:"Live text-only branch through the one-based answer ordinal. Navigation only. No tool rights, tabs or watch state transfer.",
  primaryKeyPropertyApiName:"sessionId",titlePropertyApiName:"sessionId",
  properties:{sessionId:textField(),parentSessionId:textField(),answerOrdinal:{type:"integer"}}
});
export const sessionForks=defineLink({
  apiName:"session-forks",one:{object:session,metadata:{apiName:"branches"}},
  toMany:{object:sessionFork,metadata:{apiName:"sourceConversation"}},manyForeignKeyProperty:"parentSessionId"
});
export const actionPlan=defineObject({
  apiName:"HomeActionPlan",displayName:"Manimani action plan",pluralDisplayName:"Manimani action plans",
  primaryKeyPropertyApiName:"planId",titlePropertyApiName:"appId",
  description:"One verified generation, one app and an ordered chain of separately confirmed operations. appTabId and priorLaunchStepId identify the selection at planning time. Only a new launchStepId can establish foreground for this plan. Only observed effects advance progress. scrollReview identifies the review surface, never an authorization. Volatile.",
  properties:{planId:textField(),sessionId:textField(),appId:textField(),state:textField(),direction:textField(),
    appTabId:{type:"string",nullable:true},priorLaunchStepId:{type:"string",nullable:true},
    requestedMoves:{type:"integer",nullable:true},destination:{type:"string",nullable:true},
    scrollReview:{type:"string",nullable:true},total:{type:"integer"},completed:{type:"integer"},page:{type:"integer",nullable:true},
    noteStepId:{type:"string",nullable:true},launchStepId:{type:"string",nullable:true},scrollStepId:{type:"string",nullable:true}}
});
export const actionPlans=defineLink({
  apiName:"session-action-plans",one:{object:session,metadata:{apiName:"actionPlans"}},
  toMany:{object:actionPlan,metadata:{apiName:"conversation"}},manyForeignKeyProperty:"sessionId"
});
export const searchHit=defineObject({
  apiName:"HomeSearchHit",displayName:"Conversation match",pluralDisplayName:"Conversation matches",
  primaryKeyPropertyApiName:"hitId",titlePropertyApiName:"kind",
  description:"Ephemeral address from an explicit local search. Live title (0), turn or tab title (1-based). No term, excerpt, stored index, permissions or content.",
  properties:{hitId:textField(),sessionId:textField(),kind:textField(),ordinal:{type:"integer"}}
});
export const searchHits=defineLink({
  apiName:"session-search-hits",
  one:{object:session,metadata:{apiName:"searchHits"}},
  toMany:{object:searchHit,metadata:{apiName:"conversation"}},manyForeignKeyProperty:"sessionId"
});
export const sourceAction=defineObject({
  apiName:"HomeSourceAction",displayName:"Source app action",pluralDisplayName:"Source app actions",
  primaryKeyPropertyApiName:"stepId",titlePropertyApiName:"operation",
  description:"Active read, selected page or exact memo, masked inference and independently reviewed app action. The state records the action outcome, not a reusable grant.",
  properties:{stepId:textField(),sessionId:textField(),operation:textField(),state:textField(),appId:textField(),
    readStepId:textField(),inferenceStepId:textField(),resourceId:textField(),browserId:textField(),page:{type:"integer"}}
});
export const sourceActions=defineLink({
  apiName:"session-source-actions",
  one:{object:session,metadata:{apiName:"sourceActions"}},
  toMany:{object:sourceAction,metadata:{apiName:"conversation"}},manyForeignKeyProperty:"sessionId"
});
export const toolProposal = defineObject({
  apiName:"HomeToolProposal",displayName:"App tool proposal",pluralDisplayName:"App tool proposals",
  primaryKeyPropertyApiName:"stepId",titlePropertyApiName:"toolId",
  description:"One provider operation proposed from the session's HomeAppTool catalog. A read proposal cannot launch. A request alone proves neither a delivered page nor a moved screen.",
  properties:{stepId:textField(),sessionId:textField(),appId:textField(),toolId:textField(),state:textField(),
    inferenceStepId:{type:"string",nullable:true},readStepId:{type:"string",nullable:true},browserId:{type:"string",nullable:true}}
});
export const toolProposals=defineLink({
  apiName:"session-tool-proposals",
  one:{object:session,metadata:{apiName:"toolProposals"}},
  toMany:{object:toolProposal,metadata:{apiName:"conversation"}},manyForeignKeyProperty:"sessionId"
});
export const resource = defineObject({
  apiName: "HomeSessionResource",
  displayName: "Session Resource",
  pluralDisplayName: "Session Resources",
  description: "Session-owned tab, file or MCP App result. Only its creator can resolve the handle.",
  primaryKeyPropertyApiName: "resourceId",
  titlePropertyApiName: "title",
  properties: { resourceId: textField(), sessionId: textField(), kind: textField(), title: textField(), source: textField() },
});
export const step = defineObject({
  apiName: "HomeSessionStep",
  displayName: "Session Step",
  pluralDisplayName: "Session Steps",
  description:
    "A local observation, proposal, denial or dispatch. A superseded plan received a reply after navigation and cannot produce actions. Inference evidence stays on the original step. For explicit planner requests during a topic, retainedTopic addresses the zero-based anchor range kept out of the model input. Handoff records a native Home review or delegated planner transfer and never authorizes generation or execution.",
  primaryKeyPropertyApiName: "stepId",
  titlePropertyApiName: "operation",
  properties: { stepId: textField(), sessionId: textField(), operation: textField(), target: textField(), state: textField(), handoff: {type:"string",nullable:true}, retainedTopic:{type:"string",displayName:"Retained Topic",nullable:true} },
});
export const resources = defineLink({
  apiName: "session-resources",
  one: { object: session, metadata: { apiName: "resources" } },
  toMany: { object: resource, metadata: { apiName: "session" } },
  manyForeignKeyProperty: "sessionId",
});
export const steps = defineLink({
  apiName: "session-steps",
  one: { object: session, metadata: { apiName: "steps" } },
  toMany: { object: step, metadata: { apiName: "session" } },
  manyForeignKeyProperty: "sessionId",
});
export const startSession = defineCreateObjectAction({
  objectType: session,
  apiName: "start-session",
  displayName: "Start Session",
  primaryKeyOption: "userInput",
  parameterConfiguration: { sessionId: { required: true, displayName: "sessionId" } },
  excludedProperties: ["state", "lifetime"],
});
export const requestTool = defineCreateObjectAction({
  objectType: step,
  apiName: "request-session-tool",
  displayName: "Request Session Tool",
  primaryKeyOption: "userInput",
  parameterConfiguration: { stepId: { required: true, displayName: "stepId" } },
  excludedProperties: ["state"],
});

// Describes the actual boundary of each session, including unconnected providers.
// No capability row or client-supplied flag grants permission to invoke an operation.
export const capability = defineObject({
  apiName: "HomeSessionCapability",
  displayName: "Session Capability",
  pluralDisplayName: "Session Capabilities",
  description: "A session-scoped route, its provider, current readiness and consent boundary after Android setup.",
  primaryKeyPropertyApiName: "capabilityId",
  titlePropertyApiName: "title",
  properties: {
    capabilityId: textField(), sessionId: textField(), title: textField(), operation: textField(),
    provider: textField(), readiness: textField(), consent: textField(), lifetime: textField(),
  },
});
export const capabilities = defineLink({
  apiName: "session-capabilities",
  one: { object: session, metadata: { apiName: "capabilities" } },
  toMany: { object: capability, metadata: { apiName: "session" } },
  manyForeignKeyProperty: "sessionId",
});

// Metadata is projected only while browsing explicitly saved conversations.
// A saved id identifies a snapshot. It is never a live session or an execution grant.
export const saved = defineObject({
  apiName: "HomeSavedSession", displayName: "Saved session", pluralDisplayName: "Saved sessions",
  description: "A revision of a local Android user's saved conversation. Content remains in the encrypted vault.",
  primaryKeyPropertyApiName: "savedId", titlePropertyApiName: "title",
  properties: {
    savedId: textField(), title: textField(), revision: textField(),
    savedAt: { type: "timestamp" }, updateState: textField(), tabCount: { type: "integer" },
  },
});
export const savedMatch = defineObject({
  apiName:"HomeSavedSearchHit",displayName:"Saved conversation match",pluralDisplayName:"Saved conversation matches",
  primaryKeyPropertyApiName:"hitId",titlePropertyApiName:"kind",
  description:"Address of a title (0), turn or tab (1-based) in a saved revision. Unlocked Android search only. No query, snippet, content or access grant.",
  properties:{hitId:textField(),savedId:textField(),revision:textField(),kind:textField(),ordinal:{type:"integer"}}
});
export const savedMatches = defineLink({
  apiName:"saved-session-matches",
  one:{object:saved,metadata:{apiName:"matches"}},
  toMany:{object:savedMatch,metadata:{apiName:"savedSession"}},manyForeignKeyProperty:"savedId"
});
export const reopened = defineLink({
  apiName: "saved-session-reopens",
  one: { object: saved, metadata: { apiName: "reopenedSessions" } },
  toMany: { object: session, metadata: { apiName: "savedSource" } },
  manyForeignKeyProperty: "savedId",
});

// The destination is a saved conversation. Only Android can sample or schedule.
// Package IDs, version baselines and the report body stay outside SDK projections.
export const watch = defineObject({
  apiName:"HomeLauncherWatch", displayName:"Launcher watch", pluralDisplayName:"Launcher watches",
  primaryKeyPropertyApiName:"watchId", titlePropertyApiName:"status",
  description:"Opt-in Android periodic job, unlocked user only. Separate per-chat opt-in for package events while resident. eventMode off/listening/unavailable. reportSource none/periodic/package-event. Acknowledge one report or revoke by watch ID. No remote inference.",
  properties:{watchId:textField(),savedId:textField(),status:textField(),checkedAt:{type:"timestamp"},
    pendingChanges:{type:"integer"},scope:textField(),eventMode:textField(),reportSource:textField()}
});
export const subscriptions = defineLink({
  apiName:"saved-session-watches",
  one:{object:saved,metadata:{apiName:"watches"}},
  toMany:{object:watch,metadata:{apiName:"destination"}},manyForeignKeyProperty:"savedId"
});

// Public metadata only. Entries never confer permission to read an endpoint.
export const webSource = defineObject({
  apiName:"HomeWebSource",displayName:"Web source",pluralDisplayName:"Web sources",
  primaryKeyPropertyApiName:"service",titlePropertyApiName:"label",
  description:"An HTTPS documentation collection. A fresh Kotoba broker decision is required for every concrete GET.",
  properties:{service:textField(),label:textField(),origin:textField(),prefix:textField(),start:textField(),consent:textField()}
});

export const launchObservation = defineObject({
  apiName:"HomeLaunchObservation", displayName:"Launch observation", pluralDisplayName:"Launch observations",
  description:"A launch in one chat. Evidence is signed-target for a pinned target or signed-screen for an opted-in same-signer screen provider on the requested display. Dispatch alone has no evidence.",
  primaryKeyPropertyApiName:"stepId", titlePropertyApiName:"packageId",
  properties:{stepId:textField(),sessionId:textField(),packageId:textField(),state:textField(),foregroundEvidence:textField()},
});
export const launchObservations = defineLink({
  apiName:"session-launch-observations",
  one:{object:session,metadata:{apiName:"launchObservations"}},
  toMany:{object:launchObservation,metadata:{apiName:"session"}},
  manyForeignKeyProperty:"sessionId",
});

export const screenSequence = defineObject({
  apiName:"HomeScreenSequence",displayName:"Screen sequence",pluralDisplayName:"Screen sequences",
  description:"A signed local scroll task. For follow-ups priorStepId and priorOffset describe the previous observation for the same appTabId and launchStepId. They grant no action and do not predict the new starting position. Only a verified edge observation establishes arrival, including zero moves. Never restore or replay.",
  primaryKeyPropertyApiName:"stepId",titlePropertyApiName:"target",
  properties:{stepId:textField(),sessionId:textField(),target:textField(),direction:textField(),state:textField(),
    priorStepId:{type:"string",nullable:true},priorOffset:{type:"integer",nullable:true},
    stopReason:{type:"string",nullable:true},
    appTabId:{type:"string",nullable:true},launchStepId:{type:"string",nullable:true},
    destination:textField(),edgeVerified:{type:"boolean"},requested:{type:"integer",nullable:true},confirmed:{type:"integer"},startPx:{type:"integer",nullable:true},
    lastPx:{type:"integer",nullable:true},inferenceStepId:textField()}
});
export const screenSequences=defineLink({
  apiName:"session-screen-sequences",
  one:{object:session,metadata:{apiName:"screenSequences"}},
  toMany:{object:screenSequence,metadata:{apiName:"session"}},manyForeignKeyProperty:"sessionId"
});
export const screenMovement=defineObject({
  apiName:"HomeScreenMovement",displayName:"Screen movement",pluralDisplayName:"Screen movements",
  description:"One verified nonzero movement in a live sequence. Preserve completed movements on stop. No screen contents or control grant.",
  primaryKeyPropertyApiName:"movementId",titlePropertyApiName:"movementId",
  properties:{movementId:textField(),sessionId:textField(),stepId:textField(),ordinal:{type:"integer"},
    beforePx:{type:"integer"},afterPx:{type:"integer"},heightPx:{type:"integer"}}
});
export const screenMovements=defineLink({
  apiName:"screen-sequence-movements",
  one:{object:screenSequence,metadata:{apiName:"movements"}},
  toMany:{object:screenMovement,metadata:{apiName:"sequence"}},manyForeignKeyProperty:"stepId"
});
export const screenEffect = defineObject({
  apiName: "HomeScreenEffect",
  displayName: "Screen Effect",
  pluralDisplayName: "Screen Effects",
  description: "Read-back on the visible signed app after one scroll. No screenshot or control grant.",
  primaryKeyPropertyApiName: "stepId",
  titlePropertyApiName: "tool",
  properties: {stepId:textField(),sessionId:textField(),target:textField(),tool:textField(),before:textField(),after:textField(),height:textField()},
});
export const effects = defineLink({
  apiName: "session-screen-effects",
  one: { object: session, metadata: { apiName: "screenEffects" } },
  toMany: { object: screenEffect, metadata: { apiName: "session" } },
  manyForeignKeyProperty: "sessionId",
});

export const contextUse = defineObject({
  apiName: "HomeContextUse", displayName: "Context Use", pluralDisplayName: "Context Uses",
  description: "User selected source for a single answer-only request. An adjacent question and answer selected as two turns have roles question and answer. A topic uses an anchor exchange plus at most the latest reviewed generated exchange in the same chat. Each exchange references a zero-based inclusive turn range. A selected page or file can accompany both exchanges once. sourcePage is one-based when present. rangeStart and rangeEnd bound a zero-based half-open Unicode code point range in the local resource. Other sources have role none. Removing the topic or switching chat clears future selection. Transient metadata, no body or permission.",
  primaryKeyPropertyApiName: "useId", titlePropertyApiName: "kind",
  properties: {useId:textField(),stepId:textField(),sessionId:textField(),slot:textField(),kind:textField(),sourceId:textField(),exchangeRole:{type:"string",displayName:"Exchange Role"},excerpt:textField(),comparison:textField(),
    sourcePage:{type:"integer",nullable:true},rangeStart:{type:"integer",nullable:true},rangeEnd:{type:"integer",nullable:true}},
});
export const citations = defineLink({
  apiName: "session-context-uses",
  one: { object: session, metadata: { apiName: "contextUses" } },
  toMany: { object: contextUse, metadata: { apiName: "session" } },
  manyForeignKeyProperty: "sessionId",
});

const countField=()=>({type:"integer"} as const);
export const reviewSummary=defineObject({
  apiName:"HomeReviewSummary",displayName:"Observed session reviews",pluralDisplayName:"Observed session reviews",
  primaryKeyPropertyApiName:"sessionId",titlePropertyApiName:"sessionId",
  description:"Volatile per-conversation evidence from resolved handoffs, reported generation choices and direct app decisions. Missing relay evidence is unknown, not a denial. Counts are observations only, never grants or an execution result. Excludes settings, external services and system pickers.",
  properties:{sessionId:textField(),homeApproved:countField(),homeDeclined:countField(),delegated:countField(),
    homeUnknown:countField(),generationApproved:countField(),generationDeclined:countField(),generationUnknown:countField(),
    actionApproved:countField(),actionDeclined:countField()}
});
export const sessionReviews=defineLink({
  apiName:"session-review-summaries",
  one:{object:session,metadata:{apiName:"reviewSummaries"}},
  toMany:{object:reviewSummary,metadata:{apiName:"session"}},manyForeignKeyProperty:"sessionId"
});
export const plannerMandate=defineObject({
  apiName:"HomePlannerMandate",displayName:"Local planning role",pluralDisplayName:"Local planning roles",
  description:"Native readback for this live Home conversation only. Allows handing fixed local templates to the verified offline planner. A handoff is not a generation, app operation or grant. No transcript, token or permission is saved.",
  primaryKeyPropertyApiName:"sessionId",titlePropertyApiName:"role",
  properties:{sessionId:textField(),role:textField(),actor:textField(),
    state:textField(),resource:textField(),lifetime:textField(),
    delegatedHandoffs:{type:"integer"},
    setupApproved:{type:"integer",nullable:true,displayName:"Accepted role setups in this binding"},
    setupDeclined:{type:"integer",nullable:true,displayName:"Explicitly declined role setups in this binding"},
    fixedHandoffReview:{type:"string",displayName:"Fixed template handoff review"},
    otherHandoffReview:{type:"string",displayName:"Other handoff review"},
    generationReview:{type:"string",displayName:"Generation review"},toolAuthority:{type:"boolean"}},
});
export const plannerMandates=defineLink({
  apiName:"session-planner-mandates",
  one:{object:session,metadata:{apiName:"plannerMandates"}},
  toMany:{object:plannerMandate,metadata:{apiName:"session"}},
  manyForeignKeyProperty:"sessionId",
});

export const inferenceRoute=defineObject({
  apiName:"HomeInferenceRoute",displayName:"Inference Route",pluralDisplayName:"Inference Routes",
  description:"Signed Android route, read-only model readiness and latest session reply. A networked agent or model package blocks both readiness and questions. Stored bytes and loaded weights cannot prove a generation.",
  primaryKeyPropertyApiName:"sessionId",titlePropertyApiName:"request",
  properties:{sessionId:textField(),itonami:textField(),murakumo:textField(),grant:textField(),store:textField(),request:textField(),lastReply:textField(),lastResult:textField(),
    modelState:textField(),homeCode:textField(),agentCode:textField(),modelCode:textField(),storeCode:textField()},
});
export const inferenceRoutes=defineLink({
  apiName:"session-inference-routes",
  one:{object:session,metadata:{apiName:"inferenceRoutes"}},
  toMany:{object:inferenceRoute,metadata:{apiName:"session"}},
  manyForeignKeyProperty:"sessionId",
});

export const inferenceResult=defineObject({
  apiName:"HomeInferenceResult",displayName:"Inference Result",pluralDisplayName:"Inference Results",
  description:"Session step with a correlated local generation result or fixed reason. No prompts, raw errors or historic guesses.",
  primaryKeyPropertyApiName:"stepId",titlePropertyApiName:"outcome",
  properties:{stepId:textField(),sessionId:textField(),outcome:textField(),model:textField(),engine:textField(),outputTokens:textField()},
});
export const inferenceResults=defineLink({
  apiName:"session-inference-results",
  one:{object:session,metadata:{apiName:"inferenceResults"}},
  toMany:{object:inferenceResult,metadata:{apiName:"session"}},
  manyForeignKeyProperty:"sessionId",
});

export const questionEdit=defineObject({
  apiName:"HomeQuestionEdit",displayName:"Question edit",pluralDisplayName:"Question edits",
  description:"One-based message addresses for the latest recoverable local inference failure per live session. Only the original visible text can be edited in an empty composer. No text, attachments, grants or replay.",
  primaryKeyPropertyApiName:"stepId",titlePropertyApiName:"outcome",
  properties:{stepId:textField(),sessionId:textField(),questionOrdinal:{type:"integer"},resultOrdinal:{type:"integer"},outcome:textField()},
});
export const questionEdits=defineLink({
  apiName:"session-question-edits",
  one:{object:session,metadata:{apiName:"questionEdits"}},
  toMany:{object:questionEdit,metadata:{apiName:"session"}},
  manyForeignKeyProperty:"sessionId",
});

export const pageNote=defineObject({
  apiName:"HomePageNote",displayName:"App page note",pluralDisplayName:"App page notes",
  description:"One reviewed app read, page selection and volatile Markdown note. Completed rows link both resources. No prompt, content or durable grant.",
  primaryKeyPropertyApiName:"stepId",titlePropertyApiName:"packageId",
  properties:{stepId:textField(),sessionId:textField(),packageId:textField(),page:{type:"integer"},state:textField(),
    browserId:{type:"string",nullable:true},fileId:{type:"string",nullable:true}},
});
export const pageNotes=defineLink({
  apiName:"session-page-notes",
  one:{object:session,metadata:{apiName:"pageNotes"}},
  toMany:{object:pageNote,metadata:{apiName:"session"}},
  manyForeignKeyProperty:"sessionId",
});

export const pageReference=defineObject({
  apiName:"HomePageReference",displayName:"Message page reference",pluralDisplayName:"Message page references",
  description:"One-based page of a session-local app document when an answer was posted. No message content, text excerpt, external access or tool permission.",
  primaryKeyPropertyApiName:"referenceId",titlePropertyApiName:"referenceId",
  properties:{referenceId:textField(),sessionId:textField(),resourceId:textField(),page:{type:"integer"}},
});
export const pageReferences=defineLink({
  apiName:"resource-page-references",
  one:{object:resource,metadata:{apiName:"pageReferences"}},
  toMany:{object:pageReference,metadata:{apiName:"resource"}},
  manyForeignKeyProperty:"resourceId",
});

export const foregroundChange = defineObject({
  apiName:"HomeForegroundChange",displayName:"Foreground change",pluralDisplayName:"Foreground changes",
  description:"One local comparison between Home snapshots in a live session. Counts and the resulting note reference only. No app names, calendar details or executable actions.",
  primaryKeyPropertyApiName:"resourceId",titlePropertyApiName:"resourceId",
  properties:{resourceId:textField(),sessionId:textField(),agendaCount:{type:"integer"},appCount:{type:"integer"}},
});
export const foregroundChanges = defineLink({
  apiName:"session-foreground-changes",
  one:{object:session,metadata:{apiName:"foregroundChanges"}},
  toMany:{object:foregroundChange,metadata:{apiName:"session"}},
  manyForeignKeyProperty:"sessionId",
});

export const agendaReview = defineObject({
  apiName:"HomeAgendaReview",displayName:"Agenda review",pluralDisplayName:"Agenda reviews",
  description:"Review of coincident start minutes, linked to a session change note. No event identity, titles, dates, prompt, appointment edits or grant.",
  primaryKeyPropertyApiName:"sourceId",titlePropertyApiName:"sourceId",
  properties:{sourceId:textField(),sessionId:textField(),count:{type:"integer"},status:textField(),
    stepId:{type:"string",nullable:true},draftId:{type:"string",nullable:true}},
});
export const agendaReviews=defineLink({
  apiName:"session-agenda-reviews",
  one:{object:session,metadata:{apiName:"agendaReviews"}},
  toMany:{object:agendaReview,metadata:{apiName:"session"}},
  manyForeignKeyProperty:"sessionId",
});

export const memoOrigin=defineObject({
  apiName:"HomeMemoOrigin",displayName:"Memo origin",pluralDisplayName:"Memo origins",
  description:"The immutable tab and optional one-based app page from which a Markdown file was created. No content or permission.",
  primaryKeyPropertyApiName:"fileId",titlePropertyApiName:"fileId",
  properties:{fileId:textField(),sessionId:textField(),browserId:textField(),page:{type:"integer",nullable:true}},
});
export const memoOrigins=defineLink({
  apiName:"resource-memo-origins",
  one:{object:resource,metadata:{apiName:"memoOrigins"}},
  toMany:{object:memoOrigin,metadata:{apiName:"browser"}},
  manyForeignKeyProperty:"browserId",
});
export const sourceRevision=defineObject({
  apiName:"HomeSourceRevision",displayName:"Source comparison",pluralDisplayName:"Source comparisons",
  description:"Changed content in a later permitted read at the same session address and ordinal. Partial means at least one Web extraction was truncated.",
  primaryKeyPropertyApiName:"browserId",titlePropertyApiName:"browserId",
  properties:{fileId:textField(),sessionId:textField(),browserId:textField(),page:{type:"integer",nullable:true},
    partial:textField(),titleChanged:textField(),bodyChanged:textField()},
});
export const sourceRevisions=defineLink({
  apiName:"memo-source-revisions",
  one:{object:memoOrigin,metadata:{apiName:"comparisons"}},
  toMany:{object:sourceRevision,metadata:{apiName:"memo"}},
  manyForeignKeyProperty:"fileId",
});

export const browserTarget=defineObject({
  apiName:"HomeBrowserTarget",displayName:"Browser target",pluralDisplayName:"Browser targets",
  description:"Selected session browser and optional one-based document page. Web neighbors are local tab IDs. Each restored flag describes its own link from an explicitly saved conversation. Back selects the exact parent and updates the forward branch. No fetch, content or grant.",
  primaryKeyPropertyApiName:"browserId",titlePropertyApiName:"browserId",
  properties:{sessionId:textField(),browserId:textField(),page:{type:"integer",nullable:true},
    previousBrowserId:{type:"string",nullable:true},nextBrowserId:{type:"string",nullable:true},
    previousRestored:{type:"boolean",nullable:true},nextRestored:{type:"boolean",nullable:true}},
});
export const browserTargets=defineLink({
  apiName:"session-browser-targets",
  one:{object:session,metadata:{apiName:"browserTargets"}},
  toMany:{object:browserTarget,metadata:{apiName:"session"}},
  manyForeignKeyProperty:"sessionId",
});
export const appTarget=defineObject({
  apiName:"HomeAppTarget",displayName:"Selected app tab",pluralDisplayName:"Selected app tabs",
  description:"A live conversation tab and its latest launch proposal. Selection alone proves neither visibility nor authorization.",
  primaryKeyPropertyApiName:"resourceId",titlePropertyApiName:"appId",
  properties:{sessionId:textField(),resourceId:textField(),appId:textField(),launchStepId:textField(),state:textField()},
});
export const appTargets=defineLink({
  apiName:"session-app-targets",
  one:{object:session,metadata:{apiName:"appTargets"}},
  toMany:{object:appTarget,metadata:{apiName:"session"}},
  manyForeignKeyProperty:"sessionId",
});
