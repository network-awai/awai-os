import {formatLocale,msg} from "./messages.ts";
// A private baseline belongs to one live conversation. Neither it nor the event
// IDs travel with a saved chat, a model request, or the change-count projection.
export type EventRow = { eventId: string; title: string; at: string };
export type Baseline = { apps: Map<string, string>; events: Map<string, EventRow> };

export const changeSource = "awai://home/changes";
const formatTime = (at: string) => new Intl.DateTimeFormat(formatLocale(), {
  year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).format(new Date(at));
export function describeEvent(e: EventRow) {
  return msg("event.line",{time:formatTime(e.at),title:display(e.title)});
}
export function display(value: string) {
  return Array.from(value.replace(/[\r\n\t\u2028\u2029]+/g, " ").trim()).slice(0, 96).join("") || msg("event.untitled");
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
    if (!old) agenda.push(msg("change.eventAdded",{event:describeEvent(event)}));
    else if (old.at !== event.at || old.title !== event.title) {
      const previous = describeEvent(old), current = describeEvent(event);
      if (previous === current) continue;
      if (old.title === event.title) {
        const start = formatTime(old.at), end = formatTime(event.at);
        const date = start.slice(0, start.lastIndexOf(" ") + 1);
        agenda.push(msg("change.eventMoved",{title:display(event.title),from:start,
          to:end.startsWith(date) ? end.slice(date.length) : end}));
      } else agenda.push(msg("change.eventChanged",{from:previous,to:current}));
    }
  }
  for (const [id, event] of before.events)
    if (!now.events.has(id)) agenda.push(msg("change.eventRemoved",{event:describeEvent(event)}));
  for (const [id, name] of now.apps) {
    const old = before.apps.get(id);
    if (old === undefined) {
      if (!added.has(id)) apps.push(msg("change.appAdded",{app:display(name)}));
    }
    else if (old !== name) apps.push(msg("change.appRenamed",{from:display(old),to:display(name)}));
  }
  for (const [id, name] of before.apps)
    if (!now.apps.has(id) && !removed.has(id)) apps.push(msg("change.appRemoved",{app:display(name)}));
  const items = [...agenda, ...apps];
  if (!items.length) return;
  const title = msg(agenda.length ? apps.length ? "change.titleBoth" : "change.titleEvents" : "change.titleApps");
  const more = items.length - 20;
  return {
    title: title + ".md",
    text: items.length > 1 ? msg("change.more",{change:items[0],count:items.length - 1}) : items[0],
    body: ["# " + title, "", ...items.slice(0, 20).map(line => "- " + line),
      ...(more > 0 ? [msg("change.omitted",{count:more})] : [])].join("\n"),
    agendaCount: agenda.length, appCount: apps.length,
  };
}
