// Awai Shell host bridge (awai.shell.host.v1 carrier on Tauri v3).
// Cross-app links open the owning app through an Android intent; this app never embeds its screens.
export type AwaiApp = "otegami" | "renrakusaki" | "hozon" | "yotei";

export interface OpenTarget {
  readonly app: AwaiApp;
  /** Object type api name in the target app's ontology (e.g. "Person", "File"). */
  readonly objectType: string;
  readonly primaryKey: string;
  /** Optional view hint the target app understands (e.g. "compose", "messages"). */
  readonly view?: string;
}

export interface LaunchTarget {
  readonly objectType: string;
  readonly primaryKey: string;
  readonly view?: string;
  readonly from?: string;
}

export type OpenResult = { ok: true } | { ok: false; reason: "no-host" | "not-installed" | "refused" };

interface TauriCore {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
}

export interface AwaiShell {
  readonly native: boolean;
  open(target: OpenTarget): Promise<OpenResult>;
  launchTarget(): Promise<LaunchTarget | null>;
}

const SAFE = /^[A-Za-z0-9._:@-]{1,160}$/;

export function createAwaiShell(core: TauriCore | undefined = (globalThis as { __TAURI__?: { core?: TauriCore } }).__TAURI__?.core): AwaiShell {
  return {
    native: Boolean(core),
    async open(target) {
      if (!SAFE.test(target.objectType) || !SAFE.test(target.primaryKey) || (target.view && !SAFE.test(target.view))) {
        return { ok: false, reason: "refused" };
      }
      if (!core) return { ok: false, reason: "no-host" };
      try {
        await core.invoke("awai_open_app", { app: target.app, objectType: target.objectType, primaryKey: target.primaryKey, view: target.view ?? null });
        return { ok: true };
      } catch (err) {
        return { ok: false, reason: String(err).includes("not-installed") ? "not-installed" : "refused" };
      }
    },
    async launchTarget() {
      if (!core) return null;
      try {
        const t = await core.invoke<LaunchTarget | null>("awai_launch_target");
        return t && SAFE.test(t.objectType) && SAFE.test(t.primaryKey) ? t : null;
      } catch {
        return null;
      }
    },
  };
}

export const APP_NAMES: Record<AwaiApp, string> = {
  otegami: "おてがみ",
  renrakusaki: "れんらくさき",
  hozon: "ほぞん",
  yotei: "よてい",
};

export function openFailureText(app: AwaiApp, result: OpenResult): string {
  if (result.ok) return "";
  if (result.reason === "not-installed") return `「${APP_NAMES[app]}」が入っていません。ストアから入れてください。`;
  if (result.reason === "no-host") return `「${APP_NAMES[app]}」は Awai OS の上で開けます。`;
  return `「${APP_NAMES[app]}」を開けませんでした。`;
}
