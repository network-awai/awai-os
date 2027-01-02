import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  agentPaths,
  BENCHMARK_LIST_UNITS,
  checkBenchmarkContention,
  GAD_BENCHMARK_HOST,
  LABEL,
  parseActiveBenchmarkUnits,
  renderPlist,
  START_INTERVAL_SEC,
  validateWatchList,
} from "./awai-repo-ci-watch.mts";

describe("awai-repo-ci-watch", () => {
  it("the committed watch list is valid", () => {
    const raw = JSON.parse(readFileSync(new URL("./awai-repo-ci-watch.json", import.meta.url), "utf8"));
    const v = validateWatchList(raw);
    assert.equal(v.ok, true, v.ok ? "" : v.errors.join("; "));
    if (v.ok) {
      assert.ok(v.list.repos.includes("network-awai/awai-os"));
      assert.ok(v.list.repos.includes("network-awai/app-itonami-yataverse"));
    }
  });

  it("rejects repos outside the owned orgs, gftd/mithril, duplicates and a wrong schema", () => {
    const v = validateWatchList({
      schema: "awai-repo-ci-watch.v0",
      repos: ["octo/other", "network-awai/app-gftd-x", "mithril-lang/a", "kotoba-lang/murakumo", "kotoba-lang/murakumo", "bad repo"],
    });
    assert.equal(v.ok, false);
    if (v.ok) return;
    assert.ok(v.errors.some((e) => e.includes("schema")));
    assert.ok(v.errors.some((e) => e.includes("octo/other")));
    assert.ok(v.errors.some((e) => e.includes("app-gftd-x")));
    assert.ok(v.errors.some((e) => e.includes("mithril-lang/a")));
    assert.ok(v.errors.some((e) => e.includes("duplicate")));
    assert.ok(v.errors.some((e) => e.includes("bad repo")));
    assert.equal(validateWatchList({ schema: "awai-repo-ci-watch.v1", repos: [] }).ok, false);
  });

  it("renders a LaunchAgent that runs one execute pass per interval from the release", () => {
    const p = agentPaths("/Users/x");
    const plist = renderPlist({ node: "/opt/homebrew/bin/node", releaseOsdk: "/r/osdk", log: p.log, path: "/usr/bin:/bin" });
    assert.match(plist, new RegExp(`<string>${LABEL.replace(/\./g, "\\.")}</string>`));
    assert.match(plist, /<string>\/r\/osdk\/awai-repo-ci\.mts<\/string>\s*<string>watch<\/string>\s*<string>--repos-file<\/string>\s*<string>\/r\/osdk\/awai-repo-ci-watch\.json<\/string>\s*<string>--execute<\/string>\s*<string>--once<\/string>/);
    assert.match(plist, new RegExp(`<integer>${START_INTERVAL_SEC}</integer>`));
    assert.equal(p.plist, `/Users/x/Library/LaunchAgents/${LABEL}.plist`);
    // ADR-0093 / port policy: nothing secret-looking and no port 8788 in the agent definition.
    assert.doesNotMatch(plist, /token|secret|password|8788/i);
  });

  it("parses active benchmark list units strictly and ignores idle disk/proxy units", () => {
    assert.deepEqual(parseActiveBenchmarkUnits("active\ninactive\n"), ["k1124-list.service"]);
    assert.deepEqual(parseActiveBenchmarkUnits("inactive\nactive\n"), ["k1139-list.service"]);
    assert.deepEqual(parseActiveBenchmarkUnits("active\nactive\n"), ["k1124-list.service", "k1139-list.service"]);
    assert.deepEqual(parseActiveBenchmarkUnits("inactive\ninactive\n"), []);
    assert.deepEqual(parseActiveBenchmarkUnits("failed\nunknown\n"), []);
    assert.deepEqual(parseActiveBenchmarkUnits("activating\ninactive\n"), []);
    assert.deepEqual(parseActiveBenchmarkUnits(""), []);
    // Extra lines representing active k1124-disk.service / k1124-proxy.service must never trigger deferral.
    assert.deepEqual(parseActiveBenchmarkUnits("inactive\ninactive\nactive\nactive\n"), []);
    assert.deepEqual(parseActiveBenchmarkUnits("active\ninactive\nactive\nactive\n"), ["k1124-list.service"]);
    assert.deepEqual(parseActiveBenchmarkUnits("k1124-disk.service active\nk1124-proxy.service active\n"), []);
  });

  it("checks benchmark contention on gad@gad and fails safe on inactive, absent, or ssh error", () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const makeRunner = (res: { status: number | null; stdout: string; stderr?: string; error?: Error }) =>
      (cmd: string, args: string[]) => {
        calls.push({ cmd, args });
        return res;
      };

    const bothActive = checkBenchmarkContention(makeRunner({ status: 0, stdout: "active\nactive\n" }));
    assert.deepEqual(bothActive, {
      defer: true,
      activeUnits: ["k1124-list.service", "k1139-list.service"],
      host: "gad@gad",
    });
    assert.equal(calls[0]!.cmd, "ssh");
    assert.equal(calls[0]!.args[4], GAD_BENCHMARK_HOST);
    assert.equal(GAD_BENCHMARK_HOST, "gad@gad");
    assert.deepEqual(calls[0]!.args.slice(5), ["systemctl", "--user", "is-active", ...BENCHMARK_LIST_UNITS]);
    // Never bare "gad" in ssh args.
    assert.ok(!calls[0]!.args.includes("gad"));

    const oneActive = checkBenchmarkContention(makeRunner({ status: 3, stdout: "active\ninactive\n" }));
    assert.deepEqual(oneActive, { defer: true, activeUnits: ["k1124-list.service"], host: "gad@gad" });

    // Inactive/absent (systemd exit 4) with idle disk+proxy trailing lines proceeds.
    const idle = checkBenchmarkContention(makeRunner({ status: 4, stdout: "inactive\ninactive\nactive\nactive\n" }));
    assert.deepEqual(idle, { defer: false, activeUnits: [], host: "gad@gad" });

    const failedUnit = checkBenchmarkContention(makeRunner({ status: 3, stdout: "failed\ninactive\n" }));
    assert.deepEqual(failedUnit, { defer: false, activeUnits: [], host: "gad@gad" });

    // SSH failure / timeout fails safe (proceeds without deferral).
    const sshErr = checkBenchmarkContention(makeRunner({ status: 255, stdout: "", stderr: "Connection timed out" }));
    assert.equal(sshErr.defer, false);
    assert.deepEqual(sshErr.activeUnits, []);
    assert.match(sshErr.probeError ?? "", /timed out/);

    const spawnErr = checkBenchmarkContention(makeRunner({ status: null, stdout: "", error: new Error("ETIMEDOUT") }));
    assert.equal(spawnErr.defer, false);
    assert.deepEqual(spawnErr.activeUnits, []);
    assert.equal(spawnErr.probeError, "ETIMEDOUT");
  });
});
