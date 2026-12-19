import { useEffect, useRef, useState, useMemo, type TouchEvent } from "react";
import { createClient } from "@osdk/client";
import { OsdkProvider, useOsdkObjects } from "@osdk/react";
import { AgentHome, type HomeActions } from "./AgentHome.tsx";
import { HomeEngine, HOME_OSDK_URL, HOME_ONTOLOGY_RID, type HostSnapshot } from "./engine.ts";
import { HomeApp, HomePage, HomeSession, HomeSessionResource, HomeAppTool, HomeAgendaEvent } from "./ontology.ts";
import { create, answer, ask, appsFor, observe, browse, save, type App, type Session } from "./session.ts";

// Volatile while the unlocked Home renderer lives. No cross-origin, native or web storage.
// Host refresh and the Android Apps page can remount the React root.
const book = { items: [create("home-1")], next: 2 };
const row = (q: any) => (q.data ?? []) as Record<string, string>[];
const paths = {
  chat: "M20 11a8 8 0 0 1-8 8H5l1-3a8 8 0 1 1 14-5M9 11h.2m3 0h.2m3 0h.2",
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  web: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M3 12h18M12 3q-8 9 0 18 8-9 0-18",
  file: "M5 3h9l5 5v13H5zM13 3v6h6M9 13h6m-6 4h5",
  arrow: "M12 20V4m-7 7 7-7 7 7",
  close: "M6 6l12 12M6 18 18 6",
  plus: "M5 12h14m-7-7v14",
  log: "M3 12a9 9 0 1 0 3-6L3 9m0-5v5h5m4-2v5l3 2",
  menu: "M4 6h16M4 12h16M4 18h16",
  spark: "M12 3q1 8 9 9-8 1-9 9-1-8-9-9 8-1 9-9Z",
};
function I({ k }: { k: keyof typeof paths }) {
  return (
    <svg
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[k]} />
    </svg>
  );
}
function History({ onSelect, selected }: { onSelect: (id: string) => void; selected: string }) {
  const sessions = row(useOsdkObjects(HomeSession)),
    files = row(useOsdkObjects(HomeSessionResource));
  return (
    <>
      {sessions.map((s) => (
        <button key={s.sessionId} aria-current={selected === s.sessionId} onClick={() => onSelect(s.sessionId)}>
          <span>{s.title}</span>
          <small>
            {s.state === "needs-you" ? "確認待ち" : "Manimani"} ·{" "}
            {files.filter((f) => f.sessionId === s.sessionId).length} 件
          </small>
        </button>
      ))}
    </>
  );
}
const states: Record<string, string> = {
  pending: "確認待ち",
  denied: "取りやめ",
  failed: "失敗",
  dispatched: "起動を依頼",
  done: "完了",
  unavailable: "利用不可",
};
const ops: Record<string, string> = {
  observe: "アプリと予定の確認",
  browse: "ページを表示",
  write: "メモ作成",
  launch: "アプリ起動",
  close: "パネルを閉じる",
};
export function SessionHome({ actions, snapshot }: { actions: HomeActions; snapshot: HostSnapshot }) {
  const query = useOsdkObjects(HomeApp),
    tools = useOsdkObjects(HomeAppTool),
    pages = row(useOsdkObjects(HomePage));
  const agenda = row(useOsdkObjects(HomeAgendaEvent))
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((a) => a.title);
  const permitted = new Set(row(tools).map((a) => a.appId));
  const apps = appsFor((row(query) as App[]).filter((a) => permitted.has(a.appId)));
  const [rev, render] = useState(0),
    [menu, setMenu] = useState(false),
    [page, setPage] = useState("chat"),
    [log, setLog] = useState(false);
  const [draft, setDraft] = useState(book.items[0].draft);
  const s = book.items[0],
    asset = s.assets.find((a) => a.resourceId === s.selected);
  const refresh = () => render((i) => i + 1);
  const sessions = useMemo(
    () =>
      createClient(
        HOME_OSDK_URL,
        HOME_ONTOLOGY_RID,
        async () => "local",
        undefined,
        new HomeEngine({}, book.items).fetch
      ),
    [rev]
  );
  const end = useRef<HTMLDivElement>(null),
    start = useRef(0);
  const loaded = query.data !== undefined && tools.data !== undefined;
  const signature = JSON.stringify([loaded, apps.map((a) => a.appId), agenda, s.sessionId, s.watching]);
  useEffect(() => {
    if (loaded) {
      const n = s.turns.length;
      observe(s, apps, agenda);
      if (n !== s.turns.length) refresh();
    }
  }, [signature]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [s.sessionId, s.turns.length, page]);
  function close() {
    s.selected = undefined;
    setLog(false);
    setMenu(false);
    refresh();
  }
  function go(newPage: string) {
    setPage(newPage);
    setMenu(false);
    setLog(false);
  }
  useEffect(() => {
    const w = window as any;
    const back = () => {
      if (menu || log || asset) {
        close();
        return true;
      }
      if (page !== "chat") {
        go("chat");
        return true;
      }
      return false;
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") back();
    };
    w.awaiSessionBack = back;
    window.addEventListener("keydown", key);
    return () => {
      delete w.awaiSessionBack;
      window.removeEventListener("keydown", key);
    };
  });
  function select(id?: string) {
    const next = id ? book.items.find((a) => a.sessionId === id) : create("home-" + book.next++);
    if (!next) return;
    if (next !== s)
      for (const r of s.steps) if (r.state === "pending") answer(s, r.stepId, false, apps, actions.launch);
    book.items = [next, ...book.items.filter((a) => a !== next)];
    setDraft(next.draft);
    go("chat");
    refresh();
  }
  function send(text: string, app?: App) {
    if (!text.trim()) return;
    const result = ask(s, text, apps, agenda, app);
    if (result === false)
      s.turns.push({
        by: "assistant",
        text: "営の会話サービスに接続していません。端末内ではアプリの検索・起動、予定の確認、メモの作成ができます。",
      });
    setDraft("");
    setLog(false);
    refresh();
  }
  function swipe(e: TouchEvent) {
    if (!matchMedia("(max-width:839px)").matches || asset || log) return;
    const d = e.changedTouches[0].clientX - start.current;
    if (Math.abs(d) > 82) {
      if (menu || page === "apps") {
        setMenu(false);
        go("chat");
      } else if (d > 0) setMenu(true);
      else go("apps");
    }
  }
  const selected = log || !!asset;
  const pending = s.steps.filter((r) => r.state === "pending");
  const provider = apps.find((a) => a.appId === "network.itonami.app");
  return (
    <div className="ms" onTouchStart={(e) => (start.current = e.touches[0].clientX)} onTouchEnd={swipe}>
      <nav aria-label="Awai Home">
        <strong>営</strong>
        <button
          aria-pressed={page === "chat" && !menu}
          onClick={() => {
            go("chat");
            close();
          }}
        >
          <I k="chat" />
          {pages.find((p) => p.pageId === "chat")?.title ?? "会話"}
        </button>
        <button aria-pressed={page === "apps"} onClick={() => go("apps")}>
          <I k="grid" />
          アプリ
        </button>
        <button
          className="ms-mobile"
          onClick={() => {
            go("chat");
            setMenu(!menu);
          }}
        >
          <I k="menu" />
          履歴
        </button>
        <button className="ms-settings" onClick={actions.openSettings}>
          設定
        </button>
      </nav>
      <aside className={menu ? "ms-open" : ""}>
        <h3>BOT</h3>
        <button className="ms-bot" onClick={() => go("chat")}>
          <b>M</b>
          <span>
            Manimani<small>営 · 端末内ガイド</small>
          </span>
          <i />
        </button>
        <h3>セッション</h3>
        <button className="ms-new" onClick={() => select()}>
          <I k="plus" />
          新しい会話
        </button>
        <div className="ms-history">
          <OsdkProvider client={sessions}>
            <History selected={s.sessionId} onSelect={select} />
          </OsdkProvider>
        </div>
        <label>
          <input
            type="checkbox"
            checked={s.watching}
            onChange={() => {
              s.watching = !s.watching;
              refresh();
            }}
          />{" "}
          端末内の変化を知らせる
        </label>
        <small>履歴は Home の終了時に消えます</small>
      </aside>
      {page === "apps" ? (
        <div className="ms-apps">
          <AgentHome actions={actions} pcHint={!!snapshot.isPC} />
        </div>
      ) : (
        <main>
          <header>
            <strong>Manimani</strong>
            <span>端末内</span>
            <div />
            {provider && <button onClick={() => send("営を開いて", provider)}>営を開く</button>}
            <button
              onClick={() => {
                setLog(!log);
                s.selected = undefined;
                refresh();
              }}
            >
              <I k="log" />
              操作履歴
            </button>
          </header>
          <div className="ms-body">
            <section className="ms-thread">
              <div className="ms-scroll" role="log" aria-label="会話">
                <div className="ms-inner">
                  <div className="ms-mark">
                    <I k="spark" />
                  </div>
                  <h1>{s.turns.some((t) => t.by === "me") ? s.title : "今日は何をしましょう？"}</h1>
                  {query.error || tools.error ? (
                    <p role="alert">
                      アプリを読み込めません。<button onClick={() => go("apps")}>アプリ一覧へ</button>
                    </p>
                  ) : !loaded ? (
                    <p>端末を確認しています…</p>
                  ) : null}
                  {s.turns.map((t, i) => {
                    const a = s.assets.find((a) => a.resourceId === t.ref);
                    return (
                      <div key={i} className={"ms-line " + t.by}>
                        {t.by === "assistant" && <strong>Manimani</strong>}
                        <p>{t.text}</p>
                        {a && (
                          <button
                            className="ms-ref"
                            onClick={() => {
                              s.selected = a.resourceId;
                              setLog(false);
                              refresh();
                            }}
                          >
                            <I k={a.kind === "browser" ? "web" : a.kind === "file" ? "file" : "grid"} />
                            {a.title}
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {!s.turns.some((t) => t.by === "me") && loaded && (
                    <div className="ms-chips">
                      <button onClick={() => send("アプリ一覧をブラウザで開いて")}>
                        <I k="web" />
                        アプリを調べる
                      </button>
                      <button onClick={() => send("アプリ一覧をメモにまとめて")}>
                        <I k="file" />
                        一覧をメモに
                      </button>
                      <button onClick={() => send("予定を確認して")}>
                        <I k="log" />
                        予定を確認
                      </button>
                    </div>
                  )}
                  {pending.map((r) => (
                    <div key={r.stepId} className="ms-confirm">
                      <strong>このアプリを開きますか？</strong>
                      <p>{r.target} · 今回のみ</p>
                      {[false, true].map((allow) => (
                        <button
                          key={String(allow)}
                          onClick={() => {
                            answer(s, r.stepId, allow, apps, actions.launch);
                            refresh();
                          }}
                        >
                          {allow ? "許可して開く" : "やめる"}
                        </button>
                      ))}
                    </div>
                  ))}
                  <div ref={end} />
                </div>
              </div>
              <footer>
                {s.assets.length > 0 && (
                  <div className="ms-tabs">
                    {s.assets.map((a) => (
                      <button
                        key={a.resourceId}
                        aria-pressed={asset === a}
                        onClick={() => {
                          s.selected = a.resourceId;
                          setLog(false);
                          refresh();
                        }}
                      >
                        <I k={a.kind === "file" ? "file" : a.kind === "browser" ? "web" : "grid"} />
                        {a.title}
                      </button>
                    ))}
                  </div>
                )}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    send(draft);
                  }}
                >
                  <input
                    value={draft}
                    enterKeyHint="send"
                    maxLength={1500}
                    onChange={(e) => {
                      s.draft = e.target.value;
                      setDraft(s.draft);
                    }}
                    aria-label="メッセージ"
                    placeholder="Manimani に頼む"
                  />
                  <button disabled={!draft.trim() || !loaded} aria-label="送信">
                    <I k="arrow" />
                  </button>
                </form>
                <small>端末内の操作のみ · 営の会話サービスは未接続</small>
              </footer>
            </section>
            {selected && (
              <article>
                <header>
                  <strong>
                    {log
                      ? "操作履歴"
                      : asset?.kind === "file"
                      ? "ファイル"
                      : asset?.kind === "app"
                      ? "アプリ"
                      : "ブラウザ"}
                  </strong>
                  <div />
                  <button aria-label="パネルを閉じる" onClick={close}>
                    <I k="close" />
                  </button>
                </header>
                {log
                  ? s.steps.map((r) => (
                      <div className="ms-record" key={r.stepId}>
                        {ops[r.operation]}
                        <small>
                          {r.operation === "observe" ? "端末内" : r.target} · {states[r.state]}
                        </small>
                      </div>
                    ))
                  : asset && (
                      <>
                        <small className="ms-uri">{asset.source}</small>
                        <h2>{asset.title}</h2>
                        {asset.kind === "browser" ? (
                          <>
                            <button className="ms-save" onClick={() => send("このページをメモに保存")}>
                              <I k="file" />
                              メモに保存
                            </button>
                            {asset.source === "awai://apps" ? (
                              apps.map((a) => (
                                <button
                                  className="ms-item"
                                  key={a.appId}
                                  onClick={() => {
                                    browse(s, apps, a.appId);
                                    refresh();
                                  }}
                                >
                                  <b>{a.label.slice(0, 1)}</b>
                                  <span>
                                    {a.label}
                                    <small>{a.appId}</small>
                                  </span>
                                  ›
                                </button>
                              ))
                            ) : (
                              <>
                                <pre>{asset.body}</pre>
                                <button
                                  onClick={() => {
                                    const a = apps.find((a) => asset.source === "awai://apps/" + a.appId);
                                    if (a) send(a.label + " を開いて", a);
                                  }}
                                >
                                  起動を依頼
                                </button>
                              </>
                            )}
                          </>
                        ) : (
                          <pre>{asset.body}</pre>
                        )}
                      </>
                    )}
              </article>
            )}
          </div>
        </main>
      )}
    </div>
  );
}
