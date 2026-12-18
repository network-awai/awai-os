import type { Meta, StoryObj } from "@storybook/react-vite";
import { DemoChip, StateNotice } from "../src/components/StateNotice.tsx";

const meta = {
  title: "Components/StateNotice",
  component: StateNotice,
  parameters: { layout: "padded" },
  args: { state: "loading", stateLabel: "Loading", title: "Loading documents" },
} satisfies Meta<typeof StateNotice>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Loading: Story = {};
export const Empty: Story = { args: { state: "empty", stateLabel: "Empty", title: "No documents yet", body: "Documents you add appear here." } };
export const ErrorWithRetry: Story = {
  name: "Error with retry",
  args: { state: "error", stateLabel: "Error", title: "Documents could not be loaded", body: "Nothing was changed.", action: { label: "Try again", onPress: () => {} } },
};
export const Denied: Story = { args: { state: "denied", stateLabel: "Denied", title: "Operation not sent", body: "You declined the request. Nothing was sent." } };
export const Unavailable: Story = { args: { state: "unavailable", stateLabel: "Unavailable", title: "The service is not reachable", body: "No value is shown because none was fetched." } };
export const Stale: Story = {
  args: { state: "stale", stateLabel: "Possibly stale", title: "Values may be out of date", meta: "Last fetched at the time shown by the app. Does not refresh automatically." },
};
export const Unknown: Story = { args: { state: "unknown", stateLabel: "Unknown", title: "Not measured" } };
export const Japanese: Story = {
  args: { state: "error", stateLabel: "エラー", title: "文書を読み込めませんでした", body: "変更は行われていません。", action: { label: "再試行", onPress: () => {} } },
};

export const Chip: StoryObj<typeof DemoChip> = {
  render: () => <DemoChip label="Fixture data" />,
};
