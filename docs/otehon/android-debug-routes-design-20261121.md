# Awai OS の debug 経路の設計（PC・mobile）

2026-11-21、AWAI-3676。状態: **提案**。「owner 決定」と書いた項目は、決定済みと明記したもの以外は未決定。
この文書は設計と現状の記録であり、image・実機・権限を変更しない。

## 結論

- PC 版も mobile 版も、debug 経路は製品として設計されていなかった。あるのは検証 script が使う ADB だけである。
- PC 版の image は upstream の設定を引き継いでおり、ADB を有効にすると **TCP 5555 を全 interface で待ち受ける**。この repo に記録のある PC image は全て `userdebug` だが、出荷候補は `user` build で作られている（下の訂正）。
- 出荷 image は `user` build に限り、ADB を既定で無効にする（owner 決定 2026-11-21）。あわせて TCP 5555 の既定値と `android_insecure_adb` を外す（提案、実装は AWAI-3682）。対応する debug 経路は、PC・mobile とも USB debug と wireless debug の両方（owner 決定 2026-11-21）。PC の USB debug は実現方法が未調査で、対応機種と方法は別 issue で決める。

## 現状（測定）

### ソースと repo（2026-11-21 に読み取り）

| 項目 | 値 | 出典 |
| --- | --- | --- |
| PC image の土台 | LineageOS の `virt-common`（Awai の patch を上に当てる） | `android/desktop/pc-ab-device/patches/virt-common-awai-pc.patch` |
| ADB の TCP port | `service.adb.tcp.port=5555` が product の既定 | upstream `LineageOS/android_device_virt_virt-common` `configs/properties/product.prop`（`lineage-24.0`、最終変更 40557ac0、2025-03-04） |
| Awai の patch による上書き | なし（patch 群に `adb` の変更は `load_env` の 1 行だけ） | `android/desktop/pc-ab-device/patches/*.patch` |
| `android_insecure_adb` | grubenv から読まれ、`1` なら kernel に `androidboot.insecure_adb=1` を渡す。upstream の説明は「ADB の認証を無効にし、ADB root を有効にする」。既定は `0` | upstream `bootmgr/grub/grub-boot.cfg`、`configs/misc/grubenv.txt`、`README.md`。Awai の patch は同じ `load_env` 行を保持 |
| 記録にある PC image の variant | 全て `userdebug`（`test-keys` と `release-keys` の両方） | `android/desktop/vm-boot-check/README.md`、`android/desktop/derived-image/evidence/desktop-boot-20261117.json`、`android/desktop/pc-ab-device/evidence/*.json` |
| `user` build の PC image | repo には記録なし。Linear には `user / release-keys` の出荷候補の記録がある（2026-11-21 の訂正） | repo は同上を検索。Linear は AWAI-3061 のコメント（署名済み target-files `3adde12d…cc6d`、2026-11-21 15:18 JST） |
| PC 実機（6600H）の接続 | Mac と直結した LAN で `10.77.0.2:5555` | `android/desktop/persistence/README.md` |
| PC の VM の認証 | `android_insecure_adb=1`、または host の公開鍵を `/data/misc/adb/adb_keys` に書く。どちらも script に「VM only」と明記 | `android/desktop/pc-ab-device/kvm/*.sh`、`android/desktop/vm-boot-check/bm-boot-check.sh` |
| 初期設定前の ADB | 7735HS の RAM Live で「trade-in ADB が応答した」「制限された ADB では画面を取得できなかった」 | PR #302 の本文（未 merge、候補） |
| mobile（moto g05） | 利用者が USB debug を許可し、対象を明示した ADB shell で起動情報を取得 | `archive/android-bringup/mobile/moto-g05-lineage-core-acceptance-20261116.json` |
| wireless debug（ペアリング方式） | PC・mobile とも記録なし | repo 全体と Linear を検索 |

### 実機（2026-11-21 14:35 JST 頃、Mac から読み取りのみ）

| 対象 | 結果 |
| --- | --- |
| 6600H（`10.77.0.2`、MAC は記録と一致） | ping 応答あり。TCP 5555 は閉、18092 は開（HTTP 404）、22 は閉。Android は起動しておらず、ADB で読めない |
| moto g05 | Mac に接続されていない（`adb devices` は空） |

