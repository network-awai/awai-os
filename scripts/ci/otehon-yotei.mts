// JUN-1321 / AWAI-4349: Zero-.sh/.mjs replacement for legacy scripts/ci/otehon-yotei.sh
// and .github/workflows/otehon-yotei.yml, executed inside .github/workflows/cicscd-toc-osdk.yml
// and .tatara/pipeline.edn (requires Node 22.18+ / 24+).
import { execFileSync, spawn, type SpawnOptions } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type OtehonYoteiMode = "fast" | "full";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const REQUIRED_FULL_TOOLS = ["nix-shell", "nix-build", "nix-store", "xz", "tar"] as const;

export function parseMode(argv: readonly string[]): OtehonYoteiMode {
  let mode: string = "full";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--mode") {
      const next = argv[i + 1];
      if (!next) {
        throw new Error("missing value for --mode (expected fast or full)");
      }
      mode = next;
      i += 1;
    } else if (arg.startsWith("--mode=")) {
      mode = arg.slice("--mode=".length);
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/ci/otehon-yotei.mts [--mode fast|full]");
      process.exit(0);
    } else {
      throw new Error(`unexpected argument: ${arg} (expected --mode fast|full)`);
    }
  }
  if (mode !== "fast" && mode !== "full") {
    throw new Error(`unsupported --mode value: ${mode} (expected fast or full)`);
  }
  return mode;
}

function findInPath(cmd: string): string | null {
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, cmd);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // continue searching PATH
    }
  }
  return null;
}

export function ensureAwaiUiBuilt(repoRoot = REPO_ROOT): void {
  const uiDir = path.join(repoRoot, "packages/awai-ui");
  const integrityPath = path.join(uiDir, "dist/integrity.json");
  if (existsSync(integrityPath)) {
    return;
  }

  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const squintBin = path.join(uiDir, "node_modules/.bin/squint");
  if (!existsSync(squintBin)) {
    console.log("== Install locked packages/awai-ui dependencies (dist/integrity.json absent)");
    execFileSync(npmCmd, ["ci"], { cwd: uiDir, stdio: "inherit" });
  }
  console.log("== Build shared packages/awai-ui artifacts");
  execFileSync(npmCmd, ["run", "build"], { cwd: uiDir, stdio: "inherit" });

  if (!existsSync(integrityPath)) {
    throw new Error(`packages/awai-ui build did not produce ${integrityPath}`);
  }
}

export function runOtehonYoteiFast(repoRoot = REPO_ROOT): void {
  ensureAwaiUiBuilt(repoRoot);

  console.log("== Build shared Yotei Web client");
  execFileSync(process.execPath, ["apps/yotei/scripts/build.mts"], {
    cwd: repoRoot,
    stdio: "inherit",
  });

  console.log("== Run Awai Shell host & Yotei model unit tests");
  execFileSync(
    process.execPath,
    ["--test", "packages/awai-shell/test/host.test.mts", "apps/yotei/test/model.test.mts"],
    {
      cwd: repoRoot,
      stdio: "inherit",
    },
  );

  console.log("otehon-yotei fast check passed");
}

async function runAndTeeToFile(
  command: string,
  args: readonly string[],
  logPath: string,
  options: SpawnOptions,
): Promise<void> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const logStream = createWriteStream(logPath, { flags: "w" });
    const child = spawn(command, args, {
      ...options,
      stdio: ["ignore", "pipe", "pipe"],
    });

    child.stdout?.on("data", (chunk: Buffer) => {
      process.stdout.write(chunk);
      logStream.write(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      process.stderr.write(chunk);
      logStream.write(chunk);
    });

    child.on("error", (err) => {
      logStream.end();
      rejectPromise(err);
    });

    child.on("close", (code, signal) => {
      logStream.end(() => {
        if (code === 0) {
          resolvePromise();
        } else {
          rejectPromise(
            new Error(
              `${command} ${args.join(" ")} failed (code=${code ?? "null"}, signal=${signal ?? "none"})`,
            ),
          );
        }
      });
    });
  });
}

