# Itonami 公式メインロゴ紋 — Candidate H（和柄紋・青海波 × インディゴ/空色）

- **決定日**: 2026-12-08（オーナー承認）
- **関連 Issue**: `AWAI-3595`（Itonami dapps／Awai apps の紋アイコン規則）
- **更新対象**: [`android/client/assets/app-icons/itonami.svg`](../../android/client/assets/app-icons/itonami.svg)（`network.itonami.app` / `network.itonami.client.preview`）

## デザイン仕様

1. **和柄紋の器（`AWAI-3595` 準拠）**
   - キャンバス: `120×120` フルブリード（Android adaptive icon / WebView / VectorDrawable 互換の純 `<path>` 構成）
   - 地色（和紙白）: `#F7F7F7`
   - 地模様（青海波）: `#1E50A2`（外弧 `opacity 0.11` / 内弧 `opacity 0.08`）
   - 紋の輪（丸輪）: `cx=60, cy=60, r=45`, `stroke="#1E50A2"`, `stroke-width="3.1"`
   - 紅点（アクセント）: `cx=60, cy=30, r=2.9`, `fill="#BC002D"`
2. **中央シンボル（ダブルウェーブ `≈`）**
   - 上波（インディゴ）: `M31 53C40.5 38 50.5 38 60 53C69.5 68 79.5 68 89 53`、`#6366F1`、`stroke-width="8.4"`、`linecap="round"`
   - 下波（空色）: `M31 73C40.5 58 50.5 58 60 73C69.5 88 79.5 88 89 73`、`#0284C7`、`stroke-width="8.4"`、`linecap="round"`
3. **小サイズ展開規則（`<= 24px`）**
   - ステータスバー・Favicon・インラインバッジでは地模様と丸輪を省いた純 2 本波（暗色面 `#818CF8` × `#38BDF8`、明色面 `#6366F1` × `#0284C7`）を使用する。
