// Browser entry for the agent home bundle (agent-home.js). client.js calls
// window.AwaiAgentHome.mount(element, snapshot, actions) when it renders Home, and
// window.AwaiAgentHome.mountSetup(element, props) when it renders React Setup (AWAI-4358).
import { createRoot, type Root } from "react-dom/client";
import { createClient } from "@osdk/client";
import { OsdkProvider } from "@osdk/react";
import { AgentHome, type HomeActions } from "./AgentHome.tsx";
import { AgentSetup, type AgentSetupProps } from "./AgentSetup.tsx";
import { HOME_ONTOLOGY_RID, HOME_OSDK_URL, HomeEngine, type HostSnapshot } from "./engine.ts";
import { createSetupController } from "./setup-state.ts";

// client.js replaces the whole page on every render, so Home keeps one root: mounting into a new element
// unmounts the previous tree first (its clock interval and OSDK subscriptions end with it).
let current: { element: Element; root: Root } | null = null;
let setupCurrent: { element: Element; root: Root; revision: number } | null = null;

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

export function mountSetup(element: Element, props: Omit<AgentSetupProps, "revision">): void {
  if (setupCurrent && setupCurrent.element !== element) unmountSetup();
  if (!setupCurrent) setupCurrent = { element, root: createRoot(element), revision: 0 };
  setupCurrent.revision += 1;
  setupCurrent.root.render(<AgentSetup {...props} revision={setupCurrent.revision} />);
}

export function unmountSetup(): void {
  setupCurrent?.root.unmount();
  setupCurrent = null;
}

export { createSetupController };

(globalThis as unknown as { AwaiAgentHome: unknown }).AwaiAgentHome = {
  mount,
  unmount,
  mountSetup,
  unmountSetup,
  createSetupController,
};
