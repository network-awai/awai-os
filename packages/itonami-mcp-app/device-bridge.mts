// Standard-13 device-bridge contract (AWAI-4598, Bot item 1442, Phase 1).
//
// Ground truth from live MCP qualification 1401b (item 1401b, 2026-12-21) is
// 0/13 device-backed. This module records that honestly and fails closed.
// It grants no authority, performs no device I/O and holds no secrets
// (ADR-0093). A binding becomes usable only with a fresh, digest-bound,
// same-signer receipt verified by the caller under VALIDATE_ONLY ->
// VALIDATE_AND_EXECUTE. Partial projections never classify as device-backed.

export type DeviceDataSource = "device-backed" | "pilot-local" | "unconfigured";

export type DeviceStorageShape =
  | "awai.shell.host.v1"
  | "ontology-journal"
  | "ontology-records"
  | "provider-projection";

export type DeviceBridgeCoverage = "none" | "partial-projection-only" | "full-journal";

export interface DeviceBridgeDescriptor {
  readonly appId: string;
  readonly prefix: string;
  readonly owningRepo: string;
  readonly storageShape: DeviceStorageShape;
  readonly storageKey: string;
  readonly bridgeStatePath: string;
  readonly coverage: DeviceBridgeCoverage;
  readonly providerAuthority?: string;
  readonly migrationStep: string;
}

export interface DeviceBridgeBinding {
  readonly appId: string;
  readonly authority: string;
  readonly signerSha256: string;
  readonly receiptDigest: string;
  readonly verifiedAt: string;
  readonly expiresAt: string;
  readonly coverage: DeviceBridgeCoverage;
}

export interface DeviceBridgeGuard {
  readonly mode: "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE";
  readonly consent: boolean;
  readonly egress: "off" | "on";
  readonly callerVerified: boolean;
}

export interface DeviceBridgeStatus {
  readonly appId: string;
  readonly dataSource: DeviceDataSource;
  readonly storageShape: DeviceStorageShape;
  readonly storageKey: string;
  readonly coverage: DeviceBridgeCoverage;
  readonly binding: "verified" | "partial-projection-only" | "absent" | "invalid";
  readonly reasons: readonly string[];
}

export type DeviceBridgeReadResult =
  | { readonly ok: true; readonly status: DeviceBridgeStatus; readonly data: unknown }
  | { readonly ok: false; readonly status: DeviceBridgeStatus; readonly code: string };

const SHA256 = /^[0-9a-f]{64}$/;

