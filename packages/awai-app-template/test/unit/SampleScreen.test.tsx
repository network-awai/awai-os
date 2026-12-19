import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OsdkProvider } from "@osdk/react";
import type { Client } from "@osdk/client";
import { createTemplateClient } from "../../src/client.js";
import { SampleScreen, type ScreenState } from "../../src/SampleScreen.js";

const client: Client = createTemplateClient({ fetchFn: vi.fn(async () => { throw new Error("fixture"); }) });
const labels: Record<ScreenState, string> = {
  loading: "Loading items",
  empty: "No items yet",
  denied: "Access denied",
  error: "Could not load items",
  stale: "Data may be out of date",
  unknown: "Data state unknown",
};

afterEach(cleanup);

describe("SampleScreen", () => {
  it.each(Object.entries(labels) as Array<[ScreenState, string]>)('renders the %s state distinctly', (state, label) => {
    render(<OsdkProvider client={client}><SampleScreen forcedState={state} /></OsdkProvider>);
    expect(screen.getByRole("heading", { name: label })).toBeInTheDocument();
    expect(screen.getByText(state)).toBeInTheDocument();
  });

  it("renders an explicit retry control for error", () => {
    render(<OsdkProvider client={client}><SampleScreen forcedState="error" /></OsdkProvider>);
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("renders template navigation and a labelled search field", () => {
    render(<OsdkProvider client={client}><SampleScreen forcedState="empty" /></OsdkProvider>);
    expect(screen.getByRole("searchbox", { name: "Search" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Primary" })).toBeInTheDocument();
  });
});
