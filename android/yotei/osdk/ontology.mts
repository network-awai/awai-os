// Yotei, the superseded copy in android/yotei (awai-yotei-agenda-copy), AWAI-4687.
//
// network-awai/app-yotei owns the calendar and its ontology (docs/app-ownership.md). This describes only what this
// copy still holds: the list of events it shares with Home. The event type is HomeAgendaEvent of awai-home.
import { appOntology } from "../../desktop/pc-ab-device/osdk/app-ontology-kit.mts";

const PROVIDER = "android/yotei/src/network/itonami/yotei/AgendaProvider.java";
const HOST = "android/shared/src/network/awai/platform/HostActivity.java";

export const app = appOntology({
  name: "awai-yotei-agenda-copy", directory: "android/yotei", packageId: "network.itonami.yotei",
  manifest: { buildKind: "yotei" }, owner: "network-awai/app-yotei",
});

const agenda = app.object("YoteiAgendaProjection", "Shared agenda",
  "The one list of events this copy keeps for Home: a JSON array in the app's private preferences 'agenda'. Each entry is a HomeAgendaEvent (id, title, at).",
  { preferenceKey: "string", events: "string" });

app.action("create", agenda, {
  name: "persist-agenda", approval: "user-gesture", source: `${HOST}#persistEvents`,
  description: "Replace the shared list with the page's events. At most 200 events and 131072 characters; one invalid entry refuses the whole list.",
});
app.read({
  name: "read-agenda", returns: "YoteiAgendaProjection", approval: "signed-caller", source: `${PROVIDER}#query`, literal: '"/events"',
  description: "Give the list to an app that holds the signature permission READ_AGENDA.",
});

app.fact("The shared agenda is read-only for other apps: insert, update and delete throw.", PROVIDER, "public Uri insert(Uri uri,ContentValues values){throw new UnsupportedOperationException();}");
app.refersTo("The calendar's object types and operations", "network-awai/app-yotei");
app.refersTo("HomeAgendaEvent", "awai-home", "android/agent-home/home-ontology.mts");
app.refersTo("Which copy of Yotei is current", "network-awai/awai-os", "docs/app-ownership.md");
