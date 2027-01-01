// Awai agent home v1 (AWAI-4357): Home as an agent OS surface, built on @osdk/react.
//
// Everything on screen is an OSDK object loaded through useOsdkObjects from the on-device engine
// (src/engine.ts): the agents, the apps, this device and the agenda. Buttons call host operations that
// client.js passes in (launch an app, open the store); the component itself never reaches the network.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useOsdkObjects } from "@osdk/react";
import { STORE_PACKAGE, formatClock, formatEventTime, msToNextMinute } from "./engine.ts";
import { HomeAgendaEvent, HomeAgent, HomeApp, HomeDevice } from "./ontology.ts";

export interface HomeActions {
  launch(appId: string): void;
  launchCategory(category: "phone" | "browser" | "camera"): void;
  openStore(): void;
  openAgenda(): void;
  openSettings(): void;
  openAllApps(): void;
  chooseHome?: () => void;
  linkAccount?: () => void;
  /** Which buttons of the dock lead somewhere (DockApps.java). Without an answer a button stays. */
  dock?: { phone?: boolean; camera?: boolean };
}

type Lang = "ja" | "en";
const COPY = {
  ja: {
    agents: "エージェント", ready: "話せます", notInstalled: "まだ入っていません",
    talk: (n: string) => `${n} と話す`, get: (p: string) => `${p} を入手`,
    activityUnknown: "最近の活動は、この端末にはまだ記録がありません。",
    today: "次の予定", noEvents: "予定はありません。", agendaHint: "予定はこの端末だけに保存されます。",
    apps: "アプリ", allApps: "すべてのアプリ", paused: "一時停止中", store: "Store", settings: "外観",
    phone: "電話", browser: "ブラウザ", camera: "カメラ", dock: "よく使う操作",
    setDefault: "Awai Home を既定のホームにする", link: "アカウントを連携",
    loading: "読み込み中…", failed: "ホームの情報を読み込めませんでした。",
    temporary: "一時ストレージで動いています。再起動で消えます。", locale: "ja-JP",
  },
  en: {
    agents: "Agents", ready: "Ready to talk", notInstalled: "Not installed yet",
    talk: (n: string) => `Talk to ${n}`, get: (p: string) => `Get ${p}`,
    activityUnknown: "No recent activity has been recorded on this device yet.",
    today: "Next event", noEvents: "No events.", agendaHint: "Events stay on this device.",
    apps: "Apps", allApps: "All apps", paused: "Paused", store: "Store", settings: "Appearance",
    phone: "Phone", browser: "Browser", camera: "Camera", dock: "Quick actions",
    setDefault: "Make Awai Home the default home", link: "Link account",
    loading: "Loading…", failed: "Home could not load its information.",
    temporary: "Running on temporary storage. It is cleared on restart.", locale: "en-US",
  },
} as const;

function pageLocale(): string {
  if (typeof document !== "undefined" && document.documentElement.lang) return document.documentElement.lang;
  if (typeof navigator !== "undefined" && navigator.language) return navigator.language;
  return "ja";
}

type Copy = (typeof COPY)[Lang];

function Clock({ t, now, is24Hour }: { t: Copy; now: Date; is24Hour?: string }) {
  return (
    <>
      <p className="ah-date">{new Intl.DateTimeFormat(t.locale, { month: "long", day: "numeric", weekday: "long" }).format(now)}</p>
      <h1 className="ah-clock" tabIndex={-1}>{formatClock(now, t.locale, is24Hour)}</h1>
    </>
  );
}

function Dock({ t, actions }: { t: Copy; actions: HomeActions }) {
  return (
    <nav className="ah-dock" aria-label={t.dock}>
      {actions.dock?.phone !== false && <button type="button" className="ah-dock-item" onClick={() => actions.launchCategory("phone")}>{t.phone}</button>}
      <button type="button" className="ah-dock-item" onClick={() => actions.launchCategory("browser")}>{t.browser}</button>
      {actions.dock?.camera !== false && <button type="button" className="ah-dock-item" onClick={() => actions.launchCategory("camera")}>{t.camera}</button>}
      <button type="button" className="ah-dock-item" onClick={actions.openAllApps}>{t.allApps}</button>
    </nav>
  );
}

