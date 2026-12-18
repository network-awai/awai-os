// AWAI-4309 §2 (AwaiSpec 8aa8b9d5): canonical dotted noun.verb operation names
// and fixed, time-bounded legacy entry translation map for Itonami.
// Legacy hyphenated names are NEVER listed in app-descriptor.json or runtime
// descriptors; callers using a legacy name are translated at broker entry and
// routed strictly through the identical authorization and consent path.
// Unknown operation names are rejected fail-closed.

export const CANONICAL_OPERATION_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

// Explicit sunset date for legacy hyphenated verb-noun entry compatibility.
export const LEGACY_OPERATION_SUNSET = "2027-03-31T23:59:59Z";
const LEGACY_OPERATION_SUNSET_MS = Date.parse(LEGACY_OPERATION_SUNSET);

export const LEGACY_OPERATION_ALIASES = Object.freeze({
  "itonami-bot-chat/itonami-muse-conversation/send-message": "message.send",
  "itonami-bot-chat/itonami-muse-conversation/read-history": "history.read",
  "itonami-bot-chat/itonami-muse-conversation/list-sessions": "session.list",
  "itonami-bot-chat/itonami-muse-conversation/create-session": "session.create",
  "itonami-bot-chat/itonami-muse-conversation/list-bots": "bot.list",
  "itonami-bot-chat/itonami-muse-conversation/record-local-image": "image.record",
  "itonami-bot-voice/itonami-muse-conversation/converse-3min-12turns": "voice.converse",
  "itonami-mail-aliases/itonami-agent-mail/list-alias": "alias.list",
  "itonami-mail-aliases/itonami-agent-mail/issue-alias": "alias.issue",
  "itonami-mail-aliases/itonami-agent-mail/stop-alias": "alias.stop",
  "itonami-mail-aliases/itonami-agent-identity/status-identity": "identity.status",
  "itonami-mail-aliases/itonami-agent-identity/recover-identity": "identity.recover",
  "awai-egov/e-gov-law-api/read-statute": "statute.read",
  "awai-link/awai-relay/await-phone-approval": "link.approval.await",
  "awai-link/awai-relay/deliver-approval": "link.approval.deliver",
  "awai-handover/awai-relay/await-handover-approval": "handover.approval.await",
  "awai-handover/awai-relay/deliver-handover-envelope": "handover.envelope.deliver",
  "awai-trust/human-passport-onchain/read-score": "score.read",
  "awai-wallet/optimism-public-rpc/read-eth-balance": "balance.read",
  "awai-support/awai-support-devnet-desk/prepare-support": "support.prepare",
  "awai-support/awai-support-devnet-desk/send-support": "support.send",
  "awai-support/awai-support-devnet-desk/read-support-receipt": "support.receipt.read",
  "awai-compute/awai-compute-devnet-desk/prepare-compute": "compute.prepare",
  "awai-compute/awai-compute-devnet-desk/run-compute": "compute.run",
  "awai-compute/awai-compute-devnet-desk/read-work-receipt": "compute.receipt.read",
});

export function normalizeOperationSelector(selector, nowMs = Date.now()) {
  if (!selector || typeof selector !== "object" || Array.isArray(selector)) return selector;
  const { capability, service, operation } = selector;
  if (typeof capability !== "string" || typeof service !== "string" || typeof operation !== "string") {
    return selector;
  }
  if (nowMs <= LEGACY_OPERATION_SUNSET_MS) {
    const key = `${capability}/${service}/${operation}`;
    if (Object.hasOwn(LEGACY_OPERATION_ALIASES, key)) {
      return { ...selector, operation: LEGACY_OPERATION_ALIASES[key] };
    }
  }
  return selector;
}
