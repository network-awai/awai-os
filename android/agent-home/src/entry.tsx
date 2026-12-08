// Browser entry for the agent home bundle (agent-home.js). client.js calls
// window.AwaiAgentHome.mount(element, snapshot, actions) when it renders Home.
import { createRoot, type Root } from "react-dom/client";
import { createClient } from "@osdk/client";
import { OsdkProvider } from "@osdk/react";
import { AgentHome, type HomeActions } from "./AgentHome.tsx";
import { HOME_ONTOLOGY_RID, HOME_OSDK_URL, HomeEngine, type HostSnapshot } from "./engine.ts";

// client.js replaces the whole page on every render, so Home keeps one root: mounting into a new element
// unmounts the previous tree first (its clock interval and OSDK subscriptions end with it).
let current: { element: Element; root: Root } | null = null;

export function mount(element: Element, snapshot: HostSnapshot, actions: HomeActions): void {
  const engine = new HomeEngine(snapshot);
  const client = createClient(HOME_OSDK_URL, HOME_ONTOLOGY_RID, async () => "awai-home-inprocess", undefined, engine.fetch);
  if (current && current.element !== element) unmount();
  if (!current) current = { element, root: createRoot(element) };
  current.root.render(<OsdkProvider client={client}><AgentHome actions={actions} /></OsdkProvider>);
}

export function unmount(): void {
  current?.root.unmount();
  current = null;
}

(globalThis as unknown as { AwaiAgentHome: unknown }).AwaiAgentHome = { mount, unmount };
