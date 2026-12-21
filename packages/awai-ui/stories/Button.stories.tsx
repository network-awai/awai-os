import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "../react/index.js";
import { StateFrame, states, storyMeta, type StoryState } from "./story-helpers.js";

const meta = {
  ...storyMeta("Awai UI/Button", Button),
  args: { label: "Continue" },
  render: (args, context) => (
    <StateFrame state={(context.parameters.awaiState ?? "empty") as StoryState}>
      <Button {...args} disabled={context.parameters.awaiState === "loading"} busy={context.parameters.awaiState === "loading"} />
    </StateFrame>
  ),
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;
export const Primary: Story = {};
export const Tonal: Story = { args: { variant: "tonal" } };
export const Text: Story = { args: { variant: "text" } };
export const Destructive: Story = { args: { destructive: true } };
export const Loading: Story = { parameters: { awaiState: "loading" } };
export const Empty: Story = { parameters: { awaiState: "empty" } };
export const Denied: Story = { parameters: { awaiState: "denied" } };
export const Error: Story = { parameters: { awaiState: "error" } };
export const Stale: Story = { parameters: { awaiState: "stale" } };
export const Unknown: Story = { parameters: { awaiState: "unknown" } };

export const stateCoverage: readonly StoryState[] = states;
