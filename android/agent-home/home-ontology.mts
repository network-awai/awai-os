// Awai Home on-device ontology (awai-home), AWAI-4357 under AWAI-4355 (12/12 release).
//
// What the agent home shows, as OSDK objects: the agents the device can talk to, the launchable apps,
// this device's own state and the local agenda. Every object comes from the AwaiHost bridge snapshot on
// the device itself (src/engine.ts); nothing here is fetched from a server. A value the device did not
// report is the string "unknown", never false or 0, so tri-state values are strings.
//
// Self-contained: only @osdk/maker is imported.
import { defineObject } from "@osdk/maker";

const string = { type: "string" } as const;
const timestamp = { type: "timestamp" } as const;

/** Tri-state for anything the host may not report. */
export const TRI = ["true", "false", "unknown"] as const;

export const agent = defineObject({
  apiName: "HomeAgent",
  displayName: "Agent",
  pluralDisplayName: "Agents",
  description: "An agent the user can talk to from Home, and the app that hosts it.",
  primaryKeyPropertyApiName: "agentId",
  titlePropertyApiName: "displayName",
  properties: {
    agentId: string,
    displayName: string,
    /** Package of the app that hosts the agent. */
    appId: string,
    provider: string,
    /** ready | not-installed */
    availability: string,
    /** What the agent last did, when the host reports it; "unknown" otherwise. */
    activity: string,
  },
});

export const app = defineObject({
  apiName: "HomeApp",
  displayName: "App",
  pluralDisplayName: "Apps",
  description: "A launchable app on this device, as listed by the host.",
  primaryKeyPropertyApiName: "appId",
  titlePropertyApiName: "label",
  properties: {
    appId: string,
    label: string,
    /** data: URL of the launcher icon, or "" */
    icon: string,
    /** agent | app */
    role: string,
    /** "true" when Android has paused (suspended) the app: it cannot open until it is unpaused. "unknown" when the host does not say. */
    paused: string,
  },
});

export const device = defineObject({
  apiName: "HomeDevice",
  displayName: "Device",
  pluralDisplayName: "Devices",
  description: "This device's own state as the host reports it.",
  primaryKeyPropertyApiName: "deviceId",
  titlePropertyApiName: "deviceId",
  properties: {
    deviceId: string,
    platform: string,
    locale: string,
    isPC: string,
    isDefaultHome: string,
    hasEthernet: string,
    hasWifi: string,
    /** persistent | temporary | unknown */
    storageKind: string,
    motionReduced: string,
    /** Android 24-hour time setting (DateFormat.is24HourFormat): true | false | unknown (AWAI-4358 D24) */
    is24Hour: string,
  },
});

export const agendaEvent = defineObject({
  apiName: "HomeAgendaEvent",
  displayName: "Agenda Event",
  pluralDisplayName: "Agenda Events",
  description: "A local agenda entry the host shares with Home.",
  primaryKeyPropertyApiName: "eventId",
  titlePropertyApiName: "title",
  properties: { eventId: string, title: string, at: timestamp },
});
