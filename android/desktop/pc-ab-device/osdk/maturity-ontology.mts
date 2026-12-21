// Awai OS maturity ontology (awai-os-maturity), AWAI-4356 under AWAI-4355 (12/12 release).
//
// One map of what is measured about the OS and what runs on it: releases and units (adb probes), the
// components on a unit (home, setup wizard, standard apps, agent access), Itonami app maturity (signal
// probes), Itonami bots (the hourly ledger), the Murakumo inference pool, OSDK blockers and route edges.
// maturity.mts is the loader. A value that was not measured is the string "unknown", never 0 or false, so
// tri-state and possibly-missing values are strings.
//
// Self-contained: only @osdk/maker is imported.
import { defineCreateObjectAction, defineLink, defineObject } from "@osdk/maker";

const string = { type: "string" } as const;
const timestamp = { type: "timestamp" } as const;
const long = { type: "long" } as const;
const double = { type: "double" } as const;
const boolean = { type: "boolean" } as const;

/** Tri-state for anything that may not have been measured. */
export const TRI = ["true", "false", "unknown"] as const;

/** Maturity levels for an Itonami app, from its OSDK signal probe (6 signals). */
export const APP_LEVELS = ["M1", "M2", "M3", "M4"] as const;

export const osRelease = defineObject({
  apiName: "OsRelease",
  displayName: "OS Release",
  pluralDisplayName: "OS Releases",
  description: "An Awai OS build (ro.build.version.incremental), as seen on a unit or planned by a route.",
  primaryKeyPropertyApiName: "releaseId",
  titlePropertyApiName: "releaseId",
  properties: { releaseId: string, buildId: string, product: string, buildType: string, firstSeenAt: timestamp },
});

export const unit = defineObject({
  apiName: "Unit",
  displayName: "Unit",
  pluralDisplayName: "Units",
  description: "A device running Awai OS, as measured over adb at one time.",
  primaryKeyPropertyApiName: "unitId",
  titlePropertyApiName: "unitId",
  properties: {
    unitId: string,
    serial: string,
    releaseId: string,
    /** green | yellow | orange | red | unknown */
    avbState: string,
    /** locked | unlocked | unknown */
    deviceState: string,
    slot: string,
    /** The activity that resolves for MAIN/HOME. */
    homeActivity: string,
    setupComplete: string,
    deviceProvisioned: string,
    /** How the agent reached it, for example "adb 10.10.10.98:5555 via gad (until reboot)". */
    adbChannel: string,
    measuredAt: timestamp,
    source: string,
  },
});

export const osComponent = defineObject({
  apiName: "OsComponent",
  displayName: "OS Component",
  pluralDisplayName: "OS Components",
  description: "A package on a unit: home, setup wizard, standard app, agent access, launcher.",
  primaryKeyPropertyApiName: "componentId",
  titlePropertyApiName: "packageName",
  properties: {
    componentId: string,
    unitId: string,
    packageName: string,
    /** home | setup-wizard | standard-app | agent-access | launcher | other */
    role: string,
    versionCode: string,
    codePath: string,
    sha256: string,
    /** The APK's SHA-256 against the release receipt: TRI. */
    digestMatchesReceipt: string,
    /** Reached its launcher activity with a live pid, no crash and no ANR: TRI. */
    launchOk: string,
    measuredAt: timestamp,
  },
});

export const app = defineObject({
  apiName: "App",
  displayName: "Itonami App",
  pluralDisplayName: "Itonami Apps",
  description: "An Itonami app track and its OSDK maturity from the signal probe.",
  primaryKeyPropertyApiName: "appId",
  titlePropertyApiName: "appId",
  properties: {
    appId: string,
    repo: string,
    commit: string,
    signalsTrue: long,
    signalsTotal: long,
    level: string,
    /** JSON list of the signals that are false. */
    missing: string,
    probedAt: timestamp,
  },
});

export const bot = defineObject({
  apiName: "Bot",
  displayName: "Itonami Bot",
  pluralDisplayName: "Itonami Bots",
  description: "An Itonami bot's work counts from one hourly cycle.",
  primaryKeyPropertyApiName: "botId",
  titlePropertyApiName: "botId",
  properties: {
    botId: string,
    tier: string,
    inProgress: long,
    waiting: long,
    needsYou: long,
    planned: long,
    totalActive: long,
    probeOk: string,
    cycleId: string,
    observedAt: timestamp,
  },
});

export const inferenceNode = defineObject({
  apiName: "InferenceNode",
  displayName: "Inference Node",
  pluralDisplayName: "Inference Nodes",
  description: "A Murakumo inference node expected in a pool, and whether the closed router saw it ready.",
  primaryKeyPropertyApiName: "nodeId",
  titlePropertyApiName: "nodeId",
  properties: { nodeId: string, pool: string, ready: string, observedAt: timestamp, cycleId: string },
});

export const inferenceMetric = defineObject({
  apiName: "InferenceMetric",
  displayName: "Inference Metric",
  pluralDisplayName: "Inference Metrics",
  description: "One measured value of the Murakumo pool or gateway (queue depth, 503 retries, public readiness).",
  primaryKeyPropertyApiName: "metricId",
  titlePropertyApiName: "name",
  properties: { metricId: string, pool: string, name: string, value: string, observedAt: timestamp, cycleId: string },
});

