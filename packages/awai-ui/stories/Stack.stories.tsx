import type { Meta, StoryObj } from "@storybook/react-vite";
import { Card, Stack, Status } from "../react/index.js";
import { StateFrame, storyMeta, type StoryState } from "./story-helpers.js";

const meta = {
  ...storyMeta("Awai UI/Stack", Stack),
  render: (_args, context) => (
    <StateFrame state={(context.parameters.awaiState ?? "empty") as StoryState}>
      <Stack>
        <Card>First</Card>
        <Card>Second</Card>
        <Status>Ready</Status>
      </Stack>
    </StateFrame>
  ),
} satisfies Meta<typeof Stack>;

export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const Empty: Story = { parameters: { awaiState: "empty" } };
export const Loading: Story = { parameters: { awaiState: "loading" } };
export const Denied: Story = { parameters: { awaiState: "denied" } };
export const Error: Story = { parameters: { awaiState: "error" } };
export const Stale: Story = { parameters: { awaiState: "stale" } };
export const Unknown: Story = { parameters: { awaiState: "unknown" } };
