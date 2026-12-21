import type { Meta, StoryObj } from "@storybook/react-vite";
import { Card, Heading, Stack } from "../react/index.js";
import { StateFrame, storyMeta, type StoryState } from "./story-helpers.js";

const meta = {
  ...storyMeta("Awai UI/Card", Card),
  render: (_args, context) => (
    <StateFrame state={(context.parameters.awaiState ?? "empty") as StoryState}>
      <Card>
        <Heading level={2}>Card title</Heading>
        <Stack>Body text stays text, even when it looks like markup.</Stack>
      </Card>
    </StateFrame>
  ),
} satisfies Meta<typeof Card>;

export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const Empty: Story = { parameters: { awaiState: "empty" } };
export const Loading: Story = { parameters: { awaiState: "loading" } };
export const Denied: Story = { parameters: { awaiState: "denied" } };
export const Error: Story = { parameters: { awaiState: "error" } };
export const Stale: Story = { parameters: { awaiState: "stale" } };
export const Unknown: Story = { parameters: { awaiState: "unknown" } };
