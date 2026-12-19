import "@osdk/react-components/styles.css";
import "../dist/awai-ui.css";
import { withThemeByDataAttribute } from "@storybook/addon-themes";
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

const withAwaiState: Decorator = (Story, context) => {
  const state = context.parameters.awaiState ?? "ready";
  return (
    <div data-awai-state={state} className="awai-ui awai-storybook-surface">
      <Story />
    </div>
  );
};

const withAwaiOsdk: Decorator = (Story) => {
  return (
    <OsdkThemeProvider defaultTheme="system">
      <OsdkProvider client={noopClient}>
        <Story />
      </OsdkProvider>
    </OsdkThemeProvider>
  );
};

const preview: Preview = {
  decorators: [
    withThemeByDataAttribute({
      themes: { light: "light", dark: "dark", hiru: "hiru" },
      defaultTheme: "light",
      attributeName: "data-awai-theme",
      parentSelector: ".awai-storybook-root",
    }),
    withAwaiState,
    withAwaiOsdk,
  ],
  parameters: {
    layout: "fullscreen",
    backgrounds: { disable: true },
    controls: { expanded: true },
  },
};

export default preview;