export const maturityAssessment = defineObject({
  apiName: "MaturityAssessment",
  displayName: "Maturity Assessment",
  pluralDisplayName: "Maturity Assessments",
  description: "A rolled-up score for one subject (os, apps, bots, inference) with how it was computed.",
  primaryKeyPropertyApiName: "assessmentId",
  titlePropertyApiName: "subject",
  properties: {
    assessmentId: string,
    subject: string,
    /** 0..1 or "unknown". */
    score: string,
    summary: string,
    /** How the score was computed, in words. */
    basis: string,
    measuredAt: timestamp,
  },
});

export const blocker = defineObject({
  apiName: "Blocker",
  displayName: "Blocker",
  pluralDisplayName: "Blockers",
  description: "An OSDK blocker (blockers-7735hs.json): a metric, its threshold and the latest measurement.",
  primaryKeyPropertyApiName: "blockerId",
  titlePropertyApiName: "blockerId",
  properties: {
    blockerId: string,
    issueKey: string,
    metric: string,
    comparator: string,
    threshold: double,
    measured: string,
    /** TRI: the measurement meets the threshold. */
    cleared: string,
    measuredAt: string,
  },
});

export const routeEdge = defineObject({
  apiName: "RouteEdge",
  displayName: "Route Edge",
  pluralDisplayName: "Route Edges",
  description: "An action in an OSDK route graph (route-*.json) with its cost, owner need and state.",
  primaryKeyPropertyApiName: "edgeId",
  titlePropertyApiName: "edgeId",
  properties: {
    edgeId: string,
    routeId: string,
    fromState: string,
    toState: string,
    label: string,
    costHours: double,
    needsOwner: boolean,
    state: string,
    /** TRI: on the route's current Dijkstra path. */
    onPlan: string,
  },
});

const meta = (apiName: string, displayName: string) =>
  ({ apiName, displayName, pluralDisplayName: displayName, visibility: "NORMAL" }) as const;

export const unitComponents = defineLink({
  apiName: "unit-components",
  one: { object: unit, metadata: meta("unit", "Unit") },
  toMany: { object: osComponent, metadata: meta("components", "Components") },
  manyForeignKeyProperty: "unitId",
} as never);

export const releaseUnits = defineLink({
  apiName: "release-units",
  one: { object: osRelease, metadata: meta("release", "Release") },
  toMany: { object: unit, metadata: meta("units", "Units") },
  manyForeignKeyProperty: "releaseId",
} as never);

export const recordUnit = defineCreateObjectAction({
  objectType: unit, apiName: "record-unit", displayName: "Record Unit",
  description: "Record one adb measurement of a unit.", primaryKeyOption: "userInput",
});
export const recordOsComponent = defineCreateObjectAction({
  objectType: osComponent, apiName: "record-os-component", displayName: "Record OS Component",
  description: "Record one package measured on a unit.", primaryKeyOption: "userInput",
});
export const recordMaturityAssessment = defineCreateObjectAction({
  objectType: maturityAssessment, apiName: "record-maturity-assessment", displayName: "Record Maturity Assessment",
  description: "Record a rolled-up maturity score with its basis.", primaryKeyOption: "userInput",
});

// ---------- OSDK coverage (item 1336, codex:osdk-coverage) ----------
// osdk-coverage.mts is the read-only Function; `node maturity.mts osdk-coverage` emits these objects.

/** The areas OSDK coverage is measured in; each one's denominator is AREA_BASIS in osdk-coverage.mts. */
export const OSDK_COVERAGE_AREAS = ["decisions-gates", "build-rc", "signing", "ota-publish", "device-ops", "script-wrapping"] as const;

export const osdkCoverageArea = defineObject({
  apiName: "OsdkCoverageArea",
  displayName: "OSDK Coverage Area",
  pluralDisplayName: "OSDK Coverage Areas",
  description: "Share of one development area reachable solely through an OSDK Action or Function, measured from the source tree.",
  primaryKeyPropertyApiName: "coverageId",
  titlePropertyApiName: "area",
  properties: {
    coverageId: string,
    /** One of OSDK_COVERAGE_AREAS. */
    area: string,
    covered: long,
    denominator: long,
    /** 0..1 or "unknown" (empty denominator). */
    ratio: string,
    target: double,
    /** What the denominator counts, in words. */
    basis: string,
    commit: string,
    measuredAt: timestamp,
  },
});

export const osdkCoverageItem = defineObject({
  apiName: "OsdkCoverageItem",
  displayName: "OSDK Coverage Item",
  pluralDisplayName: "OSDK Coverage Items",
  description: "A script, runbook step or CI gate command that is not yet reachable solely through an OSDK Action or Function.",
  primaryKeyPropertyApiName: "itemId",
  titlePropertyApiName: "path",
  properties: {
    itemId: string,
    area: string,
    /** script | doc-step | ci-step */
    kind: string,
    path: string,
    line: long,
    text: string,
    covered: boolean,
    reason: string,
    measuredAt: timestamp,
  },
});

export const recordOsdkCoverageArea = defineCreateObjectAction({
  objectType: osdkCoverageArea, apiName: "record-osdk-coverage-area", displayName: "Record OSDK Coverage Area",
  description: "Record one measured OSDK coverage area with its denominator basis.", primaryKeyOption: "userInput",
});
