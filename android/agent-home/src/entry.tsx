// Browser entry for the agent home bundle (agent-home.js). client.js calls
// window.AwaiAgentHome.mount(element, snapshot, actions) when it renders Home.
import { createRoot, type Root } from "react-dom/client";
import { createClient } from "@osdk/client";
import { OsdkProvider } from "@osdk/react";
import { AgentHome, type HomeActions } from "./AgentHome.tsx";
import { HOME_ONTOLOGY_RID, HOME_OSDK_URL, HomeEngine, type HostSnapshot } from "./engine.ts";

const roots = new WeakMap<Element, Root>();

export function mount(element: Element, snapshot: HostSnapshot, actions: HomeActions): void {
  const engine = new HomeEngine(snapshot);
  const client = createClient(HOME_OSDK_URL, HOME_ONTOLOGY_RID, async () => "awai-home-inprocess", undefined, engine.fetch);
  let root = roots.get(element);
  if (!root) { root = createRoot(element); roots.set(element, root); }
  root.render(<OsdkProvider client={client}><AgentHome actions={actions} /></OsdkProvider>);
}

export function unmount(element: Element): void {
  roots.get(element)?.unmount();
  roots.delete(element);
}

(globalThis as unknown as { AwaiAgentHome: unknown }).AwaiAgentHome = { mount, unmount };
