// Renrakusaki on-device ontology runtime: the repo's user ontology (osdk/user-model.mts), Functions
// (osdk/functions.mts) and generated metadata, served to the app OSDK client by LocalOntologyEngine.
import { QUERY_IMPLS } from "../../osdk/functions.mts";
import { recipientSetDigest } from "../../osdk/oac-kit.mts";
import { USER_MODEL } from "../../osdk/user-model.mts";
import metadata from "../../osdk/ontology-metadata.json" with { type: "json" };
import { ContentStore } from "./contentStore.ts";
import { LocalOntologyEngine, type StorageLike } from "./localOntologyEngine.ts";

export const STORAGE_KEY = "network.awai.renrakusaki.ontology.v1";
export const CONTENT_PREFIX = "network.awai.renrakusaki.content.";

const MESSAGES: Record<string, string> = {
  CONSENT_REQUIRED: "共有する前に、送信への同意が必要です。",
  CONSENT_NOT_FOUND: "送信の同意が見つかりません。もう一度共有してください。",
  CONSENT_NOT_ACTIVE: "この同意はもう使えません。",
  CONSENT_SCOPE_MISMATCH: "同意した操作と違います。",
  CONSENT_EXPIRED: "同意の期限が切れました。もう一度共有してください。",
  CONSENT_RECIPIENT_MISMATCH: "同意した相手と、いまの相手が違います。",
  CONSENT_NO_RECIPIENTS: "共有する相手がいません。",
  CONSENT_ALREADY_EXPIRED: "同意の期限が過去になっています。",
  PERSON_NOT_ACTIVE: "この連絡先はゴミ箱にあるか、統合済みです。",
  NOT_TRASHED: "ゴミ箱にない連絡先です。",
  MERGE_SELF: "同じ連絡先どうしは統合できません。",
  DUPLICATE_EMAIL_FOR_PERSON: "このメールアドレスはもう登録されています。",
  DUPLICATE_PHONE_FOR_PERSON: "この電話番号はもう登録されています。",
  SYSTEM_GROUP_IMMUTABLE: "最初からあるグループは変えられません。",
  SYSTEM_GROUP_RESERVED: "そのグループは作れません。",
  ALREADY_MEMBER: "もうこのグループに入っています。",
  HAS_DEPENDENTS: "まだ使われているので削除できません。",
  FOLLOW_SELF: "自分自身はフォローできません。",
  ALREADY_FOLLOWING: "もうフォローしています。",
  ALREADY_REVOKED: "もうフォローをやめています。",
  SHARE_NOT_QUEUED: "この共有はもう取り消せません。",
  FORMAT_VIOLATION: "入力の形式が正しくありません（メールアドレス・電話番号・国コードなど）。",
  ENUM_VIOLATION: "選べない値です。",
  MISSING_REQUIRED: "必要な項目が入っていません。",
  OBJECT_NOT_FOUND: "対象が見つかりません。",
  DUPLICATE_PRIMARY_KEY: "同じものがもうあります。",
  DANGLING_REFERENCE: "参照先が見つかりません。",
  GREEN_CROSS_EGRESS_FORBIDDEN: "外部への送信はこの端末では止められています。",
  ADR_0093_FORBIDDEN_KEY: "秘密情報は保存できません。",
  ADR_0093_SECRET_PATTERN: "秘密情報のような文字列は保存できません。",
  GFTD_ACCESS_FORBIDDEN: "その宛先は使えません。",
};

export function explainFailure(failure: string): string {
  const code = failure.split(/[:\s(]/, 1)[0];
  if (code === "HAS_DEPENDENTS" && failure.includes("Person(")) return "メールや電話番号が残っているので削除できません。ゴミ箱に移すか、統合してください。";
  return MESSAGES[code] ?? `操作できませんでした（${code}）。`;
}

export interface RenrakusakiRuntime {
  readonly engine: LocalOntologyEngine;
  readonly content: ContentStore;
}

export function createRenrakusakiRuntime(storage: StorageLike, clock?: () => string): RenrakusakiRuntime {
  const engine = new LocalOntologyEngine({
    model: USER_MODEL,
    queries: QUERY_IMPLS,
    metadata: metadata as never,
    storageKey: STORAGE_KEY,
    storage,
    clock,
    explain: explainFailure,
  });
  return { engine, content: new ContentStore(storage, CONTENT_PREFIX) };
}

export const SYSTEM_GROUPS = [{ groupId: "group-emergency", name: "緊急連絡先", description: "もしものときに連絡する人" }] as const;

/** Host provisioning of the system groups (create-contact-group refuses kind=system by design). */
export function provisionSystemGroups(runtime: RenrakusakiRuntime, now = new Date().toISOString()): void {
  for (const g of SYSTEM_GROUPS) {
    if (runtime.engine.list("ContactGroup").some((x) => x.groupId === g.groupId)) continue;
    runtime.engine.hostWrite("ContactGroup", g.groupId, { ...g, kind: "system", createdAt: now, updatedAt: now });
  }
}

/** Synthetic sample contacts (example.com addresses, NANP 555-01xx numbers), entered through the user actions. */
export function seedSample(runtime: RenrakusakiRuntime): void {
  provisionSystemGroups(runtime);
  const run = (action: string, params: Record<string, unknown>) => {
    const r = runtime.engine.hostRun(action, params);
    if (!r.ok) throw new Error(`${action}: ${r.failures.join("; ")}`);
  };
  run("create-organization", { organizationId: "org-sample", name: "サンプル商事", domain: "example.com", department: "営業部" });
  run("create-contact-group", { groupId: "group-family", name: "家族", kind: "user" });
  run("create-contact-group", { groupId: "group-work", name: "仕事", kind: "user" });
  const people = [
    { id: "person-sato", name: "佐藤 花子", given: "花子", family: "佐藤", email: "sato@example.com", phone: "+12025550101", star: true, group: "group-family" },
    { id: "person-suzuki", name: "鈴木 一郎", given: "一郎", family: "鈴木", email: "suzuki@example.com", phone: "+12025550102", org: "org-sample", job: "課長", group: "group-work" },
    { id: "person-takahashi", name: "高橋 健", given: "健", family: "高橋", email: "takahashi@example.com", phone: "+12025550103" },
    { id: "person-sato-2", name: "佐藤 花子", given: "花子", family: "佐藤", email: "hanako.sato@example.com", phone: "+12025550101" },
  ];
  for (const p of people) {
    run("create-person", {
      personId: p.id,
      displayName: p.name,
      givenName: p.given,
      familyName: p.family,
      ...(p.org ? { organizationId: p.org, jobTitle: p.job } : {}),
      ...(p.star ? { isStarred: true } : {}),
    });
    run("create-email-address", { emailAddressId: `${p.id}-email`, personId: p.id, address: p.email, label: "home", isPrimary: true });
    run("create-phone-number", { phoneNumberId: `${p.id}-phone`, personId: p.id, e164: p.phone, label: "mobile", isPrimary: true });
    if (p.group) run("add-person-to-group", { membershipId: `${p.id}-${p.group}`, groupId: p.group, personId: p.id });
  }
  run("create-postal-address", {
    postalAddressId: "person-sato-home",
    personId: "person-sato",
    postalCode: "100-0001",
    region: "東京都",
    locality: "千代田区",
    streetAddress: "サンプル町 1-2-3",
    countryCode: "JP",
    label: "home",
  });
  run("update-person", { personId: "person-sato", notesCid: runtime.content.putText("誕生日は 4 月。お花が好き。") });
}

export { recipientSetDigest };
