export type SemanticEffect = "read" | "write" | "irreversible";
export type ConfirmMode = "none" | "card" | "card+reauth";
export type ActorKind = "human" | "agent";

export const MAX_TITLE_LENGTH = 160;
export const MAX_EPOCH_MS = 8640000000000000;

export interface SemanticOperationSpec {
  readonly opId: string;
  readonly nounVerb: string;
  readonly summaryJa: string;
  readonly actionApiName: string;
  readonly targetObjectApiName: string;
  readonly effect: SemanticEffect;
  readonly reversible: boolean;
  readonly confirmMode: ConfirmMode;
  readonly supportsDryRun: boolean;
  readonly requiresActorKind: boolean;
  readonly allowedActors: readonly ActorKind[];
  readonly screens: readonly string[];
}

export const YOTEI_SEMANTIC_OPERATIONS = [
  {
    opId: "network-awai/yotei/yotei.event.save",
    nounVerb: "yotei.event.save",
    summaryJa: "ローカル予定を検証のうえ保存または更新する",
    actionApiName: "save-calendar-event",
    targetObjectApiName: "CalendarEvent",
    effect: "write",
    reversible: true,
    confirmMode: "none",
    supportsDryRun: true,
    requiresActorKind: true,
    allowedActors: ["human", "agent"],
    screens: ["yotei.agenda"],
  },
  {
    opId: "network-awai/yotei/yotei.proposal.create",
    nounVerb: "yotei.proposal.create",
    summaryJa: "確認待ちの予定変更案を作成する",
    actionApiName: "propose-schedule-change",
    targetObjectApiName: "ScheduleProposal",
    effect: "write",
    reversible: true,
    confirmMode: "none",
    supportsDryRun: true,
    requiresActorKind: true,
    allowedActors: ["human", "agent"],
    screens: ["yotei.proposals"],
  },
  {
    opId: "network-awai/yotei/yotei.proposal.confirm",
    nounVerb: "yotei.proposal.confirm",
    summaryJa: "予定変更案を利用者の確認カードで確定または却下する",
    actionApiName: "confirm-schedule-proposal",
    targetObjectApiName: "ScheduleProposal",
    effect: "irreversible",
    reversible: false,
    confirmMode: "card",
    supportsDryRun: true,
    requiresActorKind: true,
    allowedActors: ["human"],
    screens: ["yotei.proposals"],
  },
  {
    opId: "network-awai/yotei/yotei.reminder.set",
    nounVerb: "yotei.reminder.set",
    summaryJa: "予定の事前通知ルールを設定する",
    actionApiName: "set-reminder-rule",
    targetObjectApiName: "ReminderRule",
    effect: "write",
    reversible: true,
    confirmMode: "none",
    supportsDryRun: true,
    requiresActorKind: true,
    allowedActors: ["human", "agent"],
    screens: ["yotei.agenda"],
  },
] as const satisfies readonly SemanticOperationSpec[];

export type YoteiNounVerb = (typeof YOTEI_SEMANTIC_OPERATIONS)[number]["nounVerb"];

export const YOTEI_SCREENS = [
  {
    screenId: "network-awai/yotei/yotei.agenda",
    screenKey: "yotei.agenda",
    primaryObjectApiName: "CalendarEvent",
    statusKey: "screen/status" as const,
    supportedOps: ["yotei.event.save", "yotei.reminder.set"] as const,
    paginationCursorSupported: true,
    zeroNetworkSafe: true,
    i18nLocaleDefault: "ja" as const,
    honestDisclosureRequired: true,
  },
  {
    screenId: "network-awai/yotei/yotei.proposals",
    screenKey: "yotei.proposals",
    primaryObjectApiName: "ScheduleProposal",
    statusKey: "screen/status" as const,
    supportedOps: ["yotei.proposal.create", "yotei.proposal.confirm"] as const,
    paginationCursorSupported: true,
    zeroNetworkSafe: true,
    i18nLocaleDefault: "ja" as const,
    honestDisclosureRequired: true,
  },
] as const;

export type YoteiScreenKey = (typeof YOTEI_SCREENS)[number]["screenKey"];

