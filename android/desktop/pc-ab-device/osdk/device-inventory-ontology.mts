// Device inventory ontology (AWAI-3379): the owned devices reachable from the Lab LAN, the owned LAN and Comet Q,
// read without changing them. Serial numbers are stored only as sha256. No personal data, screen content,
// network names or credentials are stored. Nothing here approves or starts anything.
// Self-contained: only @osdk/maker is imported.
import { defineCreateObjectAction, defineObject } from "@osdk/maker";

const string = { type: "string" } as const;
const timestamp = { type: "timestamp" } as const;
const integer = { type: "integer" } as const;
const boolean = { type: "boolean" } as const;

export const deviceInventory = defineObject({
  apiName: "DeviceInventory", displayName: "Device Inventory", pluralDisplayName: "Device Inventories",
  description: "One owned device or host, how it was reached, and whether its identity is complete enough for device acceptance.",
  primaryKeyPropertyApiName: "deviceId", titlePropertyApiName: "deviceId",
  properties: {
    deviceId: string, kind: string, model: string, serialSha256: string, abi: string, os: string, build: string,
    imageSha256: string, pageSize: integer, route: string, address: string, reachable: boolean, acceptance: string,
    issueKey: string, note: string, lastSeenAt: timestamp,
  },
});

export const recordDeviceInventory = defineCreateObjectAction({ objectType: deviceInventory, apiName: "record-device-inventory", displayName: "Record device inventory" });
