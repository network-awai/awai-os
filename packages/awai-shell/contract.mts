/**
 * The shared rules for saving, resetting and deleting on the device (AWAI-4153, AWAI-4151).
 * CONTRACT.md is generated from this file: `node packages/awai-shell/contract.mts --write`.
 * `apps` is an inventory, not an approval: a cell is `pass` only when `evidence` names what showed it,
 * and `NOT_CHECKED` when nobody ran it. A synthetic pass never stands for a real runtime.
 */
import { readFileSync, writeFileSync } from "node:fs";

export const VERSION = "awai.save-contract.v1";
export type Status = "pass" | "partial" | "fail" | "NOT_CHECKED" | "not-applicable";

export interface Rule { readonly id: string; readonly ja: string; readonly checkedBy: string }
export const RULES: readonly Rule[] = [
  { id: "SAVE-01", ja: "排他または版の照合ができない環境では書き込まない（0 件）。`atomic-write-unavailable` を返す。ロックなしの代わりの保存はしない。", checkedBy: "conformance: no-lock" },
  { id: "SAVE-02", ja: "保存に失敗したら、理由のコードを利用者に見せ、入力を残す。失敗を成功と表示しない。", checkedBy: "conformance: refused-write, no-lock" },
  { id: "SAVE-03", ja: "同じ版への並行した保存は、1 つが成功し、1 つが `state-conflict` になる。", checkedBy: "conformance: two-tabs" },
  { id: "SAVE-04", ja: "競合したら、保存済みの最新の版を読み直し、入力をその上に載せて利用者が再試行する。先の保存は消えない。", checkedBy: "conformance: two-tabs" },
  { id: "SAVE-05", ja: "1 つの画面の保存は、1 件ずつ、状態と監査の記録を組にして扱う。失敗した操作の変更も監査も、次の保存に混ざらない。", checkedBy: "conformance: overlap" },
  { id: "SAVE-06", ja: "読めない保存データは、そのまま残す。初期化も上書きもしない。", checkedBy: "conformance: unreadable" },
  { id: "SAVE-07", ja: "「保存しました」は、端末の強制終了に耐える場所へ書き終えてから出す。Tauri の app は同期したファイルを使う（WebView の localStorage は数秒遅れてディスクに届く）。", checkedBy: "VM: save, force-stop, start again" },
  { id: "KEEP-01", ja: "app は、リセットや削除で失ってはいけない記録（監査、会計・契約の証憑、鍵の操作履歴）の種類を宣言する。何を法律上残す必要があるかは、この契約では決めない。", checkedBy: "createSaver({retained})" },
  { id: "KEEP-02", ja: "宣言した記録が消える操作は、利用者の確認と、いまある記録とちょうど一致する書き出しの SHA-256 の両方がそろうまで行わない。足りなければ `confirmation-required` / `export-required` で止める。", checkedBy: "conformance: erase" },
  { id: "KEEP-03", ja: "消したあとに、日時・件数・書き出しの SHA-256 を残す。本文は残さない。", checkedBy: "conformance: erase" },
  { id: "KEEP-04", ja: "退避してから元を消す操作は、退避先の内容とファイル名の両方がディスクに確定してから元を壊す。確定に失敗したら元を残して失敗を返す。", checkedBy: "destroyedTooEarly" },
  { id: "KEEP-05", ja: "鍵の取得・署名、監査の追記、本体の書き込みのどれかが失敗したら、どれも行わなかった状態に戻し、`ok: false` とコードを返す。一部だけ変わった状態を成功にしない。", checkedBy: "conformance: overlap, erase" },
];

export const CODES: Readonly<Record<string, string>> = {
  "atomic-write-unavailable": "排他が使えない。HTTPS か localhost で開く、または app 版を使う",
  "storage-unavailable": "保存先が書き込みを断った。空き容量や閲覧モードを確かめる",
  "data-too-large": "1 件の状態が 128 KiB を超えた",
  "state-conflict": "別の画面が先に保存した。最新を見てから、もう一度保存する",
  "unreadable-state": "保存データが読めない。元のデータは残っている",
  "not-loaded": "まだ読み込んでいない、または読めなかった",
  "digest-unavailable": "書き出しを確かめる機能がない。消さない",
  "confirmation-required": "利用者の確認がない",
  "export-required": "いまある記録の書き出しが済んでいない",
};

