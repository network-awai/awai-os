// Awai Home on-device ontology (awai-home), AWAI-4357 under AWAI-4355 (12/12 release).
//
// What the agent home shows, as OSDK objects: the agents the device can talk to, the launchable apps,
// this device's own state and the local agenda. Every object comes from the AwaiHost bridge snapshot on
// the device itself (src/engine.ts); nothing here is fetched from a server. A value the device did not
// report is the string "unknown", never false or 0, so tri-state values are strings.
//
// Self-contained: only @osdk/maker is imported.
import { defineObject } from "@osdk/maker";

// Maker adds display metadata in place. Give every property its own descriptor.
const textField = () => ({ type: "string" } as const);
const timeField = () => ({ type: "timestamp" } as const);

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
    agentId: textField(),
    displayName: textField(),
    /** Package of the app that hosts the agent. */
    appId: textField(),
    provider: textField(),
    /** ready | not-installed */
    availability: textField(),
    /** What the agent last did, when the host reports it; "unknown" otherwise. */
    activity: textField(),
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
    appId: textField(),
    label: textField(),
    /** data: URL of the launcher icon, or "" */
    icon: textField(),
    /** agent | app */
    role: textField(),
    /** "true" when Android has paused (suspended) the app: it cannot open until it is unpaused. "unknown" when the host does not say. */
    paused: textField(),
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
    deviceId: textField(),
    platform: textField(),
    locale: textField(),
    isPC: textField(),
    isDefaultHome: textField(),
    hasEthernet: textField(),
    hasWifi: textField(),
    /** persistent | temporary | unknown */
    storageKind: textField(),
    motionReduced: textField(),
    /** Android 24-hour time setting (DateFormat.is24HourFormat): true | false | unknown (AWAI-4358 D24) */
    is24Hour: textField(),
  },
});

export const agendaEvent = defineObject({
  apiName: "HomeAgendaEvent",
  displayName: "Agenda Event",
  pluralDisplayName: "Agenda Events",
  description: "A local agenda entry the host shares with Home.",
  primaryKeyPropertyApiName: "eventId",
  titlePropertyApiName: "title",
  properties: { eventId: textField(), title: textField(), at: timeField() },
});
