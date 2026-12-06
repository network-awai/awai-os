# 公開インターネット経由の OTA debug 手順（7735HS）

2026-12-06、AWAI-4305。owner 指示「公開インターネット経由で OTA debug ができるように手順を整える」への回答。
publish の細かいコマンドは [README.md](README.md) の「Publish an offer」が正で、ここでは繰り返さない。
この文書は、1 周の全体、各段階に人が要るか、実機で確認できているかをまとめる。

## 1 周の全体

| # | 段階 | 場所 | 人が要るか | 実機での確認 |
|---|---|---|---|---|
| 1 | build（target-files、OTA の生成） | gad | 不要 | 確認済み（1796450117〜121） |
| 2 | Android の署名 4 つ（vbmeta、payload 2 回、whole-file） | Mac | 委任署名なら不要。上限は 24 時間に 12 回（[delegated/README.md](../../android/release-signing/delegated/README.md)） | 委任署名での 1796450120 は別作業（AWAI-4298）の記録。1796450121 は旧手順（毎回 1Password 承認）で作った |
| 3 | release manifest の Ed25519 署名 | owner の Mac の Keychain | **毎回 owner** | 未確認（この経路で公開した記録が無い） |
| 4 | 公開: GitHub release に ZIP、`publish-index.py`、`wrangler deploy` | Mac | **owner の承認**（顧客向けの公開） | pilot の初回公開（1796450122）を別作業（AWAI-3064）が実施中 |
| 5 | 実機が feed を読む | 実機 → `ota.awai.network` | 不要 | 読めることは確認済み。2026-12-06 07:00 UTC の応答は HTTP 200 `[]`（offer なし） |
| 6 | 実機が取得して適用、再起動 | 実機 | 下の「6 の条件」による | **未確認**（gate `ota-from-feed`） |
| 7 | 結果を読む | Mac（実機と同じ LAN） | 不要 | adb での読み取りは確認済み。LAN の外から読む経路は無い |
| 8 | 取り下げ | Mac | owner の承認（公開の変更） | 未確認 |

実機の feed は `https://ota.awai.network/v1/pc/pilot/Generic_x86_64/<入っている build>/builds.json`。
入っている build ごとに別の path なので、ある build の実機だけに offer を出せる。

## 手順

1. **build と署名**: [pc-ab-device/README.md](../../android/desktop/pc-ab-device/README.md) の release build の節。
   build 番号は他の作業と重ならないことを Linear で確かめてから決める（1796450120 は 2 つの作業で重なった）。
2. **公開**: [README.md](README.md) の「Publish an offer」の 1〜4。`--incr` は実機に今入っている build。
3. **feed の読み戻し**（誰でも実行できる。公開の GET）:

   ```sh
   curl -fsS "https://ota.awai.network/v1/pc/pilot/Generic_x86_64/$INSTALLED_BUILD/builds.json"
   ```

4. **実機側**: 下の「6 の条件」を満たして待つか、Updater の「Check for updates」から手で入れる。
5. **結果の確認**: 実機と同じ LAN の Mac から adb で読む。

   ```sh
   adb shell 'getprop ro.build.date.utc; getprop ro.boot.slot_suffix; getprop ro.boot.verifiedbootstate'
   adb shell "logcat -d | grep -m1 'Marked slot as booted successfully'"
   ```

   合格は、build が新しい番号、スロットが切り替わり、`green`、起動成功の行があること。
6. **取り下げ**: [README.md](README.md) の `--withdraw`、その後 `wrangler deploy`。空の `[]` に戻ると、実機は
   ダウンロードを始めていない offer を捨てる（`updater-empty-feed-withdrawal.patch`。実機では未確認）。

## 6 の条件（実機が自分で適用する条件）

`updater-pc-maintenance.patch` から読んだ内容で、実機では未確認。

- Updater の「Automatic PC maintenance」がオン。**既定はオフ**。
- 画面が消えている、初期設定が済んでいる、検証済みで従量制でないネットワーク、外部電源。
- 入っている build より新しい offer だけを選ぶ。
- 適用後、約 20 分後に自動で再起動する（失敗時は間隔を倍にして再試行）。

オフのままでは、offer は Updater の一覧に出るだけで、人が Install を押すまで進まない。
ダウンロードが済んだ後に止まった場合も、人が Install を押し直す必要がある（`auto-resume` は未実装、AWAI-4295）。

## 人が要る箇所と、無くす方法

| 箇所 | なぜ要るか | 無くすには |
|---|---|---|
| Ed25519 の署名（段階 3） | 鍵が owner の Mac の Keychain にあり、この Mac 専用 | owner の判断。委任しない方針が記録されている（OSDK `ota-policy.mts`） |
| 公開の承認（段階 4） | 顧客向けの公開は owner の承認が要る | pilot の path に限った事前承認を owner が出す |
| 「Automatic PC maintenance」をオンにする（段階 6） | 既定がオフ | ラボの実機で 1 回オンにする（adb の画面操作で可能）。既定をオンにするのは owner の判断 |
| 結果を読む（段階 7） | adb は同じ LAN だけ。user build は TCP の adb を外してある | 下の「遠隔で結果を読む」 |
| `/data` を消した後の Wi-Fi 設定とペアリング | 画面でのパスワード入力が要る | feed 経由の更新は `/data` を消さないので、この経路では起きない |

## 遠隔で結果を読む

今あるもの:

- **実機と同じ LAN にある Mac を使う**。Mac は Tailscale に入っているので、外からは Mac に入り、そこから adb を使う。
  ラボの実機にはこれで足りる。出荷先の実機には使えない。
- **feed の path**。実機は自分の build 番号を path に入れて feed を読む。更新が済んだ実機は新しい番号の path を
  読みに来る。ただし Worker の記録（observability）はオフなので、今は見えない。

無いもの（どれも owner の判断が要る）:

- Worker のアクセス記録を pilot の path に限ってオンにする。端末の IP が記録に入るので、扱いを決めてからにする。
- 実機から結果を送る仕組み（telemetry）。LineageStats は既定でオフにしてあり、Awai の送信機能は無い。
- 実機に VPN を入れて adb を通す。ラボ専用で、出荷イメージには入れない。

## この文書で確かめていないこと

段階 3、4、6、8 は、この文書を書いた時点で実機での通しの記録が無い。pilot の初回公開（AWAI-3064）の結果が出たら、
上の表の「実機での確認」を更新する。