export interface Runtime { readonly id: string; readonly exclusive: string; readonly refusedWrites: string; readonly conflict: string; readonly evidence: string }
const SOSHIKI = "https://github.com/network-awai/app-soshiki/pull/2";
const APPCHECK = "docs/evidence/awai-4687-app-check/results.json";
export const RUNTIMES: readonly Runtime[] = [
  { id: "合成（Node）", exclusive: "あり（試験用のロック）", refusedWrites: "0 件", conflict: "1 成功・1 競合、再試行で両方残る", evidence: "`packages/awai-shell/test/save.test.mts`" },
  { id: "Web、localhost（Chrome 158）", exclusive: "あり（Web Locks）", refusedWrites: "0 件", conflict: "1 成功・1 競合", evidence: `Soshiki、2026-11-28: ${SOSHIKI}` },
  { id: "Web、HTTPS", exclusive: "NOT_CHECKED", refusedWrites: "NOT_CHECKED", conflict: "NOT_CHECKED", evidence: "—" },
  { id: "Web、HTTP の別ホスト（Chrome 158）", exclusive: "なし（`isSecureContext=false`）", refusedWrites: "0 件、入力は残る", conflict: "該当しない（書かない）", evidence: `Soshiki、2026-11-28: ${SOSHIKI}` },
  { id: "Desktop Tauri、macOS WKWebView", exclusive: "あり（host の CAS）", refusedWrites: "0 件、入力は残る", conflict: "1 成功・1 競合", evidence: `Soshiki、2026-11-28: ${SOSHIKI}` },
  { id: "Desktop Tauri、WebKitGTK / WebView2", exclusive: "NOT_CHECKED", refusedWrites: "NOT_CHECKED", conflict: "NOT_CHECKED", evidence: "—" },
  { id: "Android WebView（Awai VM）", exclusive: "NOT_CHECKED", refusedWrites: "NOT_CHECKED", conflict: "NOT_CHECKED", evidence: `強制終了のあとにデータが残ることだけを測った: \`${APPCHECK}\`` },
  { id: "hosted CAS（MCP Apps の中）", exclusive: "NOT_CHECKED", refusedWrites: "NOT_CHECKED", conflict: "NOT_CHECKED", evidence: "—" },
];

