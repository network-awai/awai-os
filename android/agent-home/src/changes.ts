// A private baseline belongs to one live conversation. Neither it nor the event
// IDs travel with a saved chat, a model request, or the change-count projection.
export type EventRow = { eventId: string; title: string; at: string };
export type Baseline = { apps: Map<string, string>; events: Map<string, EventRow> };

export const changeSource = "awai://home/changes";
const localTime = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
export function describeEvent(e: EventRow) {
  return localTime.format(new Date(e.at)) + "「" + display(e.title) + "」";
}
export function display(value: string) {
  return Array.from(value.replace(/[\r\n\t\u2028\u2029]+/g, " ").trim()).slice(0, 96).join("") || "名称なし";
}

export function baseline(apps: {appId:string;label:string}[], events: EventRow[]): Baseline | undefined {
  const rows = new Map<string, EventRow>();
  for (const {eventId, title, at} of events) {
    if (!eventId || rows.has(eventId) || !Number.isFinite(Date.parse(at))) return;
    rows.set(eventId, {eventId, title, at});
  }
  return {apps: new Map(apps.map(a => [a.appId, a.label])), events: rows};
}

export type PendingApps = {added:readonly string[]; removed:readonly string[]};
export function changes(before: Baseline, now: Baseline, pending?: PendingApps) {
  const added=new Set(pending?.added), removed=new Set(pending?.removed);
  const agenda: string[] = [], apps: string[] = [];
  for (const [id, event] of now.events) {
    const old = before.events.get(id);
    if (!old) agenda.push("予定に追加　" + describeEvent(event));
    else if (old.at !== event.at || old.title !== event.title) {
      const previous = describeEvent(old), current = describeEvent(event);
      if (previous === current) continue;
      if (old.title === event.title) {
        const start = localTime.format(new Date(old.at)), end = localTime.format(new Date(event.at));
        const date = start.slice(0, start.lastIndexOf(" ") + 1);
        agenda.push("「" + display(event.title) + "」の時刻変更　" + start + " → " +
          (end.startsWith(date) ? end.slice(date.length) : end));
      } else agenda.push("予定の変更　" + previous + " → " + current);
    }
  }
  for (const [id, event] of before.events)
    if (!now.events.has(id)) agenda.push("予定一覧から外れました　" + describeEvent(event));
  for (const [id, name] of now.apps) {
    const old = before.apps.get(id);
    if (old === undefined) {
      if (!added.has(id)) apps.push("利用可能になりました　" + display(name));
    }
    else if (old !== name) apps.push("アプリ名の変更　" + display(old) + " → " + display(name));
  }
  for (const [id, name] of before.apps)
    if (!now.apps.has(id) && !removed.has(id)) apps.push("アプリ一覧から外れました　" + display(name));
  const items = [...agenda, ...apps];
  if (!items.length) return;
  const title = (agenda.length ? apps.length ? "予定とアプリ" : "予定" : "アプリ") + "の変更";
  const more = items.length - 20;
  return {
    title: title + ".md",
    text: items[0] + (items.length > 1 ? "。ほかに" + (items.length - 1) + "件の変更があります。" : ""),
    body: ["# " + title, "", ...items.slice(0, 20).map(line => "- " + line),
      ...(more > 0 ? ["ほか " + more + " 件は省略しました。"] : [])].join("\n"),
    agendaCount: agenda.length, appCount: apps.length,
  };
}
