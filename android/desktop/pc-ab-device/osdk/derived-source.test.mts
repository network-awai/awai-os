// AWAI-4953: an image that goes back to a full build shows its commit only while code explains every difference.
import assert from "node:assert/strict";
import test from "node:test";
import { repoBuildSource, repoHistory, sourceReasons, type BuildSource } from "./build-source.mts";
import { derivedReasons, derivedSource, type Comparison } from "./derived-source.mts";
import { AWAI_4953_DECISION, computeInputsDigest, computeTotals } from "./derived-source-decision.mts";

const git = repoHistory();
const IMAGES = [["7735hs", "1796452023", "1796452002"], ["vm-arm64", "1796452024", "1796452014"]] as const;
const why = (s: BuildSource, source = repoBuildSource): string => derivedReasons(s, source, git).join("\n");
/** The recorded image with one thing changed. */
const changed = (s: BuildSource, edit: (d: NonNullable<BuildSource["derived"]>) => void): BuildSource => { const c = structuredClone(s); edit(c.derived!); return c; };

for (const [target, build, full] of IMAGES) {
  const s = repoBuildSource(target, build)!, at = (p: string) => s.derived!.differences.findIndex((x) => x.path === p);
  test(`${target} ${build}: every difference to ${full} has its reason, and the release check takes the commit`, () => {
    assert.equal(s.derived!.from, full);
    assert.equal(why(s), "");
    assert.deepEqual(sourceReasons([{ id: target, build, awaiOs: s.awaiOs }], repoBuildSource, git), []);
  });

  test(`${target} ${build}: one file without a reason is enough for a refusal`, () => {
    for (const path of ["SYSTEM/bin/sh", "SYSTEM/framework/services.jar", "VENDOR/etc/fstab.generic", "META/misc_info.txt", "IMAGES/boot.img", "IMAGES/init_boot.img", "SYSTEM/product/app/Other/Other.apk", "SYSTEM/product/app/AwaiHome/oat/x86_64/AwaiHome.odex"]) {
      for (const cause of ["no cause found", "made from other files compared here", "build number or date", "order or comments only", "only in this image", "only in the full build"]) {
        const one = changed(s, (d) => { d.differences.push({ path, causes: [{ cause, shown: ["x"] }], sha256: "0".repeat(64) }); });
        assert.equal(why(one), `${target}: nothing explains the difference in ${path}`);
        const source: typeof repoBuildSource = (t, b) => (b === build ? one : repoBuildSource(t, b));
        assert.deepEqual(sourceReasons([{ id: target, build, awaiOs: s.awaiOs }], source, git), [`${target}: nothing explains the difference in ${path}`]);
      }
    }
  });

  test(`${target} ${build}: a reason holds only for what it says`, () => {
    const home = "SYSTEM/product/app/AwaiHome/AwaiHome.apk";
    assert.match(why(changed(s, (d) => { d.differences[at(home)].sha256 = "0".repeat(64); })), /nothing explains the difference in .*AwaiHome\.apk/, "another APK than the lock of that commit names");
    assert.match(why(changed(s, (d) => { d.differences.splice(at(home), 1); })), /AwaiHome\.apk changed in the source and not in the image/);
    assert.match(why(changed(s, (d) => { d.differences[at("SYSTEM/build.prop")].causes[0].shown.push("+ ro.debuggable=1"); })), /SYSTEM\/build\.prop/);
    assert.match(why(changed(s, (d) => { d.differences[at("META/apkcerts.txt")].lines!.push('+ name="Other.apk" certificate="PRESIGNED" private_key="" partition="system"'); })), /apkcerts/);
    assert.match(why(changed(s, (d) => { d.differences[at("META/apkcerts.txt")].lines!.push('- name="AwaiHome.apk" certificate="PRESIGNED" private_key="" partition="system"'); })), /apkcerts/);
    assert.match(why(changed(s, (d) => { d.differences[at("META/filesystem_config.txt")].lines![1] = "+ system/product/app/AwaiStandardNyuryoku/AwaiStandardNyuryoku.apk 0 0 4755 capabilities=0x0"; })), /filesystem_config/);
    assert.match(why(changed(s, (d) => { d.differences[at("IMAGES/vendor_boot.img")].causes[0].shown = ["content"]; })), /vendor_boot/);
    assert.match(why(changed(s, (d) => { d.differences[at("VENDOR/etc/selinux/vendor_service_contexts")].causes = [{ cause: "source difference", shown: ["+ x"] }]; })), /vendor_service_contexts/);
    assert.match(why(changed(s, (d) => { d.differences.push(structuredClone(d.differences[0])); })), /named twice/);
  });

  test(`${target} ${build}: a changed input that is no app has to be named with both versions`, () => {
    assert.match(why(changed(s, (d) => { d.inputs.pop(); })), /changed since .* and the record does not say what that does/);
    assert.match(why(changed(s, (d) => { d.inputs[0].is = "0".repeat(40); })), /does not say what that does/);
    assert.match(why(changed(s, (d) => { d.inputs[0].why = "fine"; })), /does not say what that does/);
    assert.match(why(changed(s, (d) => { d.inputs[0].image = "SYSTEM/etc/hosts"; })), /should show in SYSTEM\/etc\/hosts, which is unchanged/);
  });

  test(`${target} ${build}: it goes back to a full build with a shown commit, and to that archive`, () => {
    assert.match(why(changed(s, (d) => { d.referenceSha256 = "0".repeat(64); })), /not with the archive of/);
    assert.match(why(changed(s, (d) => { d.from = build; })), /no full build with a shown commit/);
    assert.match(why(changed(s, (d) => { d.from = "1796450147"; })), /no full build with a shown commit/);
    assert.match(why(s, (t, b) => (b === full ? { ...repoBuildSource(t, b)!, inputsSha256: "0" } : repoBuildSource(t, b))), /does not hold the source that build/);
  });
}

test("a file that is gone, or an app without a digest, stops the record before it is written", () => {
  const [target, build, full] = IMAGES[0], s = repoBuildSource(target, build)!, d = s.derived!;
  const c = (over: Partial<Comparison>): Comparison => ({ schema: "awai.target-files-comparison.v1", reference: { sha256: d.referenceSha256 }, candidate: { sha256: s.targetFilesSha256! }, equal: d.equal, onlyInReference: [], onlyInCandidate: [],
    different: d.differences.map((x) => ({ path: x.path, causes: x.causes, sha256: ["", x.sha256 ?? ""], detail: x.lines ?? [] })), ...over });
  const make = (over: Partial<Comparison>) => derivedSource(target, build, s.awaiOs!, full, c(over), d.inputs, undefined, repoBuildSource, git);
  assert.equal(make({}).awaiOs, s.awaiOs);
  assert.throws(() => make({ onlyInReference: ["SYSTEM/bin/sh"] }), /nothing explains the difference in SYSTEM\/bin\/sh/);
  assert.throws(() => make({ onlyInCandidate: ["SYSTEM/product/app/Other/Other.apk"] }), /nothing explains/);
  assert.throws(() => make({ schema: "x" }), /not a comparison/);
});

test("the AWAI-4953 DesignDecision recomputes to its recorded totals, winner and digest", () => {
  const d = AWAI_4953_DECISION, totals = computeTotals(d.input);
  assert.deepEqual([computeInputsDigest(d.input), totals], [d.expectedInputsDigest, d.expectedTotals]);
  assert.equal(Object.entries(totals).sort((a, b) => b[1] - a[1])[0][0], d.expectedWinner);
});
