import type { Meta, StoryObj } from "@storybook/react-vite";
import { Navigation } from "../react/index.js";
import { StateFrame, storyMeta, type StoryState } from "./story-helpers.js";

const meta = {
  ...storyMeta("Awai UI/Navigation", Navigation),
  args: {
    label: "Primary",
    current: "home",
    items: [
      { id: "home", label: "Home", href: "#home" },
      { id: "files", label: "Files", href: "#files" },
    ],
  },
  render: (args, context) => (
    <StateFrame state={(context.parameters.awaiState ?? "empty") as StoryState}>
      <Navigation {...args} />
    </StateFrame>
  ),
} satisfies Meta<typeof Navigation>;

export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const Empty: Story = { parameters: { awaiState: "empty" } };
export const Loading: Story = { parameters: { awaiState: "loading" } };
export const Denied: Story = { parameters: { awaiState: "denied" } };
export const Error: Story = { parameters: { awaiState: "error" } };
export const Stale: Story = { parameters: { awaiState: "stale" } };
export const Unknown: Story = { parameters: { awaiState: "unknown" } };
