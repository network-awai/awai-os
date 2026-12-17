import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  define: { __DEV__: "true" },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
    css: false,
    maxWorkers: 1,
    include: ["test/**/*.test.{ts,tsx}"],
    server: { deps: { inline: ["@osdk/react-components", /^@blueprintjs\//] } },
  },
});
