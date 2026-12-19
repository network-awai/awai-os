// Bundles the agent home (React + @osdk/react + the on-device engine) into one file for the Home APK.
// Output directory: the first argument (android/build.py passes its own build directory, so a build
// never rewrites tracked files), or ./dist.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(process.argv[2] ?? path.join(here, "dist"));
await build({
  entryPoints: [path.join(here, "src/entry.tsx")],
  outfile: path.join(outDir, "agent-home.js"),
  bundle: true,
  external: ["./runtime.js"],
  format: "esm",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  minify: true,
  legalComments: "none",
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "warning",
});
console.log(path.join(outDir, "agent-home.js"));
