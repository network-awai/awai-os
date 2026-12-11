# Awai OS の試験に使うエミュレーターの比較（2026-12-11）

Linear: [AWAI-4413](https://linear.app/kotobalabs/issue/AWAI-4413)。データと順位の計算は `android/desktop/pc-ab-device/osdk/emulators.json` と `emulators.mts`。

## 結論

1 つですべてを試せるものはない。用途で分ける。

| 用途 | 使うもの | 理由 |
|---|---|---|
| 毎日の画面試験（本命） | **Cuttlefish** | x86_64 と Android 17 で動き、PC との違いが 0 になる見込み。gad の空きが足りず、まだ作れない |
| 毎日の画面試験（それまで） | **Android Emulator + Awai OS 自身の ARM64 イメージ** | Android 17 のイメージが既にある。違いは CPU だけになる見込み |
| PC 用イメージの起動、Secure Boot、OTA | **QEMU のまま**（OVMF + swtpm） | 起動の検証に使えている。ただし画面までは進まない |
| QEMU で画面が出ない原因の切り分け | **VMware Workstation**（予備） | 別の仮想 GPU で同じイメージを試せる。gad に kernel module を入れるので、QEMU 側で原因が分からないときだけ |

実際の GPU、Wi-Fi、音、スリープは、どれでも確かめられない。出荷前の確認は実機の PC で行う。

## 今の試験は PC とどれだけ違うか

同日 19:05 JST に、両方を adb で読んだ値。5 項目がすべて違う。

| | 今のエミュレーター | PC（609cbf、RC 132） |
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
| 2 | Cuttlefish | 1 位 | 4 位 | x86_64。gad の KVM と GPU を使える。Awai OS のビルド元に専用のターゲットがある | Awai のアプリを足したビルドがまだない。gad の空きが足りない。出荷イメージをそのままは使えない |
| 3 | Genymotion | 3 位 | 外 | 導入が簡単 | 独自の Android で、Awai OS は動かせない見込み |
| 4 | VirtualBox | 4 位 | 2 位 | Secure Boot と TPM 2.0 | gad に kernel module が要る。描画は未確認 |
| 5 | VMware Workstation / Fusion | 5 位 | 1 位 | 無償。Secure Boot と vTPM。RC にこの GPU 用のドライバーがある | gad に kernel module が要る。Mac 版は Arm のゲスト用 |
| 6 | crosvm 単体 | 6 位 | 5 位 | 軽い。RC に virtio のドライバーがある | 自前の鍵の Secure Boot と TPM を使えるファームウェアが見つかっていない |
| 7 | Apple Virtualization framework | 7 位 | 外 | Mac に標準 | CPU が Mac と同じ arm64 に限られる。専用の Awai OS イメージがない |
| 8 | Cloud Hypervisor | 外 | 3 位 | UEFI と TPM 2.0 | 画面がない |
| 9 | Hyper-V | 外 | 外 | Secure Boot と vTPM | Windows 機が要る。この作業で使える機械は記録にない |
| 10 | redroid（Waydroid も同種） | 外 | 外 | 軽い | redroid は Android 16、Waydroid は 13 まで。host の kernel を使い、起動の検証ができない |

PC イメージの順位は、QEMU を除いた 10 候補の中のもの。どの候補でも、出荷イメージはまだ動かしていない。

## 性能と特徴

Cuttlefish、Android Emulator、QEMU を比べる。Cuttlefish はまだ動かしていないので、速さの測定値はない。

| | Cuttlefish | Android Emulator（今使っているもの） | QEMU（OVMF） | PC 実機 |
|---|---|---|---|---|
| 動かす機械 | gad（32 スレッド、メモリの空き 85 GiB、負荷 0.5） | Mac（10 コア、負荷 15） | gad | Ryzen 7 7735HS |
| CPU 命令 | x86_64 | arm64 | x86_64 | x86_64 |
| CPU の仮想化 | KVM | Apple の仮想化 | KVM | なし |
| 割り当て | 自由（CPU、メモリを指定できる） | 2 コア、4 GB | 自由 | 16 スレッド、24 GB |
| GPU | gfxstream（GL と Vulkan）か virgl（GL のみ） | Mac の GPU（GL ES 3.0 相当） | virtio-gpu。Android の画面は未到達 | Radeon 680M（GL ES 3.2） |
| Android の忠実さ | 高い。公式には、framework が実機と同じに動くことを目標にする | アプリ開発向けの独自の仕組みが入る | 出荷イメージそのまま | 基準 |
| 起動の検証 | U-Boot が標準。EFI の起動も選べるが、Awai の GBL は未確認 | できない | できる | できる |
| 並列 | 標準で 10 台。差分だけディスクを使う | できるが、Mac の余力がない | できる | 1 台 |
| スナップショット | x86_64 で可。GPU を使うと不可 | 可 | 可 | 不可 |
| 自動試験 | adb。CTS や CI に使われている | adb | user build なので adb なし | Wi-Fi の adb |
| 画面の見え方 | ブラウザ（WebRTC）。gad に追加の package が要る | Mac の窓 | VNC | モニター |

2026-12-11 19:15 JST に読んだ、Home の描画時間（`dumpsys gfxinfo`）。

| | Android Emulator | PC 実機 |
|---|---|---|
| 1 フレームの中央値 | 32 ms | 7 ms |
| 遅い方から 5% | 400 ms | 85 ms |
| 読んだフレーム数 | 143 | 80 |

操作をそろえていないので、倍率としては使えない。Mac では全体試験も同時に動いていた。今のエミュレーターで遅くても、PC でも遅いとは限らない。

### Cuttlefish を本命にする理由

- Awai OS のビルド元（Android 17）に `lineage_cf_phone_x86_64` があり、x86_64 用の WebView も同じソースから入る。新しいターゲットを書かずに、Awai のアプリを足せばよい。ビルドはまだ試していない。
- 重い試験を Mac から gad に移せる。
- 10 台まで並べられるので、89 項目の全体試験を分けて速くできる見込み。

初めの評価では「Awai OS 用の target がない」として 2 位にしていた。上のとおり誤りだったので、1 位に直した。

### Cuttlefish でも残る違い

- GPU のドライバー、Wi-Fi、音、スリープ、Secure Boot と AVB の鍵は PC と違う。
- kernel は Cuttlefish 用で、PC のものではない。
- phone 用のターゲットなので、PC 用の設定（窓の表示など）を合わせる必要がある。

### 足りないもの

gad の空き 48 GiB に対して、40 GiB は残す決まり。似た規模の ARM64 イメージのビルドは約 45 GiB 使っていたので、今は作れない。

## 補足

- **QEMU と Android Emulator:** Android Emulator は QEMU の派生。別の候補として数えたのは、動かせるイメージと仮想の機械が違うため。
- **訂正:** 2026-12-11 のチャットで「gad の QEMU で RC 132 を動かせば Android 17 と WebView 157 で試せる」と説明したのは誤り。RC 125 と 126 は QEMU で起動の検証まで通ったが、zygote の再起動が続き、画面に届かなかった（`b-vm-ui-unreachable`）。RC 132 では試していない。
- **Awai OS ARM64 イメージ:** gad にある 2026-12-06 のもので、API 37、userdebug、1.1 GB。WebView の版はまだ読んでいない。
- **Android Emulator の版:** Mac にあるのは 36.3.10。API 37 のイメージに必要な Vulkan 拡張は 37.1.11 で入ったので、更新が要るかもしれない。更新はダウンロードなので、owner の承認が要る。
- **gad の容量:** 19:00 ごろで約 47 GiB。次の RC に要る 55 GiB を下回るので、大きな build はしない。

## OSDK での制御

- ブロッカー `b-ui-test-fidelity`: PC と違う項目の数。今 5、目標 1 以下（CPU の違いだけを認める）。
- 計測: `node emulators.mts fidelity --test <エミュレーター> --target <PC>`。読むだけで、設定は変えない。
- 次の行動は計算で `awai-arm64-image` に決まった。見込みは 1.5 時間。

| 順 | 行動 | 見込み | やめる条件 |
|---|---|---|---|
| 1 | Awai OS の ARM64 イメージを、1920×1080、160 dpi で Mac で動かす | 違いが 5 → 1 | 起動しない、または emulator の更新が要る |
| 2 | 今のエミュレーターの画面を PC に合わせる（1 が駄目なとき） | 5 → 3 | なし |
| 3（本命） | Cuttlefish 用の Awai OS を作る | 5 → 0 | gad の空きが足りない |

1 が動いたら、89 項目の試験をその上でやり直す。結果が今のエミュレーターと違う項目が、これまで見落としていたものか、PC では起きないものになる。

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