export interface SemanticGuardInput {
  nounVerb: YoteiNounVerb;
  actorKind: ActorKind;
  cardConfirmed?: boolean;
  fields: Readonly<Record<string, string | number | boolean>>;
}

export function validateYoteiOperation(input: SemanticGuardInput): SemanticOperationSpec {
  const spec = YOTEI_SEMANTIC_OPERATIONS.find((candidate) => candidate.nounVerb === input.nounVerb);
  if (!spec) {
    throw new Error(`UNKNOWN_SEMANTIC_OPERATION: ${input.nounVerb}`);
  }
  if (!spec.allowedActors.includes(input.actorKind as never)) {
    throw new Error(`APPROVAL_HUMAN_ONLY: ${spec.nounVerb} rejects actorKind=${input.actorKind}`);
  }
  if (spec.confirmMode !== "none" && !input.cardConfirmed) {
    throw new Error(`APPROVAL_CARD_REQUIRED: ${spec.nounVerb} requires ${spec.confirmMode} confirmation`);
  }

  if (spec.nounVerb === "yotei.event.save") {
    const title = String(input.fields.title ?? "").trim();
    if (!title || title.length > MAX_TITLE_LENGTH) {
      throw new Error("YOTEI_INVALID_TITLE");
    }
    const ms = Date.parse(String(input.fields.scheduledAt ?? ""));
    if (!Number.isSafeInteger(ms) || ms <= 0 || ms > MAX_EPOCH_MS) {
      throw new Error("YOTEI_INVALID_TIMESTAMP");
    }
    const dur = Number(input.fields.durationMinutes);
    if (!Number.isInteger(dur) || dur <= 0) {
      throw new Error("YOTEI_INVALID_DURATION");
    }
  }

  if (spec.nounVerb === "yotei.reminder.set") {
    const lead = Number(input.fields.leadMinutes);
    if (!Number.isInteger(lead) || lead <= 0) {
      throw new Error("YOTEI_INVALID_LEAD_MINUTES");
    }
  }

  return spec;
}

export interface YoteiScreenProjection<T> {
  screenKey: YoteiScreenKey;
  "screen/status": "ready" | "empty";
  locale: "ja";
  honestDisclosure: string;
  pagination: {
    cursor: string | null;
    nextCursor: string | null;
    pageSize: number;
    totalCount: number;
  };
  items: T[];
  operations: readonly SemanticOperationSpec[];
}

export function projectYoteiScreen<T>(options: {
  screenKey: YoteiScreenKey;
  records: readonly T[];
  cursor?: string | null;
  pageSize?: number;
  connectedToYataverse: boolean;
}): YoteiScreenProjection<T> {
  const screen = YOTEI_SCREENS.find((s) => s.screenKey === options.screenKey);
  if (!screen) {
    throw new Error(`UNKNOWN_SCREEN: ${options.screenKey}`);
  }
  const pageSize = Math.max(1, Math.min(50, options.pageSize ?? 10));
  const offset = options.cursor ? Number.parseInt(options.cursor, 10) : 0;
  const safeOffset = Number.isFinite(offset) && offset >= 0 ? offset : 0;
  const items = options.records.slice(safeOffset, safeOffset + pageSize);
  const nextOffset = safeOffset + items.length;
  const nextCursor = nextOffset < options.records.length ? String(nextOffset) : null;
  const supported = new Set<string>(screen.supportedOps);

  return {
    screenKey: options.screenKey,
    "screen/status": options.records.length > 0 ? "ready" : "empty",
    locale: "ja",
    honestDisclosure: options.connectedToYataverse
      ? "ローカル Yataverse OSDK loopback へ接続済みです。予定提案の確定は人間のみ実行できます。"
      : "端末内ローカル予定データを表示しています（外部ネットワーク送信なし）。",
    pagination: {
      cursor: options.cursor ?? null,
      nextCursor,
      pageSize,
      totalCount: options.records.length,
    },
    items,
    operations: YOTEI_SEMANTIC_OPERATIONS.filter((op) => supported.has(op.nounVerb)),
  };
}
