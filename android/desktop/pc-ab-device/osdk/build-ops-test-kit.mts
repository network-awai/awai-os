// Fakes that the tests of build-ops.mts and of its steps share: no build host, no device, no key.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BuildJournal, type BuildOpsContext } from "./build-ops.mts";

export const hex = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
export const T0 = "2026-12-19T09:00:00.000Z";
export function ctx(overrides: Partial<BuildOpsContext> = {}): BuildOpsContext & { calls: unknown[] } {
  const dir = mkdtempSync(path.join(tmpdir(), "build-ops-"));
  const calls: unknown[] = [];
  let clock = Date.parse(T0);
  return {
    calls,
    writer: { journal: new BuildJournal(dir), mirror: async () => "local:test" },
    runner: (program, input, timeoutMs) => { calls.push({ program, input, timeoutMs }); return { ok: true, outSha256: "a".repeat(64) }; },
    now: () => new Date((clock += 1000)).toISOString(),
    loadTree: (rev, paths) => Buffer.from(`tree ${rev} ${paths.join(",")}`),
    runLocal: (script, argv) => { calls.push({ script, argv }); return "generated\n"; },
    writeFile: (file, data) => calls.push({ file, data }),
    fleet: async (argv) => { calls.push({ fleet: argv }); return argv[0] === "plan" ? "op-2026-12-19-0123abcd" : { state: "done", summary: "fleet ok" }; },
    ...overrides,
  };
}

export function runStep(program: string, input: Record<string, unknown>) {
  const dir = mkdtempSync(path.join(tmpdir(), "build-step-"));
  const step = path.join(dir, "step.py"), given = path.join(dir, "input.json"), out = path.join(dir, "result.json");
  writeFileSync(step, program);
  writeFileSync(given, JSON.stringify({ workdir: dir, testMode: true, ...input }));
  execFileSync("python3", ["-I", step, given, out], { timeout: 180_000 });
  return JSON.parse(readFileSync(out, "utf8")) as Record<string, unknown>;
}

/** Host taps of one Cuttlefish instance, as /sys/class/net shows them on gad. */
export function fakeTaps(root: string, inst: number, carrier = "0") {
  for (const kind of ["mtap", "etap", "wtap"]) {
    const d = path.join(root, `cvd-${kind}-${String(inst).padStart(2, "0")}`);
    mkdirSync(d, { recursive: true });
    writeFileSync(path.join(d, "carrier"), carrier + "\n");
  }
  return root;
}
