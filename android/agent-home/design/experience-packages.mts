import {createHash} from "node:crypto";
import {evaluate,type Observation} from "./experience-check.mts";
import {roles, upgradeIssues, type inspectLock} from "./session-apk.mts";

// This is a build-side task. Do not promote a local preflight or a successful
// code/manifest match to an installed product observation.
export function packageAssessment(report:Awaited<ReturnType<typeof inspectLock>>,observedAt:string) {
  const checks=report.checks;
  if (report.scope!=="agent-home" || checks.length!==roles.length ||
      checks.some((r,i)=>r.role!==roles[i] || r.abi!==checks[0].abi ||
        !/^[0-9a-f]{64}$/.test(r.sha256) || !Number.isSafeInteger(r.versionCode) || r.versionCode<=0 ||
        (r.compatible && upgradeIssues(r.role,r.versionCode,r.sha256).length!==0) ||
        r.compatible!==(r.issues.length===0)) || report.compatible!==checks.every(r=>r.compatible))
    throw Error("Incomplete or inconsistent APK inspection");
  const revision=createHash("sha256").update(JSON.stringify(checks.map(r=>[r.role,r.sha256]))).digest("hex");
  const environment="Android APK inspection / "+checks[0].abi;
  const row:Observation={
    scenarioId:"boot-packages",product:"Awai",kind:"fixture",environment,revision,
    observationId:[revision,checks[0].abi,observedAt].join("-"),observedAt,
    outcome:report.compatible?"pass":"fail",
    evidence:checks.map(r=>[r.role,r.sha256,...r.issues].join(" ")).join(" / ")
  };
  return evaluate([row],{revision,environment}).filter(s=>["boot-packages","boot","turn"].includes(s.scenarioId));
}
