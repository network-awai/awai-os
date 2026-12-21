// Explicit host-only test. This does not install an APK, run a model or approve a request.
import {execFileSync} from "node:child_process";
import {mkdirSync, mkdtempSync,readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {fixedPlans,file,source} from "../design/planner-role.mts";

if (readFileSync(file,"utf8")!==source()) throw Error("Stale native planner vocabulary");
const base=fileURLToPath(new URL("../../../.agent-output/",import.meta.url));
mkdirSync(base,{recursive:true});
const classes=mkdtempSync(base+"planner-jvm-");
execFileSync("javac",["--release","17","-encoding","UTF-8","-d",classes,fileURLToPath(file),
  fileURLToPath(new URL("PlannerHandoff.java",file)),fileURLToPath(new URL("java/PlannerHandoffCases.java",import.meta.url))]);
const input=fixedPlans.map(text=>Buffer.from(text).toString("base64")).join("\n");
process.stdout.write(execFileSync("java",["-cp",classes,"network.awai.home.PlannerHandoffCases",
  String(fixedPlans.length)],{input,encoding:"utf8"}));
