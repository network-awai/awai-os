import {evaluate, type Observation} from "./experience-check.mts";

type Sample = {answers:number; selected:string|null; tabs:number; appCount:number; signal:string};
type Trace = Record<"start"|"move"|"quiet"|"previous"|"added"|"question", Sample>;
export function checkChanges(t: Trace) {
  const rows = [t.start, t.move, t.quiet, t.previous, t.added, t.question];
  return rows.map(r=>r.answers).join() === "1,2,2,2,3,4" &&
    rows.map(r=>r.tabs).join() === "0,1,1,1,2,2" &&
    rows.map(r=>r.appCount).join() === "0,0,0,0,1,1" &&
    rows.map(r=>r.signal).join() === "initial,moved,moved,moved,available,latest" &&
    rows.slice(0,3).every(r=>r.selected===null) &&
    t.previous.selected==="予定の変更.md" && t.added.selected===t.previous.selected &&
    t.question.selected==="アプリの変更.md";
}

// Same six checkpoints in both recordings. On the phone the operator closed
// the full-screen note between the package broadcast and the question.
export const checkpoints: Trace = {
  start: {"answers":1,"selected":null,"tabs":0,"appCount":0,"signal":"initial"},
  move: {"answers":2,"selected":null,"tabs":1,"appCount":0,"signal":"moved"},
  quiet: {"answers":2,"selected":null,"tabs":1,"appCount":0,"signal":"moved"},
  previous: {"answers":2,"selected":"予定の変更.md","tabs":1,"appCount":0,"signal":"moved"},
  added: {"answers":3,"selected":"予定の変更.md","tabs":2,"appCount":1,"signal":"available"},
  question: {"answers":4,"selected":"アプリの変更.md","tabs":2,"appCount":1,"signal":"latest"},
};
const captures = [
  {
    "observationId": "home4534-capture-bb541e3c23b5-387e13f28.20261219204708516388",
    "install": "home4534-install-c40b7b66934e-f2b6ab260.20261219204721754356",
    "screen": "1440x900",
    "video": "2d2d4059f6bd292a991ee7bbe9a2dd040e29ac81e46a8b120846de6e3d138da9",
    "observedAt": "2026-12-19T20:47:27Z"
  },
  {
    "observationId": "home4534-capture-bb541e3c23b5-3e48181ac.20261219204743263869",
    "install": "home4534-install-c40b7b66934e-f2b6ab260.20261219204757745239",
    "screen": "412x914",
    "video": "977e24b2035b4c9f76eb83f86322e0c297a62773fbd029eae05b25332d44467d",
    "observedAt": "2026-12-19T20:48:05Z"
  },
];
export const foregroundRuns = captures.map(({screen,observationId,observedAt,video,install})=>{
  const run:Observation = {
    scenarioId:"foreground-changes", product:"Awai", kind:"fixture",
    environment:"Android 17 x86_64 private QA display "+screen,
    revision:"bb541e3c23b56df52695cf4d736d874d1aae7c0295ac4c0b1945b461ac97f33f",
    observationId, observedAt, outcome:checkChanges(checkpoints)?"pass":"fail",
    evidence:"Synthetic local 10:00 to 11:00 update. Actual Android PACKAGE_ADDED for AwaiReader via QA receiver. Local rules, no inference. "+install+" / sha256:"+video,
  };
  return evaluate([run]).find(s=>s.scenarioId===run.scenarioId)!;
});
