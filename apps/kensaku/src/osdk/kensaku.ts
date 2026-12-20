// Kensaku wiring: this repo's ontology spec, effects, Functions and generated
// metadata bound into the on-device engine, plus first-start setup and an
// optional synthetic sample, both written through the OSDK client.
import type { Client } from "the app OSDK client";
import {
  createRankingSignal,
  createSearchHistory,
  createSearchIndex,
  indexDocument,
  registerSearchSource,
} from "@kensaku/osdk";
import metadata from "../../osdk/ontology-metadata.json";
import { effects } from "../../osdk/effects.mts";
import { documentsFromSource, search, searchHistory, suggestions } from "../../osdk/functions.mts";
import { SOURCE_KIND_REFS, userOntologySpec } from "../../osdk/ontology-spec.mts";
import { LocalOntologyEngine, type FunctionImpl, type KeyValueStore } from "./localEngine.js";

export const STORAGE_KEY = "network.awai.kensaku:ontology";

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" ? v : undefined);

export const kensakuFunctions: Record<string, FunctionImpl> = {
  search: (r, p, now) =>
    search(r, {
      queryText: String(p.queryText ?? ""),
      sourceKinds: Array.isArray(p.sourceKinds) ? (p.sourceKinds as string[]) : [],
      ...(num(p.limit) !== undefined ? { limit: num(p.limit) } : {}),
      now,
    }),
  suggestions: (r, p) => suggestions(r, { prefix: String(p.prefix ?? ""), ...(num(p.limit) !== undefined ? { limit: num(p.limit) } : {}) }),
  searchHistory: (r, p) => searchHistory(r, { ...(str(p.since) ? { since: str(p.since) } : {}), ...(num(p.limit) !== undefined ? { limit: num(p.limit) } : {}) }),
  documentsFromSource: (r, p) => documentsFromSource(r, { sourceKind: String(p.sourceKind ?? "") }),
};

const REASONS: Array<[RegExp, string]> = [
  [/KOTOBA-164 consent/, "外部に送る前の同意が必要です。"],
  [/Green-Cross/, "外部への送信は止められています。"],
  [/Credential Cards/, "パスワードや鍵のような秘密の情報は入れられません。"],
  [/must not be empty|Missing required parameter/, "必要な項目が空です。"],
  [/exceeds (\d+) characters/, "文字数が多すぎます。"],
  [/has an invalid format/, "形式が正しくありません。"],
  [/must be one of/, "選べない値です。"],
  [/Duplicate .* primary key/, "同じものがすでにあります。"],
  [/not found/, "見つかりません。消された可能性があります。"],
  [/changes nothing/, "変更がありません。"],
  [/SearchSource is disabled/, "この検索対象はオフになっています。"],
  [/url is required for web documents/, "ウェブの文書には https:// で始まるアドレスが必要です。"],
  [/vector and hybrid indexes need/, "この種類の索引にはベクトルストアが必要です。"],
  [/An index still uses this vector store/, "このベクトルストアを使う索引があります。先に索引を消してください。"],
  [/A vector store still uses this path/, "この経路を使うベクトルストアがあります。"],
  [/compat-only search path cannot be activated/, "互換用の経路は有効にできません。"],
  [/Deprecated search paths/, "使われなくなった経路は追加できません。"],
  [/retired/, "使用終了したものは変更できません。"],
  [/Use delete-/, "削除は削除ボタンから行ってください。"],
  [/stored-state-unreadable/, "保存データを読めませんでした。データは残したまま、変更を止めています。"],
];

export function translateReason(reason: string): string {
  for (const [re, ja] of REASONS) if (re.test(reason)) return ja;
  return `操作できませんでした（${reason}）`;
}

export function createKensakuEngine(storage?: KeyValueStore, now?: () => string) {
  return new LocalOntologyEngine({
    spec: userOntologySpec,
    effects,
    functions: kensakuFunctions,
    metadata,
    storageKey: STORAGE_KEY,
    translate: translateReason,
    ...(storage ? { storage } : {}),
    ...(now ? { now } : {}),
  });
}

export const MAIN_INDEX = "idx-main";
export const HISTORY_ID = "hist-main";

export const SOURCE_SETUP = [
  { sourceId: "src-mail", displayName: "メール", sourceKind: "otegamiMessage" },
  { sourceId: "src-files", displayName: "ファイル", sourceKind: "hozonFile" },
  { sourceId: "src-notes", displayName: "メモ", sourceKind: "memoNote" },
  { sourceId: "src-people", displayName: "連絡先", sourceKind: "renrakusakiPerson" },
  { sourceId: "src-local", displayName: "この端末", sourceKind: "local" },
  { sourceId: "src-web", displayName: "ウェブ", sourceKind: "web" },
] as const;

