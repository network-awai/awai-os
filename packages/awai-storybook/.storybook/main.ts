import { defineAwaiStorybookMain } from "../src/config.ts";

export default defineAwaiStorybookMain({
  stories: ["../stories/**/*.stories.@(ts|tsx)"],
});
