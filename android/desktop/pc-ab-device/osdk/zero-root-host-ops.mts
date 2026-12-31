/**
 * Zero-root host operations guard and Rule 38 HumanStep registry (AWAI-5046 / AWAI-4831, Bot Item #1773).
 *
 * Aligned with network-awai/network-awai-apex#682 (`ontology/otehon/zero-root-host-ops.mts`)
 * and canonical west-manifest Rule 38 (`evaluateOwnedHostPrivilegeOp`).
 * Proposal/assessment only (`Data != Authority`).
 *
 * Node built-ins only; zero literal workstation home paths or private IPv4 addresses (ADR-0093).
 */

export const ZERO_ROOT_CONTRACT_SCHEMA = "awai.zero-root-host-ops.v1" as const;
export const ZERO_ROOT_CONTRACT_DIGEST =
  "sha256:0983aa045fdffaa3c3d1165cd3111a0026d8e1322acb661a101fca869fb31eeb" as const;
export const ZERO_ROOT_CANONICAL_RULE = 38 as const;
export const ZERO_ROOT_CANONICAL_EVALUATOR = "evaluateOwnedHostPrivilegeOp" as const;
export const ZERO_ROOT_SCOPE = "codex:AWAI-5046-p1c" as const;
export const ZERO_ROOT_PARENT_SCOPE = "codex:AWAI-4831" as const;
export const GAD_NON_ROOT_USER = "gad" as const;
export const GAD_NON_ROOT_UID = 1000 as const;
export const GAD_NON_ROOT_SSH = "gad@gad" as const;

export type RootOnlyHostOpId =
  | "pxe-hosts-rewrite"
  | "hosted-root-mount-and-kvm"
  | "root-owned-adb-socket-disconnect"
  | "ext4-tune2fs-reserve"
  | "runner-kvm-udev-rule"
  | "live-viewer-system-slice-migration";

export type HostPrivilegeCompletionSignalKind =
  | "dhcp-lease"
  | "fleet-server-event"
  | "adb-mdns"
  | "adb-device"
  | "pxe-tftp"
  | "comet-frame";

export interface HostPrivilegeHumanStep {
  readonly stepId: string;
  readonly instruction: string;
  readonly precondition: string;
  readonly completionSignalKind: HostPrivilegeCompletionSignalKind;
  readonly completionSignalMatch: string;
  readonly doNot: string;
  readonly doNotUntil: HostPrivilegeCompletionSignalKind;
  readonly restoresControl: string;
}

export interface RootOnlyOperationSpec {
  readonly opId: RootOnlyHostOpId;
  readonly rule: typeof ZERO_ROOT_CANONICAL_RULE;
  readonly evaluator: typeof ZERO_ROOT_CANONICAL_EVALUATOR;
  readonly tier: "tier-2-owner-only";
  readonly requiresOwner: true;
  readonly summary: string;
  readonly humanStep: HostPrivilegeHumanStep;
}

export interface RootOnlyGuardReceipt {
  readonly ok: false;
  readonly schema: "awai.zero-root-owner-gate.v1";
  readonly decision: "requires-owner-gate";
  readonly requiresOwner: true;
  readonly rule: typeof ZERO_ROOT_CANONICAL_RULE;
  readonly evaluator: typeof ZERO_ROOT_CANONICAL_EVALUATOR;
  readonly contractDigest: typeof ZERO_ROOT_CONTRACT_DIGEST;
  readonly operationId: RootOnlyHostOpId;
  readonly proposalOnly: true;
  readonly grantsAuthority: false;
  readonly dataEqualsAuthority: false;
  readonly humanStep: HostPrivilegeHumanStep;
  readonly context: Record<string, string>;
}