次の値はどの実機でも **unknown**（0 や「無効」ではない）: `ro.debuggable`、`ro.adb.secure`、`persist.sys.usb.config`、`service.adb.tcp.port`、`persist.adb.tcp.port`、`persist.adb.tls_server.enable`、`adb_keys` の有無、6600H の ADB を誰がどう承認したか。
取得方法（読み取りのみ。対象を明示する）:

```sh
adb -s <serial> shell 'for p in ro.build.type ro.debuggable ro.adb.secure persist.sys.usb.config service.adb.tcp.port persist.adb.tcp.port persist.adb.tls_server.enable ro.boot.insecure_adb; do echo "$p=$(getprop $p)"; done; settings get global adb_enabled; settings get global adb_wifi_enabled; ls -l /data/misc/adb 2>&1'
```

### 現状から言えること

- `userdebug` build は AOSP の一般的な挙動では ADB が既定で有効になる。そこに `service.adb.tcp.port=5555` が加わるので、`userdebug` の PC image を客先の LAN につなぐと 5555 が LAN から見える可能性が高い。この image での既定値は上のとおり未測定。
- `android/desktop/README.md` の「5555 を LAN に公開しない」は運用上の注意であり、image 側にそれを守る仕組みはない。
- grubenv は persist 区画にあるので、disk に書ける者は `android_insecure_adb=1` を設定できる。

## `user` build に残る経路（2026-11-21、upstream のソースを読み取り）

出荷候補が `user` build でも、次の 3 つは upstream の既定のままだと残る。どれも実機と候補 image では未測定で、ソースから読んだ挙動である。

| 経路 | 仕組み | 出典（`lineage-24.0`） |
| --- | --- | --- |
| 初期設定前の trade-in ADB | `user` build の初期設定中、`DeviceDiagnostics` が起動時に trade-in mode を開始する。条件は「ADB 無効・`ro.debuggable=0`・初期設定未完了・Wi-Fi 未接続」で、有線 LAN は条件に入らない。開始すると `adb_enabled=1` になり、**認証なし**で `adb shell tradeinmode` だけが通る。`tradeinmode evaluate` を実行すると初期設定を飛ばして制限のない ADB（認証なし）になり、次の起動で factory reset される | `LineageOS/android_packages_modules_adb` `docs/dev/adb_tradeinmode.md`、`LineageOS/android_frameworks_base` `TradeInModeService.java`、`LineageOS/android_build` `target/product/handheld_system.mk`（90d00638） |
| TCP 5555 | `service.adb.tcp.port=5555` があるので、上の trade-in ADB も、利用者が後から有効にした ADB も、USB ではなく LAN の 5555 で待ち受ける | `LineageOS/android_device_virt_virt-common` `configs/properties/product.prop`（5da81829） |
| 認証を外す切り替え | kernel の `androidboot.insecure_adb` か、`/metadata/.enable_insecure_debugging` という file があると、build variant に関係なく `ro.debuggable=1`、`ro.secure=0`、`ro.adb.secure=0`、`sys.usb.config=adb` に上書きされる。grubenv の `android_insecure_adb=1` と、GRUB の画面での kernel 引数の編集の両方から届く | `LineageOS/android_device_mainline_common` `libraries/libinit/libinit_mainline_common.cpp`、`libinit_misc.cpp`（e237088e） |

