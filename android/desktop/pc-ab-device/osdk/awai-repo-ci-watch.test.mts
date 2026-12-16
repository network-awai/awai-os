import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { agentPaths, LABEL, renderPlist, START_INTERVAL_SEC, validateWatchList } from "./awai-repo-ci-watch.mts";

describe("awai-repo-ci-watch", () => {
  it("the committed watch list is valid", () => {
    const raw = JSON.parse(readFileSync(new URL("./awai-repo-ci-watch.json", import.meta.url), "utf8"));
    const v = validateWatchList(raw);
    assert.equal(v.ok, true, v.ok ? "" : v.errors.join("; "));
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
});
