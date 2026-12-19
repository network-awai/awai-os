// The local assistant has no network, shell or arbitrary-intent capability. Its observations
// are bounded to the launcher snapshot. An Itonami provider owns any free-form inference.
export type App = { appId: string; label: string; paused?: string; icon?: string };
export type Asset = {
  resourceId: string;
  sessionId: string;
  kind: "file" | "browser" | "app";
  title: string;
  source: string;
  body: string;
};
type Request = { stepId: string; sessionId: string; operation: string; target: string; state: string };
export type Turn = { by: "me" | "assistant"; text: string; ref?: string };
export type Session = {
  sessionId: string;
  title: string;
  botId: string;
  turns: Turn[];
  assets: Asset[];
  steps: Request[];
  draft: string;
  selected?: string;
  watching: boolean;
};
export const create = (id: string, botId = "manimani"): Session => ({
  sessionId: id,
  title: "新しい会話",
  botId,
  turns: [],
  assets: [],
  steps: [],
  draft: "",
  watching: true,
});
export const appsFor = (apps: App[]) =>
  apps.filter(
    (a) =>
      /^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/.test(a.appId) && a.appId !== "network.awai.home" && a.paused !== "true"
  );
export const toolName = (app: App) => "open." + app.appId;
const uri = "ui://awai.local/launcher/app.html";
// JSON-RPC subset for the built-in APK launcher adapter. ui:// contains only a local
// description. No third-party code or bridge is loaded into the privileged Home WebView.
export function launcherRpc(
  s: Session,
  apps: App[],
  req: { jsonrpc: string; id: number; method: string; params?: { name?: string; uri?: string } }
) {
  const base = { jsonrpc: "2.0", id: req.id };
  const error = (code: number) => ({ ...base, error: { code, message: "Unsupported launcher request" } });
  if (req.jsonrpc !== "2.0" || !Number.isSafeInteger(req.id)) return error(-32600);
  const available = appsFor(apps);
  if (req.method === "tools/list")
    return {
      ...base,
      result: {
        tools: available.map((a) => ({
          name: toolName(a),
          description: "Android · " + a.label,
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
          _meta: { ui: { resourceUri: uri } },
        })),
      },
    };
  if (req.method === "resources/read" && req.params?.uri === uri)
    return {
      ...base,
      result: {
        contents: [
          {
            uri,
            mimeType: "text/html;profile=mcp-app",
            text: '<!DOCTYPE html><html lang="ja"><meta charset="utf-8"><p>Android で開きます。会話はアプリに渡しません。実行には Home の確認が必要です。</p></html>',
          },
        ],
      },
    };
  if (req.method !== "tools/call") return error(-32601);
  const app = available.find((a) => toolName(a) === req.params?.name);
  if (
    !app ||
    Object.keys(req.params ?? {}).some((k) => k !== "name" && k !== "arguments") ||
    Object.keys((req.params as any)?.arguments ?? {}).length
  )
    return error(-32602);
  return {
    ...base,
    result: {
      content: [{ type: "text", text: "起動の確認が必要です" }],
      structuredContent: { sessionId: s.sessionId, appId: app.appId, label: app.label },
    },
  };
}
export function project(sessions: Session[]) {
  return {
    HomeSession: sessions.map((s) => ({
      sessionId: s.sessionId,
      botId: s.botId,
      title: s.title,
      lifetime: "webview",
      state: s.steps.some((r) => r.state === "pending") ? "needs-you" : "waiting",
    })),
    HomeSessionResource: sessions.flatMap((s) => s.assets.map(({ body, ...ref }) => ref)),
    HomeSessionStep: sessions.flatMap((s) => s.steps.map((r) => ({ ...r }))),
  };
}
function step(s: Session, operation: string, target: string, state = "done") {
  const r = { stepId: s.sessionId + "-s" + s.steps.length, sessionId: s.sessionId, operation, target, state };
  s.steps.push(r);
  return r;
}
function add(s: Session, kind: Asset["kind"], title: string, source: string, body: string) {
  const resourceId = s.sessionId + "-r" + s.assets.length;
  s.assets.push({ sessionId: s.sessionId, resourceId, kind, title, source, body });
  s.selected = resourceId;
  return resourceId;
}
export function observe(s: Session, apps: App[], agenda: string[]) {
  if (!s.watching || s.steps.some((r) => r.operation === "observe" && r.target === fingerprint(apps, agenda)))
    return;
  const first = !s.steps.some((r) => r.operation === "observe");
  step(s, "observe", fingerprint(apps, agenda));
  const n = appsFor(apps).length;
  s.turns.push({
    by: "assistant",
    text:
      (first ? "この端末で" : "アプリや予定に変更があります。今は") +
      n +
      " 件のアプリを開けます。" +
      (agenda.length
        ? "次の予定は「" + agenda[0] + "」です。"
        : "一覧をメモにまとめたり、アプリを探したりできます。"),
  });
}
function fingerprint(apps: App[], agenda: string[]) {
  let h = 0;
  for (const c of JSON.stringify([
    appsFor(apps)
      .map((a) => a.appId)
      .sort(),
    agenda,
  ]))
    h = (Math.imul(31, h) + c.charCodeAt(0)) | 0;
  return String(h);
}
export function browse(s: Session, apps: App[], appId?: string) {
  const list = appsFor(apps),
    a = list.find((a) => a.appId === appId);
  if (appId && !a) throw Error("unavailable");
  const source = "awai://apps" + (a ? "/" + a.appId : "");
  step(s, "browse", source);
  return add(
    s,
    "browser",
    a?.label ?? "アプリ一覧",
    source,
    a
      ? [a.label, a.appId, "Android アプリ", "起動時に確認します。"].join("\n")
      : list.map((a) => a.label).join("\n")
  );
}
export function save(s: Session, apps: App[]) {
  const page = s.assets.find((a) => a.resourceId === s.selected && a.kind === "browser");
  const title = (page?.title ?? "端末のアプリ") + ".md";
  step(s, "write", title);
  return add(
    s,
    "file",
    title,
    page?.source ?? "awai://apps",
    "# " +
      title.slice(0, -3) +
      "\n\n" +
      (page?.body ??
        appsFor(apps)
          .map((a) => "- " + a.label + "  ·  " + a.appId)
          .join("\n"))
  );
}
export function ask(s: Session, prompt: string, apps: App[], agenda: string[], chosen?: App) {
  const text = prompt.trim().slice(0, 1500);
  if (!text) return;
  if (!s.turns.some((t) => t.by === "me")) s.title = Array.from(text).slice(0, 28).join("");
  s.turns.push({ by: "me", text });
  s.draft = "";
  const say = (text: string, ref?: string) => s.turns.push({ by: "assistant", text, ref });
  const list = appsFor(apps);
  const candidate = chosen ?? list.find((a) => a.label && text.toLowerCase().includes(a.label.toLowerCase()));
  if (candidate && (chosen || /開いて|起動|open\s/i.test(text))) {
    const r = launcherRpc(s, list, {
      jsonrpc: "2.0",
      id: s.steps.length,
      method: "tools/call",
      params: { name: toolName(candidate) },
    });
    if (!("result" in r) || !r.result.structuredContent) return say("このアプリは現在利用できません。");
    const { appId, label } = r.result.structuredContent;
    const request = step(s, "launch", appId, "pending");
    const ref = add(s, "app", label, "ui://awai.local/launcher/app.html", appId);
    say(label + " を開きますか？ 会話の内容は渡しません。", ref);
    return request;
  }
  if (/保存|メモ|まとめ|ファイルに|save/i.test(text)) {
    const ref = save(s, list);
    return say("この会話にメモを作りました。", ref);
  }
  if (/予定|agenda/i.test(text))
    return say(agenda.length ? agenda.join("\n") : "Home に共有された予定はありません。");
  if (/閉じ|戻って|close/i.test(text)) {
    s.selected = undefined;
    step(s, "close", "panel");
    return say("作業パネルを閉じました。");
  }
  if (/ファイル|file/i.test(text)) {
    const f = s.assets.findLast((a) => a.kind === "file");
    if (f) s.selected = f.resourceId;
    return say(f ? "直近のファイルを開きました。" : "この会話にはまだファイルがありません。", f?.resourceId);
  }
  if (/アプリ|ブラウザ|一覧|browse|apps/i.test(text) || candidate) {
    const ref = browse(s, list, candidate?.appId);
    return say("端末内のページを開きました。", ref);
  }
  return false;
}
// Approvals expire on session change. Explicitly target the exact step, never the latest request.
export function answer(s: Session, id: string, allow: boolean, apps: App[], launch: (id: string) => void) {
  const r = s.steps.find(
    (r) => r.stepId === id && r.sessionId === s.sessionId && r.operation === "launch" && r.state === "pending"
  );
  if (!r) return false;
  r.state = "denied";
  if (allow) {
    r.state = "unavailable";
    if (appsFor(apps).some((a) => a.appId === r.target)) {
      try {
        launch(r.target);
        r.state = "dispatched";
      } catch {
        r.state = "failed";
      }
    }
  }
  s.turns.push({
    by: "assistant",
    text:
      r.state === "denied"
        ? "起動を取りやめました。"
        : r.state === "dispatched"
        ? "Android に起動を依頼しました。"
        : "開けませんでした。アプリ一覧から再度お試しください。",
  });
  return true;
}
