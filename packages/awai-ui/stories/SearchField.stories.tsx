import type { Meta, StoryObj } from "@storybook/react-vite";
import { SearchField } from "../react/index.js";
import { StateFrame, storyMeta, type StoryState } from "./story-helpers.js";

const meta = {
  ...storyMeta("Awai UI/SearchField", SearchField),
  args: { id: "search", label: "Search documents", value: "" },
  render: (args, context) => (
    <StateFrame state={(context.parameters.awaiState ?? "empty") as StoryState}>
      <SearchField {...args} disabled={context.parameters.awaiState === "loading"} error={context.parameters.awaiState === "error" ? "Search is unavailable" : undefined} />
    </StateFrame>
  ),
} satisfies Meta<typeof SearchField>;

export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const WithError: Story = { args: { error: "Search is unavailable" } };
export const Empty: Story = { parameters: { awaiState: "empty" } };
export const Loading: Story = { parameters: { awaiState: "loading" } };
export const Denied: Story = { parameters: { awaiState: "denied" } };
export const Error: Story = { parameters: { awaiState: "error" } };
export const Stale: Story = { parameters: { awaiState: "stale" } };
export const Unknown: Story = { parameters: { awaiState: "unknown" } };
