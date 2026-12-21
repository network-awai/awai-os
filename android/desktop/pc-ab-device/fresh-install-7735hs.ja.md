# 初期状態の 7735HS に Awai OS を入れる（Comet 経路と USB 経路）

箱から出した 7735HS を、Android の初期設定画面が出るところまで持っていく手順です（AWAI-4359）。
経路の記録は `osdk/route-7735hs-fresh-install.json` にあり、次のコマンドで今いちばん安い道筋が出ます。

```bash
cd android/desktop/pc-ab-device/osdk && node route.mts plan --in route-7735hs-fresh-install.json
```

## どちらの経路でも同じこと

BIOS の設定は必ず 1 回要ります。出荷イメージの GBL は、Secure Boot が有効でないと起動しないためです。
鍵を登録しただけでは有効にならず、BIOS の Secure Boot の項目を Enabled にします（工場出荷時は Disabled）。

順番は次のとおりで、入れ替えません。

1. 製品の UEFI 鍵（db、KEK、PK）を登録する。Setup Mode の機体にだけ書ける。
2. BIOS で Secure Boot を Enabled にする。
3. db v2 の証明書を追加する。インストーラーと出荷イメージの GBL は db v2 で署名されている。
4. 出荷イメージを内蔵 NVMe に書き、読み戻して確かめる。
5. NVMe から起動し、初期設定画面を見る。

守ること。

- BIOS の Administrator Password は開かない、入れない。キーは 1 回ずつ送り、そのたびに画面を読む（まとめて送ると取りこぼして、パスワードの作成画面が開いたことがある）。
- 初回起動の後で起動順を変えない。609cbf で NVMe を先頭にしたら GBL が `SLOT_STORAGE` で起動を拒み、元の順（PXE IPv4、PXE IPv6、UEFI OS）に戻した（2026-12-08）。
- 内蔵 NVMe の中身は消える。空でも fleet のディスクでもない場合、インストーラーは書かずに止まり、`approve-wipe` を待つ。
- 鍵の登録、署名、ディスクの上書きの承認は、この文書では与えない。7735hs-fleet-1 の機体については、鍵の登録（2026-12-07）と NVMe の上書き（2026-12-03）が決まっている。それ以外の機体は別に決める。

## Comet 経路（推奨）

人の作業は、配線と電源ボタンの 1 回だけです。BIOS の設定も Comet のキーボードで行います。
全段が実機で通っています（609d34 と 609cbf、2026-12-07）。

要るもの: Comet（HDMI と USB）、gad と同じスイッチにつながる LAN ケーブル、gad の fleet server（`:8777`）と PXE 用の dnsmasq。

| 段 | 誰が | すること | 確かめること |
| --- | --- | --- | --- |
| 1 | 人 | Comet の HDMI と USB、LAN、電源をつなぐ。まだ電源は入れない | Comet の keyboard が online |
| 2 | gad | 機体の LAN の MAC を `/srv/awai-fleet-pxe/pxe.hosts` に載せ、tag を `enroll` にする（`fleet-ops register-unit`、`pxe-boot-one`）。MAC が分からなければ、先に電源を入れて PXE の画面か dnsmasq の log の `ignored` の行から読む | dnsmasq が hosts を読み直した |
| 3 | 人 | 電源ボタンを押す | 起動順の先頭が PXE なので、登録用 UKI が起動する |
| 4 | 機体 | 登録用 UKI が db、KEK、PK を書き、読み戻し、自分で再起動する | fleet server に `uefi-enrolled-db`、`-KEK`、`-PK`、`uefi-done`。直後は `setup=1` のままで正常 |
| 5 | gad | tag を `ignore` に戻す | |
| 6 | Comet | 再起動の POST 中に Delete を約 0.7 秒ごとに送り、BIOS に入る。→ を 3 回で Security、Secure Boot を選んで Enter、Secure Boot を Enabled、F4、Enter | Secure Boot [Enabled]、System Mode User |
| 7 | gad、機体 | `append-db-v2.efi` を PXE で 1 回渡す | `uefi-appended-db`、報告が `setup=0-secureboot=1`、db が 1797 バイト |
| 8 | gad、機体 | `fleet-ops plan --kind arm-pxe-install` と `run`（tag `installrc`）。機体を再起動すると `installer-fleet-rc.efi` が出荷イメージを取得して書く | `readback-verified`、`done` |
| 9 | gad | `disarm-pxe`（tag を `ignore` か `inet` に） | |
| 10 | Comet | 機体は自分で再起動する。PXE の待ち時間の後に NVMe から起動する | GBL の `AVB verification passed`、`Color: green`、Android の初期設定画面 |

