# AWAI-3064 初号機 OTA 登録承認の接続条件

固定比較は [Draft #568](https://github.com/network-awai/awai-os/pull/568) の `15e86062b81e5976857899f8e9e87c8a824cddf5`、親 #555 の `a70afbbf1fe1e60f08e6c048a7d36422702bc0ee`。対象は PC-7735HS-01。Kanji #425/e8003・e8006 と Awai OS #441/e8005 が示す未接続箇所は Updater UID 内の登録呼出元。

## 確認できた契約

- Organizer #808/e12991・e12992 は既設ホストの Cloudflare Managed CA に対する合成 CSR の発行・失効と、委任済み Organizer の D1 条件付き停止操作を記録している。Kagishi は鍵／証明書と実環境の独立照合、認証済み Awai OS 担当は対象端末の登録を受け持つ。
- 現行内部 authority は配信 Worker が信頼済み TLS 接続から得た fingerprint、origin、device、installedBuild、digest を D1 primary に照会し、active な行の主体・世代・期限を返す。この照会は既存 grant に基づく配信判定で、端末宛ての登録承認発行サービスはこの固定ソースにない。
- 固定 Updater は内部 `FirstUnitMode.registerEnrollment(Approval)` と app-private/device-protected の登録保管、起動時読み戻し、許可された alias の Android Keystore leaf fingerprint 検証を持つ。既存 API は呼出側が承認済み Grant を返す前提。その呼出元と署名の検証元は未接続。

## 接続前に既存窓口から固定する入力

| 担当 | 要求・返却に必要な確認 | 欠測 |
| --- | --- | --- |
| Organizer（委任済み承認・書込担当） | 登録の認証済み要求入口と認可主体、端末／要求への一意な束縛、承認として署名する正確なデータ形式と検証鍵の信頼根・更新ルール、承認の期限と再使用判定。承認済み／拒否／不明の区別と、現行世代・失効を確定する読み戻しの責任者と方式。 | 要求 API／入力形式、署名済み承認の返却仕様と署名検証根、鮮度・現行性の照会契約。 |
| Kagishi（独立照合） | Updater UID 内の既存 alias と leaf/SPKI 照合に使える承認済み証拠と、Cloudflare 発行結果・失効状態が当該登録要求と同じものである返却。 | UID 内への証明書チェーン設定経路、証明書指紋と対象端末／呼出要求の照合証拠。Managed CA の発行結果から登録承認の署名を推定しない。 |
| 認証済み Awai OS（端末側） | 同一 PC 台帳と実 Updater APK／UID、当該 UID の alias／leaf、公的に確認済みの app 主体・現行世代、正式 origin／機種／元版、署名済み ZIP の digest／bytes／目標版／SDK、私有 R2 の版に対応する配信 pin。 | 信頼済み署名承認を受け取る同 UID 呼出元と固定製品候補を結ぶ一次証拠。 |

この表は確定のための不足一覧。新しい署名形式、経路、トラストアンカー、資格供給元としては扱わない。契約が確定したら、同 UID の呼出元で署名・認可・現行性・対象端末・配信 pin を検証し、Keystore の実エントリと一致した承認だけを既存 `Approval` に渡す。未承認、別端末、別 pin、旧世代、鍵不一致は有効化前に拒否。発行・失効／停止と登録の証跡、および同 UID 正例と Android 再起動後の読み戻しを、初号機の受入票と同じ試験 ID で記録する。

今回の局所回帰は既存ストアの合成入力と再オープンの証拠。実際の署名承認による同 UID 登録、Android 再起動後の読み戻し、同一機での認可 offer・適用／FD／Binder／A/B は未実証。Kanji #425/e8006 の無証明書 HTTP 503・0 B は設定前の基線。固定 `a9af9d3b` の開発機再導入と上位 OTA 先行組立は独立して継続する。