export const STANDARD_APPS: readonly DeviceBridgeDescriptor[] = Object.freeze([
  { appId: "network.awai.shashin", prefix: "shashin", owningRepo: "network-awai/app-shashin", storageShape: "ontology-records", storageKey: "network.awai.shashin (AwaiShell host storage; key to confirm in app build)", bridgeStatePath: "<data dir>/network.awai.shashin/operations-state.json", coverage: "none", migrationStep: "Add signature-protected full-journal provider or Awai Shell host IPC, then bind with a same-signer receipt. Host-local operations-state.json stays pilot-local until then." },
  { appId: "network.awai.renrakusaki", prefix: "renrakusaki", owningRepo: "network-awai/app-renrakusaki", storageShape: "ontology-journal", storageKey: "network.awai.renrakusaki.ontology.v1", bridgeStatePath: "in-memory LocalOsdkEngine (mcp.v1 key)", coverage: "none", migrationStep: "Expose the device LocalOsdkEngine journal through a signature-protected provider or host IPC with revision CAS, then bind with a verified receipt." },
  { appId: "network.awai.burauza", prefix: "burauza", owningRepo: "network-awai/app-burauza", storageShape: "ontology-records", storageKey: "network.awai.burauza:ontology-react", bridgeStatePath: "<data dir>/network.awai.burauza/operations-state.json", coverage: "none", migrationStep: "Bridge the snapshot schema awai.ontology.snapshot.v1 through a signature-protected provider or host IPC with revision CAS, then bind." },
  { appId: "network.awai.memo", prefix: "memo", owningRepo: "network-awai/app-memo", storageShape: "ontology-journal", storageKey: "network.awai.memo:ontology-journal", bridgeStatePath: "in-memory createMemoEngine()", coverage: "none", migrationStep: "Load and CAS-write the device ontology-journal through a signature-protected provider or host IPC, then bind with a verified receipt." },
  { appId: "network.awai.ongaku", prefix: "ongaku", owningRepo: "network-awai/app-ongaku", storageShape: "ontology-journal", storageKey: "network.awai.ongaku:ontology-journal", bridgeStatePath: "in-memory createOngakuEngine()", coverage: "none", migrationStep: "Load and CAS-write the device ontology-journal through a signature-protected provider or host IPC, then bind with a verified receipt." },
  { appId: "network.awai.yotei", prefix: "yotei", owningRepo: "network-awai/app-yotei", storageShape: "awai.shell.host.v1", storageKey: "awai.shell.host.v1:network.itonami.yotei", bridgeStatePath: "<data dir>/network.itonami.yotei/operations-state.json (YOTEI_STATE override)", coverage: "partial-projection-only", providerAuthority: "network.itonami.yotei.agenda", migrationStep: "AgendaProvider exposes only projected events from SharedPreferences agenda. Extend to a full-journal provider (or host IPC) with revision CAS before claiming device-backed." },
  { appId: "network.awai.chosei", prefix: "chosei", owningRepo: "network-awai/app-chosei", storageShape: "ontology-journal", storageKey: "network.awai.chosei:ontology-journal", bridgeStatePath: "<data dir>/network.awai.chosei/operations-state.json", coverage: "none", migrationStep: "Bridge the device journal (schema awai.ontology-journal.v1) through a signature-protected provider or host IPC with revision CAS, then bind." },
  { appId: "network.awai.bunsho", prefix: "bunsho", owningRepo: "cloud-itonami/app-itonami-bunsho", storageShape: "ontology-journal", storageKey: "network.awai.bunsho:ontology-journal", bridgeStatePath: "in-memory createBunshoEngine()", coverage: "none", migrationStep: "Load and CAS-write the device ontology-journal through a signature-protected provider or host IPC, then bind with a verified receipt." },
  { appId: "network.awai.otegami", prefix: "otegami", owningRepo: "network-awai/app-otegami", storageShape: "ontology-journal", storageKey: "network.awai.otegami.ontology.v1", bridgeStatePath: "in-memory LocalOsdkEngine (mcp.v1 key)", coverage: "none", migrationStep: "Expose the device LocalOsdkEngine journal through a signature-protected provider or host IPC with revision CAS, then bind." },
  { appId: "network.awai.hozon", prefix: "hozon", owningRepo: "network-awai/app-hozon", storageShape: "awai.shell.host.v1", storageKey: "awai.shell.host.v1 via AwaiShell host storage (src/osdk/mcpHost)", bridgeStatePath: "<data dir>/network.awai.hozon/operations-state.json", coverage: "none", migrationStep: "Bridge AwaiShell host storage through a signature-protected provider or host IPC with revision CAS, then bind. Signed APK exists but is not a data binding." },
  { appId: "network.awai.yoro", prefix: "yoro", owningRepo: "network-awai/app-yoro", storageShape: "ontology-journal", storageKey: "network.awai.yoro:ontology-journal", bridgeStatePath: "in-memory createYoroEngine()", coverage: "none", migrationStep: "Load and CAS-write the device ontology-journal through a signature-protected provider or host IPC, then bind with a verified receipt." },
  { appId: "network.awai.fairu", prefix: "fairu", owningRepo: "network-awai/app-fairu", storageShape: "awai.shell.host.v1", storageKey: "awai.shell.host.v1 envelope over awai.ontology.records.v1 (host-supplied records)", bridgeStatePath: "in-memory DomainOsdkRuntime (empty envelope)", coverage: "none", migrationStep: "Supply host records through a signature-protected provider or host IPC with revision CAS, then bind. Empty envelope is not device data." },
  { appId: "network.awai.kensaku", prefix: "kensaku", owningRepo: "network-awai/app-kensaku", storageShape: "ontology-journal", storageKey: "network.awai.kensaku:ontology", bridgeStatePath: "in-memory LocalOsdkEngine (mcp.v1 key; no get_state tool)", coverage: "none", migrationStep: "Bridge the device journal through a signature-protected provider or host IPC with revision CAS and add a get_state-equivalent read, then bind." },
] as const);

export const deviceBridgeManifest = Object.freeze({
  schema: "awai.device-bridge-manifest.v1",
  issue: "AWAI-4598",
  parent: "AWAI-4389",
  botItem: 1442,
  groundTruth: "0/13 device-backed (item 1401b, 2026-12-21)",
  apps: STANDARD_APPS,
}) as const;

const byAppId = new Map(STANDARD_APPS.map((entry) => [entry.appId, entry]));
export const descriptorFor = (appId: string): DeviceBridgeDescriptor | undefined => byAppId.get(appId);

