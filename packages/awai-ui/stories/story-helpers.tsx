import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";

export const states = ["loading", "empty", "denied", "error", "stale", "unknown"] as const;
export type StoryState = (typeof states)[number];

export const stateLabels: Record<StoryState, string> = {
  loading: "Loading",
  empty: "Empty",
  denied: "Denied",
  error: "Error",
  stale: "Stale",
  unknown: "Unknown",
};

export function StateFrame({ state, children }: { state: StoryState; children: ReactNode }) {
  return (
    <div className="awai-storybook-state" data-state={state}>
      <span className="awai-storybook-state__label">{stateLabels[state]}</span>
      {children}
    </div>
  );
}

export function storyMeta<TComponent>(title: string, component: TComponent): Meta<TComponent> {
  return {
    title,
    component,
    parameters: { layout: "padded" },
  };
}

export type Story<TComponent> = StoryObj<TComponent>;
