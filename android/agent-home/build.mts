// Bundles the agent home (React + @osdk/react + the on-device engine) into one file for the Home APK.
// Output directory: the first argument (android/build.py passes its own build directory, so a build
// never rewrites tracked files), or ./dist.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, type BuildOptions } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const options = {
  entryPoints: [path.join(here, "src/entry.tsx")],
  // The APK builder and the recording verifier can run in different checkouts.
  // Neither should inherit TS transforms or import aliases from a parent workspace.
  tsconfigRaw: {},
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
} satisfies BuildOptions;

export async function expectedHomeScript() {
  const {outputFiles} = await build({...options, outfile: "agent-home.js", write: false});
  if (outputFiles.length !== 1) throw Error("Expected one Home script");
  return outputFiles[0].contents;
}

if (import.meta.main) {
  const outDir = path.resolve(process.argv[2] ?? path.join(here, "dist"));
  const outfile = path.join(outDir, "agent-home.js");
  await build({...options, outfile});
  console.log(outfile);
}
