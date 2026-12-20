const MESSAGES: Record<string, string> = {
  DOCUMENT_TITLE_REQUIRED: "文書のタイトルを入力してください。",
  CONTENT_CID_REQUIRED: "文書の内容を保存してから続けてください。",
  HEADING_COUNT_INVALID: "見出しの数を確認してください。",
  ORIGIN_HOST_REQUIRED: "転送元の端末を確認できません。",
  TARGET_HOST_REQUIRED: "転送先の端末を確認できません。",
  TRANSFER_PROGRESS_INVALID: "転送の進み具合を確認できません。",
  FORM_NAME_REQUIRED: "検証する書式を確認できません。",
  FIELD_COUNT_INVALID: "書式の項目数を確認してください。",
  STORAGE_BACKEND_REQUIRED: "保存先を確認できません。",
  BACKUP_COUNT_INVALID: "バックアップの数を確認してください。",
};

export function describeError(code: string): string {
  return MESSAGES[code] ?? "操作を完了できませんでした。もう一度お試しください。";
}
