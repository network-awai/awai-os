import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { useOsdkClient } from "@osdk/react";
import { useOsdkTheme } from "@osdk/react-components/experimental/theme";
import { createFixtureClient, OsdkStoryProvider, type FixtureTransport } from "../src/osdk/index.ts";
import { noteRoutes } from "../stories/fixtures/note-fixtures.ts";
import { NoteList } from "../stories/NoteList.tsx";

let networkSpy: { mockRestore(): void };
beforeEach(() => {
  networkSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected real network"));
  document.documentElement.removeAttribute("data-bp-color-scheme");
});
afterEach(() => {
  cleanup();
  expect(networkSpy).not.toHaveBeenCalled();
  networkSpy.mockRestore();
});

function fixtureFactory(routes: Parameters<typeof createFixtureClient>[0]["routes"], seen: FixtureTransport[] = []) {
  return () => {
    const fixture = createFixtureClient({ routes });
    seen.push(fixture.transport);
    return { client: fixture.client, dispose: () => fixture.transport.reset() };
  };
}

it("renders rows through the real OsdkProvider and useOsdkObjects over the in-memory transport", async () => {
  const seen: FixtureTransport[] = [];
  render(<OsdkStoryProvider clientFactory={fixtureFactory(noteRoutes.ready(), seen)} theme="light"><NoteList /></OsdkStoryProvider>);
  expect(await screen.findByRole("cell", { name: "Sample note B" })).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "1,250" })).toBeInTheDocument();
  expect(screen.getByText("Fixture data")).toBeInTheDocument();
  expect(seen).toHaveLength(1);
  expect(seen[0]!.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /objectTypes/FixtureNote/fullMetadata", "POST /objectSets/loadObjects"]);
  expect(seen[0]!.unexpected).toEqual([]);
});

it.each([
  ["empty", "No notes yet"],
  ["denied", "You do not have access to these notes"],
  ["error", "Notes could not be loaded"],
  ["unavailable", "The notes service is not reachable"],
  ["loading", "Loading notes"],
] as const)("shows the %s state", async (kind, title) => {
  render(<OsdkStoryProvider clientFactory={fixtureFactory(noteRoutes[kind]())}><NoteList /></OsdkStoryProvider>);
  expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
});

it("passes a caller-supplied client through unchanged", () => {
  const { client } = createFixtureClient({ routes: [] });
  let provided: unknown;
  function Probe() { provided = useOsdkClient(); return null; }
  render(<OsdkStoryProvider client={client}><Probe /></OsdkStoryProvider>);
  expect(provided).toBe(client);
});

it("requires exactly one of client or clientFactory", () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const { client } = createFixtureClient({ routes: [] });
  expect(() => render(<OsdkStoryProvider />)).toThrow("exactly one");
  expect(() => render(<OsdkStoryProvider client={client} clientFactory={() => client} />)).toThrow("exactly one");
  quiet.mockRestore();
});

it("disposes the factory client on unmount, rejecting pending requests", async () => {
  const seen: FixtureTransport[] = [];
  const view = render(<OsdkStoryProvider clientFactory={fixtureFactory(noteRoutes.loading(), seen)}><NoteList /></OsdkStoryProvider>);
  await screen.findByRole("heading", { name: "Loading notes" });
  await waitFor(() => expect(seen[0]!.calls.some((c) => c.path === "/objectSets/loadObjects")).toBe(true));
  view.unmount();
  expect(seen[0]!.calls).toEqual([]);
});

function ThemeProbe() {
  const { theme, resolvedTheme } = useOsdkTheme();
  return <output>{`${theme}/${resolvedTheme}`}</output>;
}

it.each([
  ["light", "light/light", "light", "light"],
  ["dark", "dark/dark", "dark", "dark"],
  ["hiru", "light/light", "hiru", "light"],
  ["system", "system/light", "light", "light"],
] as const)("selects theme %s for Awai and OSDK", (choice, osdk, awaiAttr, bpAttr) => {
  render(<OsdkStoryProvider clientFactory={fixtureFactory([])} theme={choice}><ThemeProbe /></OsdkStoryProvider>);
  expect(screen.getByRole("status")).toHaveTextContent(osdk);
  const root = document.querySelector("[data-awai-theme]");
  expect(root).toHaveAttribute("data-awai-theme", awaiAttr);
  expect(root).toHaveAttribute("data-awai-theme-choice", choice);
  expect(document.documentElement).toHaveAttribute("data-bp-color-scheme", bpAttr);
});

it("follows the OS scheme for the system choice", () => {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({ ...original(query), matches: query.includes("dark") })) as typeof window.matchMedia;
  render(<OsdkStoryProvider clientFactory={fixtureFactory([])} theme="system"><ThemeProbe /></OsdkStoryProvider>);
  expect(document.querySelector("[data-awai-theme]")).toHaveAttribute("data-awai-theme", "dark");
  window.matchMedia = original;
});

it("scopes the OSDK theme attribute to the story root and restores <html>", () => {
  document.documentElement.setAttribute("data-bp-color-scheme", "light");
  const view = render(<OsdkStoryProvider clientFactory={fixtureFactory([])} theme="dark" themeTarget="story"><ThemeProbe /></OsdkStoryProvider>);
  const root = document.querySelector(".awai-sb-root");
  expect(root).toHaveAttribute("data-bp-color-scheme", "dark");
  expect(root).toHaveAttribute("data-awai-theme", "dark");
  expect(document.documentElement).toHaveAttribute("data-bp-color-scheme", "light");
  view.unmount();
  expect(document.documentElement).toHaveAttribute("data-bp-color-scheme", "light");
});
