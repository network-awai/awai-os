import type { Meta, StoryObj } from "@storybook/react-vite";
import type { AwaiOsdkParameters } from "../src/osdk/decorator.tsx";
import { noteRoutes } from "./fixtures/note-fixtures.ts";
import { NoteList } from "./NoteList.tsx";

const meta = {
  title: "OSDK/Note list",
  component: NoteList,
} satisfies Meta<typeof NoteList>;

export default meta;
type Story = StoryObj<typeof meta>;

const osdk = (awaiOsdk: AwaiOsdkParameters) => ({ awaiOsdk });

export const Ready: Story = { parameters: osdk({ fixtures: noteRoutes.ready() }) };
export const Empty: Story = { parameters: osdk({ fixtures: noteRoutes.empty() }) };
export const Loading: Story = { parameters: osdk({ fixtures: noteRoutes.loading() }) };
export const Denied: Story = { parameters: osdk({ fixtures: noteRoutes.denied() }) };
export const ServiceError: Story = { name: "Error", parameters: osdk({ fixtures: noteRoutes.error() }) };
export const Unavailable: Story = { parameters: osdk({ fixtures: noteRoutes.unavailable() }) };
export const ReadyDark: Story = { name: "Ready (dark)", parameters: osdk({ fixtures: noteRoutes.ready() }), globals: { awaiTheme: "dark" } };