export const ROOT_ONLY_HOST_OPERATIONS: Readonly<Record<RootOnlyHostOpId, RootOnlyOperationSpec>> = Object.freeze({
  "pxe-hosts-rewrite": Object.freeze({
    opId: "pxe-hosts-rewrite",
    rule: ZERO_ROOT_CANONICAL_RULE,
    evaluator: ZERO_ROOT_CANONICAL_EVALUATOR,
    tier: "tier-2-owner-only",
    requiresOwner: true,
    summary: "Rewriting /srv/awai-fleet-pxe/pxe.hosts and sending SIGHUP to root-owned fleet dnsmasq requires owner privilege",
    humanStep: Object.freeze({
      stepId: "zero-root.pxe-hosts-rewrite",
      instruction: "Owner updates the single target unit entry in /srv/awai-fleet-pxe/pxe.hosts (with .bak timestamp backup) and sends SIGHUP to fleet dnsmasq",
      precondition: "Verified DeviceActionRun VALIDATE_AND_EXECUTE receipt and matching wired MAC in fleet inventory",
      completionSignalKind: "fleet-server-event",
      completionSignalMatch: "pxe-hosts-updated",
      doNot: "Do not reboot or PXE-boot the target 7735HS unit",
      doNotUntil: "fleet-server-event",
      restoresControl: "pxe",
    }),
  }),
  "hosted-root-mount-and-kvm": Object.freeze({
    opId: "hosted-root-mount-and-kvm",
    rule: ZERO_ROOT_CANONICAL_RULE,
    evaluator: ZERO_ROOT_CANONICAL_EVALUATOR,
    tier: "tier-2-owner-only",
    requiresOwner: true,
    summary: "Transient hosted steps requiring uid=0 (kernel mount, overlayfs, qemu-nbd, umount, or system.slice systemd-run) are isolated as owner-only",
    humanStep: Object.freeze({
      stepId: "zero-root.hosted-root-mount-and-kvm",
      instruction: "Owner executes the validated hosted mount/overlay/qemu-nbd step with reviewed privilege and verifies clean unmount after completion",
      precondition: "Validated FleetOperation or BuildActionRun digest and confirmed zero protected path overlap",
      completionSignalKind: "fleet-server-event",
      completionSignalMatch: "hosted-root-step-done",
      doNot: "Do not run arbitrary root shell commands or touch protected host mounts/services",
      doNotUntil: "fleet-server-event",
      restoresControl: "none",
    }),
  }),
  "root-owned-adb-socket-disconnect": Object.freeze({
    opId: "root-owned-adb-socket-disconnect",
    rule: ZERO_ROOT_CANONICAL_RULE,
    evaluator: ZERO_ROOT_CANONICAL_EVALUATOR,
    tier: "tier-2-owner-only",
    requiresOwner: true,
    summary: "Disconnecting a dead vsock address from a uid=0-owned private adb socket in /dev/shm cannot run as uid=1000 gad",
    humanStep: Object.freeze({
      stepId: "zero-root.root-owned-adb-socket-disconnect",
      instruction: "Owner disconnects the confirmed offline vsock address from the uid=0-owned private adb socket in /dev/shm",
      precondition: "Socket confirmed offline and zero host processes reference the target guest CID",
      completionSignalKind: "adb-device",
      completionSignalMatch: "vsock-offline-disconnected",
      doNot: "Do not touch the shared tcp:5037 adb server or any running crosvm VM",
      doNotUntil: "adb-device",
      restoresControl: "none",
    }),
  }),
  "ext4-tune2fs-reserve": Object.freeze({
    opId: "ext4-tune2fs-reserve",
    rule: ZERO_ROOT_CANONICAL_RULE,
    evaluator: ZERO_ROOT_CANONICAL_EVALUATOR,
    tier: "tier-2-owner-only",
    requiresOwner: true,
    summary: "Adjusting ext4 reserved block percentage via tune2fs requires root block-device write access and stays owner-only",
    humanStep: Object.freeze({
      stepId: "zero-root.ext4-tune2fs-reserve",
      instruction: "Owner reviews the target block device and executes tune2fs -m <percent> with recorded rollback block count",
      precondition: "Confirmed ext4 volume free space below target and verified tune2fs rollback command",
      completionSignalKind: "fleet-server-event",
      completionSignalMatch: "tune2fs-reserve-updated",
      doNot: "Do not modify mounted filesystem reserves without recording the prior reserved block count",
      doNotUntil: "fleet-server-event",
      restoresControl: "none",
    }),
  }),
  "runner-kvm-udev-rule": Object.freeze({
    opId: "runner-kvm-udev-rule",
    rule: ZERO_ROOT_CANONICAL_RULE,
    evaluator: ZERO_ROOT_CANONICAL_EVALUATOR,
    tier: "tier-2-owner-only",
    requiresOwner: true,
    summary: "Installing /etc/udev/rules.d/99-kvm4all.rules via sudo is restricted to ephemeral GitHub runners; gad already has kvm group membership",
    humanStep: Object.freeze({
      stepId: "zero-root.runner-kvm-udev-rule",
      instruction: "Run runner-kvm-access only on an ephemeral GitHub-hosted runner, or have the owner grant kvm group membership on a new bare-metal host",
      precondition: "Target host is confirmed not to be an owned gad host and lacks kvm group access",
      completionSignalKind: "fleet-server-event",
      completionSignalMatch: "kvm-device-accessible",
      doNot: "Do not write /etc/udev rules or reload udevadm on owned gad hosts via agents",
      doNotUntil: "fleet-server-event",
      restoresControl: "none",
    }),
  }),
  "live-viewer-system-slice-migration": Object.freeze({
    opId: "live-viewer-system-slice-migration",
    rule: ZERO_ROOT_CANONICAL_RULE,
    evaluator: ZERO_ROOT_CANONICAL_EVALUATOR,
    tier: "tier-2-owner-only",
    requiresOwner: true,
    summary: "Migrating awai-cid43-recovery.service and :18497 live viewer out of system.slice into user@1000 requires coordinated owner cutover (read-only in P1-C)",
    humanStep: Object.freeze({
      stepId: "zero-root.live-viewer-system-slice-migration",
      instruction: "Owner schedules maintenance window to move awai-os-live-viewer.mts from system.slice/awai-cid43-recovery.service to lingering systemd --user (user@1000) with rollback plan",
      precondition: "Read-only :18497/status.json healthy and zero active Cuttlefish QA verification runs",
      completionSignalKind: "comet-frame",
      completionSignalMatch: "viewer-18497-ok-user-slice",
      doNot: "Do not restart crosvm, awai-cid43-recovery.service, or :18497 automatically during P1-C",
      doNotUntil: "comet-frame",
      restoresControl: "none",
    }),
  }),
});

