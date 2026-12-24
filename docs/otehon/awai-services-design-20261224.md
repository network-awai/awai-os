# Awai Services の設計（Google Play 開発者サービスの代わり）

2026-12-24、[AWAI-4337](https://linear.app/kotobalabs/issue/AWAI-4337)。状態: **設計**。アプリも権限もまだ作っていない。
方針（自前の特権システムサービスを作り、Google のサーバーは使わない）は owner が 2026-12-07 に決めた。

- 型: [`awai-services-ontology.mts`](../../android/desktop/pc-ab-device/osdk/awai-services-ontology.mts)
- 規則とテスト: [`awai-services.mts`](../../android/desktop/pc-ab-device/osdk/awai-services.mts)、`awai-services.test.mts`
- モジュールと実測値: [`awai-services.json`](../../android/desktop/pc-ab-device/osdk/awai-services.json)

## 結論

- 1 つの特権アプリ `/system_ext/priv-app/AwaiServices`（`network.awai.services`）に、7 つのモジュールを置く。
- 端末の外へ何かを送るモジュールは、すべて既定で off とし、操作ごとに同意を取る。
- 最初に作るのは、同じ LAN での検出とペアリング（AWAI-4342）。実測値のある 6600H と moto g05 の組で、データを送れる経路は LAN だけだった。
- 他の端末の状態を証明する機能（awai-attest）は、今の端末では合格しない。鍵がハードウェアで守られていないか、bootloader が開いているため。

## モジュール

| モジュール | 置き換えるもの | AIDL | 送り先 | issue |
| --- | --- | --- | --- | --- |
| awai-nearby | Nearby Connections、Fast Pair | `INearby` | 利用者が一覧から選んだ端末 | AWAI-4342 |
| awai-setup | Quick Start、Smart Lock | `ISetupTransfer` | ペアリング済みの新しい端末 | AWAI-4343 |
| awai-push | Firebase Cloud Messaging | `IPush` | 利用者が選んだ中継の運営者 | AWAI-4344 |
| awai-identity | Google Sign-In | `IIdentity` | サインインする相手 | AWAI-4345 |
| awai-attest | Play Integrity | `IAttest` | 尋ねてきた端末 | AWAI-4345 |
| awai-location | Fused Location | `ILocation` | なし（端末内だけ） | AWAI-4346 |
| awai-backup | Android Backup | `IBackup` | 利用者が選んだ保存先か端末 | AWAI-4346 |

アプリの更新は既存の Awai Store と OTA を使う。地図、ML Kit、課金は範囲外。

## AIDL の形

各インターフェースは固定の操作だけを出す。URL、コマンド、任意のバイト列の送り先は引数に取らない。

```text
INearby         startBrowse(ICallback) / startAdvertise(ICallback) / connect(peerToken) / confirmCode(sessionId, boolean) / stop()
ISetupTransfer  offer(linkId, category) / approve(offerId) / cancel(offerId)      category = did-binding | app-list | wifi
IPush           listDistributors() / register(instance, ICallback) / unregister(instance)
IIdentity       signChallenge(audience, challenge, ICallback)                     鍵は返さない
IAttest         attest(linkId, challenge, ICallback)
ILocation       lastKnown() / subscribe(minIntervalMs, ICallback)
IBackup         listTargets() / backup(targetId, ICallback) / restore(targetId, snapshotId, ICallback)
```

- 呼び出し元は `Binder.getCallingUid()` から求めた package と署名で判定する。引数の package 名は信用しない。
- 呼び出し元のアプリが Android の実行時権限（位置情報、近くのデバイスなど）を持つことも確かめる。Awai Services が権限を代わりに貸さない。
- インターフェースごとに版を持ち、知らない版と知らない操作は拒否する。
- microG のような署名の偽装はしない。`com.google.android.gms` を名乗らない。

## 同意との対応

1. 外部操作は `kotoba.app.client-runtime.v1` の descriptor に宣言する。宣言のない宛先は拒否する。
2. 共有の同意 UI が、送り先、データの種類、頻度を出す。許可は 1 回の操作だけに効く。
3. 断る、戻る、時間切れのどれでも、何も送らない。
4. LAN の相手は origin を事前に書けない。共有の broker は、宛先の代わりに「操作」と「その場で見つけた端末」を宣言する `nearby` の経路を持つ（AWAI-3059）。最初の利用者は Awai Home で、新しい端末がアプリの一覧を受け取る（下の「Home の中のペアリング」）。二つの仮想端末での最初の試験結果: [LAN でのペアリング](../../android/spikes/nearby-pair/RESULTS-20261225.md)。
5. awai-push と、将来の遠隔の位置情報は、利用者が選んだ https の origin だけに接続する。選んでいなければ接続しない。

awai-push の常時接続は、1 回の同意で接続が続く唯一の操作である。同意 UI には「off にするまで続く」と出し、off で接続を切って登録を消す。

## Home の中のペアリング（AWAI-4342、AWAI-4343 の最初の部分）

特権アプリを作る前に、Awai Home の「この端末と bot」に入れた。使うアプリが 1 つの間は、別の特権アプリより守る範囲が小さい（`DesignDecision` `awai-4342.first-real-use`: 134 点、バックアップ 75 点、特権アプリを先に作る案 78 点）。

| 段階 | 同意（broker、毎回） | 送るもの |
| --- | --- | --- |
| 渡す側が自分を表示する | あり | 今回だけの乱数 |
| 新しい端末が探す | あり | 検索の問い合わせ |
| 選んだ端末につなぐ | あり。相手は 1 台 | 今回だけの鍵 |
| 両方で数字を見比べる | 両方の人が「同じ」を押す | 端末の公開鍵と署名（暗号化） |
| 一覧を渡す | あり。相手は今ペアリングした端末だけ | アプリの名前と識別名（暗号化） |

- どの段階も 2 分で終わる。断る、画面を離れる、時間切れのどれでも、その後は何も送らない。
- 1 回のペアリングで渡せるのは一覧 1 つだけ。次に渡すときは、もう一度数字を見比べる。
- 受け取った一覧は名前としてだけ扱い、何もインストールしない。形が違えば全体を捨てる。
- ペアリングした端末の記録は、相手の公開鍵のハッシュと日時だけ。「記録を消す」で消える。
- 他のアプリからは呼べない。Home に入っているページだけが使える。

## ペアリングの条件

次をすべて満たしたときだけ `MeshLink` を作る（`pairingRefusals`）。1 つでも欠けたらセッションを捨てる。

- 両方の利用者が承認し、両方の画面の 6 桁が一致した。
- nonce は 128 bit 以上で、一度も使われていない。
- セッションは 120 秒以内（owner 決定 2026-11-17）。
- 両方の端末鍵（DID）の署名が正しい。
- 経路が両方の端末で実測済みで、使える。

QR と超音波は、コードや nonce を渡すだけの補助の経路であり、データの経路にはしない。

## 経路の選択

順位は `decide.mts` の `q-proximity` が出す。`awai-services.mts transports <a> <b>` は、そこから 2 台が使えない経路を外す。測っていない機能は「使える」としない。

| 組 | 使えるデータ経路 | 使えない | 未測定 |
| --- | --- | --- | --- |
| 6600H と moto g05 | LAN（mDNS） | BLE、Wi-Fi Direct（6600H にない）、Wi-Fi Aware（両方にない） | — |
| 7735HS と moto g05 | LAN（mDNS） | Wi-Fi Aware（moto g05 にない） | BLE、Wi-Fi Direct（7735HS を読んでいない） |

`q-proximity` 自体の状態は「測定待ち」のままである。7735HS の Bluetooth、Wi-Fi、マイク、スピーカーの読み取りと、経路ごとの 20 回の試行が残っている。順位が変わる可能性があるのはこの測定の後である。

## 脅威と対策

| 脅威 | 対策 | テスト |
| --- | --- | --- |
| 超音波や QR の録音・撮影による再送 | nonce は 1 回限りで 120 秒。録音しても、両方の承認、コードの一致、署名がなければ成立しない | `nonce-replayed`、`expired`、`transport-not-available` |
| 中間者 | 鍵交換の記録から作った 6 桁を両方の画面で照合し、そのうえで署名を検証する | `code-mismatch`、`signature-invalid` |
| 偽の中継（push） | 利用者が選び、descriptor に宣言された https の origin だけ。本文は端から端まで暗号化し、中継は中身を読めない | `not-declared`、`no-endpoint-chosen` |
| 中継による追跡 | 登録 ID はアプリごとに別の乱数。中継には接続時刻と IP アドレスが見えるので、同意 UI に書く | 実装時に確認 |
| 証明の使い回し | 確かめる側が毎回新しい challenge を出す | `challenge-mismatch` |
| 開いた bootloader、別の OS | `Verified` かつ locked かつ Awai の AVB 鍵であること | `boot-not-verified`、`bootloader-unlocked`、`not-an-awai-image` |
| ソフトウェアの鍵による偽の証明 | TrustedEnvironment か StrongBox だけを受け入れる | `software-key` |
| 悪いアプリからの呼び出し | UID と署名で判定。権限を代わりに貸さない | 実装時に確認 |

## 分かっている制限

- **awai-attest は、今の端末ではどれも合格しない。** moto g05 は bootloader が開いている（12/16 の実測で orange）。PC は、鍵がハードウェアで守られている証拠がまだない。合格しない端末には「確認できません」と出し、信頼済みとは扱わない。
- 鍵を差し替えて bootloader を閉じた端末は、Android では `Verified` ではなく `SelfSigned` と報告する。Awai の鍵が機体に最初から入っている場合だけ `Verified` になる。`SelfSigned` を受け入れるかは、対象の機体が決まったときに決め直す。
- 相手の証明の根になる証明書と、失効の配り方は未定。AWAI-4345 で決める。
- 共通の LAN がない 6600H とは、近接ではつなげない。既存の QR と中継の経路を利用者が選ぶ。

## 今あるものと、次の小さな一歩（2026-12-25）

| モジュール | 今あるもの | 次の一歩 |
| --- | --- | --- |
| awai-attest | 証明書の連なりをオフラインで読む [`attest-chain.mts`](../../android/desktop/pc-ab-device/osdk/attest-chain.mts)。仮想端末の本物の証明を読み、拒否できた | 鍵の供給元を決める（下） |
| awai-setup | アカウント引き継ぎの契約と暗号化（AWAI-4071、#469） | awai-nearby の出荷を待つ |
| awai-push | なし。push を使うアプリもまだない | 使うアプリが 1 つ決まってから、UnifiedPush の配信側を作る |
| awai-location | AOSP の位置情報（gps、passive、fused）。遠隔に問い合わせる provider は確認した仮想端末にない | 遠隔の provider を足さない限り、作るものはない |
| awai-backup | Seedvault が製品のビルド（12/24）に入っている。バックアップは端末で暗号化し、保存先は利用者が選ぶ | ペアリング済みの端末を保存先にする部分だけを作る |

**attestation の鍵は、既定では Google のサーバーから届く。** AOSP 17 の仮想端末で鍵の証明を求めると、ネットワークがないという理由で失敗した（`ERROR_PENDING_INTERNET_CONNECTIVITY`）。`remote_provisioning.tee.rkp_only=1` で、取得先は `preprod-remoteprovisioning.googleapis.com` だった。端末に入っている鍵を許すと、証明を作れた。Awai の端末で「Google のサーバーを使わない」を守るには、Awai の供給サーバーを立てるか、出荷時に鍵を入れる必要がある。製品のビルドにも取得用のアプリ（`com.android.rkpd`）は入っている。取得先の設定は、製品ではまだ読んでいない。

仮想端末は自分を `TrustedEnvironment` と報告した。安全な端末かどうかは、この欄ではなく、根の証明書を決めておくことで見分ける。

## 作る順

1. AWAI-4342（LAN の検出とペアリング）
2. AWAI-4343（新しい端末の設定。4342 が前提）
3. AWAI-4344 と AWAI-4346（互いに独立）
4. AWAI-4345（ハードウェアの鍵を持つ端末が前提）

## 前の計画（Itonami GMS、AWAI-2975）との対応

2026-11-16 の [Itonami GMS の計画](itonami-gms-plan-20261116.md) は、NixOS と Android に共通のサービスと、microG による Google 互換を考えていた。
NixOS の半分は [2026-11-17 の決定](aosp-platform-decision-20261117.md) で、microG は owner の 2026-12-07 の選択（`decisions-7735hs.json` の `q-gms-equivalent`）でなくなった。
残りの求めは、この設計が次のように引き継ぐ。

| 前の計画の点 | 引き継ぎ先 |
| --- | --- |
| P0 共通の契約、P1 Store（AWAI-2976、2977） | 完了。更新は Awai Store と OTA |
| P2 microG の版・ライセンス・権限の調べ（AWAI-2978） | 調べた: [microG の確認](microg-review-20261225.md)。使わない |
| P2 実機での Google API の試験 | なくなった。Google の API は提供しない |
| P3 NixOS と Waydroid（AWAI-2979） | なくなった |
| P4 identity（AWAI-2980） | awai-identity（AWAI-4345）。Google のアカウントとは別という条件も同じ |
| P4 通知の登録と取り消し | awai-push（AWAI-4344） |
| P4 位置情報の許可と精度 | awai-location（AWAI-4346）。AOSP の「おおよそ」と「正確」の許可をそのまま使う |
| P4 鍵の保管 | awai-identity の「鍵は返さない」 |
| P4 購入済みの権利を読む API | `android/shared` の `StoreEntitlementVerifier`。署名、利用者、期限、取り消しを端末で確かめる |
| P5 Google Play のアプリの互換表（AWAI-2981） | Google の API が要るアプリは対象外と決まった。要らないアプリの分は下の残り 2 |
| P6 リリース（AWAI-2982） | 端末の画像は OTA、アプリは Awai Store。足りない分は下の残り 3〜5 |

### 引き継いだが、まだどこにもないもの

1. **選んだデータだけの端末間の同期。** awai-backup は丸ごとの控えで、同期ではない。使うアプリが決まってから、awai-nearby の上に作る。
2. **Google のサービスなしで動く他社アプリの確認。** 先に対象（アプリ、版、digest、OS の build、ABI）を固定してから、導入、起動、更新を 1 つずつ記録する。測っていないものは「未測定」と書き、合格に数えない。
3. **Store の公開者の鍵の交代と失効。** 交代した後の鍵で署名した版を受け入れ、失効した鍵の版を拒否する試験。
4. **配布するアプリごとの部品表（SBOM）とライセンスの一覧。**
5. **アプリの更新が途中で切れたときの試験。** 前の版がそのまま動き、データが残ること。

どのモジュールも、出荷の前に次の 3 つを試験する（AWAI-2980 の受入から）: 再起動の後も設定が残る。取り消すと止まる。断ったときに 1 バイトも送らない。