export function sourceParams(s: { sourceId: string; displayName: string; sourceKind: string }) {
  const ref = SOURCE_KIND_REFS[s.sourceKind];
  return {
    sourceId: s.sourceId,
    displayName: s.displayName,
    sourceKind: s.sourceKind,
    enabled: true,
    ...(ref ? { sourceRepo: ref.repo, sourceOntologyRid: ref.ontologyRid, sourceObjectTypeApiName: ref.apiName } : {}),
  };
}

/** First start: one index, two ranking signals, the search sources and history settings. */
export async function setUpFirstStart(client: Client): Promise<void> {
  await client(createSearchIndex).applyAction({ indexId: MAIN_INDEX, name: "端末の索引", kind: "lexical" });
  await client(createRankingSignal).applyAction({ signalId: "sig-lexical", indexId: MAIN_INDEX, name: "言葉の一致", kind: "lexical", weight: 1, enabled: true });
  await client(createRankingSignal).applyAction({ signalId: "sig-fresh", indexId: MAIN_INDEX, name: "新しさ", kind: "freshness", weight: 0.5, enabled: true });
  for (const s of SOURCE_SETUP) await client(registerSearchSource).applyAction(sourceParams(s));
  await client(createSearchHistory).applyAction({ historyId: HISTORY_ID, paused: false, retentionDays: 0 });
}

/** Synthetic, PII-free sample documents (made-up titles, example.org URLs, opaque keys). */
export const SAMPLE_DOCUMENTS = [
  { documentId: "doc-mail-1", sourceId: "src-mail", sourceKind: "otegamiMessage", sourceMessageId: "msg-sample-1", title: "来週の打ち合わせの日程", snippet: "打ち合わせは火曜の午後でどうでしょう。資料は保存に置きました。", contentUpdatedAt: "2026-12-14T09:00:00.000Z" },
  { documentId: "doc-mail-2", sourceId: "src-mail", sourceKind: "otegamiMessage", sourceMessageId: "msg-sample-2", title: "旅行の写真を送ります", snippet: "先月の旅行の写真です。", contentUpdatedAt: "2026-12-10T09:00:00.000Z" },
  { documentId: "doc-file-1", sourceId: "src-files", sourceKind: "hozonFile", sourceFileId: "file-sample-1", title: "打ち合わせ資料.pdf", snippet: "来期の計画と打ち合わせの議題", mimeType: "application/pdf", contentUpdatedAt: "2026-12-13T09:00:00.000Z" },
  { documentId: "doc-file-2", sourceId: "src-files", sourceKind: "hozonFile", sourceFileId: "file-sample-2", title: "家計簿 2026.csv", snippet: "毎月の支出のまとめ", mimeType: "text/csv", contentUpdatedAt: "2026-12-01T09:00:00.000Z" },
  { documentId: "doc-note-1", sourceId: "src-notes", sourceKind: "memoNote", sourceNoteId: "note-sample-1", title: "買い物メモ", snippet: "牛乳、卵、旅行用の歯ブラシ", contentUpdatedAt: "2026-12-15T09:00:00.000Z" },
  { documentId: "doc-note-2", sourceId: "src-notes", sourceKind: "memoNote", sourceNoteId: "note-sample-2", title: "打ち合わせのメモ", snippet: "決まったこと: 日程は火曜。次回までに資料を直す。", contentUpdatedAt: "2026-12-12T09:00:00.000Z" },
  { documentId: "doc-person-1", sourceId: "src-people", sourceKind: "renrakusakiPerson", sourcePersonId: "person-sample-1", title: "山田 花子（サンプル）", snippet: "打ち合わせ相手。会社の同僚。", contentUpdatedAt: "2026-11-20T09:00:00.000Z" },
  { documentId: "doc-person-2", sourceId: "src-people", sourceKind: "renrakusakiPerson", sourcePersonId: "person-sample-2", title: "鈴木 一郎（サンプル）", snippet: "旅行の幹事。", contentUpdatedAt: "2026-11-18T09:00:00.000Z" },
  { documentId: "doc-web-1", sourceId: "src-web", sourceKind: "web", url: "https://example.org/meeting-tips", title: "打ち合わせを短くするコツ", snippet: "議題を先に決めると打ち合わせは短くなります。", contentUpdatedAt: "2026-12-08T09:00:00.000Z" },
  { documentId: "doc-web-2", sourceId: "src-web", sourceKind: "web", url: "https://example.org/travel-checklist", title: "旅行の持ち物リスト", snippet: "旅行の前に確かめる持ち物。", contentUpdatedAt: "2026-12-02T09:00:00.000Z" },
] as const;

export async function loadSample(client: Client): Promise<number> {
  let added = 0;
  for (const d of SAMPLE_DOCUMENTS) {
    try {
      await client(indexDocument).applyAction({ ...d, indexId: MAIN_INDEX });
      added++;
    } catch {
      // already indexed: skip
    }
  }
  return added;
}
