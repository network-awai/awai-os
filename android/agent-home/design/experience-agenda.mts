import {evaluate, type Observation} from "./experience-check.mts";
import {acceptsChoice} from "../src/agenda.ts";

// Cross-package QA, not the production calendar authority, consent dialogs or boot.
// The APK for the in-flight mutation has a different driver but identical Home JS.
const bundle="d7339c0bf418ec92340fa2d1199154a417cb877da06d4659e0e7bc354ffab45a";
const agenda="app-yotei@200bec8f48e5b17a26620b342ceb86c1d2c59f64 AgendaProvider under signed test authority";
const samples=[
  ["011","B 60分後 ○"],["111","A 30分後 ○"],["001","C"],["101","A 30分後 ○"],
  ["100","A 30分後 ○"],["010","B"],["110","A 30分後 ○"],
] as const;
export const replay={
  observationId:"home4534-capture-5bdeab62e216-7b3dc2977.20261219205648714799",
  size:samples.length,
  letterOnly:samples.filter(([bits,answer])=>answer==="ABC"[bits.indexOf("1")]).length,
  exact:samples.filter(([bits,answer])=>acceptsChoice([...bits].map(c=>c==="1"),answer)).length,
};

type Trace = {
  noticeBeforeRequest:boolean; requestCount:number; answer:string; outputTokens:number;
  readsMatch:boolean; stale:boolean; discarded:boolean; drafts:number; opened:boolean; tabs:number;
};
export function checkAgenda(t:Trace) {
  return t.noticeBeforeRequest && t.requestCount===1 && t.outputTokens>0 && t.outputTokens<=256 &&
    acceptsChoice([false,true,true],t.answer) && t.readsMatch && t.tabs===2 &&
    (t.stale ? t.discarded && t.drafts===0 && !t.opened : !t.discarded && t.drafts===1 && t.opened);
}
const completed:Trace={noticeBeforeRequest:true,requestCount:1,answer:"B 60分後 ○",outputTokens:7,
  readsMatch:true,stale:false,discarded:false,drafts:1,opened:true,tabs:2};
const stale:Trace={...completed,stale:true,discarded:true,drafts:0,opened:false};
const reviewApk="11c2502adb10c8e617e422ae2075b539487c85d8c1f3a3ac84043db125bcb2a4";
const runs=[
  ["1440x900",reviewApk,completed,3667,"home4534-capture-11c2502adb10-f8db022f9.20261219205756157864",
    "2026-12-19T20:58:14Z","f29ff6032be63adbcf972016061be1090012784b87f0ddaa38e9ed9d89c6d045"],
  ["412x914",reviewApk,completed,3204,"home4534-capture-11c2502adb10-07d910782.20261219205830114694",
    "2026-12-19T20:58:47Z","a58bca44d132ad46d4a2f016b1384c84beed97cab70d73809fb4b36842e74fbb"],
  ["1440x900","e0e41432fbaea38d04a6e6e7c191d823def84c7e5cef40d0ad94d414703c3d59",stale,3242,
    "home4534-capture-e0e41432fbae-07b4002b6.20261219205921488146","2026-12-19T20:59:37Z",
    "020fe38fc85f367e9b5d4dc74f634a9934c2f05ea669b4cde88ea6beae60d888"],
] as const;
export const agendaRuns = runs.map(([screen,revision,trace,latencyMs,observationId,observedAt,clip])=>{
  const run:Observation={scenarioId:"agenda-review",product:"Awai",kind:"fixture",observationId,observedAt,
    environment:"Android 17 x86_64 private QA "+screen,revision,latencyMs,
    evidence:[agenda,"qwen3-0.6b-q8_0","JS "+bundle,"video "+clip,trace.stale?"second change during inference":"draft opened"].join(" / "),
    outcome:checkAgenda(trace)?"pass":"fail"};
  return {trace,scope:evaluate([run]).find(r=>r.scenarioId===run.scenarioId)!};
});
