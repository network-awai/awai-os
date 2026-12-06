// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { loadConfigFromFile } from "vite";
import { noJpGoDds } from "../policy.mts";

it("checks G2 across the fixture source tree", async () => {
  expect(await noJpGoDds("src")).toEqual([]);
});

it("imports the OSDK layer before brand overrides and isolates the root", () => {
  const css = readFileSync("src/fixture.css", "utf8");
  expect(css).toMatch(/@layer osdk\.components, itonami\.brand;[\s\S]*@import "@osdk\/react-components\/styles\.css" layer\(osdk\.components\);/);
  expect(css).toMatch(/#root\s*{\s*isolation: isolate;/);
});

it("keeps the pinned devtools plugin opt-in and out of production builds", async () => {
  const original = process.env.OSDK_QA_DEVTOOLS;
  try {
    delete process.env.OSDK_QA_DEVTOOLS;
    const defaults = await loadConfigFromFile({ command: "serve", mode: "development" });
    process.env.OSDK_QA_DEVTOOLS = "1";
    const optedIn = await loadConfigFromFile({ command: "serve", mode: "development" });
    const build = await loadConfigFromFile({ command: "build", mode: "production" });
    expect(defaults?.config.plugins).toHaveLength(1);
    expect(optedIn?.config.plugins).toHaveLength(2);
    expect(build?.config.plugins).toHaveLength(1);
  } finally {
    if (original === undefined) delete process.env.OSDK_QA_DEVTOOLS;
    else process.env.OSDK_QA_DEVTOOLS = original;
  }
});
