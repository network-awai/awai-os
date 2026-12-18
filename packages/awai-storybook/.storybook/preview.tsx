import "./preview.css";
import { awaiGlobalTypes, awaiInitialGlobals, installStoryNetworkGuard } from "../src/config.ts";
import { withAwaiOsdk } from "../src/osdk/decorator.tsx";

installStoryNetworkGuard({
  onBlocked: ({ api, url }) => console.error(`[awai-storybook] blocked ${api} ${url}`),
});

export default {
  decorators: [withAwaiOsdk()],
  globalTypes: awaiGlobalTypes,
  initialGlobals: awaiInitialGlobals,
  parameters: {
    layout: "fullscreen",
    backgrounds: { disable: true },
    controls: { expanded: true },
  },
};
