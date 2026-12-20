// Rule codes from the current OSDK domain rules, in everyday Japanese.
const MESSAGES: Record<string, string> = {
  NOTE_EMPTY: "メモの内容を入力してください。",
  NOTE_NOT_FOUND: "メモが見つかりませんでした。",
  NOTE_IN_TRASH: "ゴミ箱のメモは変えられません。",
  NOTE_NOT_ACTIVE: "このメモはもうアーカイブされています。",
  REMINDER_IN_PAST: "リマインダーの日時は未来にしてください。",
  SHAREE_REQUIRED: "共有する相手を選んでください。",
};
export function describeError(code: string): string {
  return MESSAGES[code] ?? "操作を完了できませんでした。もう一度お試しください。";
}
