import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    setupFiles: ["./src/setup.ts"],
    css: false,
    maxWorkers: 1,
    server: { deps: { inline: ["@osdk/react-components", /^@blueprintjs\//] } },
  },
});
