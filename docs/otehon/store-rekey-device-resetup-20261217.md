# 既存端末の Store を鍵の一覧 sequence 3 に作り直す手順（2026-12-17、codex:awai-pkg-wamei）

対象: 2026-12-17 より前に作った Itonami Store（`network.awai.store`）が入っている端末。moto g05、Awai OS の VM、7735HS などが該当する。
理由: Store の信頼の起点（root）を、21mbp のキーチェーンにある新しい鍵に替えた。owner はこの変更を 2026-12-17 に決め、既存端末の作り直しを了承した。
この手順は `itonami-store-key-list-moto-g05-20261122.md`（sequence 2 / `r114` / pointer sequence 5）に代わる。

## 何が変わったか

| | 以前（sequence 2） | 現在（sequence 3） |
|---|---|---|
| root | `8707b4bb…` | `90e7742dee3d656ce4dbbd479089d5e2332c08894c65c8707e586dcf03803e29` |
| カタログ鍵 | `73e8cf0d…` | `ff4460bb038c5c2fd126454e390dd791264593e46ac5eaab792762ef41d5b5e6` |
| pointer 鍵 | `c1587368…` | `14c0686c58dc284882057545ce4fa881b126f072d6ab806b0f6fcf32c035dbc8` |
| 鍵の置き場所 | Mac の `~/.android/awai-store-dev/*.p12` | 21mbp のログインキーチェーン（取り出せない鍵。`android/store-keychain/`） |
| 公開カタログ | `r114`（17 件） | `r115`（20 件。`network.awai.yotei`、`network.awai.hozon` と、それぞれの引き継ぎ版を含む） |
| pointer | sequence 5 | sequence 6 |

root は Store の build に固定されている（`assets/store-root.der`）。以前の build は新しい鍵の一覧を `keys-signature` で拒否し、同梱の sequence 2 の一覧を使い続ける。新しい pointer（sequence 6）も、新しいカタログ（`r115`）も受け付けない。**Store を作り直すまで、その端末の自動更新は止まる。** Home などほかの app は root を持たないので、作り直さなくてよい。

Store の APK は今も開発用の debug 鍵（`2507930b…`）で署名している。だから同じ署名者の上書き（`adb install -r`）で入れ替えられる。Store のデータと、ほかの app はそのまま残る。端末の初期化はしない。

## 0. 用意（21mbp）

カタログ鍵は 21mbp のキーチェーンから出ない。だから **Store の build は 21mbp でだけ行える。**

1. `network-awai/awai-os` の `main` を取る。この手順を含む commit かそれ以降にする。
2. 署名用プログラムを 1 回だけ作る。すでに `~/.local/libexec/awai-store-keychain` があれば、この手順は飛ばす。

   ```
   swiftc -O -o ~/.local/libexec/awai-store-keychain android/store-keychain/AwaiStoreKeychain.swift
   ~/.local/libexec/awai-store-keychain inspect awai-store-catalog-20261217
   ```

   `inspect` が `"extractable":false`、`"exportRefused":true` と鍵 ID `ff4460bb…` を返せばよい。作り直したプログラムを初めて使うときは、macOS がキーチェーンの利用許可を求めることがある。そのときは 21mbp で許可する。

3. 端末の今の状態を記録する（`<serial>` は `adb devices` の値）。

   ```
   adb -s <serial> shell dumpsys package network.awai.store | grep -m1 versionCode
   adb -s <serial> shell run-as network.awai.store cat shared_prefs/online.xml
   ```

   `versionCode` より大きい `--version` で build する。`online.xml` の `highest` は、端末が受け入れた最大のカタログ revision（巻き戻しの下限）である。`highest` が 115 以下なら `--catalog-revision 115` でよい。115 を超える場合は `highest` 以上の値を使う。

4. 戻すときのために、今の Store の APK を保存する。

   ```
   adb -s <serial> shell pm path network.awai.store
   adb -s <serial> pull <表示された base.apk の path> store-before-resetup.apk
   ```

