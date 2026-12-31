#!/usr/bin/env node
/**
 * What an agent program starts before each shell command (AWAI-5054): its JSON on stdin, a refusal on stdout, or nothing.
 *
 * It takes no argument and always ends with 0, because Claude Code reads 2 as "refuse": a fault here must never stop other work.
 * It loads the guard itself only for a command that may be a merge. When the guard cannot run, the command goes on and stderr
 * says so; awai-unchecked-merges.mts then finds the merge afterwards.
 */
import { readFileSync } from "node:fs";

try {
  const input = readFileSync(0, "utf8");
  if (/merge/i.test(input) && input.includes("gh")) {
    const out = (await import("./awai-merge-guard.mts")).answer(input);
    if (out) console.log(out);
  }
} catch (e) {
  console.error(`The merge guard could not run, so the checks were not looked at: ${String((e as Error)?.message ?? e).split("\n")[0]}`);
}
process.exitCode = 0;
