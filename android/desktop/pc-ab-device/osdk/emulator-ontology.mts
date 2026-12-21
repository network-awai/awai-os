// Awai OS test environments ontology (awai-test-environments), AWAI-4413.
// One row per emulator considered, with its computed place for each job (emulators.mts), and one row per reading
// of how far an environment is from the PC. Nothing here approves or starts anything.
// Self-contained: only @osdk/maker is imported.
import { defineCreateObjectAction, defineObject } from "@osdk/maker";

const string = { type: "string" } as const;
const timestamp = { type: "timestamp" } as const;
const double = { type: "double" } as const;
const boolean = { type: "boolean" } as const;
const integer = { type: "integer" } as const;

export const testEnvironment = defineObject({
  apiName: "TestEnvironment", displayName: "Test Environment", pluralDisplayName: "Test Environments",
  description: "An emulator or virtual machine considered for testing Awai OS, and its place for each job.",
  primaryKeyPropertyApiName: "environmentId", titlePropertyApiName: "name",
  properties: { environmentId: string, name: string, hostId: string, issueKey: string, uiPlace: string, pcImagePlace: string, basis: string, nextStep: string, recordedAt: timestamp },
});

export const fidelityReading = defineObject({
  apiName: "FidelityReading", displayName: "Fidelity Reading", pluralDisplayName: "Fidelity Readings",
  description: "How many of the compared facts differ between a test environment and the PC, read over adb at one time.",
  primaryKeyPropertyApiName: "readingId", titlePropertyApiName: "readingId",
  properties: { readingId: string, environmentId: string, differing: integer, compared: integer, differ: string, measuredAt: timestamp, source: string },
});

export const vmRun = defineObject({
  apiName: "VmRun", displayName: "VM Run", pluralDisplayName: "VM Runs",
  description: "One measured start of a test environment: how fast it started and drew, or why it did not start.",
  primaryKeyPropertyApiName: "runId", titlePropertyApiName: "runId",
  properties: { runId: string, envId: string, issueKey: string, vmm: string, gpuMode: string, at: timestamp, ok: boolean, note: string, launchSeconds: double, frameMs50: double, frameMs95: double, jankyPercent: double, frames: integer, settingsStartMs: integer, homeStartMs: integer, android: string, webview: string, abi: string },
});

export const testPolicy = defineObject({
  apiName: "TestPolicy", displayName: "Test Policy", pluralDisplayName: "Test Policies",
  description: "The environment decided for one job, who decided it, and what may run elsewhere.",
  primaryKeyPropertyApiName: "policyId", titlePropertyApiName: "policyId",
  properties: { policyId: string, role: string, environmentId: string, issueKey: string, decidedBy: string, decidedAt: timestamp, scope: string, exceptions: string },
});

export const recordTestEnvironment = defineCreateObjectAction({ objectType: testEnvironment, apiName: "record-test-environment", displayName: "Record test environment" });
export const recordFidelityReading = defineCreateObjectAction({ objectType: fidelityReading, apiName: "record-fidelity-reading", displayName: "Record fidelity reading" });
export const recordVmRun = defineCreateObjectAction({ objectType: vmRun, apiName: "record-vm-run", displayName: "Record VM run" });
export const recordTestPolicy = defineCreateObjectAction({ objectType: testPolicy, apiName: "record-test-policy", displayName: "Record test policy" });
