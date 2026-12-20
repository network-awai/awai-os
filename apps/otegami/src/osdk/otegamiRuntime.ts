// Otegami on-device ontology runtime: the repo's user ontology (osdk/user-model.mts), Functions
// (osdk/functions.mts) and generated metadata, served to the app OSDK client by LocalOntologyEngine.
import { QUERY_IMPLS } from "../../osdk/functions.mts";
import { recipientSetDigest } from "../../osdk/oac-kit.mts";
import { USER_MODEL } from "../../osdk/user-model.mts";
import metadata from "../../osdk/ontology-metadata.json";
import { ContentStore, sha256Hex } from "./contentStore.ts";
import { LocalOntologyEngine, type StorageLike } from "./localOntologyEngine.ts";

export const STORAGE_KEY = "network.awai.otegami.ontology.v1";
export const CONTENT_PREFIX = "network.awai.otegami.content.";

/** Everyday Japanese for the oac-kit / user-model failure codes the UI can hit. */
const MESSAGES: Record<string, string> = {
  CONSENT_REQUIRED: "送る前に、送信への同意が必要です。",
  CONSENT_NOT_FOUND: "送信の同意が見つかりません。もう一度送ってください。",
  CONSENT_NOT_ACTIVE: "この同意はもう使えません。もう一度送ってください。",
  CONSENT_SCOPE_MISMATCH: "同意した操作と違います。もう一度送ってください。",
  CONSENT_EXPIRED: "同意の期限が切れました。もう一度送ってください。",
  CONSENT_RECIPIENT_MISMATCH: "同意した宛先と、いまの宛先が違います。",
  CONSENT_NO_RECIPIENTS: "宛先がありません。",
  CONSENT_ALREADY_EXPIRED: "同意の期限が過去になっています。",
  NO_RECIPIENTS: "宛先を入れてください。",
  TOO_MANY_RECIPIENTS: "宛先が多すぎます。",
  MISSING_SUBJECT: "件名を入れてください。",
  DRAFT_HAS_NO_THREAD: "下書きの会話が見つかりません。",
  DRAFT_NOT_EDITING: "この下書きはもう送信済みか、破棄されています。",
  DRAFT_ALREADY_SENT: "送信済みの下書きは削除できません。",
  NOT_A_REPLY: "返信先のメールがありません。",
  DRAFT_IS_A_REPLY: "この下書きは返信です。",
  FORWARD_SOURCE_REQUIRED: "転送するメールが見つかりません。",
  MAILBOX_INACTIVE: "このメールボックスは止まっています。設定で使えるようにしてください。",
  HAS_DEPENDENTS: "メールが残っているので、メールボックスを削除できません。",
  SYSTEM_LABEL_IMMUTABLE: "最初からあるラベルは変えられません。",
  SYSTEM_LABEL_RESERVED: "そのラベルは作れません。",
  DUPLICATE_LABEL_NAME: "同じ名前のラベルがもうあります。",
  NOT_IN_INBOX: "受信トレイにないメールです。",
  ALREADY_TRASHED: "もうゴミ箱にあります。",
  ALREADY_IN_INBOX: "もう受信トレイにあります。",
  NOT_TRASHED: "完全に削除できるのはゴミ箱の中だけです。",
  ATTACHMENT_TARGET: "添付先が正しくありません。",
  ATTACHMENT_ON_SENT_MESSAGE: "送信後のメールには添付できません。",
  ATTACHMENT_SIZE: "添付できるのは 25 MB までです。",
  ATTACHMENT_FILENAME: "ファイル名に / や \\ は使えません。",
  ATTACHMENT_LOCKED: "送受信済みの添付ファイルは変えられません。",
  FILTER_NEEDS_CRITERION: "フィルタの条件を 1 つ以上入れてください。",
  FILTER_NEEDS_ACTION: "フィルタでする操作を 1 つ以上選んでください。",
  FORMAT_VIOLATION: "入力の形式が正しくありません（メールアドレスなど）。",
  MISSING_REQUIRED: "必要な項目が入っていません。",
  OBJECT_NOT_FOUND: "対象が見つかりません。",
  DUPLICATE_PRIMARY_KEY: "同じものがもうあります。",
  CROSS_MAILBOX_REFERENCE: "別のメールボックスのものは使えません。",
  DANGLING_REFERENCE: "参照先が見つかりません。",
  GREEN_CROSS_EGRESS_FORBIDDEN: "外部への送信はこの端末では止められています。",
  ADR_0093_FORBIDDEN_KEY: "秘密情報は保存できません。",
  ADR_0093_SECRET_PATTERN: "秘密情報のような文字列は保存できません。",
  GFTD_ACCESS_FORBIDDEN: "その宛先は使えません。",
};

/** A new message has no conversation until it is sent (the thread is created right before sending). */
export const NO_THREAD_YET = "まだ会話がありません。";