BIOS に入れないとき。

- 0.2 秒ごとに送ったときは入れなかった（609d34、2026-12-06）。0.7 秒ごとで入れた。
- 電源を入れたままの再起動は、Linux が動いていれば Comet の Ctrl+Alt+Del で起こせる。登録用 UKI とインストーラーは自分で再起動するので、その POST を使う。
- 電源を切った状態からの起動で BIOS に入れるかは未確認。入れなければ、人が電源を入れ直す。

使えなかった道。

- Comet の仮想メディアからの起動。609d34 では F7 の起動メニューに出ず、起動順でも NVMe の後ろだった。そのため PXE を使う。
- Comet Q の snapshot（API）は画像にならないことがある。画面は Comet の Web 画面か kvm-pilot で読む。

## USB 経路

Comet が無いとき、または PXE を使えないときの道です。機体の前に人がいて、キーボードと画面で操作します。
**この経路は実機で一度も通していません。** USB メモリに置くファイルは PXE で配っているものと同じなので、動くと見ていますが、推測です。

要るもの: USB キーボード、モニター、FAT32 の USB メモリ、gad と同じスイッチにつながる LAN ケーブル（段 4 で要る）。

USB メモリには、その段のファイルを `EFI/BOOT/BOOTX64.EFI` という名前で置きます。段ごとに入れ替えるか、3 本用意します。
ファイルは gad の `/srv/awai-fleet-pxe/` にあります。置く前に、コピーの SHA-256 が gad の元のファイルと同じことを確かめます。署名の記録は `uefi-keys/README.md` の表にあります。

| 段 | ファイル | すること | 確かめること |
| --- | --- | --- | --- |
| 1 | `enroll-product-v1.efi` | 電源を入れて F7、USB メモリを選ぶ | 画面に `AWAI_UEFI enrolled-db`、`-KEK`、`-PK`、`done`。自分で再起動する |
| 2 | なし | POST 中に Delete で BIOS に入り、Security › Secure Boot を Enabled、F4 で保存 | Secure Boot [Enabled]、System Mode User |
| 3 | `append-db-v2.efi` | F7、USB メモリを選ぶ | `AWAI_UEFI appended-db` |
| 4 | `installer-fleet-rc.efi` | LAN をつなぎ、F7、USB メモリを選ぶ。イメージは gad から LAN で取得する | fleet server に `readback-verified`、`done` |
| 5 | なし | USB メモリを抜く。機体は自分で再起動する | GBL の `Color: green`、初期設定画面 |

USB だけでは完結しません。出荷イメージ（展開後 32 GiB）は gad から LAN で取ります。
イメージを USB メモリに入れた、ネットワークなしのインストーラーはまだありません。`installer/` が作る ISO は未署名で、Secure Boot が有効な機体は起動を拒みます。
作るには、インストーラーの build、db 鍵での署名（owner の承認）、実機での確認が要ります（`secure-boot.mts` の `fleet-efis-signed`）。

未確認の点。

- 電源を切った状態から F7 の起動メニューに入れるか。
- F7 の起動メニューに USB メモリが出るか（Comet の仮想メディアは出なかった）。
- 段 1 の UKI は、ネットワークが無くても書き込みと読み戻しをする（報告だけが届かない）。コードではそう読めるが、実機では見ていない。

## 初期設定画面の後

初期設定、Wi-Fi、配信元からの更新は別の記録です（`osdk/route-609cbf.json`、`deploy/ota-feed/REMOTE-OTA-DEBUG.md`）。
工場での USB の導入手順（簡体字）は `factory-setup.zh-CN.md` にありますが、Secure Boot の有効化と鍵の登録にはまだ触れていません。
