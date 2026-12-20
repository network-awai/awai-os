// Awai Shell host bridge for cross-app jumps (codex:awai-apps-ui-osdk).
//
// An app never embeds another app's screens. To show a person, an event or a file it asks the host
// to open the owning app on that object: on Android the AwaiShellPlugin sends an explicit intent
// `network.awai.intent.action.OPEN_OBJECT` to `network.awai.<wamei>` with the object type and primary
// key (no URL, no path, no free text). Picking a person asks app-renrakusaki the same way
// (`network.awai.intent.action.PICK_PERSON`) and returns only its opaque personId and display label.
// Web and desktop builds have no host for this and say so; nothing is sent anywhere.

export const AWAI_APPS = {
  yotei: "予定",
  renrakusaki: "連絡先",
  hozon: "保存",
  chosei: "調整",
  memo: "メモ",
  bunsho: "文書",
  yoro: "よろ",
  ongaku: "音楽",
} as const;
export type AwaiApp = keyof typeof AWAI_APPS;

/** Flat values only: a draft the receiving app shows for the person to confirm before saving. */
export type Draft = Readonly<Record<string, string | number | boolean>>;
export interface ObjectRef {
  readonly objectType: string;
  readonly primaryKey: string;
  /** When the object does not exist yet in the other app, what it should look like. */
  readonly draft?: Draft;
}
export interface OpenRequest extends ObjectRef {
  readonly app: AwaiApp;
}
export type OpenResult = { ok: true } | { ok: false; reason: "not-installed" | "no-host" | "refused" };
export interface PickedPerson {
  readonly personId: string;
  readonly label: string;
}

export interface AwaiHost {
  readonly kind: "android" | "web" | "test";
  open(req: OpenRequest): Promise<OpenResult>;
  pickPerson(): Promise<PickedPerson | { error: "not-installed" | "no-host" | "cancelled" }>;
  /** The object another app asked this app to open, once. */
  takeIncoming(): Promise<ObjectRef | null>;
}

const HANDLE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const TYPE = /^[A-Z][A-Za-z0-9]{0,63}$/;

export const MAX_DRAFT_BYTES = 4096;
/** A draft is a flat object of short scalar values (no nesting, no URLs), at most 4 KiB. */
export function parseDraft(raw: unknown): Draft | undefined {
  if (raw == null || raw === "") return undefined;
  const value = typeof raw === "string" ? (raw.length <= MAX_DRAFT_BYTES ? JSON.parse(raw) : null) : raw;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("DRAFT_INVALID");
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(value)) {
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,63}$/.test(k)) throw new Error("DRAFT_INVALID");
    if (typeof v === "string" ? v.length > 512 || /[a-z][a-z0-9+.-]*:\/\//i.test(v) : typeof v !== "number" && typeof v !== "boolean") throw new Error("DRAFT_INVALID");
    out[k] = v as string | number | boolean;
  }
  if (new TextEncoder().encode(JSON.stringify(out)).length > MAX_DRAFT_BYTES) throw new Error("DRAFT_INVALID");
  return out;
}

export function assertOpenRequest(req: OpenRequest): void {
  if (!(req.app in AWAI_APPS) || !TYPE.test(req.objectType) || !HANDLE.test(req.primaryKey)) throw new Error("OPEN_REQUEST_INVALID");
  parseDraft(req.draft);
}

type TauriCore = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };

export function createHost(core: TauriCore | undefined = (globalThis as { __TAURI__?: { core?: TauriCore } }).__TAURI__?.core): AwaiHost {
  if (!core) {
    return {
      kind: "web",
      async open(req) {
        assertOpenRequest(req);
        return { ok: false, reason: "no-host" };
      },
      async pickPerson() {
        return { error: "no-host" };
      },
      async takeIncoming() {
        return null;
      },
    };
  }
  return {
    kind: "android",
    async open(req) {
      assertOpenRequest(req);
      try {
        await core.invoke("awai_open_object", { app: req.app, objectType: req.objectType, primaryKey: req.primaryKey, draft: req.draft ? JSON.stringify(req.draft) : null });
        return { ok: true };
      } catch (err) {
        return { ok: false, reason: String(err).includes("not-installed") ? "not-installed" : "refused" };
      }
    },
    async pickPerson() {
      try {
        const r = (await core.invoke("awai_pick_person")) as { personId?: string; label?: string } | null;
        if (!r?.personId || !HANDLE.test(r.personId)) return { error: "cancelled" };
        return { personId: r.personId, label: String(r.label ?? "").slice(0, 120) };
      } catch (err) {
        return { error: String(err).includes("not-installed") ? "not-installed" : "cancelled" };
      }
    },
    async takeIncoming() {
      try {
        const r = (await core.invoke("awai_incoming_object")) as { objectType?: string; primaryKey?: string; draft?: string } | null;
        if (!r?.objectType || !r.primaryKey || !TYPE.test(r.objectType) || !HANDLE.test(r.primaryKey)) return null;
        return { objectType: r.objectType, primaryKey: r.primaryKey, draft: parseDraft(r.draft) };
      } catch {
        return null;
      }
    },
  };
}

/** A host for tests: records every request and answers from a fixed table. */
export function createTestHost(opts: { installed?: AwaiApp[]; person?: PickedPerson; incoming?: ObjectRef } = {}) {
  const opened: OpenRequest[] = [];
  let incoming = opts.incoming ?? null;
  const host: AwaiHost & { opened: OpenRequest[] } = {
    kind: "test",
    opened,
    async open(req) {
      assertOpenRequest(req);
      opened.push(req);
      return (opts.installed ?? Object.keys(AWAI_APPS) as AwaiApp[]).includes(req.app) ? { ok: true } : { ok: false, reason: "not-installed" };
    },
    async pickPerson() {
      return opts.person ?? { error: "not-installed" };
    },
    async takeIncoming() {
      const r = incoming;
      incoming = null;
      return r;
    },
  };
  return host;
}

export function openFailureText(app: AwaiApp, reason: "not-installed" | "no-host" | "refused"): string {
  const name = AWAI_APPS[app];
  if (reason === "not-installed") return `「${name}」アプリが入っていないため開けません。`;
  if (reason === "no-host") return `この画面からは「${name}」アプリを開けません（Awai の端末で開いてください）。`;
  return `「${name}」アプリを開けませんでした。`;
}