function bindingProblems(descriptor: DeviceBridgeDescriptor, binding: DeviceBridgeBinding | undefined, now: string): string[] {
  if (!binding) return ["binding-absent"];
  const problems: string[] = [];
  if (binding.appId !== descriptor.appId) problems.push("binding-app-mismatch");
  if (!SHA256.test(binding.signerSha256)) problems.push("binding-signer-digest-invalid");
  if (!SHA256.test(binding.receiptDigest)) problems.push("binding-receipt-digest-invalid");
  const verified = Date.parse(binding.verifiedAt);
  const expires = Date.parse(binding.expiresAt);
  const at = Date.parse(now);
  if (!Number.isFinite(verified) || !Number.isFinite(expires) || !Number.isFinite(at)) problems.push("binding-time-invalid");
  else {
    if (verified > at) problems.push("binding-from-future");
    if (expires <= at) problems.push("binding-expired");
    if (expires <= verified) problems.push("binding-window-invalid");
  }
  if (binding.coverage !== "full-journal") problems.push("coverage-not-full-journal");
  if (!binding.authority.trim()) problems.push("binding-authority-missing");
  return problems;
}

export function classifyAppDataSource(appId: string, binding?: DeviceBridgeBinding, now: string = new Date().toISOString()): DeviceBridgeStatus {
  const descriptor = byAppId.get(appId);
  if (!descriptor) {
    return { appId, dataSource: "unconfigured", storageShape: "ontology-journal", storageKey: "unknown", coverage: "none", binding: "invalid", reasons: ["unknown-app"] };
  }
  const problems = bindingProblems(descriptor, binding, now);
  const verified = problems.length === 0;
  const partial = descriptor.coverage === "partial-projection-only";
  let dataSource: DeviceDataSource = "unconfigured";
  if (verified) dataSource = "device-backed";
  else if (descriptor.bridgeStatePath.startsWith("<data dir>")) dataSource = "pilot-local";
  return {
    appId,
    dataSource,
    storageShape: descriptor.storageShape,
    storageKey: descriptor.storageKey,
    coverage: descriptor.coverage,
    binding: verified ? "verified" : partial && binding ? "partial-projection-only" : binding ? "invalid" : "absent",
    reasons: verified ? ["verified-binding"] : problems,
  };
}

export function guardDeviceBridgeRead(
  appId: string,
  binding: DeviceBridgeBinding | undefined,
  guard: DeviceBridgeGuard,
  now: string = new Date().toISOString(),
): DeviceBridgeReadResult {
  const status = classifyAppDataSource(appId, binding, now);
  if (!guard.callerVerified) return { ok: false, status, code: "caller-unverified" };
  if (status.dataSource !== "device-backed") return { ok: false, status, code: "no-verified-device-binding" };
  return { ok: true, status, data: null };
}

export function guardDeviceBridgeWrite(
  appId: string,
  binding: DeviceBridgeBinding | undefined,
  guard: DeviceBridgeGuard,
  now: string = new Date().toISOString(),
): { readonly ok: boolean; readonly code: string; readonly status: DeviceBridgeStatus } {
  const status = classifyAppDataSource(appId, binding, now);
  if (!guard.callerVerified) return { ok: false, code: "caller-unverified", status };
  if (guard.mode !== "VALIDATE_AND_EXECUTE") return { ok: false, code: "validate-only-cannot-write", status };
  if (guard.egress !== "off") return { ok: false, code: "egress-must-be-off", status };
  if (!guard.consent) return { ok: false, code: "consent-required", status };
  if (status.dataSource !== "device-backed") return { ok: false, code: "no-verified-device-binding", status };
  return { ok: true, code: "allowed", status };
}

export function bridgeStatusForTool(appId: string, binding?: DeviceBridgeBinding, now?: string): DeviceBridgeStatus {
  return classifyAppDataSource(appId, binding, now);
}

// ---------------------------------------------------------------------------
// AWAI-4599 Phase 2: shared Tauri v3 bridge plugin bindings.
//
// A binding counts only when it is a full-journal binding whose authority
// is the per-app ${applicationId}.bridge provider (or the Phase 1
// partial authority explicitly rejected below), whose signer SHA-256 and
// receipt digest are well-formed, whose receipt is fresh and non-expired,
// and whose caller verified under VALIDATE_ONLY -> VALIDATE_AND_EXECUTE.
// The checked-in standard-13 manifest stays honestly at 0/13 device-backed
// until real APKs are built, installed and verified on gad; nothing here
// performs device I/O or grants authority by itself.

export const BRIDGE_PLUGIN_SCHEMA = "awai.bridge.v1" as const;

export interface VerifiedProviderCandidate {
  readonly appId: string;
  readonly authority: string;
  readonly signerSha256: string;
  readonly receiptDigest: string;
  readonly verifiedAt: string;
  readonly expiresAt: string;
  readonly coverage: DeviceBridgeCoverage;
  readonly coverageSchema: string;
  readonly receiptSchema: string;
  readonly validateReceiptDigest: string;
  readonly signerMatchesApp: boolean;
}

