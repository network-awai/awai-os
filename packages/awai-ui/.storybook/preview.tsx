import "@osdk/react-components/styles.css";
import "./preview.css";
import type { Decorator, Preview } from "@storybook/react-vite";
import { OsdkThemeProvider } from "@osdk/react-components/experimental/theme";
import { OsdkProvider } from "@osdk/react";
import type { Client } from "@osdk/client";

const noopClient = {
  __typename: "Client",
  request: async () => {
    throw new Error("Storybook fixture client does not call a service");
  },
} as unknown as Client;

const themeChoice = (value: unknown): "light" | "dark" | "hiru" =>
  value === "dark" || value === "hiru" ? value : "light";

const withAwaiState: Decorator = (Story, context) => {
  const state = context.parameters.awaiState ?? "ready";
  const theme = themeChoice(context.globals.awaiTheme);
  return (
    <div className="awai-ui awai-storybook-root" data-awai-theme={theme}>
      <div data-awai-state={state} className="awai-storybook-surface">
        <Story />
      </div>
    </div>
  );
};

const withAwaiOsdk: Decorator = (Story) => {
  return (
    <div className="awai-ui awai-storybook-root">
    <OsdkThemeProvider defaultTheme="system">
        <OsdkProvider client={noopClient}>
          <Story />
        </OsdkProvider>
    </OsdkThemeProvider>
    </div>
  );
};

const preview: Preview = {
  decorators: [
    withAwaiState,
    withAwaiOsdk,
  ],
  globalTypes: {
    awaiTheme: {
      description: "Awai theme",
      toolbar: {
        title: "Theme",
        icon: "contrast",
        items: [
          { value: "light", title: "Light" },
          { value: "dark", title: "Dark" },
          { value: "hiru", title: "Hiru" },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { awaiTheme: "light" },
  parameters: {
    layout: "fullscreen",
    backgrounds: { disable: true },
    controls: { expanded: true },
  },
};

export default preview;
