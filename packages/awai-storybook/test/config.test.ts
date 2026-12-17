import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import main from "../.storybook/main.ts";
import { awaiDedupe, awaiGlobalTypes, awaiInitialGlobals, awaiViteFinal, defineAwaiStorybookMain } from "../src/config.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

it("defines a React Vite main config with telemetry off", () => {
  const config = defineAwaiStorybookMain({ stories: ["../src/**/*.stories.tsx"] });
  expect(config.framework).toEqual({ name: "@storybook/react-vite", options: {} });
  expect(config.core).toEqual({ disableTelemetry: true, disableWhatsNewNotifications: true });
  expect(config.stories).toEqual(["../src/**/*.stories.tsx"]);
  expect(config.addons).toEqual([]);
});

it("merges dedupe and __DEV__ without dropping consumer settings", async () => {
  const merged = awaiViteFinal({ resolve: { dedupe: ["zod"], alias: { a: "b" } }, define: { __DEV__: "false", X: "1" } });
  expect(merged.resolve?.dedupe).toEqual(["zod", ...awaiDedupe]);
  expect(merged.resolve?.alias).toEqual({ a: "b" });
  expect(merged.define).toEqual({ __DEV__: "false", X: "1" });
  expect((await defineAwaiStorybookMain({ stories: [] }).viteFinal({})).define).toHaveProperty("__DEV__");
});

it("resolves this package's own story globs to real files", () => {
  const files = main.stories.flatMap((pattern) =>
    globSync(pattern.replace("@(ts|tsx)", "{ts,tsx}"), { cwd: join(root, ".storybook") }),
  );
  expect(files.map((f) => f.split("/").pop()).sort()).toEqual([
    "Foundations.stories.tsx",
    "OsdkNoteList.stories.tsx",
    "StateNotice.stories.tsx",
  ]);
});

it("offers every theme choice on the toolbar, starting from system", () => {
  expect(awaiGlobalTypes.awaiTheme.toolbar.items.map((i) => i.value)).toEqual(["system", "light", "dark", "hiru"]);
  expect(awaiInitialGlobals).toEqual({ awaiTheme: "system" });
});

it("maps every package export to a source module", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { exports: Record<string, string | { default: string }> };
  for (const [key, target] of Object.entries(pkg.exports)) {
    const file = typeof target === "string" ? target : target.default;
    if (key === "./package.json") continue;
    const source = file.replace(/^\.\/dist\//, "src/").replace(/\.js$/, ".ts");
    const candidates = [source, source.replace(/\.ts$/, ".tsx")];
    expect(candidates.some((c) => existsSync(join(root, c))), `${key} -> ${file}`).toBe(true);
  }
});

it("keeps React, OSDK and Storybook as peers, not bundled dependencies", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
  expect(pkg.dependencies ?? {}).toEqual({});
  expect(Object.keys(pkg.peerDependencies ?? {}).sort()).toEqual(["@osdk/api", "@osdk/client", "@osdk/react", "@osdk/react-components", "react", "react-dom", "storybook"]);
});
