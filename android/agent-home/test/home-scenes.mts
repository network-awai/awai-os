// The states of the conversation Home that carry text, rendered in one language. Whatever a person or an app wrote
// here is Latin text, so any Japanese in an English scene is Home's own.
import assert from "node:assert/strict";
import {loadHome} from "./render-home.mts";

const store={appId:"network.awai.store",label:"Awai Store"};
const itonami={appId:"network.itonami.app",label:"Itonami"};
const murakumo={appId:"network.awai.murakumo",label:"Murakumo"};
const apps=[store,itonami,murakumo];
const events=[{id:"a",title:"Review",at:"2026-12-25T01:00:00.000Z"},{id:"b",title:"Lunch",at:"2026-12-25T03:00:00.000Z"}];
const route=(more:object={})=>({itonami:"available",murakumo:"available",store:"available",grant:"granted",...more});
const typed={
  ja:{browse:"アプリ一覧をブラウザで開いて",first:"最初のアプリを調べて",save:"アプリ一覧をメモにまとめて",agenda:"予定を確認して",
    changed:"何が変わった",back:"前のページへ",close:"閉じて",file:"ファイルを開いて",open:"Awai Store を開いて",read:"Awai Store の資料を読んで",
    unread:"Murakumo の資料を読んで",context:"このアプリ の資料を読んで",badFlow:"Awai Store を開いてスクロールして"},
  en:{browse:"Browse the app list",first:"apps",save:"Save the app list as a note",agenda:"Check my agenda",
    changed:"What changed?",back:"Go to the previous page",close:"close",file:"file",open:"Open Awai Store",read:"Read the pages of Awai Store",
    unread:"Read the pages of Murakumo",context:"Read the pages of this app",badFlow:"Open this app and scroll down"},
};

