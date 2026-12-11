# Awai OS の試験に使うエミュレーターの比較（2026-12-11）

Linear: [AWAI-4413](https://linear.app/kotobalabs/issue/AWAI-4413)。データと順位の計算は `android/desktop/pc-ab-device/osdk/emulators.json` と `emulators.mts`。

## 結論

**画面試験は Cuttlefish で行う（owner 決定 2026-12-11）。** 規則は `AGENTS.md` の「UI checks run on Cuttlefish」、OSDK の定義は `emulators.json` の `policies`。

1 つですべてを試せるものはないので、ほかの用途は分ける。

| 用途 | 使うもの | 理由 |
|---|---|---|
| 毎日の画面試験 | **Cuttlefish**（gad、crosvm、GPU あり） | 実測で、PC との違いが 5 項目中 0。ダウンロードも gad のディスクも要らない |
| PC 用イメージの起動、Secure Boot、OTA | **QEMU のまま**（OVMF + swtpm） | 起動の検証に使えている。ただし画面までは進まない |
| QEMU で画面が出ない原因の切り分け | **VMware Workstation**（予備） | 別の仮想 GPU で同じイメージを試せる。gad に kernel module を入れるので、QEMU 側で原因が分からないときだけ |

実際の GPU、Wi-Fi、音、スリープは、どれでも確かめられない。出荷前の確認は実機の PC で行う。

## これまでの試験は PC とどれだけ違ったか

同日 19:05 JST に、両方を adb で読んだ値。5 項目がすべて違う。

| | これまでのエミュレーター | PC（609cbf、RC 132） |
|---|---|---|
| Android | 15 | 17 |
| WebView | 124 | 157 |
| CPU | arm64 | x86_64 |
| 画面 | 1280×800 | 1920×1080 |
| 密度 | 213 dpi | 160 dpi |

Home と Store は WebView で描くので、WebView の差が最も大きい。

## 10 候補

「画面試験」「PC イメージ」は `emulators.mts rank` の順位。必須の条件を 1 つでも満たさないと「外」。「未確認」は満たしたと数えない。

| # | 候補 | 画面試験 | PC イメージ | 向いている点 | 足りない点 |
|---|---|---|---|---|---|
| 1 | Android Emulator + Awai OS ARM64 | 2 位 | 外 | Android 17 の Awai OS イメージが既にある。Mac の CPU で速い | arm64。UEFI、TPM、PC の OTA は試せない |
| 2 | Cuttlefish | 1 位 | 4 位 | 実測済み。x86_64、Android 17、GPU あり | Awai OS のビルドがまだない。出荷イメージをそのままは使えない |
| 3 | Genymotion | 3 位 | 外 | 導入が簡単 | 独自の Android で、Awai OS は動かせない見込み |
| 4 | VirtualBox | 4 位 | 2 位 | Secure Boot と TPM 2.0 | gad に kernel module が要る。描画は未確認 |
| 5 | VMware Workstation / Fusion | 5 位 | 1 位 | 無償。Secure Boot と vTPM。RC にこの GPU 用のドライバーがある | gad に kernel module が要る。Mac 版は Arm のゲスト用 |
| 6 | crosvm 単体 | 6 位 | 5 位 | 軽い。RC に virtio のドライバーがある | 自前の鍵の Secure Boot と TPM を使えるファームウェアが見つかっていない |
| 7 | Apple Virtualization framework | 7 位 | 外 | Mac に標準 | CPU が Mac と同じ arm64 に限られる。専用の Awai OS イメージがない |
| 8 | Cloud Hypervisor | 外 | 3 位 | UEFI と TPM 2.0 | 画面がない |
| 9 | Hyper-V | 外 | 外 | Secure Boot と vTPM | Windows 機が要る。この作業で使える機械は記録にない |
| 10 | redroid（Waydroid も同種） | 外 | 外 | 軽い | redroid は Android 16、Waydroid は 13 まで。host の kernel を使い、起動の検証ができない |

PC イメージの順位は、QEMU を除いた 10 候補の中のもの。どの候補でも、出荷イメージはまだ動かしていない。Cuttlefish の実測は、出荷イメージとは別の Android 17 で行った。

## 5 つの VM の比較と、Cuttlefish の実測

2026-12-11 19:28〜19:45 JST、gad（Ryzen AI Max+ 395、Radeon 8060S）で測った。どの回も 4 vCPU、4 GB、1920×1080、160 dpi。ファイルはメモリ上に置いた。記録は `emulators.json` の `runs`。

| | Cuttlefish | crosvm 単体 | QEMU | Android Emulator | VirtualBox |
|---|---|---|---|---|---|
| 位置づけ | Android 用の一式。中で crosvm を使う | VM の本体だけ | 汎用の VM | アプリ開発用。QEMU の派生 | 汎用の VM |
| 画面試験 | **最適** | Cuttlefish 経由で使う | 遅い | これまで使用 | 未導入 |
| PC との違い（5 項目） | **0** | — | — | 5 | — |
| GPU | **使えた**（Vulkan、AMD） | Cuttlefish と同じ | gad の版では使えない | Mac の GPU | 未確認 |
| 出荷イメージの起動、Secure Boot | そのままは不可 | 未確認 | **できる**。ただし画面は出ない | できない | 未確認 |
| 注意 | crosvm の sandbox を切って使う | 起動の部品を自分で揃える | GPU の部品の追加が要る | arm64 | gad に kernel module が要る |

同じ Android イメージで、動かし方だけを変えた結果。設定アプリを上下に 16 回動かした。

| 動かし方 | 起動の完了 | 1 フレーム（中央値） | 遅い方から 5% | 遅れたフレーム | 設定アプリの起動 | Home の起動 |
|---|---|---|---|---|---|---|
| **crosvm + GPU、WebView 157** | 16.3 秒 | 5 ms | 5 ms | 0% | 391 ms | 910 ms |
| crosvm + GPU | 15.9 秒 | 5 ms | 5 ms | 0% | 411 ms | 761 ms |
| crosvm、GPU なし | 15.5 秒 | 9 ms | 20 ms | 1.7% | 613 ms | 529 ms |
| QEMU、GPU なし | 18.4 秒 | 14 ms | 32 ms | 3.9% | 600 ms | 535 ms |
| QEMU + GPU | 起動せず | | | | | |

- 起動時間は 1 回ずつ。アプリの起動は 3 回の中央値。
- GPU を使うと、動きは滑らかになるが、Home の起動は遅くなった。理由は調べていない。
- Android Emulator と PC 実機は、同じ操作で測っていない。前者は全体試験で使用中、後者は操作の承認がないため。
- VirtualBox は入れていないので、測っていない。

### 使ったイメージ

- AWAI-4240 で 12/2 に作った Android 17（`aosp_cf_x86_64_only_phone`）。外付け SSD から読み取り専用で写した。
- その上に、D5 の試験用の Awai Home、Yotei、Torihiki を入れた。Home は動き、画面も正しく出た。
- 元の WebView は 149 だったので、VM の中だけで RC 132 のもの（157.0.8103.78）に入れ替えた。
- **Awai OS そのものではない。** OS の設定、Store、初期設定の画面は試せない。それには `lineage_cf_phone_x86_64` のビルドが要り、gad の空きが足りない。

### 動かし方

- VM: `launch_cvd --vm_manager=crosvm --enable_sandbox=false --gpu_mode=gfxstream_guest_angle --x_res=1920 --y_res=1080 --dpi=160`
- `--enable_sandbox=false` が要る。gad が一般ユーザーの namespace を制限していて、crosvm の sandbox が起動できないため。gad の設定は変えていない。自分たちのイメージだけを動かす。
- 実行するのは gad の `cycle`（起動）と `stop`（停止）。控えは Mac の `~/github/workspaces/claude/awai-4413-cuttlefish/`。gad の `/dev/shm/awai4413` は再起動で消える。元のイメージは外付け SSD の `awai-4240-aosp.ext4` にある。
- `gfxstream` と `drm_virgl` は起動しなかった。前者は、gad の GLES が使える設定を返さないため。
- 1 回ごとに `/dev/shm` を約 10〜20 GB 使うことがある。続けて動かすと一杯になるので、毎回消す。

### Mac から操作する

2026-12-11 20:10 JST に確かめた。3 つのアプリの導入、Home の起動、画面内部の検査（WebView の inspector、Chrome/157）が動いた。

1. gad で `proxy.py` を `gad` ユーザーで動かす。VM の adb（vsock 42:5555）を gad の `127.0.0.1:6520` に中継する。
2. Mac で `ssh -N -L 127.0.0.1:16520:127.0.0.1:6520 gad`。
3. Mac で `adb connect 127.0.0.1:16520`。試験には `ANDROID_SERIAL=127.0.0.1:16520` を渡す。
4. VM を再起動したら、`adb disconnect` してからつなぎ直す。そうしないと offline のままになる。
5. WebView を RC のものに替える: `adb root`、`adb remount`、再起動、もう一度 `root` と `remount`、`webview.apk` を `/product/app/webview/` に置き、そこの `oat` を消して再起動。

終わったら、中継、ssh、VM の順に止め、`/dev/shm/awai4413/run/<名前>` を消す。

### 89 項目の試験を移すのに要ること

- 試験の script のうち 88 本が `emulator-5554` を直接書いているので、serial を渡す形に直す。
- 試験用のアプリ 110 個を VM に入れる。
- 画面の大きさが 1280×800 から 1920×1080 に変わるので、座標を決め打ちした試験は直す。

## Cuttlefish でも残る違い

- GPU のドライバー、Wi-Fi、音、スリープ、Secure Boot と AVB の鍵は PC と違う。
- kernel は Cuttlefish 用で、PC のものではない。
- phone 用のイメージなので、窓の表示など PC 用の設定は入っていない。

## 補足

- **QEMU と Android Emulator:** Android Emulator は QEMU の派生。別の候補として数えたのは、動かせるイメージと仮想の機械が違うため。
- **訂正:** 2026-12-11 のチャットで「gad の QEMU で RC 132 を動かせば Android 17 と WebView 157 で試せる」と説明したのは誤り。RC 125 と 126 は QEMU で起動の検証まで通ったが、zygote の再起動が続き、画面に届かなかった（`b-vm-ui-unreachable`）。RC 132 では試していない。
- **Awai OS ARM64 イメージ:** gad にある 2026-12-06 のもので、API 37、userdebug、1.1 GB。WebView の版はまだ読んでいない。
- **Android Emulator の版:** Mac にあるのは 36.3.10。API 37 のイメージに必要な Vulkan 拡張は 37.1.11 で入ったので、更新が要るかもしれない。更新はダウンロードなので、owner の承認が要る。
- **gad の容量:** 19:00 ごろで約 47 GiB。次の RC に要る 55 GiB を下回るので、大きな build はしない。

## OSDK での制御

- ブロッカー `b-ui-test-fidelity`: PC と違う項目の数。最後の全体試験（89 件すべて合格、2026-12-11 20:06 JST）は今までのエミュレーターで行ったので 5。目標は 0 に改めた。
- 計測: `node emulators.mts fidelity --test <エミュレーター> --target <PC>`。読むだけで、設定は変えない。
- 次の行動は計算で `cuttlefish-aosp-webview` に決まった。見込みは 2 時間。

| 順 | 行動 | 見込み | やめる条件 |
|---|---|---|---|
| 1 | Cuttlefish で 89 項目の画面試験を動かす | 違いが 5 → 0 | 試験を移せない |
| 2 | Cuttlefish 用の Awai OS を作る | OS の画面も試せる | gad の空きが足りない |

## 出典

- Android Emulator: <https://developer.android.com/studio/releases/emulator>、`android/avd/README.md`
- Cuttlefish: <https://source.android.com/docs/devices/cuttlefish/get-started>、<https://source.android.com/docs/devices/cuttlefish/gpu>
- Cuttlefish の特徴: <https://source.android.com/docs/devices/cuttlefish>、<https://source.android.com/docs/devices/cuttlefish/snapshot-restore>、<https://source.android.com/docs/devices/cuttlefish/multi-tenancy>、<https://source.android.com/docs/devices/cuttlefish/bootloader-dev>
- crosvm: <https://crosvm.dev/book/running_crosvm/features.html>、<https://github.com/google/crosvm/blob/main/src/crosvm/cmdline.rs>
- Cloud Hypervisor: <https://github.com/cloud-hypervisor/cloud-hypervisor/blob/main/docs/device_model.md>、<https://github.com/cloud-hypervisor/cloud-hypervisor/blob/main/docs/tpm.md>、<https://github.com/cloud-hypervisor/cloud-hypervisor/blob/main/docs/uefi.md>
- VirtualBox: <https://www.virtualbox.org/manual/topics/Introduction.html>、<https://docs.oracle.com/en/virtualization/virtualbox/7.0/relnotes/ChangeLog.html>
- VMware: <https://www.vmware.com/docs/desktop-hypervisor-faqs>
- Hyper-V: <https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/generation-2-virtual-machine-security-features>
- Apple: <https://developer.apple.com/documentation/virtualization/running-gui-linux-in-a-virtual-machine-on-a-mac>
- Genymotion: <https://docs.genymotion.com/desktop/Get_started/Requirements/>
- redroid: <https://github.com/remote-android/redroid-doc>、Waydroid: <https://docs.waydro.id/>
- 手元: gad（AMD Ryzen AI Max+ 395、KVM、cvd 1.57.15）、21mbp（Apple M1 Max、32 GB）、RC 132 の target files（`vmwgfx.ko`、`vboxvideo.ko`、`hyperv_drm.ko`、`virtio-gpu.ko`、`libgallium_dri.so`）