async function exportClosureNarXz(
  closurePaths: readonly string[],
  outPath: string,
  cwd: string,
): Promise<void> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const outStream = createWriteStream(outPath, { flags: "w" });
    const exporter = spawn("nix-store", ["--export", ...closurePaths], {
      cwd,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const compressor = spawn("xz", ["-T2"], {
      cwd,
      stdio: ["pipe", "pipe", "inherit"],
    });

    exporter.stdout.pipe(compressor.stdin);
    compressor.stdout.pipe(outStream);

    let exporterCode: number | null = null;
    let compressorCode: number | null = null;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      exporter.kill();
      compressor.kill();
      outStream.destroy();
      rejectPromise(err);
    };

    const maybeFinish = () => {
      if (settled) return;
      if (exporterCode === null || compressorCode === null) return;
      if (exporterCode !== 0) {
        fail(new Error(`nix-store --export failed with exit code ${exporterCode}`));
        return;
      }
      if (compressorCode !== 0) {
        fail(new Error(`xz -T2 failed with exit code ${compressorCode}`));
        return;
      }
    };

    exporter.on("error", fail);
    compressor.on("error", fail);
    outStream.on("error", fail);

    exporter.on("close", (code) => {
      exporterCode = code ?? 1;
      maybeFinish();
    });
    compressor.on("close", (code) => {
      compressorCode = code ?? 1;
      maybeFinish();
    });
    outStream.on("finish", () => {
      if (settled) return;
      if (exporterCode === 0 && compressorCode === 0) {
        settled = true;
        resolvePromise();
      } else if (exporterCode !== null && compressorCode !== null) {
        maybeFinish();
      } else {
        const waitExit = setInterval(() => {
          if (settled) {
            clearInterval(waitExit);
            return;
          }
          if (exporterCode !== null && compressorCode !== null) {
            clearInterval(waitExit);
            if (exporterCode === 0 && compressorCode === 0) {
              settled = true;
              resolvePromise();
            } else {
              maybeFinish();
            }
          }
        }, 10);
      }
    });
  });
}

function sha256File(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export async function runOtehonYoteiFull(repoRoot = REPO_ROOT): Promise<void> {
  for (const tool of REQUIRED_FULL_TOOLS) {
    if (!findInPath(tool)) {
      console.error(`missing required command: ${tool} (not executed)`);
      process.exit(3);
    }
  }

  ensureAwaiUiBuilt(repoRoot);

  console.log("== Build shared Web client and verify refusal cases (pinned ci/nixpkgs.nix)");
  // ci/nixpkgs.nix pins p.nodejs at v24.21.0 which natively supports TypeScript .mts modules.
  execFileSync(
    "nix-shell",
    [
      "--expr",
      "let p = import (import ./ci/nixpkgs.nix) {}; in p.mkShell { packages = [ p.nodejs ]; }",
      "--run",
      "node apps/yotei/scripts/build.mts && node --test packages/awai-shell/test/*.test.mts apps/yotei/test/*.test.mts",
    ],
    { cwd: repoRoot, stdio: "inherit" },
  );

  console.log("== Build locked native Nix package");
  await runAndTeeToFile(
    "nix-build",
    [
      "--expr",
      "let p = import (import ./ci/nixpkgs.nix) {}; in p.callPackage ./apps/yotei/package.nix {}",
      "--out-link",
      "result-yotei",
      "--option",
      "cores",
      "2",
      "--option",
      "max-jobs",
      "1",
    ],
    path.join(repoRoot, "yotei-nix.log"),
    { cwd: repoRoot },
  );

  console.log("== Export development closure and static Web artifact");
  const deliveryDir = path.join(repoRoot, "delivery");
  mkdirSync(deliveryDir, { recursive: true });

  const closureRaw = execFileSync("nix-store", ["--query", "--requisites", "result-yotei"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  writeFileSync(path.join(deliveryDir, "closure-paths.txt"), closureRaw, "utf8");
  const closurePaths = closureRaw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const narXzRel = "delivery/yotei-x86_64-linux.nar.xz";
  const webTarRel = "delivery/yotei-web.tar.gz";
  await exportClosureNarXz(closurePaths, path.join(repoRoot, narXzRel), repoRoot);

  execFileSync("tar", ["-C", "apps/yotei/dist", "-czf", webTarRel, "."], {
    cwd: repoRoot,
    stdio: "inherit",
  });

  const sha256Sums = [narXzRel, webTarRel]
    .map((rel) => `${sha256File(path.join(repoRoot, rel))}  ${rel}`)
    .join("\n") + "\n";
  writeFileSync(path.join(deliveryDir, "SHA256SUMS"), sha256Sums, "utf8");

  const storePath = realpathSync(path.join(repoRoot, "result-yotei"));
  writeFileSync(path.join(deliveryDir, "store-path.txt"), `${storePath}\n`, "utf8");

  const sourceRevision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
  }).trim();
  writeFileSync(path.join(deliveryDir, "source-revision.txt"), `${sourceRevision}\n`, "utf8");

  console.log("otehon-yotei check passed");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = parseMode(process.argv.slice(2));
  if (mode === "fast") {
    runOtehonYoteiFast();
  } else {
    await runOtehonYoteiFull();
  }
}
