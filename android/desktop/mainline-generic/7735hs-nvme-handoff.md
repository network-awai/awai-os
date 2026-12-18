# 7735HS NVMe A/B の引き継ぎ

2026-12-03 JST | Ryzen 7 7735HS | Mainline Generic x86_64

次の作業は NVMe から起動する A/B ベースの導入。RAM Live のデータは検証用で、移行先への復元は不要。NVMe の既存 GPT と内容は、実ディスクを読み取ってから判断する。現時点で NVMe への書き込み、A/B の冷間起動、実機 OTA は未実施。[現行作業と実機証跡](https://linear.app/kotobalabs/issue/AWAI-3064)

> **2026-12-18 の状態（この文書の後に進んだこと）。** 実機は NVMe の A/B（スロット `_a` と `_b`）、製品鍵、検証起動 green、locked、user ビルドで動いている。OTA は 2026-12-06 の 1796450118 → 1796450119 から何度も適用し、2026-12-18 には署名の検査、電源断からの復旧、起動しない版からの自動の戻りを実機で確かめた（[AWAI-4296](https://linear.app/kotobalabs/issue/AWAI-4296)）。下の表と手順は 2026-12-03 の RAM Live の記録で、今の実機の状態ではない。

## 実機で詰まった箇所

| 症状 | 確認したこと | 次の切り分け |
| --- | --- | --- |
| 再起動後も RAM Live の画面になる | Comet のマウント表示は `Mainline-Generic-7735HS-Integrated-Dev-Live-v3.2.iso`。Android は `sr0` が見え、`/data` と `/metadata` を tmpfs で使用 | Comet のマウント、ファームウェアの起動選択、OS のマウントを別々に読む。導入後は光学メディアを外して冷間起動し、NVMe のパーティションと現在のスロットを照合 |
| Comet の CLI から画面を取得できない | 試した CLI はストリーマー認証で HTTP 401。ログイン済みの Comet 管理画面から映像とマウント名を確認できた | 401 の場合は、まず管理画面でストリームが生きているか確認。CLI の TLS 検証と認証が成立する設定で再試行する |
| 有線 ADB が応答しない | `eth0` は carrier あり。IPv4 なし、IPv6 はリンクローカルのみ。`service.adb.tcp.port=0` | リンク、IP 割り当て、ADB のリスナーを個別に確認。Wi-Fi の Wireless debugging は認証付きペアリングで接続できた。ペア設定ポートと通常の接続ポートは設定画面でそれぞれ確認 |
| RAM Live から NVMe を探しても見えない | PCI で NVMe コントローラーを列挙。ドライバーのバインドとブロックデバイスの列挙は無し。モジュールは vendor 側にあったが、通常の ADB shell と `ro.debuggable=0` では読み込めなかった | NVMe ドライバーありの救援環境で `lsblk` と GPT を読み取り専用で取得。既存の [LAN Live 診断](../netboot/README.md) はローカルディスクが見えると停止する設計 |
| HTTPS で OTA の応答があるが適用できない | 7735HS の Android TLS trust で pilot フィードは HTTP 200、対象の配信は 0 件。稼働中は `ro.build.ab_update=false`、スロット未設定、Verified Boot は orange、fingerprint は test-keys | 経路疎通、署名検証、受理、スロット切替を別々に記録。正式 OTA 検証は署名済み NVMe A/B ベース起動後に行う |

実機識別と診断は認証済みの同一 `adb -s "$SERIAL"` で実施する。別端末も接続されるため、未指定の `adb shell` は使わない。認証情報やペア設定コードは記録に含めない。

```sh
adb devices -l
adb -s "$SERIAL" shell getprop ro.build.fingerprint
adb -s "$SERIAL" shell getprop ro.build.ab_update
adb -s "$SERIAL" shell getprop ro.boot.slot_suffix
adb -s "$SERIAL" shell getprop ro.boot.verifiedbootstate
adb -s "$SERIAL" shell getprop service.adb.tcp.port
adb -s "$SERIAL" shell ip addr show dev eth0
adb -s "$SERIAL" shell cat /proc/partitions
adb -s "$SERIAL" shell 'grep -E " /(data|metadata) " /proc/mounts'
```

## 書き込みと検証の再開順

1. **救援メディアで NVMe を識別する。** Linux で `lsblk -b -o NAME,TYPE,SIZE,RO,MODEL,FSTYPE,PARTLABEL,PARTUUID` と `sfdisk --json "$NVME_DISK"` を読み、既存 ESP とパーティションの範囲を確定する。旧 `Mainline-Generic-7735HS-NVMe-Dev.iso` の `WRITE` は単一系統の開発イメージでディスクを上書きする。救援用 `7735HS-NVMe-Inspect.iso` は書き込みスクリプトと旧ペイロードを取り除いた調査用の媒体。隔離 VM で UEFI から調査用 GRUB メニューに到達し、実機でのディスク読み取りは未確認。A/B ベースは別途用意する。
2. **gad 上の成果物を照合する。** 21mbp の Extreme SSD を有線経由で使用中。先行 target-files、otatools と後続の差分ビルドは同じ出力を使うため、既存キューのログと排他状態を確認する。対象は `lineage_Generic_x86_64_awai_ab`。完成後に source revision、fingerprint、target-files の SHA-256、AVB 公開鍵、署名クラスを同じ候補の記録に紐づける。
3. **ブートチェーンと GPT を確認する。** [A/B 移行手順](ab-migration.md) と [ブートハンドオフ仕様](ab-boot-handoff.md) を使う。A/B のパーティション配置、UEFI、AVB、ロールバック保護、スロット選択と成功マークを実イメージで検証する。保護済み状態を提供するバックエンドと製品信頼設定は [GBL の作業](https://github.com/network-awai/awai-os/pull/614) で追跡中。通常起動の v2 ディスク識別とリカバリー経路を混ぜると Android の first stage で停止する。
4. **NVMe に導入して、光学メディアなしで起動する。** 実ディスクの既存 GPT と配置計画を照合し、対象と書き込み範囲が確定したイメージを使う。冷間起動後、NVMe と選択スロット、Verified Boot、初期セットアップから Home までを記録する。
5. **正式 OTA を受理する。** `Generic_x86_64` 向けの署名済み更新を適用し、再起動後の fingerprint、切替先スロット、成功マーク、標準 APK の版と署名、A/B ベース上の検証データの保持、中断復旧とロールバックを同じ実機で確認する。実機証跡を [AWAI-3064](https://linear.app/kotobalabs/issue/AWAI-3064) に記録する。
