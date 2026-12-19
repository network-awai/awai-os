import type { Meta, StoryObj } from "@storybook/react-vite";
import { Status } from "../react/index.js";
import { StateFrame, storyMeta, type StoryState } from "./story-helpers.js";

const meta = {
  ...storyMeta("Awai UI/Status", Status),
  args: { children: "Saved" },
  render: (args, context) => (
    <StateFrame state={(context.parameters.awaiState ?? "empty") as StoryState}>
      <Status {...args} />
    </StateFrame>
  ),
} satisfies Meta<typeof Status>;

export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const Empty: Story = { parameters: { awaiState: "empty" } };
export const Loading: Story = { parameters: { awaiState: "loading" } };
export const Denied: Story = { parameters: { awaiState: "denied" } };
export const Error: Story = { parameters: { awaiState: "error" } };
export const Stale: Story = { parameters: { awaiState: "stale" } };
export const Unknown: Story = { parameters: { awaiState: "unknown" } };
