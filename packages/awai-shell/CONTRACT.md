# 保存・リセット・削除の共通契約（awai.save-contract.v1）

<!-- Generated from contract.mts by `node packages/awai-shell/contract.mts --write`. Do not edit. -->

端末にデータを保存する Awai / Itonami の app が守る規則です。追跡: AWAI-4153、AWAI-4151。
使う部品は `save.js`（`createSaver`）、確かめる試験は `conformance.mts` です。
ホストの監査ログと app の監査の分離は AWAI-4150 の仕様に従います。

## 規則

| 番号 | 規則 | 確かめる所 |
| --- | --- | --- |
| SAVE-01 | 排他または版の照合ができない環境では書き込まない（0 件）。`atomic-write-unavailable` を返す。ロックなしの代わりの保存はしない。 | conformance: no-lock |
| SAVE-02 | 保存に失敗したら、理由のコードを利用者に見せ、入力を残す。失敗を成功と表示しない。 | conformance: refused-write, no-lock |
| SAVE-03 | 同じ版への並行した保存は、1 つが成功し、1 つが `state-conflict` になる。 | conformance: two-tabs |
| SAVE-04 | 競合したら、保存済みの最新の版を読み直し、入力をその上に載せて利用者が再試行する。先の保存は消えない。 | conformance: two-tabs |
| SAVE-05 | 1 つの画面の保存は、1 件ずつ、状態と監査の記録を組にして扱う。失敗した操作の変更も監査も、次の保存に混ざらない。 | conformance: overlap |
| SAVE-06 | 読めない保存データは、そのまま残す。初期化も上書きもしない。 | conformance: unreadable |
| SAVE-07 | 「保存しました」は、端末の強制終了に耐える場所へ書き終えてから出す。Tauri の app は同期したファイルを使う（WebView の localStorage は数秒遅れてディスクに届く）。 | VM: save, force-stop, start again |
| KEEP-01 | app は、リセットや削除で失ってはいけない記録（監査、会計・契約の証憑、鍵の操作履歴）の種類を宣言する。何を法律上残す必要があるかは、この契約では決めない。 | createSaver({retained}) |
| KEEP-02 | 宣言した記録が消える操作は、利用者の確認と、いまある記録とちょうど一致する書き出しの SHA-256 の両方がそろうまで行わない。足りなければ `confirmation-required` / `export-required` で止める。 | conformance: erase |
| KEEP-03 | 消したあとに、日時・件数・書き出しの SHA-256 を残す。本文は残さない。 | conformance: erase |
| KEEP-04 | 退避してから元を消す操作は、退避先の内容とファイル名の両方がディスクに確定してから元を壊す。確定に失敗したら元を残して失敗を返す。 | destroyedTooEarly |
| KEEP-05 | 鍵の取得・署名、監査の追記、本体の書き込みのどれかが失敗したら、どれも行わなかった状態に戻し、`ok: false` とコードを返す。一部だけ変わった状態を成功にしない。 | conformance: overlap, erase |

## 失敗のコード

失敗は `{ok: false, code, input, retry}` で返します。画面はコードごとの説明を出し、`input` を欄に残します。

| コード | 意味と次の一手 |
| --- | --- |
| `atomic-write-unavailable` | 排他が使えない。HTTPS か localhost で開く、または app 版を使う |
| `storage-unavailable` | 保存先が書き込みを断った。空き容量や閲覧モードを確かめる |
| `data-too-large` | 1 件の状態が 128 KiB を超えた |
| `state-conflict` | 別の画面が先に保存した。最新を見てから、もう一度保存する |
| `unreadable-state` | 保存データが読めない。元のデータは残っている |
| `not-loaded` | まだ読み込んでいない、または読めなかった |
| `digest-unavailable` | 書き出しを確かめる機能がない。消さない |
| `confirmation-required` | 利用者の確認がない |
| `export-required` | いまある記録の書き出しが済んでいない |

## 実行環境ごとの結果

`NOT_CHECKED` は、測っていないという意味です。合成の試験に通ったことを、実際の環境の結果として扱いません。

| 環境 | 排他 | 拒否したときの書き込み | 版の競合 | 根拠 |
| --- | --- | --- | --- | --- |
| 合成（Node） | あり（試験用のロック） | 0 件 | 1 成功・1 競合、再試行で両方残る | `packages/awai-shell/test/save.test.mts` |
| Web、localhost（Chrome 158） | あり（Web Locks） | 0 件 | 1 成功・1 競合 | Soshiki、2026-11-28: https://github.com/network-awai/app-soshiki/pull/2 |
| Web、HTTPS | NOT_CHECKED | NOT_CHECKED | NOT_CHECKED | — |
| Web、HTTP の別ホスト（Chrome 158） | なし（`isSecureContext=false`） | 0 件、入力は残る | 該当しない（書かない） | Soshiki、2026-11-28: https://github.com/network-awai/app-soshiki/pull/2 |
| Desktop Tauri、macOS WKWebView | あり（host の CAS） | 0 件、入力は残る | 1 成功・1 競合 | Soshiki、2026-11-28: https://github.com/network-awai/app-soshiki/pull/2 |
| Desktop Tauri、WebKitGTK / WebView2 | NOT_CHECKED | NOT_CHECKED | NOT_CHECKED | — |
| Android WebView（Awai VM） | NOT_CHECKED | NOT_CHECKED | NOT_CHECKED | 強制終了のあとにデータが残ることだけを測った: `docs/evidence/awai-4687-app-check/results.json` |
| hosted CAS（MCP Apps の中） | NOT_CHECKED | NOT_CHECKED | NOT_CHECKED | — |

