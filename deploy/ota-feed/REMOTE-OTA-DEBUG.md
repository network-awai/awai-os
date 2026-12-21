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
| 4 | 公開: GitHub release に ZIP、`publish-index.py`、`wrangler deploy` | Mac | **owner の承認**（顧客向けの公開） | pilot の初回公開（1796450122）を別作業（AWAI-3064）が 2026-12-06 07:41 UTC に実施 |
| 5 | 実機が feed を読む | 実機 → `ota.awai.network` | 不要 | 確認済み。07:00 UTC は `[]`、07:41 UTC の公開後は 1796450122 の offer |
| 6 | 実機が取得して適用、再起動 | 実機 | 下の「6 の条件」による | feed からの 1796450122 が実機に入った（07:48 UTC までに slot b、`green`、起動成功の行）。取得と適用の開始は別作業（AWAI-4304）が Updater で操作した。実機が自分で適用する動作は**未確認**（画面を消して 5 分待っても始まらなかった） |
| 7 | 結果を読む | Mac（実機と同じ LAN） | 不要 | adb での読み取りは確認済み。LAN の外から読む経路は無い |
| 7' | adb が使えないときの再起動 | Comet（下の「Comet からの再起動」） | 不要 | 確認済み（2026-12-06 07:54 UTC） |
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

   まとめて読むには fleet-ops `collect-ota-readback`（読み取りだけ、[`android/desktop/pc-ab-device/osdk/README.md`](../../android/desktop/pc-ab-device/osdk/README.md); [`collect-ota-readback.sh`](https://github.com/network-awai/awai-os/blob/e73d317ad071e94b0190bec1f328483884d06c90/android/desktop/pc-ab-device/collect-ota-readback.sh) の後継、AWAI-4377）を使う。引数は adb の
   serial、期待する build、更新前の slot、必要なら `/sdcard/Documents/awai-ota-*.txt` の目印とその SHA-256。
   build、slot、`green`、目印のどれかが合わないと失敗で終わる。

   合格は、build が新しい番号、スロットが切り替わり、`green`、起動成功の行があること。
6. **取り下げ**: [README.md](README.md) の `--withdraw`、その後 `wrangler deploy`。空の `[]` に戻ると、実機は
   ダウンロードを始めていない offer を捨てる（`updater-empty-feed-withdrawal.patch`。実機では未確認）。

## 6 の条件（実機が自分で適用する条件）

`updater-pc-maintenance.patch` から読んだ内容で、実機では未確認。

- Updater の「Automatic PC maintenance」がオン。1796450122 までの build は既定がオフ。
  `updater-pc-default-on.patch` を含む build からは既定がオン。patch を当てた Updater の Kotlin は Gradle で
  コンパイルできた（2026-12-06、Mac、gad の build 出力の framework と SettingsLib の jar を使用）。Android の
  build（soong）と実機では未確認。
- 自動の適用は定期確認（Check every の間隔）の中で動く。画面を消した直後には始まらない。
- 画面が消えている、初期設定が済んでいる、検証済みで従量制でないネットワーク、外部電源。
- 入っている build より新しい offer だけを選ぶ。
- 適用後、約 20 分後に自動で再起動する（失敗時は間隔を倍にして再試行）。

オフのままでは、offer は Updater の一覧に出るだけで、人が Install を押すまで進まない。
適用の途中で電源が切れたり再起動したりした場合は、起動後に Updater が同じ適用をもう一度出し、UpdateEngine が続きから進める（`auto-resume`、`updater-ab-auto-resume.patch`、AWAI-4295）。feed の offer は新しい feed にまだ載っているときだけ、上の条件がそろってから再開する。同じ更新の自動の再開は 3 回まで。Kotlin と Java のコンパイルと判断の試験は済んだが、Android の build（soong）と実機、Cuttlefish では未確認。

## 人が要る箇所と、無くす方法

| 箇所 | なぜ要るか | 無くすには |
|---|---|---|
| Ed25519 の署名（段階 3） | 鍵が owner の Mac の Keychain にあり、この Mac 専用 | owner の判断。委任しない方針が記録されている（OSDK `ota-policy.mts`） |
| 公開の承認（段階 4） | 顧客向けの公開は owner の承認が要る | pilot の path に限った事前承認を owner が出す |
| 「Automatic PC maintenance」をオンにする（段階 6） | 既定がオフ | ラボの実機は 2026-12-06 にオンにし、確認間隔を Day にした（owner 承認）。出荷の既定をオンにし通知を出すことは owner が決定済み。patch は `updater-pc-default-on.patch`、Android の build と実機での確認はまだ |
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

## Comet からの再起動

Comet（GL.iNet の KVM、`glkvm.local`）は実機に USB のキーボードとマウスとしてつながっている。
2026-12-06 07:54 UTC に Comet から Ctrl+Alt+Del を送り、実機（1796450122、slot b）が再起動した。
約 40 秒で起動が済み、同じ build、slot b、`green`、起動成功の行、起動理由 `reboot` を adb で読んだ。

```
POST https://glkvm.local/api/hid/events/send_shortcut?keys=ControlLeft,AltLeft,Delete
```

- Comet にログイン済みのブラウザから送る。Comet の画面の「Ctrl+Alt+Del」でも同じ。
- 使いどころ: adb がつながらない、または `/data` を消してペアリングが切れたときの再起動。
  OTA の適用後（Updater が再起動待ち）にも使える。再起動で slot が切り替わることは、この経路では未確認。
- kernel が止まっているときは効かない。Comet の ATX（電源ボタン）は配線が無く（`/api/atx` が `enabled: false`）、
  強制の電源断はできない。
- Comet の Tailscale は 2026-12-06 時点でオフライン。LAN の外からは、同じ LAN の Mac のブラウザ経由で使う。
- 確認なしで即時に再起動する。物理キーボードの Ctrl+Alt+Del でも同じはずで（未確認）、出荷品での扱いは別に決める。

## Comet での install と復旧

KVM（GL.iNet の Comet、Comet Q）から、実機の再起動、起動メニューでの USB 起動、仮想メディアの切り替えを行う。
操作は [`android/desktop/pc-ab-device/lab/comet-kvm.js`](../../android/desktop/pc-ab-device/lab/comet-kvm.js) にまとめてある。
KVM の画面にログイン済みのブラウザのコンソールに貼り、`cometKvm` の関数を呼ぶ。パスワードは扱わない。

配線（実機 1 台につき）:

| KVM の口 | つなぐ先 | 無いとき |
|---|---|---|
| HDMI 入力 | 実機の映像出力 | 画面が読めず、起動メニューを検出できない |
| USB（対象 PC 用） | 実機の USB | キー入力と仮想メディアが届かない |
| ネットワーク | 操作する Mac から届く網 | 管理画面に届かない |
| ATX ボード | 実機の電源ボタンの端子 | OS がキー入力を受けないときの電源の入れ直しが手作業になる |

Comet Q の「対象 PC 用」の USB を Mac に挿すと、Mac には「Glinet Composite Device」（キーボード、マウス、ドライブ）として見える。
これは Mac を操作対象にする口で、Mac から KVM を管理する経路にはならない（2026-12-06 に確認）。

Recovery で工場イメージを書き直す流れ（2026-12-06 に Comet RM1V2、V1.7.0 と 7735HS で実行）:

1. gad で配信サーバーを待ち受ける（`serve-recovery.py assets-<build> 10.10.10.22 8772 10.10.10.250`）。実機の有線 LAN を gad と同じ網につなぐ。
2. KVM の仮想メディアで Recovery の ISO を選び、`await cometKvm.media(true)`。
3. `state = cometKvm.bootFromMenu({ entry: 3 })` で見張りを置く。`entry` は起動メニューで上から数えた位置（0 始まり）。
4. 実機を再起動する。Android が動いていれば `await cometKvm.reboot()`。止まっていれば電源を入れ直す。
5. 見張りが F7 で起動メニューを開き、仮想メディアを選ぶ。`state.status` が `selected` になる。
6. Recovery が gad からイメージを取り、書き込み、読み戻して検証し、30 秒後に再起動する。gad の `recovery-result.log` に
   `NVME_RELEASE_<build>_READBACK_VERIFIED` が出る。2026-12-06 は選択から完了まで約 90 秒だった。
7. `await cometKvm.media(false)` で仮想メディアを外す。

知っておくこと:

- Recovery v12 は LAN を起動時に 1 度だけ見る。つながっていないと `INSTALLER_NO_GAD_LAN` で止まり、何も書かない。
  止まった Recovery はキー入力を受けないので、`reboot()` は効かない。LAN をつないでから電源を入れ直す。
- Recovery v12 は boot_a / boot_b を書かない。1796450117 と 1796450123 は vbmeta の boot の digest が同じなので整合する。
  boot が変わる build に戻すときは、boot も書く Recovery が要る。
- 見張りは画面が暗くなってから F7 を送り、1 回選んだら止まる。起動メニューは中央の青い箱で見分ける（AMI のファームウェア）。
  別のファームウェアでは見分け方と `entry` を確かめ直す。
- Settings の「Erase all data」は使わない。GBL が recovery の起動を拒否して再起動を繰り返す（AWAI-4308）。初期化は上の Recovery で行う。
  押してしまった後は、misc だけを消す Recovery（[`lab/misc-recovery`](../../android/desktop/pc-ab-device/lab/misc-recovery/README.md)）で /data を残したまま戻せる（VM で確認、実機は未確認）。LAN と gad は要らない。
- Comet Q での実行は未確認。最初に `await cometKvm.info()` で、キーボード、仮想メディア、ATX の状態を読む。

## この文書で確かめていないこと

段階 3、8 は実機での通しの記録が無い。段階 6 は人が Install を押して feed からの更新が入ったところまでで、実機が自分で
適用する動作は未確認。offer があるのは 1796450121 向けの path だけなので、確かめるには次の build の公開が要る。
