import { useOsdkObjects } from "@osdk/react";
import {
  Button,
  Card,
  Heading,
  Navigation,
  SearchField,
  Stack,
  Status,
} from "@awai/ui/react";
import { useState } from "react";
import { SampleItem } from "./sampleObject.js";

export type ScreenState = "loading" | "empty" | "denied" | "error" | "stale" | "unknown";

export interface SampleScreenProps {
  forcedState?: ScreenState;
}

function stateFromError(error: unknown): ScreenState {
  const status = (error as { status?: number; code?: string } | null)?.status;
  const code = (error as { code?: string } | null)?.code;
  if (status === 401 || status === 403 || code === "PERMISSION_DENIED" || code === "DENIED") return "denied";
  if (status === 503 || status === 504 || code === "STALE") return "stale";
  if (status === 502 || code === "UNKNOWN") return "unknown";
  return "error";
}

export function SampleScreen({ forcedState }: SampleScreenProps) {
  const [query, setQuery] = useState("");
  const { data, isLoading, error } = useOsdkObjects(SampleItem, { pageSize: 50, enabled: forcedState === undefined });
  const state: ScreenState = forcedState ?? (isLoading ? "loading" : error ? stateFromError(error) : data && data.length === 0 ? "empty" : "unknown");
  const rows = data ?? [];

  return (
    <div className="template-shell awai-ui" data-state={state}>
      <header className="template-header">
        <Heading level={1}>Awai App Template</Heading>
        <Status>{state}</Status>
      </header>
      <main className="template-main">
        <SearchField id="template-search" label="Search" value={query} onInput={(event) => setQuery((event.target as HTMLInputElement).value)} />
        <Stack>
          <Card>
            <Heading level={2}>{state === "loading" ? "Loading items" : state === "empty" ? "No items yet" : state === "denied" ? "Access denied" : state === "error" ? "Could not load items" : state === "stale" ? "Data may be out of date" : "Data state unknown"}</Heading>
            {state === "empty" ? <p>Create the first item to begin.</p> : null}
            {state === "error" ? <Button onClick={() => window.location.reload()}>Retry</Button> : null}
          </Card>
          {state === "unknown" || state === "stale" ? (
            <Card>
              <p>{rows.length ? "Loaded rows are shown, but their freshness or completeness is not confirmed." : "No row value is shown because no data was confirmed."}</p>
            </Card>
          ) : null}
        </Stack>
      </main>
      <Navigation label="Primary" current="home" items={[{ id: "home", label: "Home", href: "#home" }, { id: "settings", label: "Settings", href: "#settings" }]} />
    </div>
  );
}