## app ごとの状態

「保存」は SAVE-01〜06、「強制終了」は SAVE-07 です。

| app | 場所 | 保存の経路 | 保存 | 強制終了 | 根拠 | 残る移行 |
| --- | --- | --- | --- | --- | --- | --- |
| data-contribution | apps/data-contribution | host.js（Web Locks と版の照合） | pass | NOT_CHECKED | この repo の適合試験が app の保存の関数を動かす | 端末での保存を同期したファイルへ（SAVE-07） |
| isekai | apps/isekai | host.js（Web Locks と版の照合） | pass | NOT_CHECKED | この repo の適合試験が app の保存の関数を動かす | 端末での保存を同期したファイルへ（SAVE-07） |
| payment-drafts | apps/payment-drafts | host.js（Web Locks と版の照合） | pass | NOT_CHECKED | この repo の適合試験が app の保存の関数を動かす | 端末での保存を同期したファイルへ（SAVE-07） |
| public-funds | apps/public-funds | host.js（Web Locks と版の照合） | pass | NOT_CHECKED | この repo の適合試験が app の保存の関数を動かす | 端末での保存を同期したファイルへ（SAVE-07） |
| securities-drafts | apps/securities-drafts | host.js（Web Locks と版の照合） | pass | NOT_CHECKED | この repo の適合試験が app の保存の関数を動かす | 端末での保存を同期したファイルへ（SAVE-07） |
| x402 | apps/x402 | host.js（Web Locks と版の照合） | pass | NOT_CHECKED | この repo の適合試験が app の保存の関数を動かす | 端末での保存を同期したファイルへ（SAVE-07） |
| bengoshi | apps/bengoshi | host.js（Web Locks と版の照合） | pass | NOT_CHECKED | `apps/bengoshi/test/`（PR #530、66 件） | 端末での保存を同期したファイルへ（SAVE-07） |
| soudan | apps/soudan | host.js（Web Locks と版の照合） | partial | NOT_CHECKED | `apps/soudan/src/device-store.ts` を読んだだけ | 適合試験に加える |
| yotei（同梱の旧版） | apps/yotei | host.js（Web Locks と版の照合） | partial | not-applicable | `apps/yotei/src/app.js` を読んだだけ | 後継は network-awai/app-yotei。移行しない |
| horei | apps/horei | host.js（Web Locks と版の照合）と AwaiFS | NOT_CHECKED | NOT_CHECKED | — | 適合試験に加える |
| dapp-carrier | apps/dapp-carrier | host.js（Web Locks と版の照合） | partial | NOT_CHECKED | `web/peer-ui.js` は受け取った写しだけを保存する | 競合の表示を加える |
| soshiki | network-awai/app-soshiki | 端末: host の CAS。Web: Web Locks と IndexedDB | pass | pass | https://github.com/network-awai/app-soshiki/pull/2 | なし |
| chosei | network-awai/app-chosei | 端末: 同期したファイル。Web: localStorage、書く前に版を照合、ロックなし | partial | pass | https://github.com/network-awai/app-chosei/pull/8 | Web で 2 つのタブがまったく同時に保存する場合だけ、排他がない（SAVE-01） |
| yotei | network-awai/app-yotei | 端末: 同期したファイル。Web: localStorage、書く前に版を照合、ロックなし | partial | pass | https://github.com/network-awai/app-yotei/pull/35 | Web で 2 つのタブがまったく同時に保存する場合だけ、排他がない（SAVE-01） |
| yoro | network-awai/app-yoro | 端末: 同期したファイル。Web: localStorage、書く前に版を照合、ロックなし | partial | pass | https://github.com/network-awai/app-yoro/pull/20 | Web で 2 つのタブがまったく同時に保存する場合だけ、排他がない（SAVE-01） |
| memo | network-awai/app-memo | 端末: 同期したファイル。Web: localStorage、書く前に版を照合、ロックなし | partial | pass | https://github.com/network-awai/app-memo/pull/15 | Web で 2 つのタブがまったく同時に保存する場合だけ、排他がない（SAVE-01） |
| ongaku | network-awai/app-ongaku | 端末: 同期したファイル。Web: localStorage、書く前に版を照合、ロックなし | partial | pass | https://github.com/network-awai/app-ongaku/pull/16 | Web で 2 つのタブがまったく同時に保存する場合だけ、排他がない（SAVE-01） |

## app を加えるとき

1. 保存を `createSaver` に通すか、自分の保存を `conformance.mts` の `Tab` の形に包む。
2. `runSaveConformance` を app の試験から呼ぶ。
3. リセットや削除がある app は `retained` を宣言し、`exportRetained` と `erase` を使う。
4. 端末の app は、保存、強制終了、再起動の順に VM で確かめ、結果をこの表に足す。
