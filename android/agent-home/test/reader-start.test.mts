// AWAI-168: a screen reader reads a live region as a whole when it appears, and no key interrupts it. With the whole
// chat page in one, the reader spoke 239 characters for 42 s after every start of Home before it answered a key.
import assert from "node:assert/strict";
import fs from "node:fs";
import {test} from "node:test";
import {loadHome} from "./render-home.mts";

const snapshot={locale:"ja",apps:[],isPC:true};
const chat=(html:string)=>{const at=html.indexOf('class="ms-scroll"');assert.ok(at>0);return html.slice(html.lastIndexOf("<",at));};
// Android's WebView announces the role "log" even with aria-live="off". A one-line status may stay live.
const live=/aria-live="(polite|assertive)"|role="log"/;

test("nothing on the page that opens is announced by itself, with and without earlier answers",async()=>{
  const {home,render}=await loadHome();
  const first=chat(await render(snapshot));
  assert.doesNotMatch(first,live);
  assert.match(first,/<small>端末内の操作のみ/); // the idle caption is text, not a status
  home.book.items[0].turns.push({by:"me",text:"earlier question"},{by:"assistant",text:"earlier answer"});
  const again=chat(await render(snapshot));
  assert.match(again,/<p>earlier answer/);
  assert.doesNotMatch(again,live);
});

test("an answer to something asked while the chat is open is announced, and nothing else of the page",()=>{
  const source=fs.readFileSync(new URL("../src/SessionHome.tsx",import.meta.url),"utf8");
  assert.equal(source.split('? "polite"').length,2);
  assert.match(source,/aria-live=\{!reading && t\.by==="assistant" && asked>=0 && i>asked \? "polite" : undefined\}/);
  assert.match(source,/if\(opened\.current\.session!==s\) opened\.current=\{session:s,turns:s\.turns\.length\}/);
  assert.match(source,/const asked=s\.turns\.findIndex\(\(t,i\)=>i>=opened\.current\.turns && t\.by==="me"\)/);
});
