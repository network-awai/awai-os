// Separate test APKs. The catalog fixture supplies twelve entries from local-apps.json
// with versionCode 1. The test bridge reports an available route and calls the VM's
// Itonami /v1/chat/turn with synthetic prompts. It does not use the product Activities.
// The private display lacks focus. Only the test adapter calls readSignedSnapshot directly.
import {evaluate, type Observation} from "./experience-check.mts";

const environment = "Android 17 x86_64 private display, QA pins and catalog, Qwen4-35B-A3B";
const controller = "ce483b4b52b03f1786497cb13be30b94bd4f3971c0686c20a95957d0c685b62d";
const provider = "36e545e6846568cd21af8642fb8bdd6b3d0941028a2601c1dc5c915cf585a3e2";
const revision = controller + "." + provider;
const run = "home4534-capture-ce483b4b52b0-083202f4b.20261219180823568516";
const video = "sha256:ffb64c479e45a9b92007ca121206403fe454df0d5ca62225d4d9183307d4cdd9";
const rows:Observation[] = [];
for (const [scenarioId, evidence, latencyMs] of [
  ["app", "OPEN AwaiCatalog. One read_pages confirmation. Page 1 of 2 returned from a separate APK.", 4636],
  ["browse", "NEXT. Displayed items 7–12. Checked Shinka and Kiyome.", 5263],
  ["file", "SAVE. Markdown contained Shinka. App, browser and file remained open.", 2083],
] as const) rows.push({
  scenarioId, product:"Awai", kind:"fixture", outcome:"pass", revision, environment,
  observationId:run+"."+scenarioId, observedAt:"2026-12-19T18:08:58Z",
  evidence:video+" / "+evidence, latencyMs,
});
export const storeReport = {
  run, video, revision, environment,
  latencyScope:"Inference only. The local video is sampled at 5 frames per second.",
  failedAttempts:[
    "9afd63431607: test adapter lacked readiness, local guide only. No model response.",
    "c6b9be4c12da: test expected two tabs. Observed three, including the original app.",
  ],
  independentChecks:"home4534-pm-route-00ea5e207268-894ae94f3.20261219180658708392 / 12 assertions",
  scope:evaluate(rows,{environment,revision}).filter(row=>row.evidence.length),
};
if (import.meta.main) console.log(JSON.stringify(storeReport,null,2));
