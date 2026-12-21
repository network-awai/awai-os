import { useOsdkObjects } from "@osdk/react";
import { DemoChip, StateNotice } from "../src/components/StateNotice.tsx";
import { osdkLoadState } from "../src/osdk/load-state.ts";
import { FixtureNote } from "./fixtures/synthetic-note.ts";

const count = new Intl.NumberFormat("en-US");

/** Story-only component: reads FixtureNote objects through the real useOsdkObjects hook. */
export function NoteList() {
  const result = useOsdkObjects(FixtureNote, { pageSize: 20 });
  const state = osdkLoadState(result);
  return (
    <section aria-labelledby="note-list-title" style={{ display: "grid", gap: "var(--awai-space-md)", maxInlineSize: "40rem" }}>
      <header style={{ display: "flex", gap: "var(--awai-space-sm)", alignItems: "center", flexWrap: "wrap" }}>
        <h1 id="note-list-title" style={{ margin: 0, fontSize: "1.375rem", fontWeight: 500 }}>Notes</h1>
        <DemoChip label="Fixture data" />
      </header>
      {state === "loading" && <StateNotice state="loading" stateLabel="Loading" title="Loading notes" />}
      {state === "empty" && <StateNotice state="empty" stateLabel="Empty" title="No notes yet" body="Notes you add appear here." />}
      {state === "denied" && (
        <StateNotice state="denied" stateLabel="Denied" title="You do not have access to these notes" body="No note data was loaded. Ask the owner for access." />
      )}
      {state === "error" && (
        <StateNotice state="error" stateLabel="Error" title="Notes could not be loaded" body="The service returned an error. Nothing was changed." action={{ label: "Try again", onPress: () => void result.refetch() }} />
      )}
      {state === "unavailable" && (
        <StateNotice state="unavailable" stateLabel="Unavailable" title="The notes service is not reachable" body="No data is shown because none was fetched." />
      )}
      {state === "unknown" && <StateNotice state="unknown" stateLabel="Unknown" title="Notes have not been fetched" />}
      {state === "ready" && (
        <table style={{ borderCollapse: "collapse", inlineSize: "100%" }}>
          <caption style={{ textAlign: "start", color: "var(--awai-muted)", fontSize: "0.875rem", paddingBlockEnd: "var(--awai-space-sm)" }}>
            {count.format(result.data?.length ?? 0)} notes from the fixture transport. Does not refresh automatically.
          </caption>
          <thead>
            <tr>
              <th scope="col" style={cell("start")}>Title</th>
              <th scope="col" style={cell("start")}>State</th>
              <th scope="col" style={cell("end")}>Items (count)</th>
            </tr>
          </thead>
          <tbody>
            {result.data?.map((note) => (
              <tr key={note.noteId}>
                <td style={cell("start")}>{note.title}</td>
                <td style={cell("start")}>{note.state}</td>
                <td style={{ ...cell("end"), fontVariantNumeric: "tabular-nums" }}>{note.itemCount == null ? "—" : count.format(note.itemCount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function cell(align: "start" | "end") {
  return { textAlign: align, padding: "var(--awai-space-sm) var(--awai-space-compact)", borderBlockEnd: "1px solid var(--awai-border)" } as const;
}
