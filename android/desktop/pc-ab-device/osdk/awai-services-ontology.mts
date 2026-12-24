// Awai Services ontology (awai-services), AWAI-4337: what replaces Google Play Services on Awai OS.
// MeshNode = one unit and what was measured on it. MeshLink = trust between two units. PairingSession = one attempt
// to create that trust. ServiceModule = one module of the system service. The rules are in awai-services.mts.
// A row records a decision or a measurement; it grants nothing and starts nothing.
// Self-contained: only @osdk/maker is imported.
import { defineCreateObjectAction, defineModifyObjectAction, defineObject } from "@osdk/maker";

const string = { type: "string" } as const;
const timestamp = { type: "timestamp" } as const;
const boolean = { type: "boolean" } as const;
const integer = { type: "integer" } as const;

export const meshNode = defineObject({
  apiName: "MeshNode", displayName: "Mesh Node", pluralDisplayName: "Mesh Nodes",
  description: "One unit and the hardware measured on it. A capability with no value was not measured and is never treated as present.",
  primaryKeyPropertyApiName: "nodeId", titlePropertyApiName: "nodeId",
  properties: { nodeId: string, issueKey: string, lan: boolean, ble: boolean, wifiDirect: boolean, wifiAware: boolean, screen: boolean, mic: boolean, speaker: boolean, source: string, measuredAt: timestamp },
});

export const meshLink = defineObject({
  apiName: "MeshLink", displayName: "Mesh Link", pluralDisplayName: "Mesh Links",
  description: "Trust between two units. It exists only after both users approved one pairing session, and either side can revoke it.",
  primaryKeyPropertyApiName: "linkId", titlePropertyApiName: "linkId",
  properties: { linkId: string, nodeA: string, nodeB: string, sessionId: string, transport: string, trust: string, rttMs: integer, createdAt: timestamp, revokedAt: timestamp },
});

export const pairingSession = defineObject({
  apiName: "PairingSession", displayName: "Pairing Session", pluralDisplayName: "Pairing Sessions",
  description: "One pairing attempt. Only the hash of the nonce is stored; codes, keys, account names and addresses are not.",
  primaryKeyPropertyApiName: "sessionId", titlePropertyApiName: "sessionId",
  properties: { sessionId: string, nodeA: string, nodeB: string, transport: string, oobChannel: string, nonceSha256: string, state: string, refusal: string, openedAt: timestamp, expiresAt: timestamp },
});

export const serviceModule = defineObject({
  apiName: "ServiceModule", displayName: "Service Module", pluralDisplayName: "Service Modules",
  description: "One module of Awai Services, the Google API it replaces, what may leave the device, and who receives it.",
  primaryKeyPropertyApiName: "moduleId", titlePropertyApiName: "moduleId",
  properties: { moduleId: string, issueKey: string, replaces: string, aidl: string, recipient: string, dataCategories: string, consent: string, defaultState: string, version: string },
});

export const recordMeshNode = defineCreateObjectAction({ objectType: meshNode, apiName: "record-mesh-node", displayName: "Record mesh node" });
export const recordServiceModule = defineCreateObjectAction({ objectType: serviceModule, apiName: "record-service-module", displayName: "Record service module" });
export const proposePairing = defineCreateObjectAction({ objectType: pairingSession, apiName: "propose-pairing", displayName: "Propose pairing" });
export const confirmPairing = defineCreateObjectAction({ objectType: meshLink, apiName: "confirm-pairing", displayName: "Confirm pairing" });
export const revokeLink = defineModifyObjectAction({ objectType: meshLink, apiName: "revoke-link", displayName: "Revoke link" });