3 つを閉じる patch は `android/desktop/pc-ab-device/apply-shipping-debug-lockdown.py`（旧 [`apply-shipping-debug-lockdown.sh`](https://github.com/network-awai/awai-os/blob/9c99244fb409180a0f42a33518ecebdc1e14d73f/android/desktop/pc-ab-device/apply-shipping-debug-lockdown.sh)、AWAI-4378）にある（AWAI-3682）。patch は build も起動もまだ通していない。

## 設計（提案）

### 経路ごとの方針

| 経路 | PC 版 | mobile 版 | 既定 | 認証 |
| --- | --- | --- | --- | --- |
| USB debug | 対応する（owner 決定 2026-11-21。実現方法は未調査） | 対応する | 無効 | host の RSA 鍵を画面で承認 |
| Wireless debug（TLS、ペアリング） | 対応する | 対応する | 無効 | ペアリングコードまたは QR、その後 TLS |
| 平文の TCP 5555 | 出荷 image では**無効**。開発用 image と VM のみ | 対応しない | 無効 | 開発用: RSA 鍵。VM: 現行の insecure 設定を許す |
| `android_insecure_adb` | 出荷 image では**受け付けない**。VM の検証のみ | 該当なし | 0 | なし（認証を外す設定） |
| 初期設定前の trade-in ADB | 出荷 image では**無効**（owner 決定 2026-11-21） | 出荷 image では**無効**（同左） | 無効 | 該当なし（経路を閉じる） |

### 理由

1. **出荷 image は `user` build に限り、ADB を既定で無効にする（owner 決定 2026-11-21）。** `userdebug` は ADB root と `ro.debuggable=1` を持ち、利用者の端末に出すものではない。`android/lockscreen-design-qualification-20261116.md` も本番 build を `ro.debuggable` 0 と前提している。
2. **PC の network 経路は wireless debug。** 今の検証も network 経由である。wireless debug は TLS とペアリングがあり、平文の 5555 より LAN 上で安全。
3. **PC でも USB debug に対応する（owner 決定 2026-11-21）。** mobile 版と同じ 2 経路をそろえる。当初の提案は「対応しない」だったが、owner が両方に対応すると決めた。実現方法は下の「PC の USB debug の実現条件」のとおり未調査で、機種ごとに対応可否が分かれる可能性がある。
4. **平文の 5555 は開発用に限る。** 現行の検証 script（`10.77.0.2:5555` の直結）は開発用 image で使い続けられる。出荷 image からは `service.adb.tcp.port` を外す。
5. **`android_insecure_adb` は出荷 image で無効にする。** grub の `load_env` の一覧から外すか、`user` build で `androidboot.insecure_adb` を無視する。どちらにするかは実装 issue で決める。
6. **設定画面の導線は AOSP 標準のまま。** 「ビルド番号を 7 回」→ 開発者向けオプション → USB debug／wireless debug。Awai 独自の UI は足さない。

### owner 決定が要る点

- A. 出荷 image の build variant: **決定済み（2026-11-21）。`user` build に限り、ADB を既定で無効にする。** `userdebug` の image は開発と検証に限り、客先には出さない。**訂正（2026-11-21）**: 当初「`user` build の PC image は記録にない」と書いたが、調べたのは repo だけだった。AWAI-3061 の記録では、出荷候補は既に `user / release-keys` で build・署名されている。この文書はその image を自分では読んでいない。
- B. 初期設定前の trade-in ADB: **決定済み（2026-11-21）。出荷 image では無効にする。** 初期設定が終わる前に ADB が開いていると、端末を持っている人や同じ network にいる人が、owner の承認なしに端末へ届いてしまう。debug を有効にできるのは、初期設定が終わった後に利用者が明示的に操作したときだけにする。無効にする方法（AOSP のどの設定・service を止めるか）は未調査で、実装は AWAI-3682 で扱う。開発用の `userdebug` image での扱いはこの決定に含まれない。
- C. PC の USB debug: **決定済み（2026-11-21）。対応する。** wireless debug と両方に対応する。

### 未確認で、設計に影響する点

- AOSP の wireless debug の切り替えは Wi-Fi 接続を前提にしている。有線 LAN だけの PC で設定画面から有効にできるかは未確認。できない場合は、Ethernet でも有効にできるよう Settings を変えるか、PC では開発用 image の 5555 だけにするかを選ぶ。
- 6600H に Wi-Fi があるか、Android から使えるかは、この文書では調べていない。

## PC の USB debug の実現条件（image 側は 2026-12-24 に確認、実機側は未測定）

USB で ADB を受けるには、PC 側が USB の device として動く必要がある。次の 3 点がそろうかを機種ごとに調べる。

| 条件 | 調べ方（読み取りのみ） | 現状 |
| --- | --- | --- |
| 1. device mode で動く USB controller とポートがある | 実機で `ls /sys/class/udc`、`ls /sys/class/typec`、`ls /sys/class/usb_role`、USB controller の PCI ID | **unknown**（6600H、7735HS、7735H とも。実機での読み取りが要る） |
| 2. kernel に UDC の driver、gadget、FunctionFS がある | build した kernel と module を確認 | **ほぼある**（2026-12-24、下の記録）。FunctionFS の設定値そのものは読めていない |
| 3. Android 側が gadget で ADB を出す（`sys.usb.config`、USB HAL、init の設定） | image の init と HAL を確認 | **ある**（2026-12-24、下の記録）。実際に動くかは未測定 |

### 2026-12-24 の読み取り（条件 2 と 3）

対象は署名済み target-files `1796450139`（`user` / `release-keys`、kernel `7.3.0-gaef13bd66e42`、kernel の SHA-256 `2006474910a2b3a530c6c2a17cae4fc7eb480efdff08e1ba100b4dc9eb35960e`）。ファイルを読んだだけで、起動も実機での確認もしていない。

- `dwc3.ko` は device mode 込みで作られている（`usb_gadget_udc_reset` と `usb_role_switch_register` を参照）。`usb_f_midi.ko`、`usb_f_uac2.ko`、`usbip-vudc.ko` と、Type-C・UCSI の module もある。
- `dwc3-pci.ko` が対応する AMD の PCI ID は `1022:7912` と `1022:163a` の 2 つだけである。機体の USB controller がこのどちらかでなければ、今の module では device mode にならない。
- kernel に設定（IKCONFIG）が埋め込まれていないので、`CONFIG_USB_CONFIGFS_F_FS` の値は直接読めていない。
- `init.mainline.usb.rc` は `ffs.adb` の gadget を作り、USB HAL は `android.hardware.usb-service.basic` が入っている。`ro.adb.secure=1`。

したがって、機種ごとに残る確認は条件 1 だけである。実機で `/sys/class/udc` が空なら、その機種は wireless debug だけになる。

- 条件 1 を満たさない機種では、ソフトウェアだけでは USB debug を実現できない。その場合の扱い（その機種は wireless debug のみとする、対応ポートを持つ機種を要件にする、など）は調査結果を見て owner が決める。
- USB の A-A ケーブルや host 同士の直結では ADB は通らない。
- USB の Ethernet adapter を挟んだ接続は network 経路であり、USB debug ではない。

## 検証（対応すると決めた経路ごと）

各項目は実機で行い、負の対照を必ず付ける。VM の結果は実機の受入に読み替えない。

| # | 対象 | 手順 | 合格 | 負の対照 |
| --- | --- | --- | --- | --- |
| V1 | PC 出荷 image | 初期設定直後に上の読み取りコマンドの値を console から取得し、LAN の別 host から 5555 に接続 | `ro.debuggable=0`、`adb_enabled=0`、5555 に接続できない | 同じ手順を開発用 image で行い、5555 に接続できることを確認（検査が効いている証拠） |
| V2 | PC 出荷 image | grubenv に `android_insecure_adb=1` を書いて起動 | ADB は無効のまま。認証は外れない | 開発用の VM image では同じ設定で認証が外れる |
| V3 | PC wireless debug | 設定画面で有効にし、Mac から `adb pair` → `adb connect` → `adb shell getprop` | ペアリング後に shell が開く | ペアリングしていない host からの `adb connect` が拒否される。無効に戻すと接続が切れる |
| V4 | mobile USB debug、PC USB debug（対応機種） | 有効にして Mac に接続 | 画面の承認後に shell が開く | 承認前は `unauthorized`。承認を取り消すと再び `unauthorized` |
| V5 | mobile wireless debug | V3 と同じ | V3 と同じ | V3 と同じ |
| V7 | PC・mobile の出荷 image | 初期設定を終える前（Welcome 画面）に、USB と LAN の別 host から `adb devices`、TCP 5555 への接続、`adb shell` を試す | 端末が見えない、または接続できない。shell は開かない | 同じ手順を trade-in ADB が有効な image（現行の 7735HS RAM Live と同じ構成）で行い、応答することを確認 |
| V6 | 両方 | 再起動後の状態 | wireless debug は再起動で無効に戻る（AOSP の既定）か、設定どおり | 記録のみ |

証跡は日付つきの JSON で `android/desktop/` と `android/` の該当 directory に置き、コマンド、ADB の version、image の SHA-256、結果を書く。

## 子 issue に切る作業

1. 6600H と moto g05 の現行値の読み取り測定（上のコマンド。端末が Android を起動し、接続できるとき）。
2. PC 出荷 image: `user` build、`service.adb.tcp.port` の削除、`android_insecure_adb` の無効化（決定 A の後）。
3. PC の wireless debug を有線 LAN で有効にできるかの確認と、V3 の実機検証。
4. mobile の V4・V5 の実機検証。
5. trade-in ADB を出荷 image で無効にする（決定 B。AWAI-3682 に含める）。
6. PC の USB debug: 上の実現条件を機種ごとに調査し、対応機種と実装方法を決める。

## この文書がしていないこと

- image、patch、実機、grubenv、ADB の承認状態の変更。
- LineageOS fork の全ソースの調査。読んだのは upstream の `virt-common` の該当 file と、この repo の patch だけである。
- `userdebug` build の ADB 既定値の実測。
