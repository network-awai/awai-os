/** What a failed `gate.mts admit` says. A refusal is on stdout; without one the gate itself failed (a probe, the time limit). */
export function gateFailure(error: unknown): [code: string, message: string] {
  const { stdout, stderr, message } = error as { stdout?: string; stderr?: string; message: string };
  const refusal = String(stdout ?? "").split("\n")[0];
  return refusal ? ["GATE_REFUSED", refusal] : ["GATE_FAILED", /^\w*Error: .*$/m.exec(String(stderr ?? ""))?.[0] ?? message.split("\n")[0]];
}
