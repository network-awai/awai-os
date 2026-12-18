import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(async ({ command, isPreview }) => {
  const devtools = command === "serve" && !isPreview && process.env.OSDK_QA_DEVTOOLS === "1";
  const plugins = [react()];
  return {
    base: "./",
    plugins: devtools
      ? [...plugins, (await import("@osdk/react-devtools/vite")).osdkDevTools({ enabled: true })]
      : plugins,
  };
});
