// Portable consumer check: pack the package, unpack it beside this checkout's
// node_modules, and load every export the way an app would. Writes only to
// .agent-output/consumer-check; makes no network request.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, ".agent-output/consumer-check");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

execFileSync("pnpm", ["pack", "--pack-destination", out], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
const tarball = readdirSync(out).find((f) => f.endsWith(".tgz"));
if (!tarball) throw new Error("pnpm pack produced no tarball");
execFileSync("tar", ["-xzf", join(out, tarball), "-C", out]);
const pkgDir = join(out, "package");

const listing = execFileSync("tar", ["-tzf", join(out, tarball)], { encoding: "utf8" }).split("\n").filter(Boolean);
const leaked = listing.filter((f) => /stories|fixtures\/|\.storybook|test\/|scripts\/|\.(sh|mjs)$/.test(f));
if (leaked.length) throw new Error(`Package ships non-runtime files: ${leaked.join(", ")}`);

const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { exports: Record<string, string | { types: string; default: string }> };
const expected: Record<string, string[]> = {
  ".": ["OsdkStoryProvider", "withAwaiOsdk", "createFixtureClient", "StateNotice", "DemoChip", "awaiColors", "objectFixtureRoutes"],
  "./osdk": ["withAwaiOsdk", "createFixtureTransport", "fixtureError", "osdkLoadState", "selectStoryClient"],
  "./config": ["defineAwaiStorybookMain", "awaiViteFinal", "installStoryNetworkGuard", "awaiGlobalTypes"],
  "./tokens": ["awaiColors", "awaiSpace", "awaiRadius", "contrastRatio"],
};

// Resolve peers from this checkout: the unpacked folder sits under root/.agent-output.
const results: Record<string, string> = {};
for (const [key, target] of Object.entries(pkg.exports)) {
  const file = typeof target === "string" ? target : target.default;
  const path = join(pkgDir, file);
  if (!existsSync(path)) throw new Error(`Export ${key} points at missing ${file}`);
  if (typeof target !== "string" && !existsSync(join(pkgDir, target.types))) throw new Error(`Export ${key} has no types at ${target.types}`);
  if (!file.endsWith(".js")) { results[key] = "file"; continue; }
  const mod = (await import(pathToFileURL(path).href)) as Record<string, unknown>;
  const missing = (expected[key] ?? []).filter((name) => !(name in mod));
  if (missing.length) throw new Error(`Export ${key} is missing ${missing.join(", ")}`);
  results[key] = `ok (${Object.keys(mod).length} names)`;
}

const config = (await import(pathToFileURL(join(pkgDir, "dist/config.js")).href)) as typeof import("../src/config.ts");
const main = config.defineAwaiStorybookMain({ stories: ["../src/**/*.stories.tsx"] });
if (main.framework.name !== "@storybook/react-vite") throw new Error("Unexpected framework");

console.log(JSON.stringify({ tarball, files: listing.length, exports: results }, null, 2));
