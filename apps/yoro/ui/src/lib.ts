export const SPACE_TYPE_JA = { space: "スペース", "group-chat": "グループ チャット", "direct-message": "1対1のチャット", "agent-chat": "エージェントとのチャット" } as const;
export type SpaceType = keyof typeof SPACE_TYPE_JA;
export const AUDIENCE_JA = { "owned-org": "Awai の仲間", "external-link": "外部の人（リンクで招待・あとで外せます）", "external-send": "外部の人（招待を送る・取り消せません）" } as const;
export type MemberAudience = keyof typeof AUDIENCE_JA;
export const NOTIFY_JA = { all: "すべて", "threads-and-mentions": "スレッドとメンション", mentions: "メンションだけ", off: "通知しない" } as const;
export const REACTIONS = ["👍", "❤️", "😄", "🎉", "🙏"] as const;
export const ROLE_JA = { manager: "管理者", member: "メンバー" } as const;
export const STATE_JA = { invited: "招待中", joined: "参加中", left: "抜けました" } as const;