export async function homeScenes(locale:string,srcDir?:string) {
  const h=await loadHome(srcDir), {home,window}=h, {session}=home;
  const words=typed[locale.startsWith("ja")?"ja":"en"];
  const snapshot={locale,platform:"awai",isPC:true,isDefaultHome:true,is24Hour:true,
    apps:apps.map(a=>({id:a.appId,label:a.label})),agenda:events};
  const scenes:Record<string,string>={};
  const scene=async(name:string,html:Promise<string>)=>{
    assert.ok(!(name in scenes),name);
    scenes[name]=await html;
  };
  let id=0;
  const begin=(setup?:(s:any)=>void)=>{
    const s=session.create("home-"+(++id));
    setup?.(s);
    home.book.items=[s];
    return s;
  };
  const show=(name:string,setup?:(s:any)=>void,at?:object,more:object={})=>{begin(setup);return scene(name,h.render({...snapshot,...more},at));};
  const step=(s:any,operation:string,more:object={})=>{
    const r={stepId:s.sessionId+"-s"+s.steps.length,sessionId:s.sessionId,operation,target:store.appId,state:"pending",
      expiresAt:Date.now()+60000,toolLabel:store.label,...more};
    s.steps.push(r);
    return r;
  };
  const tab=(s:any,kind:string,more:object={})=>{
    const a={sessionId:s.sessionId,resourceId:s.sessionId+"-r"+s.assets.length,kind,title:"Guide",source:"awai://apps",body:"First page.",...more};
    s.assets.push(a);s.selected=a.resourceId;
    return a;
  };
  const talk=(s:any,count=2)=>{for(let i=0;i<count;i++) s.turns.push({by:i%2?"assistant":"me",text:(i%2?"Answer ":"Question ")+i});};
  const document=()=>({pages:[{title:"One",body:"First page."},{title:"Two",body:"Second page."}],index:0});

  // Not connected, then every page of Home.
  await show("first screen");
  await show("no apps",undefined,{},{apps:[],agenda:[]});
  await show("apps page",undefined,{page:"apps"});
  window.AwaiAppPages=Object.fromEntries(["supports","supportsScreen","supportsScreenLaunch","supportsSequence","supportsEdge"]
    .map(name=>[name,(target:string)=>target===store.appId]));
  window.AwaiSession={inferenceRoute:()=>JSON.stringify(route()),launchApp(){},launchForScreen(){}};
  window.AwaiHomeVault={summaries:()=>null};
  window.AwaiSavedSearch={search(){}};
  await show("connected",s=>{s.draft="Hello";});
  await show("all operations and states",s=>{
    for(const operation of ["page-note","page-request","read-pages","web","observe","open","save","turn","context","plan","browse",
      "write","scroll_to_edge","scroll_sequence","launch","scroll_down","scroll_up","close"]) step(s,operation,{state:"done"});
    for(const state of ["read-requested","stopped","pending","executing","expired","superseded","denied","failed","dispatched",
      "launching","awaiting","foreground","blocked","unconfirmed","done","unavailable"]) step(s,"open",{state});
    step(s,"scroll_sequence",{state:"done",sequence:{direction:"down",requested:3,confirmed:2,startPx:0,lastPx:900}});
    step(s,"scroll_sequence",{state:"done",sequence:{direction:"up",requested:3,confirmed:0}});
    for(const edge of ["start","end"]) step(s,"scroll_to_edge",{state:"done",sequence:{direction:"up",edge,confirmed:1,startPx:900,lastPx:0}});
    step(s,"turn",{state:"done",retainedTopic:"t",handoff:"delegated",inference:{outcome:"generated",model:"m",engine:"llama.cpp",tokens:9}});
    for(const outcome of ["not-sent","cancelled","model-needed","model-failed","too-long","busy","timeout"])
      step(s,"turn",{state:"done",handoff:"reviewed",inference:{outcome}});
    const plan=step(s,"plan",{state:"done"});
    for(const [browserId,resourceId] of [["r","r"],["r","m"]])
      step(s,"launch",{state:"done",inferenceStepId:plan.stepId,sourceRef:{resourceId,browserId,readStepId:"x",page:2}});
    for(const [i,use] of [["recent","none"],["turn","none"],["file","none"],["browser","none"],["exchange","none"],["exchange","question"],
      ["exchange","answer"],["exchange","anchor"],["exchange","latest"]].entries())
      s.citations.push({stepId:s.steps[i].stepId,sessionId:s.sessionId,slot:"A",kind:use[0],exchangeRole:use[1],sourceId:"x",excerpt:String(i%2===0),comparison:"none"});
  },{log:true});

  // Tabs.
  await show("page tab",s=>{tab(s,"browser",{document:document()});});
  await show("web tab",s=>{tab(s,"browser",{source:"https://www.rfc-editor.org/rfc/rfc9110.html",
    web:{links:[{title:"Next",url:"https://www.rfc-editor.org/rfc/rfc9111.html"}],truncated:true}});});
  await show("app list tab",s=>{session.browse(s,apps);});
  await show("app details tab",s=>{session.browse(s,apps,store.appId);});
  await show("file tab",s=>{session.save(s,apps);});
  await show("app tab",s=>{session.ask(s,words.open,apps,[]);});

  // Guide replies to typed text, and to a change seen while Home is open.
  await show("guide replies",s=>{
    for(const text of [words.browse,words.first,words.save,words.file,words.agenda,words.changed,words.back,words.close,words.open])
      assert.notEqual(session.ask(s,text,apps,[]),false,text);
    session.observe(s,apps,events.map(({id,...e})=>({eventId:id,...e})));
    session.observe(s,apps.slice(1),[{eventId:"a",title:"Review",at:"2026-12-25T03:00:00.000Z"},{eventId:"b",title:"Lunch",at:"2026-12-25T03:00:00.000Z"}]);
    s.selected=undefined;
  });
  await show("changes tab",s=>{
    session.observe(s,apps,events.map(({id,...e})=>({eventId:id,...e})));
    session.observe(s,[...apps.slice(1),{appId:"org.example.clock",label:"Clock"}],[]);
    s.selected=s.assets.at(-1).resourceId;
  });
  const support={pages:new Set([store.appId]),screen:new Set([store.appId]),screenLaunch:new Set([store.appId]),
    sequence:new Set([store.appId]),edge:new Set([store.appId])};
  await show("read replies",s=>{
    for(const text of [words.unread,words.context,words.read,words.read]) assert.ok(session.askTools(s,s,text,apps,support),text);
  });
  await show("draft hint",s=>{s.draft=words.badFlow;});

  // A long conversation with evidence, and a branch of it.
  await show("long conversation",s=>{
    talk(s,120);
    s.turns.at(-1).quotes=[{slot:"A",kind:"file",id:"x",label:"Guide",text:"Text",excerpt:true,sourceLength:12345},
      {slot:"B",kind:"file",id:"y",label:"Guide",text:"Text",excerpt:false}];
  });
  const parent=begin(s=>talk(s,4)), child=home.session.create("home-"+(++id));
  Object.assign(child,{turns:parent.turns.map((t:object)=>({...t})),draft:"Later"});
  home.book.items=[parent,child];
  await scene("two conversations",h.render(snapshot));

  // Every review Home asks for.
  const workflow={planId:"p",appId:store.appId,label:store.label,direction:"down",goal:3,launchId:"x"};
  const ref=(memo:boolean)=>({resourceId:memo?"m":"r",browserId:"r",readStepId:"x",page:2});
  const reviews:Record<string,(s:any)=>void>={
    launch:s=>step(s,"launch"),
    "launch for a plan":s=>{const r=step(s,"launch",{workflow:{...workflow}});(r as any).workflow.launchId=r.stepId;},
    "launch another app for a plan":s=>step(s,"launch",{target:murakumo.appId,workflow:{...workflow,label:murakumo.label}}),
    "launch the source":s=>step(s,"launch",{sourceRef:ref(false)}),
    "read pages":s=>step(s,"page-request"),
    "page note":s=>step(s,"page-note",{note:{page:2,label:store.label}}),
    "scroll down":s=>step(s,"scroll_down"),"scroll up":s=>step(s,"scroll_up"),
    "scroll down three times":s=>step(s,"scroll_sequence",{sourceRef:ref(true),sequence:{direction:"down",requested:3,confirmed:0}}),
    "scroll up three times":s=>step(s,"scroll_sequence",{sourceRef:ref(false),sequence:{direction:"up",requested:3,confirmed:0}}),
    "scroll to the top":s=>step(s,"scroll_to_edge",{sequence:{direction:"up",edge:"start",confirmed:0}}),
    "scroll to the end":s=>step(s,"scroll_to_edge",{sequence:{direction:"down",edge:"end",confirmed:0}}),
    "scrolling down":s=>step(s,"scroll_sequence",{state:"executing",sequence:{direction:"down",requested:3,confirmed:1}}),
    "scrolling up":s=>step(s,"scroll_sequence",{state:"executing",sequence:{direction:"up",requested:3,confirmed:1}}),
    "moving to the top":s=>step(s,"scroll_to_edge",{state:"executing",sequence:{direction:"up",edge:"start",confirmed:0}}),
    "moving to the end":s=>step(s,"scroll_to_edge",{state:"executing",sequence:{direction:"down",edge:"end",confirmed:2}}),
  };
  for(const [name,setup] of Object.entries(reviews)) await show("review: "+name,s=>{talk(s);setup(s);});

  // Panels that open later.
  for(const [name,more] of Object.entries({
    guide:{itonami:"missing",murakumo:"missing",grant:"unknown"},"no store":{itonami:"missing",store:"missing"},
    networked:{itonami:"networked",murakumo:"networked"},disabled:{itonami:"disabled"},untrusted:{grant:"untrusted"},
    old:{itonami:"unavailable",homeCode:"1",agentCode:"1",modelCode:"1",storeCode:"1"},denied:{grant:"denied"},unknown:{itonami:"unknown"},
    loaded:{modelState:"loaded"},stored:{modelState:"stored"},missing:{modelState:"missing"},
  })) for(const mode of ["review","active","revoked"]) {
    const s=begin();
    if(mode!=="review") step(s,"turn",{state:mode==="active"?"done":"failed",inference:{outcome:"timeout"}});
    await scene("connection: "+name+", "+mode,h.part("InferenceStatus",{sessionId:s.sessionId,busy:false,model(){}} ,[s],{route:route(more),
      planner:{sessionId:s.sessionId,mode,sent:mode==="active"?2:0,setup:mode==="review"?undefined:{approved:1,declined:1}}}));
  }
  {
    const s=begin(x=>{talk(x,6);tab(x,"file",{body:"Text ".repeat(900)});tab(x,"browser",{document:document()});});
    const topic=home.topic.startTopic(s,s,1);
    assert.ok(topic);
    await scene("topic",h.part("TopicPreview",{session:s,topic,busy:false}));
    await scene("topic with a later exchange",h.part("TopicPreview",{session:s,busy:false,
      topic:{...topic,latest:home.topic.startTopic(s,s,5).anchor}}));
    const quotes=home.context.sources(s);
    assert.ok(quotes.length>4);
    await scene("quotes",h.part("Quotes",{items:quotes.flatMap((q:object)=>home.context.preview([q]))}));
    await scene("quote names",h.html(home.createElement(home.Fragment,null,quotes.map((q:any)=>q.label+"\n"+q.text).join("\n"))));
    await scene("picker",h.part("ContextPicker",{session:s,disabled:false,attached:[],draft:""}));
    await scene("operations",h.part("AvailableOperations",{sessionId:s.sessionId},[s],{route:route()}));
    await scene("operations, not connected",h.part("AvailableOperations",{sessionId:s.sessionId},[s]));
    const results=home.lookup.lookup([s],"e");
    await scene("search results",h.part("Matches",{items:[s],results},[s],{hits:results.page(0)}));
    const hits=["title","me","assistant","file","browser"].map((kind,i)=>({hitId:"h"+i,savedId:"s",revision:"r",kind,ordinal:i}));
    await scene("saved results",h.part("SavedMatches",{matches:{preview:(hit:object)=>({...hit,title:"Trip",before:"",match:"a",after:"b"})}},[],{savedHits:hits}));
  }
  {
    const s=begin();
    const flows=[{goal:"start"},{goal:"end",page:2},{goal:3},{goal:3,direction:"up"},{},{direction:"up",stopped:true}];
    for(const [i,flow] of flows.entries()) await scene("plan "+i,h.part("PlanProgress",{session:s,flow:{...workflow,goal:undefined,...flow}}));
    await scene("plan in review",h.part("PlanProgress",{session:s,flow:{...workflow,launchId:step(s,"launch",{workflow}).stepId}}));
  }
  const counts={homeApproved:0,homeDeclined:0,delegated:0,homeUnknown:0,generationApproved:0,generationDeclined:0,generationUnknown:0,actionApproved:0,actionDeclined:0};
  for(const [name,more] of Object.entries({all:{homeApproved:1,homeDeclined:2,homeUnknown:1,delegated:1},unknown:{homeUnknown:1},some:{actionApproved:2}})) {
    const s=begin(), engine=home.engine.HomeEngine.prototype;
    const handle=engine.handle;
    engine.handle=function(method:string,url:string,body:any){
      const answer=handle.call(this,method,url,body);
      if(body?.objectSet?.objectType==="HomeReviewSummary") Object.assign(answer.body.data[0],counts,more);
      return answer;
    };
    await scene("answers: "+name,h.part("ReviewHistory",{sessionId:s.sessionId},[s]));
    engine.handle=handle;
  }
  const time=Date.parse("2026-12-25T01:00:00.000Z"), many=(prefix:string)=>[store.appId,...Array.from({length:6},(_,i)=>"org.example."+prefix+i)];
  for(const [name,status] of Object.entries({
    off:{watch:false},on:{watch:{checkedAt:time,scheduled:true,events:true,listening:true}},
    interrupted:{watch:{checkedAt:time,scheduled:false,events:true,listening:false},error:true},locked:{watch:null},
  })) await scene("app check: "+name,h.part("WatchSettings",{status:{available:true,...status}}));
  for(const trigger of ["periodic","package-event"]) await scene("app check report: "+trigger,h.part("WatchReport",{apps,status:{error:true,watch:{
    report:{trigger,observedAt:time,added:many("a"),removed:many("r"),changed:many("c")}}}}));
  const entry=(n:number)=>({savedId:"s"+n,revision:"r",title:"Trip "+n,savedAt:"2026-12-25T01:00:00.000Z",tabCount:n,updateState:n===1?"new":"clear"});
  await scene("saved list",h.part("SavedList",{disabled:false},[],{},[entry(1),entry(2)]));
  await scene("saved list, empty",h.part("SavedList",{disabled:false}));
  return {scenes,h};
}
