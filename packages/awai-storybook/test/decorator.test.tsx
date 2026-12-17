import type { ReactElement } from "react";
import { cleanup, render, within } from "@testing-library/react";
import { composeStories, setProjectAnnotations } from "@storybook/react-vite";
import { useOsdkClient } from "@osdk/react";
import preview from "../.storybook/preview.tsx";
import { createFixtureClient, selectStoryClient, selectStoryTheme, withAwaiOsdk, type FixtureTransport } from "../src/osdk/index.ts";
import * as noteStories from "../stories/OsdkNoteList.stories.tsx";
import { noteRoutes } from "../stories/fixtures/note-fixtures.ts";

setProjectAnnotations(preview);
const stories = composeStories(noteStories);

async function runStory(story: { run: (context?: { canvasElement?: HTMLElement }) => Promise<void> }) {
  const canvasElement = document.body.appendChild(document.createElement("div"));
  await story.run({ canvasElement });
  return canvasElement;
}

let networkSpy: { mockRestore(): void };
beforeEach(() => { networkSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected real network")); });
afterEach(() => {
  cleanup();
  expect(networkSpy).not.toHaveBeenCalled();
  networkSpy.mockRestore();
});

it("renders the composed Ready story through the preview decorator and the real OSDK hook", async () => {
  const canvas = await runStory(stories.Ready);
  expect(await within(canvas).findByRole("cell", { name: "Sample note A" })).toBeInTheDocument();
  expect(canvas.querySelector("[data-awai-theme]")).toHaveAttribute("data-awai-theme-choice", "system");
});

it("pins the dark story theme through story globals", async () => {
  const canvas = await runStory(stories.ReadyDark);
  expect(await within(canvas).findByRole("cell", { name: "Sample note C" })).toBeInTheDocument();
  expect(canvas.querySelector("[data-awai-theme]")).toHaveAttribute("data-awai-theme", "dark");
});

it("renders the composed Denied story as a denied state, not as empty", async () => {
  const canvas = await runStory(stories.Denied);
  expect(await within(canvas).findByRole("alert")).toHaveTextContent("No note data was loaded");
});

function decorate(id: string, parameters: Record<string, unknown>, Story: () => ReactElement | null = () => <p>story</p>) {
  const Decorated = () => withAwaiOsdk()(Story, { id, parameters, globals: {} });
  return render(<Decorated />);
}

it("builds a fresh client and transport for every story and resets on change", () => {
  const seen: FixtureTransport[] = [];
  const clients = new Set<unknown>();
  const Story = () => { clients.add(useOsdkClient()); return null; };
  const params = { awaiOsdk: { fixtures: noteRoutes.ready(), onTransport: (t: FixtureTransport) => seen.push(t) } };
  const view = decorate("osdk-note-list--ready", params, Story);
  view.unmount();
  decorate("osdk-note-list--ready", params, Story);
  expect(seen).toHaveLength(2);
  expect(seen[0]).not.toBe(seen[1]);
  expect(clients.size).toBe(2);
});

it("remounts the provider when the story id changes", () => {
  const seen: FixtureTransport[] = [];
  const params = { awaiOsdk: { fixtures: [], onTransport: (t: FixtureTransport) => seen.push(t) } };
  const decorator = withAwaiOsdk();
  const Story = () => null;
  const view = render(decorator(Story, { id: "a", parameters: params }));
  view.rerender(decorator(Story, { id: "a", parameters: params }));
  expect(seen).toHaveLength(1);
  view.rerender(decorator(Story, { id: "b", parameters: params }));
  expect(seen).toHaveLength(2);
});

it("skips the wrapper when disabled", () => {
  const view = decorate("plain", { awaiOsdk: { disable: true } });
  expect(view.getByText("story")).toBeInTheDocument();
  expect(view.container.querySelector("[data-awai-theme]")).toBeNull();
});

it("resolves the client source in documented order", () => {
  const { client } = createFixtureClient({ routes: [] });
  const factory = () => client;
  expect(selectStoryClient({ id: "x", parameters: { awaiOsdk: { client, clientFactory: factory } } })).toEqual({ client });
  expect(selectStoryClient({ id: "x", parameters: { awaiOsdk: { clientFactory: factory } } })).toEqual({ clientFactory: factory });
  expect(selectStoryClient({ id: "x" }, { client })).toEqual({ client });
  expect(selectStoryClient({ id: "x" }, { clientFactory: factory })).toEqual({ clientFactory: factory });
  expect("clientFactory" in selectStoryClient({ id: "x", parameters: { awaiOsdk: { fixtures: [] } } }, { client })).toBe(true);
  expect("clientFactory" in selectStoryClient({ id: "x" })).toBe(true);
});

it("selects the theme from globals, then parameters, then the default", () => {
  expect(selectStoryTheme({ id: "x", globals: { awaiTheme: "hiru" }, parameters: { awaiOsdk: { theme: "dark" } } })).toBe("hiru");
  expect(selectStoryTheme({ id: "x", globals: { awaiTheme: "nonsense" }, parameters: { awaiOsdk: { theme: "dark" } } })).toBe("dark");
  expect(selectStoryTheme({ id: "x" }, { defaultTheme: "light" })).toBe("light");
  expect(selectStoryTheme({ id: "x" })).toBe("system");
});