export function explainFailure(failure: string): string {
  const code = failure.split(/[:\s(]/, 1)[0];
  if (code === "MISSING_REQUIRED" && failure.includes('"threadId"')) return NO_THREAD_YET;
  return MESSAGES[code] ?? `操作できませんでした（${code}）。`;
}

export interface OtegamiRuntime {
  readonly engine: LocalOntologyEngine;
  readonly content: ContentStore;
}

export function createOtegamiRuntime(storage: StorageLike, clock?: () => string): OtegamiRuntime {
  const engine = new LocalOntologyEngine({
    model: USER_MODEL,
    queries: QUERY_IMPLS,
    metadata: metadata as never,
    storageKey: STORAGE_KEY,
    storage,
    hostObjectTypes: ["PrivateMailEnvelope"],
    clock,
    explain: explainFailure,
  });
  return { engine, content: new ContentStore(storage, CONTENT_PREFIX) };
}

export const SYSTEM_LABELS = [
  { labelId: "label-important", name: "重要" },
  { labelId: "label-social", name: "ソーシャル" },
  { labelId: "label-promotions", name: "プロモーション" },
  { labelId: "label-updates", name: "新着情報" },
] as const;

/**
 * Host provisioning of a mailbox and its system labels. On Awai OS the host admits the mailbox
 * binding (register-mail-binding in osdk/runtime.mts); the UI never writes MailBinding itself.
 */
export function provisionMailbox(runtime: OtegamiRuntime, address: string, now = new Date().toISOString()): string {
  const bindingId = `mailbox-${sha256Hex(new TextEncoder().encode(address.toLowerCase())).slice(0, 16)}`;
  runtime.engine.hostWrite("MailBinding", bindingId, {
    bindingId,
    aliasAddress: address,
    holderDid: `did:key:awai-local-${bindingId}`,
    credentialKeyFingerprint: "0".repeat(64),
    isActive: true,
    egressPermitted: false,
    dryRunVerified: true,
    executionMode: "VALIDATE_AND_EXECUTE",
    status: "registered",
    boundAt: now,
  });
  for (const l of SYSTEM_LABELS) {
    runtime.engine.hostWrite("Label", l.labelId, {
      labelId: l.labelId,
      mailboxId: bindingId,
      name: l.name,
      kind: "system",
      visibility: "show",
      createdAt: now,
      updatedAt: now,
    });
  }
  return bindingId;
}

/** Synthetic sample mail (RFC 2606 example.com addresses only), entered through the user actions. */
export function seedSample(runtime: OtegamiRuntime): string {
  const mailboxId = provisionMailbox(runtime, "watashi@example.com");
  const run = (action: string, params: Record<string, unknown>) => {
    const r = runtime.engine.hostRun(action, params);
    if (!r.ok) throw new Error(`${action}: ${r.failures.join("; ")}`);
  };
  run("create-label", { labelId: "label-family", mailboxId, name: "家族", kind: "user", visibility: "show", color: "#1e50a2" });
  run("create-label", { labelId: "label-work", mailboxId, name: "仕事", kind: "user", visibility: "show", color: "#2e7d32" });
  const mails = [
    { t: "thread-1", s: "週末の予定について", from: "sato@example.com", person: "person-sato", at: "2026-12-14T09:15:00.000Z", labels: ["label-family"], body: "こんにちは。\n土曜日の昼に集まれそうです。場所はいつもの公園でどうでしょう。\n\n佐藤" },
    { t: "thread-2", s: "会議資料を送ります", from: "suzuki@example.com", person: "person-suzuki", at: "2026-12-15T01:30:00.000Z", labels: ["label-work"], body: "お疲れさまです。\n明日の会議の資料を添付します。目を通しておいてください。\n\n鈴木" },
    { t: "thread-3", s: "お届け予定のお知らせ", from: "info@shop.example.com", person: undefined, at: "2026-12-15T23:05:00.000Z", labels: ["label-updates"], body: "ご注文の品は 12 月 18 日にお届けの予定です。" },
    { t: "thread-4", s: "写真ありがとう", from: "takahashi@example.com", person: "person-takahashi", at: "2026-12-16T03:40:00.000Z", labels: [], body: "この前の写真、ありがとう。とてもよく撮れていました。" },
  ];
  for (const m of mails) {
    run("create-thread", { threadId: m.t, mailboxId, subject: m.s, labelIds: m.labels });
    run("record-inbound-message", {
      messageId: `${m.t}-m1`,
      mailboxId,
      threadId: m.t,
      senderAddress: m.from,
      ...(m.person ? { senderPersonId: m.person } : {}),
      toAddresses: ["watashi@example.com"],
      subject: m.s,
      snippet: m.body.split("\n")[0],
      bodyCid: runtime.content.putText(m.body),
      labelIds: m.labels,
      messageAt: m.at,
    });
  }
  run("add-attachment", {
    attachmentId: "att-1",
    messageId: "thread-2-m1",
    fileId: "file-sample-meeting",
    filename: "会議資料.pdf",
    mimeType: "application/pdf",
    sizeBytes: 182_000,
    sha256: sha256Hex(new TextEncoder().encode("synthetic-meeting-pdf")),
  });
  run("mark-message-read", { messageId: "thread-3-m1" });
  return mailboxId;
}

export { recipientSetDigest };