5. Store を build する。

   ```
   python3 android/build.py --version <n> --skip-cljs --store-only \
     --online-pins android/online-pins.dev.json --catalog-revision 115 \
     --yotei-apk store/distribution/dev-20261217-r115/awai-yotei.apk \
     --yotei-handover-apk store/distribution/dev-20261217-r115/yotei.apk \
     --out <空の directory>
   ```

   - カタログは、キーチェーンのカタログ鍵 `awai-store-catalog-20261217` で署名される。`~/.android/awai-store-dev` の p12 はもう使わない。`build.py` はそれを拒否する。
   - 鍵の一覧と root は、公開中のもの（`store/latest/keys-envelope.json` と `store/keys/store-root.der`）が同梱される。build の記録（`build.json` の `trust`）は `sequence: 3`、`root: 90e7742d…` になる。

## 1. 端末に入れる

```
adb -s <serial> install -r <out>/store-v<n>.apk
```

Store が Awai OS の image に system app として入っている端末（`/system/product/app/AwaiStore`）でも、署名者が同じなので、この上書きが更新として入る。

## 2. 確かめる

1. Store を開く。ネットワークに繋がっていれば、公開中の pointer（sequence 6）を読み、`r115` を受け付ける。
2. 次を確かめる。

   ```
   adb -s <serial> logcat -d -s AwaiStore | grep -i "refused\|rejected"
   adb -s <serial> shell run-as network.awai.store cat shared_prefs/online.xml
   ```

   - 拒否の行（`online catalog refused: …`、`online pins rejected: …`）が出ていない。
   - `online.xml` の `highest` が `115`。
3. Store の一覧に Yotei、Yotei（引き継ぎ）、Hozon、Hozon（引き継ぎ）が出る。

## 3. 新しいアプリ ID に移る（データを持っている端末）

アプリ ID は変えられない。だから新しい ID の app は別の app として入り、古い ID の最終版がデータを渡す。どちらも同じ開発用の署名者である。

1. 古い ID の app を、Store で「引き継ぎ」版に更新する。Yotei は `network.itonami.yotei` 3000、Hozon は `network.awai.drive` 2000。
2. 新しい ID の app（`network.awai.yotei`、`network.awai.hozon`）を Store から入れて開く。開いたときに、古い ID のデータを 1 回だけ取り込む。
3. 取り込んだ予定、ファイル、保管庫が新しい app に見えることを確かめる。古い ID の app とそのデータは消さない。確かめ終わってから、owner が消すかどうかを決める。

## 4. image に Store が焼き込まれている端末

Awai OS の image を作るとき、build した Store（とその root）が入る。7735HS の A/B image では、特権の更新サービスにも Store の鍵の一覧が入る（`deploy/fdroid/stage-installer.py`）。

- 手順 1 の上書きで、その端末の Store は新しい root で動く。
- ただし工場出荷状態に戻すと、image の中の古い Store に戻る。そのときは手順 1 をやり直す。
- これから作る image は、この commit 以降の `main` から build すれば新しい root を持つ。image の作り直しと書き込み（flash）は端末を書き換える作業なので、owner が行う。

## 失敗したとき・戻し方

- **`keys-signature` が出る:** 古い build を入れた。手順 0 からやり直す。build の記録の `trust.root` が `90e7742d…` であることを確かめる。
- **「追加を停止しました」と出る:** 同梱カタログの revision が、端末の下限（`highest`）より古い。`--catalog-revision` に `highest` 以上の値を指定して build し直す。
- **元に戻す:** `adb -s <serial> install -r -d store-before-resetup.apk`。古い Store に戻るので、自動更新は止まったままになる。
- 鍵の一覧と pointer の公開を取り消すときは、`store/latest/` を前の commit に戻す。sequence 2 の公開物は `store/keys/retired/` に残してある。sequence 3 を一度受け入れた Store は sequence 2 を受け付けないので、その Store には、キーチェーンの root で署名した新しい sequence を出す。
