// Awai Shell host bridge: opening another Awai app and reading how this app
// was opened. On Android the Tauri host turns openApp into an explicit intent
// for an allow-listed network.awai.<wamei> package; other screens are never
// embedded. On the Web (tests, preview) opening another app is unsupported.

export const SIBLING_APPS = ["renrakusaki", "hozon", "otegami", "memo", "kensaku", "burauza"] as const;
export type SiblingApp = (typeof SIBLING_APPS)[number];

export const APP_LABELS: Readonly<Record<SiblingApp, string>> = {
  renrakusaki: "連絡先",
  hozon: "保存",
  otegami: "お手紙",
  memo: "メモ",
  kensaku: "検索",
  burauza: "ブラウザ",
};

export interface OpenTarget {
  readonly app: SiblingApp;
  /** Ontology object type in the target app (e.g. Person, File). */
  readonly objectType: string;
  readonly primaryKey?: string;
  /** Free text handed over (a URL for burauza, a query for kensaku). */
  readonly text?: string;
}

export interface LaunchTarget {
  readonly objectType?: string;
  readonly primaryKey?: string;
  readonly text?: string;
}

export type OpenResult = "opened" | "not-installed" | "unsupported" | "failed";

interface TauriCore {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
}

export interface ShellHost {
  readonly native: boolean;
  openApp(target: OpenTarget): Promise<OpenResult>;
  launchTarget(): Promise<LaunchTarget | null>;
}

const OBJECT_TYPE = /^[A-Z][A-Za-z0-9]{0,63}$/;
const PRIMARY_KEY = /^[A-Za-z0-9_.:-]{1,128}$/;

export function validateTarget(t: OpenTarget): string | undefined {
  if (!(SIBLING_APPS as readonly string[]).includes(t.app)) return "unknown-app";
  if (!OBJECT_TYPE.test(t.objectType)) return "invalid-object-type";
  if (t.primaryKey !== undefined && !PRIMARY_KEY.test(t.primaryKey)) return "invalid-primary-key";
  if (t.text !== undefined && (t.text.length > 2048 || /[\u0000-\u001f]/.test(t.text))) return "invalid-text";
  return undefined;
}

export function createShellHost(core: TauriCore | undefined = (globalThis as { __TAURI__?: { core?: TauriCore } }).__TAURI__?.core): ShellHost {
  return {
    native: !!core,
    async openApp(target) {
      if (validateTarget(target)) return "failed";
      if (!core) return "unsupported";
      try {
        await core.invoke("awai_open_app", { target });
        return "opened";
      } catch (err) {
        return String(err).includes("app-not-installed") ? "not-installed" : "failed";
      }
    },
    async launchTarget() {
      if (!core) return null;
      try {
        const t = await core.invoke<LaunchTarget | null>("awai_launch_target");
        if (!t) return null;
        const out: { objectType?: string; primaryKey?: string; text?: string } = {};
        if (typeof t.objectType === "string" && OBJECT_TYPE.test(t.objectType)) out.objectType = t.objectType;
        if (typeof t.primaryKey === "string" && PRIMARY_KEY.test(t.primaryKey)) out.primaryKey = t.primaryKey;
        if (typeof t.text === "string" && t.text.length <= 2048) out.text = t.text;
        return out;
      } catch {
        return null;
      }
    },
  };
}

export function openResultMessage(result: OpenResult, app: SiblingApp): string {
  switch (result) {
    case "opened":
      return `${APP_LABELS[app]}アプリを開きました。`;
    case "not-installed":
      return `${APP_LABELS[app]}アプリが入っていません。ストアから入れてください。`;
    case "unsupported":
      return `この画面からは${APP_LABELS[app]}アプリを開けません（Awai OS の端末で使えます）。`;
    default:
      return `${APP_LABELS[app]}アプリを開けませんでした。`;
  }
}
