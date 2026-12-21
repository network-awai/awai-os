import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

export default defineConfig({
  root: resolve(import.meta.dirname, "src"),
  base: "./",
  plugins: [react()],
  resolve: {
    alias: {
      "@awai/ui/react": resolve(import.meta.dirname, "../awai-ui/react/index.js"),
    },
    dedupe: ["react", "react-dom", "@osdk/api", "@osdk/client", "@osdk/react", "@osdk/react-components"],
  },
  build: {
    outDir: resolve(import.meta.dirname, "dist"),
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 0,
    cssCodeSplit: false,
  },
});