export interface App { readonly app: string; readonly where: string; readonly path: string; readonly save: Status; readonly durable: Status; readonly evidence: string; readonly move: string }
const HOST = "host.js（Web Locks と版の照合）";
const conform = "この repo の適合試験が app の保存の関数を動かす";
const osdk = (app: string, pr: string, durable: Status): App => ({
  app, where: `network-awai/app-${app}`, path: "端末: 同期したファイル。Web: localStorage、書く前に版を照合、ロックなし", save: "partial", durable,
  evidence: pr, move: "Web で 2 つのタブがまったく同時に保存する場合だけ、排他がない（SAVE-01）",
});
export const APPS: readonly App[] = [
  ...["data-contribution", "isekai", "payment-drafts", "public-funds", "securities-drafts", "x402"].map((app): App => ({
    app, where: `apps/${app}`, path: HOST, save: "pass", durable: "NOT_CHECKED", evidence: conform, move: "端末での保存を同期したファイルへ（SAVE-07）" })),
  { app: "bengoshi", where: "apps/bengoshi", path: HOST, save: "pass", durable: "NOT_CHECKED", evidence: "`apps/bengoshi/test/`（PR #530、66 件）", move: "端末での保存を同期したファイルへ（SAVE-07）" },
  { app: "soudan", where: "apps/soudan", path: HOST, save: "partial", durable: "NOT_CHECKED", evidence: "`apps/soudan/src/device-store.ts` を読んだだけ", move: "適合試験に加える" },
  { app: "yotei（同梱の旧版）", where: "apps/yotei", path: HOST, save: "partial", durable: "not-applicable", evidence: "`apps/yotei/src/app.js` を読んだだけ", move: "後継は network-awai/app-yotei。移行しない" },
  { app: "horei", where: "apps/horei", path: `${HOST}と AwaiFS`, save: "NOT_CHECKED", durable: "NOT_CHECKED", evidence: "—", move: "適合試験に加える" },
  { app: "dapp-carrier", where: "apps/dapp-carrier", path: HOST, save: "partial", durable: "NOT_CHECKED", evidence: "`web/peer-ui.js` は受け取った写しだけを保存する", move: "競合の表示を加える" },
  { app: "soshiki", where: "network-awai/app-soshiki", path: "端末: host の CAS。Web: Web Locks と IndexedDB", save: "pass", durable: "pass", evidence: SOSHIKI, move: "なし" },
  osdk("chosei", "https://github.com/network-awai/app-chosei/pull/8", "pass"),
  osdk("yotei", "https://github.com/network-awai/app-yotei/pull/35", "pass"),
  osdk("yoro", "https://github.com/network-awai/app-yoro/pull/20", "pass"),
  osdk("memo", "https://github.com/network-awai/app-memo/pull/15", "pass"),
  osdk("ongaku", "https://github.com/network-awai/app-ongaku/pull/16", "pass"),
];

const row = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
const table = (head: readonly string[], rows: readonly (readonly string[])[]) => [row(head), row(head.map(() => "---")), ...rows.map(row)].join("\n");

export function markdown(): string {
  return `# 保存・リセット・削除の共通契約（${VERSION}）

<!-- Generated from contract.mts by \`node packages/awai-shell/contract.mts --write\`. Do not edit. -->

端末にデータを保存する Awai / Itonami の app が守る規則です。追跡: AWAI-4153、AWAI-4151。
使う部品は \`save.js\`（\`createSaver\`）、確かめる試験は \`conformance.mts\` です。
ホストの監査ログと app の監査の分離は AWAI-4150 の仕様に従います。

## 規則

${table(["番号", "規則", "確かめる所"], RULES.map((r) => [r.id, r.ja, r.checkedBy]))}

## 失敗のコード

失敗は \`{ok: false, code, input, retry}\` で返します。画面はコードごとの説明を出し、\`input\` を欄に残します。

${table(["コード", "意味と次の一手"], Object.entries(CODES).map(([k, v]) => [`\`${k}\``, v]))}

## 実行環境ごとの結果

\`NOT_CHECKED\` は、測っていないという意味です。合成の試験に通ったことを、実際の環境の結果として扱いません。

${table(["環境", "排他", "拒否したときの書き込み", "版の競合", "根拠"], RUNTIMES.map((r) => [r.id, r.exclusive, r.refusedWrites, r.conflict, r.evidence]))}

## app ごとの状態

「保存」は SAVE-01〜06、「強制終了」は SAVE-07 です。

${table(["app", "場所", "保存の経路", "保存", "強制終了", "根拠", "残る移行"], APPS.map((a) => [a.app, a.where, a.path, a.save, a.durable, a.evidence, a.move]))}

## app を加えるとき

1. 保存を \`createSaver\` に通すか、自分の保存を \`conformance.mts\` の \`Tab\` の形に包む。
2. \`runSaveConformance\` を app の試験から呼ぶ。
3. リセットや削除がある app は \`retained\` を宣言し、\`exportRetained\` と \`erase\` を使う。
4. 端末の app は、保存、強制終了、再起動の順に VM で確かめ、結果をこの表に足す。
`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = new URL("./CONTRACT.md", import.meta.url);
  if (process.argv.includes("--write")) writeFileSync(file, markdown());
  else if (readFileSync(file, "utf8") !== markdown()) { console.error("CONTRACT.md is not what contract.mts says; run it with --write"); process.exit(1); }
}
