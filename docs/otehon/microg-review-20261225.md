# microG の確認（使わない）

2026-12-25、[AWAI-2978](https://linear.app/kotobalabs/issue/AWAI-2978)。ソースを読んだだけで、端末には入れていない。

**結論: Awai OS には入れない。** owner は 2026-12-07 に Awai Services を選んだ（`q-gms-equivalent`）。ソースを読んだ結果もこの選択と合う。
製品の build では署名の偽装が働かず、既定で Google のサーバーと、Google が配るコードに頼るため。

| 見たこと | 分かったこと | 出どころ |
| --- | --- | --- |
| 版 | `v0.3.19.252432`、2026-12-21 公開、commit `998388eba3cc2e09deae4a5387c962e3fc6770e4` | [release](https://github.com/microg/GmsCore/releases/tag/v0.3.19.252432) |
| ライセンス | 本体は Apache-2.0。`LICENSES/` に CC-BY-4.0 と CC0-1.0 もある。`cryptauth` の proto は Chromium の BSD 形式。`hms` の地図は Huawei の配布物に頼る（既定では無効） | 同じ commit の `LICENSE`、`LICENSES/`、`play-services-core-proto/src/main/proto/cryptauth/LICENSE`、`settings.gradle` |
| 署名の権限 | `android.permission.FAKE_PACKAGE_SIGNATURE` を求め、`fake-signature` で Google の署名を名乗る | `fake-signature/src/main/AndroidManifest.xml` |
| LineageOS 24 の扱い | microG の鍵で署名した `com.google.android.gms` と `com.android.vending` だけに許す。**debuggable な build だけ**で、製品（user）の build では常に拒否する | [`MicrogUtils.java`](https://github.com/LineageOS/android_frameworks_base/blob/a13cf5bff16adc794aabde96c1855f2851fcbd4f/core/java/com/android/internal/content/MicrogUtils.java) の `isMicrogSigned` |
| 本体の権限 | manifest に 35 種。常時の位置、カメラ、連絡先、電話の状態、アカウントの管理を含む | `play-services-core/src/main/AndroidManifest.xml` |
| Store の代わり（`vending-app`） | アプリの導入と削除、全アプリの一覧の権限を求める | `vending-app/src/main/AndroidManifest.xml` |
| 通信先 | `www.googleapis.com`、`accounts.google.com`、`android.clients.google.com`、`play-fe.googleapis.com` などがソースに書かれている | 同じ commit の `play-services-core`、`vending-app` |
| 外から来るコード | DroidGuard は、受け取った APK を `DexClassLoader` で読み込む | `play-services-droidguard/src/main/kotlin/org/microg/gms/droidguard/HandleProxyFactory.kt` |

## この確認で言えないこと

- どの Google API が実際に動くか、電池をどれだけ使うかは測っていない。
- 依存ライブラリのライセンスは、一つずつは確かめていない。
- 署名の偽装が動いても、端末が Google の認定や Play Integrity に合格したことにはならない。

## 考え直す条件

利用者が「Google のサービスが要る、この 1 つのアプリ」を挙げ、代わりがないとき。そのときも製品の OS は変えず、
その人が選んで入れる別の profile として考える。
