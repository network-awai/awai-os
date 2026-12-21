// Evidence for a single Home build. Each display has its own denominator.
// Keep previous experiments in the baseline, including the failed Activity launch.
import {baseline} from "./experience-baseline.mts";
import {evaluate, type Observation, type Scenario} from "./experience-check.mts";

const revision="1a10e16c3a995c8af53e830bf76e15dfa91cc95d";
const environment="Android 17 x86_64 1440x900 private display, test bridge";
const phone="Android 17 x86_64 412x914 private display, test bridge";
const clip="sha256:c186999b552d5351f98e63a2c65cd7795ac38b30e051317b189aa836d6330c77";
const phoneClip="sha256:528e8f501b44de074796533fe8ec9f8172c9ae5fea5005b791bfc11f1a6749e5";
const records:Observation[]=baseline.scenarios.flatMap(s=>s.evidence);
function anchor(product:"Codex"|"Orca",revision:string,evidence:string){
  records.push({scenarioId:"multi-resume",product,revision,environment:"CLI help",kind:"reference",outcome:"documented",
    observationId:product+"-multi-resume",observedAt:"2026-12-19T16:41:39Z",evidence});
}
anchor("Codex","0.177.3","codex resume --help · picker, UUID or name, --last · https://developers.openai.com/codex/cli/features/");
anchor("Orca","1.4.311","orca agent list, chat rename, search --help · session IDs, tab naming and indexed full text");
const save="home4534-capture-ac3af8665b9a-74fe3579f.20261219163833377754";
const reopen="home4534-capture-ac3af8665b9a-56a4d8a21.20261219163925415902";
const remove="home4534-capture-ac3af8665b9a-471806ef7.20261219163956111300";
const restart="home4534-capture-ac3af8665b9a-0fbfc703d.20261219164019745456";
function fixture(scenarioId:Scenario,run:string,observedAt:string,check:string,display=environment) {
  records.push({scenarioId,product:"Awai",revision,environment:display,kind:"fixture",outcome:"pass",
    observationId:run+"-"+scenarioId,observedAt,evidence:[run,check,display===phone?phoneClip:clip].join(" / ")});
}
const at="2026-12-19T16:38:33.377Z";
fixture("app",save,at,"signed read_pages returned 4 pages via fixture adapter");
fixture("browse",save,at,"1 to 2 of 4, page title changed");
fixture("file",save,at,"page 2 Markdown in third tab");
fixture("resume",reopen,"2026-12-19T16:39:25.415Z","fresh process, 2 restored tabs, page 2, no pending approval");
fixture("multi-resume",restart,"2026-12-19T16:40:19.745Z",
  [save,reopen,remove,"v1 note, independent B, stale read/update/delete refused, search B, delete B, restart, A intact"].join(" / "));
fixture("resume","home4534-capture-1e260183e851-9ef223dc1.20261219164052874309",
  "2026-12-19T16:40:52.874Z","legacy two-tab selection, note visible, no pending approval",phone);

export const sessions = {
  version:"2026-12-19.2",revision,clip,phoneClip,
  bundledJS:"1862ac640b88b347caefae2e82eaa178c46eef615702faa975e48f15172d55da",
  core:{model:"qwen4-35b-a3b",endpoint:"/v1/chat/turn",syntheticPrompts:true,
    durationMs:{OPEN:2629,NEXT:3027,SAVE:3507}},
  comparisons:[environment,phone].map(environment=>{
    const scenarios=evaluate(records,{revision,environment});
    return {environment,scenarios,coverage:(["fixture","product"] as const).map(kind=>({
      kind,total:scenarios.length,passed:scenarios.filter(s=>s[kind]==="pass").length,
      failed:scenarios.filter(s=>s[kind]==="fail").length,blocked:scenarios.filter(s=>s[kind]==="blocked").length,
      unknown:scenarios.filter(s=>s[kind]==="unknown").length
    }))};
  }),
  outstanding:records.filter(r=>r.kind!=="reference" && (r.outcome==="fail" || r.outcome==="blocked"))
};
if(import.meta.main)console.log(JSON.stringify(sessions,null,2));
