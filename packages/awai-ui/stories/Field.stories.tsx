import type { Meta, StoryObj } from "@storybook/react-vite";
import { Field } from "../react/index.js";
import { StateFrame, storyMeta, type StoryState } from "./story-helpers.js";

const meta = {
  ...storyMeta("Awai UI/Field", Field),
  args: { id: "name", label: "Display name", control: <input id="name" /> },
  render: (args, context) => (
    <StateFrame state={(context.parameters.awaiState ?? "empty") as StoryState}>
      <Field {...args} error={context.parameters.awaiState === "error" ? "A name is required" : undefined} />
    </StateFrame>
  ),
} satisfies Meta<typeof Field>;

export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const WithHint: Story = { args: { hint: "Shown to your collaborators" } };
export const WithError: Story = { args: { error: "A name is required" } };
export const Empty: Story = { parameters: { awaiState: "empty" } };
export const Loading: Story = { parameters: { awaiState: "loading" } };
export const Denied: Story = { parameters: { awaiState: "denied" } };
export const Error: Story = { parameters: { awaiState: "error" } };
export const Stale: Story = { parameters: { awaiState: "stale" } };
export const Unknown: Story = { parameters: { awaiState: "unknown" } };
