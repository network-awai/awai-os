// The Action `measure-model` of device-procedures.mts: how fast an AI model runs on a machine (AWAI-4962).
import type { Procedure } from "./device-procedures.mts";

const HERE = "android/desktop/pc-ab-device/osdk", SCRIPT = `${HERE}/measure-model.mts`, JSON_FILE = /^(?!.*(^|\/)\.\.(\/|$))\.agent-output\/[A-Za-z0-9][A-Za-z0-9._/-]{0,180}\.json$/;
/**
 * It installs nothing: one folder of the shell, 30 minutes of measuring at most, and then the folder is taken away. The plan names
 * every file by its SHA-256. The script starts once, for the run that began to execute here less than a minute ago, and only when
 * the machine that answers has the serial number of the registered device. --approval names the owner's answer and the agreed time.
 * Before the visit a person presses "Stop everything" in the AI app of the machine, and starts it again afterwards.
 */
export const MEASURE_MODEL: Procedure = {
  effect: "state-changing", targets: ["local-vm", "device"], purpose: "Measure how fast one AI model runs on the machine with one to three programs (measure-model.mts); leaves nothing on it", scripts: [SCRIPT, `${HERE}/measure-model-procedure.mts`, `${HERE}/fleet-ops.mts`],
  params: { plan: { re: JSON_FILE, required: true }, "plan-sha256": { re: /^[0-9a-f]{64}$/, required: true }, out: { re: JSON_FILE, required: true } },
  check: (p) => (p.plan === p.out ? ["out-would-replace-the-plan"] : []),
  artifacts: (p) => [{ path: p.plan, sha256: p["plan-sha256"] }],
  steps: (p, t, run) => [{ cmd: "node", timeoutMs: 40 * 60_000, args: [SCRIPT, "run", "--plan", p.plan, "--out", p.out, "--serial", String(t.serial), "--run", run?.runId ?? "", "--history", run?.history ?? ""] }],
};