function HomeLoading({ t, now, isPC, is24Hour, actions }: { t: Copy; now: Date; isPC: boolean; is24Hour?: string; actions: HomeActions }) {
  return (
    <div className={`ah-root ah-loading${isPC ? " ah-pc" : ""}`} data-pc={String(isPC)} aria-busy="true">
      <header className="ah-header"><Clock t={t} now={now} is24Hour={is24Hour} /></header>
      <p className="ah-sr" role="status">{t.loading}</p>
      <Section title={t.agents} className="ah-agents"><div className="ah-skel ah-skel-agent" aria-hidden="true" /></Section>
      <div className="ah-skel ah-skel-agenda ah-agenda" aria-hidden="true" />
      <Section title={t.apps} className="ah-apps">
        <div className="ah-grid" aria-hidden="true">
          {Array.from({ length: isPC ? 8 : 4 }, (_, i) => <span key={i} className="ah-app"><span className="ah-app-blank" /></span>)}
        </div>
      </Section>
      <Dock t={t} actions={actions} />
    </div>
  );
}

// D18: a 15 s interval left the clock up to 15 s behind the status bar at each minute change (measured 4.3 s).
// Wake just after each minute boundary instead; a late timer (paused WebView) still reads the current time.
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let id: ReturnType<typeof setTimeout>;
    const schedule = () => { id = setTimeout(() => { setNow(new Date()); schedule(); }, msToNextMinute(new Date())); };
    // D24: the host sends "awai:time" on a time zone or clock change; redraw now and re-align to the minute.
    const changed = () => { clearTimeout(id); setNow(new Date()); schedule(); };
    schedule();
    window.addEventListener("awai:time", changed);
    return () => { clearTimeout(id); window.removeEventListener("awai:time", changed); };
  }, []);
  return now;
}

function Section({ title, children, className = "" }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={`ah-section ${className}`} aria-label={title}>
      <h2 className="ah-section-title">{title}</h2>
      {children}
    </section>
  );
}

// AWAI-4358 D22: same rule as setupLang and client.js: Japanese for ja, English for every other locale.
export function homeLang(locale: string): "ja" | "en" { return String(locale).toLowerCase().startsWith("ja") ? "ja" : "en"; }

function useKept<T>(data: T | undefined): T | undefined {
  const kept = useRef<T | undefined>(undefined);
  if (data !== undefined) kept.current = data;
  return data ?? kept.current;
}

