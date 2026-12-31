// The Action `measure-model` of device-procedures.mts: how fast an AI model runs on a machine (AWAI-4962).
import type { Procedure } from "./device-procedures.mts";

const SCRIPT = "android/desktop/pc-ab-device/osdk/measure-model.mts", JSON_FILE = /^(?!.*(^|\/)\.\.(\/|$))\.agent-output\/[A-Za-z0-9][A-Za-z0-9._/-]{0,180}\.json$/;
/**
 * It installs nothing: one folder of the shell, which it takes away again, in less than 30 minutes. The plan names every file by
 * its SHA-256, and the script starts only for the run that is executing here.
 */
export const MEASURE_MODEL: Procedure = {
  effect: "state-changing", targets: ["local-vm", "device"], purpose: "Measure how fast one AI model runs on the machine with one to three programs (measure-model.mts); leaves nothing on it", scripts: [SCRIPT],
  params: { plan: { re: JSON_FILE, required: true }, "plan-sha256": { re: /^[0-9a-f]{64}$/, required: true }, out: { re: JSON_FILE, required: true } },
  check: (p) => (p.plan === p.out ? ["out-would-replace-the-plan"] : []),
  artifacts: (p) => [{ path: p.plan, sha256: p["plan-sha256"] }],
  steps: (p, t, run) => [{ cmd: "node", timeoutMs: 40 * 60_000, args: [SCRIPT, "run", "--plan", p.plan, "--out", p.out, "--serial", String(t.serial), "--run", run?.runId ?? "", "--history", run?.history ?? ""] }],
};