export function isRootSshTarget(raw: string): boolean {
  const s = raw.trim();
  if (!s) return false;
  if (/^root@/i.test(s)) return true;
  if (/(?:^|\s)-l\s*root(?:\s|$)/i.test(s)) return true;
  if (/(?:^|\s)-o\s*user\s*=\s*root(?:\s|$)/i.test(s)) return true;
  if (/^user\s*=\s*root$/i.test(s)) return true;
  return false;
}

export function assertNonRootSshTarget(raw: string): string {
  const s = raw.trim();
  if (!s) {
    throw new Error("ROOT_SSH_FORBIDDEN: empty SSH target (AWAI-4831 Rule 38 requires explicit non-root gad@gad)");
  }
  if (/[\u0000-\u001f\u007f]/.test(s) || (/\s/.test(s) && !isRootSshTarget(s))) {
    throw new Error(`ROOT_SSH_FORBIDDEN: invalid SSH target '${s}' (AWAI-4831 Rule 38)`);
  }
  if (isRootSshTarget(s)) {
    throw new Error(`ROOT_SSH_FORBIDDEN: refusing root SSH target '${s}' (AWAI-4831 Rule 38; use ${GAD_NON_ROOT_SSH})`);
  }
  return s;
}

export function resolveGadSshTarget(raw?: string, gadInventoryIp?: string): string {
  if (raw === undefined || raw.trim() === "" || raw.trim() === GAD_NON_ROOT_USER) {
    return GAD_NON_ROOT_SSH;
  }
  const checked = assertNonRootSshTarget(raw);
  if (gadInventoryIp && checked === gadInventoryIp.trim()) {
    return `${GAD_NON_ROOT_USER}@${checked}`;
  }
  return checked;
}

export function buildRootOnlyHumanStep(
  opId: RootOnlyHostOpId,
  context: Record<string, string> = {},
): RootOnlyGuardReceipt {
  const spec = ROOT_ONLY_HOST_OPERATIONS[opId];
  return {
    ok: false,
    schema: "awai.zero-root-owner-gate.v1",
    decision: "requires-owner-gate",
    requiresOwner: true,
    rule: ZERO_ROOT_CANONICAL_RULE,
    evaluator: ZERO_ROOT_CANONICAL_EVALUATOR,
    contractDigest: ZERO_ROOT_CONTRACT_DIGEST,
    operationId: opId,
    proposalOnly: true,
    grantsAuthority: false,
    dataEqualsAuthority: false,
    humanStep: spec.humanStep,
    context,
  };
}

export function assertNonRootHostedCall(
  program: string,
  input: Record<string, unknown>,
  pxeProgram: string,
  hostedProgram: string,
): void {
  if (program === pxeProgram) {
    const receipt = buildRootOnlyHumanStep("pxe-hosts-rewrite", {
      unitId: String(input.unitId ?? ""),
    });
    throw new Error(`ROOT_PRIVILEGE_REQUIRES_OWNER: ${JSON.stringify(receipt)}`);
  }
  if (program === hostedProgram && input.user === "root") {
    const receipt = buildRootOnlyHumanStep("hosted-root-mount-and-kvm", {
      unit: String(input.unit ?? ""),
    });
    throw new Error(`ROOT_PRIVILEGE_REQUIRES_OWNER: ${JSON.stringify(receipt)}`);
  }
}