export function AgentHome({ actions, lang: forced, pcHint, is24HourHint }: { actions: HomeActions; lang?: Lang; pcHint?: boolean; is24HourHint?: string }) {
  const device = useOsdkObjects(HomeDevice);
  const agents = useOsdkObjects(HomeAgent);
  const apps = useOsdkObjects(HomeApp, { orderBy: { label: "asc" } } as never);
  const events = useOsdkObjects(HomeAgendaEvent, { orderBy: { at: "asc" } } as never);
  const now = useNow();
  // AWAI-4358 D73: an app install, update or removal gives Home a new snapshot and entry.tsx a new OSDK client, so
  // every query starts empty again. Home then painted its loading layout for a frame (cards and icons blank, the clock
  // in 24-hour form). Keep showing the last loaded objects until the new client's queries return.
  const deviceData = useKept(device.data);
  const agentsData = useKept(agents.data);
  const appsData = useKept(apps.data);
  const eventsData = useKept(events.data);

  const d = deviceData?.[0] as Record<string, string> | undefined;
  // Before HomeDevice loads, use the page language (client.js sets <html lang>) instead of assuming Japanese,
  // so the loading state matches the UI locale (AWAI-4358: "読み込み中…" showed under en-US).
  const lang: Lang = forced ?? homeLang(d?.locale ?? pageLocale());
  const t = COPY[lang];
  const error = device.error ?? agents.error ?? apps.error ?? events.error;
  if (error) return <div className="ah-root" role="alert"><p className="ah-error">{t.failed}</p></div>;
  // AWAI-4358 (D5): while HomeDevice loads, paint the Home layout itself (date, clock, section frames, dock) instead of a
  // bare text line on a white page. The clock needs no device data; the host's isPC hint picks the same layout.
  // D85: the hint also carries the 12/24-hour setting; without it the clock showed 23:22 for a moment, then 11:22.
  // D86: the four queries return one by one; leaving on the first one painted a Home without agents and apps.
  const waiting = (agentsData === undefined && agents.isLoading) || (appsData === undefined && apps.isLoading) || (eventsData === undefined && events.isLoading);
  if (!d || waiting) return <HomeLoading t={t} now={now} isPC={Boolean(pcHint)} is24Hour={is24HourHint} actions={actions} />;

  const isPC = d.isPC === "true";
  const nextEvent = (eventsData as Record<string, string>[] | undefined)?.find((e) => Date.parse(e.at) >= now.getTime());
  // The Store tile below opens network.awai.store; listing the installed Store too showed it twice (D14).
  const appRows = ((appsData ?? []) as Record<string, string>[]).filter((a) => a.role !== "agent" && a.appId !== STORE_PACKAGE);
  const shown = appRows.slice(0, isPC ? 12 : 8);

  return (
    <div className={`ah-root${isPC ? " ah-pc" : ""}`} data-pc={String(isPC)}>
      <header className="ah-header">
        <Clock t={t} now={now} is24Hour={d.is24Hour} />
        {d.storageKind === "temporary" && <p className="ah-chip ah-warn" role="status">{t.temporary}</p>}
      </header>

      <Section title={t.agents} className="ah-agents">
        <ul className="ah-agent-list">
          {((agentsData ?? []) as Record<string, string>[]).map((a) => {
            const ready = a.availability === "ready";
            return (
              <li key={a.agentId} className={`ah-agent${ready ? " ah-ready" : ""}`}>
                <div className="ah-agent-head">
                  <span className="ah-avatar" aria-hidden="true">{a.displayName.slice(0, 1)}</span>
                  <div>
                    <p className="ah-agent-name">{a.displayName}</p>
                    <p className="ah-muted ah-small">{a.provider} · <span className="ah-state">{ready ? t.ready : t.notInstalled}</span></p>
                  </div>
                </div>
                <p className="ah-muted ah-small">{a.activity === "unknown" ? t.activityUnknown : a.activity}</p>
                <button type="button" className="ah-button ah-primary" onClick={() => (ready ? actions.launch(a.appId) : actions.openStore())}>
                  {ready ? t.talk(a.displayName) : t.get(a.provider)}
                </button>
              </li>
            );
          })}
        </ul>
      </Section>

      <button type="button" className="ah-card ah-agenda" onClick={actions.openAgenda}>
        <span className="ah-small ah-accent">{t.today}</span>
        {/* AWAI-4358 D45: title and time on their own lines (they ran together as "12/9, 11:18 PM Title"). */}
        {nextEvent ? (
          <>
            <span className="ah-agenda-title">{nextEvent.title}</span>
            <time className="ah-small" dateTime={new Date(nextEvent.at).toISOString()}>
              {formatEventTime(new Date(nextEvent.at), t.locale, d.is24Hour)}
            </time>
          </>
        ) : <span>{t.noEvents}</span>}
        <span className="ah-small ah-muted">{t.agendaHint}</span>
      </button>

      <Section title={t.apps} className="ah-apps">
        <div className="ah-grid">
          {shown.map((a) => (
            <button type="button" key={a.appId} className={`ah-app${a.paused === "true" ? " ah-paused" : ""}`} onClick={() => actions.launch(a.appId)}>
              {a.icon ? <img src={a.icon} alt="" width={48} height={48} /> : <span className="ah-app-blank" aria-hidden="true" />}
              <span className="ah-app-label">{a.label}</span>
              {/* AWAI-4358 D77: say that Android paused the app before it is opened, as launchers do. */}
              {a.paused === "true" ? <span className="ah-app-paused">{t.paused}</span> : null}
            </button>
          ))}
          <button type="button" className="ah-app" onClick={actions.openStore}><span className="ah-app-blank ah-icon-store" aria-hidden="true" /><span className="ah-app-label">{t.store}</span></button>
          <button type="button" className="ah-app" onClick={actions.openSettings}><span className="ah-app-blank ah-icon-settings" aria-hidden="true" /><span className="ah-app-label">{t.settings}</span></button>
        </div>
      </Section>

      {(d.isDefaultHome === "false" && actions.chooseHome) || actions.linkAccount ? (
        <div className="ah-actions">
          {d.isDefaultHome === "false" && actions.chooseHome && <button type="button" className="ah-button ah-tonal" onClick={actions.chooseHome}>{t.setDefault}</button>}
          {actions.linkAccount && <button type="button" className="ah-button ah-tonal" onClick={actions.linkAccount}>{t.link}</button>}
        </div>
      ) : null}

      <Dock t={t} actions={actions} />
    </div>
  );
}
