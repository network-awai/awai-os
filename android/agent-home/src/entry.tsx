// Browser entry for the agent home bundle (agent-home.js). client.js calls
// window.AwaiAgentHome.mount(element, snapshot, actions) when it renders Home, and
// window.AwaiAgentHome.mountSetup(element, props) when it renders React Setup (AWAI-4358).
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { createClient } from "@osdk/client";
import { OsdkProvider } from "@osdk/react";
import type { HomeActions } from "./AgentHome.tsx";
import { SessionHome } from "./SessionHome.tsx";
import { AgentSetup, type AgentSetupProps } from "./AgentSetup.tsx";
import {discover} from "./app-tools.ts";
import { snapshotApps, HOME_ONTOLOGY_RID, HOME_OSDK_URL, HomeEngine, homeSnapshotKey, type HostSnapshot } from "./engine.ts";
import { setLocale } from "./messages.ts";
import { createSetupController } from "./setup-state.ts";

// client.js replaces the whole page on every render, so Home keeps one root: mounting into a new element
// unmounts the previous tree first (its clock interval and OSDK subscriptions end with it).
let current: { element: Element; root: Root; snapshotKey?: string; supportKey?: string; client?: ReturnType<typeof createClient> } | null = null;
let setupCurrent: { element: Element; root: Root; revision: number } | null = null;

export function mount(element: Element, snapshot: HostSnapshot, actions: HomeActions): void {
  if (current && current.element !== element) unmount();
  // Same rule as Setup. The engine and the tools below build text, so the language comes first (AWAI-168).
  document.documentElement.lang = setLocale(snapshot.locale);
  const first = !current;
  if (!current) current = { element, root: createRoot(element) };
  // AWAI-4358: a refresh with an unchanged host snapshot keeps the same OSDK client, so the loaded objects stay on
  // screen. A new client on every refresh reset the queries and flashed the loading state on each resume.
  const appSupport=discover(snapshotApps(snapshot),window.AwaiAppPages);
  const snapshotKey = homeSnapshotKey(snapshot);
  const supportKey=JSON.stringify([[...appSupport.pages],[...appSupport.screen],[...appSupport.screenLaunch??[]],[...appSupport.sequence??[]],[...appSupport.edge??[]]]);
  if (!current.client || current.snapshotKey !== snapshotKey || current.supportKey !== supportKey) {
    current.supportKey=supportKey;
    const engine = new HomeEngine(snapshot,[],{appSupport});
    current.client = createClient(HOME_OSDK_URL, HOME_ONTOLOGY_RID, async () => "awai-home-inprocess", undefined, engine.fetch);
    current.snapshotKey = snapshotKey;
  }
  const tree = <OsdkProvider client={current.client}><SessionHome actions={actions} snapshot={snapshot} /></OsdkProvider>;
  // AWAI-4358 (D6): the first Home render also commits synchronously into the freshly appended container.
  const root = current.root;
  if (first) flushSync(() => root.render(tree));
  else root.render(tree);
}

export function unmount(): void {
  current?.root.unmount();
  current = null;
}

export function mountSetup(element: Element, props: Omit<AgentSetupProps, "revision">): void {
  if (setupCurrent && setupCurrent.element !== element) unmountSetup();
  // AWAI-4358 (D6): client.js has already removed the startup screen and appended this empty container, so the first
  // render commits synchronously; an async first commit left one or more white frames between startup and setup.
  const first = !setupCurrent;
  if (!setupCurrent) setupCurrent = { element, root: createRoot(element), revision: 0 };
  setupCurrent.revision += 1;
  const tree = <AgentSetup {...props} revision={setupCurrent.revision} />;
  if (first) flushSync(() => setupCurrent!.root.render(tree));
  else setupCurrent.root.render(tree);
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
