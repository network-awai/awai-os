export const KIND_JA = { album: "アルバム", single: "シングル", ep: "EP", compilation: "コンピレーション" } as const;
export const VISIBILITY_JA = { private: "自分だけ", unlisted: "リンクを知っている人", public: "公開" } as const;
export type Visibility = keyof typeof VISIBILITY_JA;
/** The KOTOBA-164 audience of each visibility, as in osdk/domain-rules.mts set-playlist-visibility. */
export const VISIBILITY_AUDIENCE = { private: "self", unlisted: "external-link", public: "external-send" } as const;
export const CAPABILITY_JA = { "library-read": "ライブラリを読む", "audio-output": "音を出す" } as const;
export const SOURCE_JA = { manual: "自分で追加", album: "アルバム", playlist: "プレイリスト", radio: "ラジオ" } as const;
export function mmss(ms: number | undefined): string {
  if (ms === undefined) return "--:--";
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