export type ProviderBindingVerdict =
  | { readonly ok: true; readonly binding: DeviceBridgeBinding; readonly status: DeviceBridgeStatus }
  | { readonly ok: false; readonly code: string; readonly reasons: readonly string[]; readonly status: DeviceBridgeStatus };

function expectedBridgeAuthority(appId: string): string {
  return `${appId}.bridge`;
}

/**
 * Verify a candidate provider binding for one standard app. Accepts ONLY
 * a full-journal binding with matching signer SHA-256, a fresh
 * non-expired receipt digest, the awai.bridge.v1 coverage schema and a
 * VALIDATE_ONLY -> VALIDATE_AND_EXECUTE receipt chain. Partial projections
 * (for example Yotei AgendaProvider), foreign authorities, stale or
 * malformed receipts, and signer mismatches all fail closed.
 */
export function verifyProviderBinding(
  candidate: VerifiedProviderCandidate | undefined,
  now: string = new Date().toISOString(),
): ProviderBindingVerdict {
  const appId = candidate?.appId ?? "unknown";
  const descriptor = byAppId.get(appId);
  const reject = (code: string, reasons: string[]): ProviderBindingVerdict => ({
    ok: false,
    code,
    reasons,
    status: classifyAppDataSource(appId, undefined, now),
  });
  if (!candidate) return reject("binding-absent", ["binding-absent"]);
  if (!descriptor) return reject("unknown-app", ["unknown-app"]);
  const reasons: string[] = [];
  if (candidate.coverage !== "full-journal") reasons.push("coverage-not-full-journal");
  if (candidate.authority !== expectedBridgeAuthority(candidate.appId)) {
    reasons.push("authority-not-app-bridge");
  }
  if (candidate.coverageSchema !== BRIDGE_PLUGIN_SCHEMA) reasons.push("coverage-schema-mismatch");
  if (candidate.receiptSchema !== BRIDGE_PLUGIN_SCHEMA) reasons.push("receipt-schema-mismatch");
  if (!SHA256.test(candidate.signerSha256)) reasons.push("binding-signer-digest-invalid");
  if (!SHA256.test(candidate.receiptDigest)) reasons.push("binding-receipt-digest-invalid");
  if (!SHA256.test(candidate.validateReceiptDigest)) reasons.push("validate-receipt-digest-invalid");
  if (candidate.signerMatchesApp !== true) reasons.push("signer-mismatch");
  const verified = Date.parse(candidate.verifiedAt);
  const expires = Date.parse(candidate.expiresAt);
  const at = Date.parse(now);
  if (!Number.isFinite(verified) || !Number.isFinite(expires) || !Number.isFinite(at)) {
    reasons.push("binding-time-invalid");
  } else {
    if (verified > at) reasons.push("binding-from-future");
    if (expires <= at) reasons.push("binding-expired");
    if (expires <= verified) reasons.push("binding-window-invalid");
  }
  if (reasons.length > 0) return reject("provider-binding-rejected", reasons);
  const binding: DeviceBridgeBinding = {
    appId: candidate.appId,
    authority: candidate.authority,
    signerSha256: candidate.signerSha256,
    receiptDigest: candidate.receiptDigest,
    verifiedAt: candidate.verifiedAt,
    expiresAt: candidate.expiresAt,
    coverage: "full-journal",
  };
  const status = classifyAppDataSource(candidate.appId, binding, now);
  if (status.dataSource !== "device-backed") {
    return { ok: false, code: "provider-binding-rejected", reasons: status.reasons, status };
  }
  return { ok: true, binding, status };
}

/**
 * Bind a verified provider candidate. Returns the DeviceBridgeBinding only
 * when verifyProviderBinding accepts AND the guard allows execution
 * (VALIDATE_AND_EXECUTE, consent, egress-off, caller verified). A
 * VALIDATE_ONLY verdict can be recorded but never bound for writes.
 */
export function bindVerifiedProvider(
  candidate: VerifiedProviderCandidate | undefined,
  guard: DeviceBridgeGuard,
  now: string = new Date().toISOString(),
): { readonly ok: boolean; readonly code: string; readonly binding: DeviceBridgeBinding | null; readonly status: DeviceBridgeStatus } {
  const verdict = verifyProviderBinding(candidate, now);
  if (!verdict.ok) {
    return { ok: false, code: verdict.code, binding: null, status: verdict.status };
  }
  const write = guardDeviceBridgeWrite(candidate!.appId, verdict.binding, guard, now);
  if (!write.ok) {
    return { ok: false, code: write.code, binding: null, status: write.status };
  }
  return { ok: true, code: "allowed", binding: verdict.binding, status: write.status };
}
