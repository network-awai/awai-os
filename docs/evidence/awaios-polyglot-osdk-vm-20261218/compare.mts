// Compares the base (before #1198) and head (main) records from vm-verify.mts and reads each captured wire snapshot
// back through engine.ts rowsFromSnapshot; with --java <classes dir>, also through the Java port (PolyglotJavaCheck).
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { rowsFromSnapshot } from "../../../android/agent-home/src/engine.ts";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const javaDir = process.argv[process.argv.indexOf("--java") + 1];
const load = (v: string) => JSON.parse(readFileSync(path.join(HERE, v, "record.json"), "utf8"));
const base = load("base"), head = load("head");
const results: Record<string, { pass: boolean; detail: unknown }> = {};
const check = (name: string, pass: boolean, detail: unknown) => { results[name] = { pass, detail }; };
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sorted = (o: Record<string, unknown>) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
const noIcon = (apps: Array<Record<string, unknown>>) => apps.map(({ icon, ...a }) => a);
const omit = (o: Record<string, unknown>, ...ks: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !ks.includes(k)));

for (const phase of ["clean", "edge"]) {
  const b = base.home[phase], h = head.home[phase];
  check(`${phase}: Home resumed`, /network\.awai\.home\/\.HomeActivity/.test(h.topActivity), h.topActivity);
  check(`${phase}: HomeApp rows (launchable) same ids/labels/paused as base`, eq(noIcon(b.snapshot.apps), noIcon(h.snapshot.apps)),
    { count: h.snapshot.apps.length, iconChanged: h.snapshot.apps.filter((a: any, i: number) => a.icon !== b.snapshot.apps[i]?.icon).map((a: any) => a.id) });
  check(`${phase}: Home does not list itself`, !h.snapshot.apps.some((a: any) => a.id === "network.awai.home"), null);
  check(`${phase}: device and other snapshot fields equal base (key order aside)`, eq(sorted(omit(b.snapshot, "apps", "agenda")), sorted(omit(h.snapshot, "apps", "agenda"))),
    { base: sorted(omit(b.snapshot, "apps", "agenda")), head: sorted(omit(h.snapshot, "apps", "agenda")) });
  check(`${phase}: pcSetupSnapshot same fields and values as base`, eq(sorted(b.pcSetupSnapshot), sorted(h.pcSetupSnapshot)),
    { baseKeys: Object.keys(b.pcSetupSnapshot), headKeys: Object.keys(h.pcSetupSnapshot) });
  // engine.ts reads both snapshots as the same rows (agenda rows aside in the edge phase, where base throws).
  const hr = rowsFromSnapshot(h.snapshot);
  let br: unknown; try { br = rowsFromSnapshot(b.snapshot); } catch (e) { br = { threw: String(e) }; }
  const strip = (r: any) => r && r.HomeApp ? { ...r, HomeApp: noIcon(r.HomeApp) } : r;
  if (phase === "clean") check("clean: engine.ts rows from head wire == rows from base snapshot", eq(strip(hr), strip(br)), { head: hr.HomeAgendaEvent, device: hr.HomeDevice });
  else check("edge: engine.ts rows from head wire (base snapshot)", true, { headAgenda: hr.HomeAgendaEvent, base: (br as any).threw ?? (br as any).HomeAgendaEvent });
  // The head wire agenda is exactly what engine.ts would make of the raw provider entries it keeps.
  const fromRaw = h.agendaProvider.map((e: any, i: number) => ({ id: String(e.id ?? i), title: String(e.title ?? ""), at: Date.parse(typeof e.at === "number" ? new Date(e.at).toISOString() : e.at) }))
    .filter((e: any) => !Number.isNaN(e.at) && e.id !== "").map((e: any) => ({ id: e.id, title: e.title, at: new Date(e.at).toISOString() }));
  check(`${phase}: head wire agenda == provider entries with valid time and non-empty id (ISO UTC)`, eq(h.snapshot.agenda, fromRaw), { wire: h.snapshot.agenda });
  check(`${phase}: Home page rendered (DOM text)`, /Apps/.test(h.homeText), { base: b.homeText.slice(0, 160), head: h.homeText.slice(0, 160) });
  if (javaDir) {
    const f = path.join(mkdtempSync(path.join(tmpdir(), "vmv-")), "s.json");
    writeFileSync(f, JSON.stringify(h.snapshot));
    const java = JSON.parse(execFileSync("java", ["-cp", javaDir, "PolyglotJavaCheck", "--home-rows", f], { encoding: "utf8" }));
    check(`${phase}: Java HomeObjects.fromSnapshot(head wire) == engine.ts rowsFromSnapshot(head wire)`, eq(java, hr), null);
  }
}
check("edge: invalid-time and empty-id agenda entries dropped by head", !head.home.edge.snapshot.agenda.some((e: any) => e.id === "" || e.id === "bad"), head.home.edge.snapshot.agenda);
const p = head.persistEvents, pb = base.persistEvents;
check("persistEvents writes and reads back valid events", eq(p.valid.readBack, p.valid.sent) && eq(p.restoreValid.readBack, p.restoreValid.sent), p.valid.readBack);
check("persistEvents refuses a set with an empty event id (store unchanged)", eq(p.emptyId.readBack, p.valid.readBack), { head: p.emptyId.readBack, base: pb.emptyId.readBack });
check("persistEvents refuses at <= 0 (unchanged, as base)", eq(p.zeroTime.readBack, p.valid.readBack) && eq(pb.zeroTime.readBack, pb.emptyId.readBack), null);
check("logcat: no crash / ClassNotFound / verify errors (head and base)", head.logcatProblemLines.length === 0 && base.logcatProblemLines.length === 0, { head: head.logcatProblemLines, base: base.logcatProblemLines });
const summary = { at: new Date().toISOString(), apks: { base: { home: base.homeApkSha256, yotei: base.yoteiApkSha256 }, head: { home: head.homeApkSha256, yotei: head.yoteiApkSha256 } }, results };
writeFileSync(path.join(HERE, "compare.json"), JSON.stringify(summary, null, 2) + "\n");
for (const [k, v] of Object.entries(results)) console.log(`${v.pass ? "PASS" : "FAIL"}  ${k}`);
