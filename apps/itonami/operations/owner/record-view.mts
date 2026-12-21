import type {recordEngine,Snapshot} from "./records.mts";

export type Surface={
 read():Promise<Snapshot>;
 run(name:string,fields:Record<string,unknown>,revision:number):Promise<unknown>;
 pair?:(code:string)=>ReturnType<ReturnType<typeof recordEngine>["pair"]>;
};
// Embedded as source into an isolated MCP resource. Never inject user data as markup.
export function mountRecords(root:HTMLElement,engine:ReturnType<typeof recordEngine>,port:Surface,en:boolean){
 const t=(ja:string,eng:string)=>en?eng:ja;
 const el=<T extends keyof HTMLElementTagNameMap>(tag:T,text="")=>{
   const n=root.ownerDocument.createElement(tag);n.textContent=text;return n;
 };
 const uid=crypto.randomUUID();
 const frame=el("section"),intro=el("p",engine.app.description);
 frame.className="itonami-records";
 const status=el("p"),records=el("details"),count=el("summary"),data=el("pre"),output=el("pre");
 status.role="status";
 records.append(count,data);
 const select=el("select"),form=el("form"),group=el("fieldset"),run=el("button",t("実行","Run"));
 const label=(node:HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement,text:string,suffix:string)=>{
   const n=el("label",text);n.htmlFor=node.id=uid+"-"+suffix;return n;
 };
 select.id=uid+"-actions";
 for(const a of engine.app.actions){
   const option=el("option",a.label);option.value=a.name;select.append(option);
 }
 let revision=-1,alive=true,busy=false,dirty=false;
 function render(){
   const a=engine.app.actions[select.selectedIndex];
   group.replaceChildren(el("legend",a.help||a.label));
   output.textContent="";
   for(const f of a.fields){
     const node=f.type==="select"?el("select"):["textarea","json","list"].includes(f.type)?el("textarea"):el("input");
     node.name=f.name;
     if(node instanceof HTMLSelectElement){
       if(!f.required)node.append(el("option"));
       for(const v of f.options){const option=el("option",v);option.value=v;node.append(option)}
     }else{
       node.placeholder=f.placeholder||"";
       if(node instanceof HTMLInputElement){
         node.type=f.type==="number"?"number":f.type==="checkbox"?"checkbox":"text";
         if(node.type==="number")node.step=f.step||"any";
       }
     }
     node.required=!!f.required&&f.type!=="checkbox";
     group.append(label(node,f.label+(node.required?" *":""),f.name),node);
   }
   dirty=false;
 }
 const reload=el("button",t("再読み込み","Refresh"));
 const refresh=async(force=false)=>{
   const s=await port.read();
   if(!alive)return;
   if(!force&&dirty&&revision!==s.revision){
     status.textContent=t("別の変更があります。入力内容を確認し、再読み込みしてください。","Changes received. Check your input and refresh.");run.disabled=true;return;
   }
   const rows=engine.materialize(s.cells);
   count.textContent=t("保存した記録 ","Records ")+Object.values(rows.collections).reduce((n,v)=>n+Object.keys(v).length,0);
   data.textContent=JSON.stringify(rows.collections,null,2);
   revision=s.revision;
   run.disabled=busy;
 };
 const failed=()=>{status.textContent=t("処理できませんでした。入力と最新の記録を確認してください。","Could not complete. Check your input and refresh.")};
 reload.type="button";reload.onclick=()=>{status.textContent="";void refresh(true).catch(failed)};
 select.onchange=render;group.oninput=()=>{dirty=true};
 run.type="submit";run.disabled=true;
 form.onsubmit=async event=>{
   event.preventDefault();
   if(busy||revision<0||run.disabled)return;
   busy=run.disabled=select.disabled=reload.disabled=true;output.textContent="";
   try{
     const a=engine.app.actions[select.selectedIndex],input:Record<string,unknown>=Object.create(null);
     for(const f of a.fields){
       const control=form.elements.namedItem(f.name) as HTMLInputElement;
       const raw=control.value.trim();
       if(f.type==="checkbox")input[f.name]=control.checked;
       else if(raw)input[f.name]=f.type==="number"?Number(raw):f.type==="json"?JSON.parse(raw):
         f.type==="list"?raw.split(/[,\n]/).map(x=>x.trim()).filter(Boolean):raw;
     }
     group.disabled=true;
     const result=await port.run(a.name,input,revision);
     dirty=false;
     output.textContent=JSON.stringify(result,null,2);
     status.textContent=t("実行結果","Result");
     await refresh(true);
   }catch{failed()}finally{busy=run.disabled=select.disabled=group.disabled=reload.disabled=false}
 };
 form.append(label(select,t("操作を選択","Choose an operation"),"actions"),select,group,run);
 frame.append(el("h2",engine.app.title),intro,records,reload,form,status,output);
 let timer:ReturnType<typeof setInterval>|undefined;
 let peer:Awaited<ReturnType<NonNullable<Surface["pair"]>>>|undefined;
 function stop(){clearInterval(timer);peer?.stop();peer=undefined}
 if(port.pair){
   const pane=el("details"),line=el("p"),code=el("input"),make=el("button",t("鍵を作成","Generate key"));
   code.type="password";code.autocomplete="off";code.spellcheck=false;
   const start=el("button",t("同期を開始","Start sync")),end=el("button",t("停止","Stop"));
   line.role="status";end.disabled=true;
   make.onclick=()=>{code.type="text";code.value=engine.newKey();code.select()};
   end.onclick=()=>{stop();line.textContent=t("停止しました","Stopped");code.type="password";code.value="";start.disabled=make.disabled=code.disabled=false;end.disabled=true};
   pane.ontoggle=()=>{if(!pane.open){code.type="password";code.value=""}};
   start.onclick=async()=>{
     const secret=code.value;code.value="";code.type="password";
     start.disabled=make.disabled=code.disabled=true;
     try{
       const active=await port.pair!(secret);
       if(!alive){active.stop();return}
       peer=active;end.disabled=false;
       line.textContent=t("暗号化中 · 相手のデータ待ち","Encrypted · Waiting for peer");
       const tick=async()=>{
         if(!alive||!frame.isConnected){stop();return}
         if(busy||peer!==active)return;
         try{
           if(await active.tick()&&active===peer){
             await refresh();line.textContent=t("相手の変更を反映しました","Peer changes applied");
           }
         }catch{if(active===peer)line.textContent=t("同期を再試行中。鍵と接続を確認してください。","Retrying. Check key and connection.")}
       };
       timer=setInterval(()=>void tick(),2500);void tick();
     }catch{end.disabled=false;end.click();line.textContent=t("鍵が無効です","Invalid key")}
   };
   pane.append(el("summary",t("暗号化して同期","Encrypted sync")),
     el("p",t("開いている間だけ、このアプリの記録を共有します。対応する転送ホストと同じ鍵が必要です。鍵は保存されません。","Shares this app’s records while open. Requires a paired transport host with the same key. The key is not stored.")),
     label(code,t("ペアリング鍵","Pairing key"),"key"),code,make,start,end,line);
   frame.insertBefore(pane,form);
 }
 root.append(frame);render();void refresh().catch(failed);
 return ()=>{alive=false;stop();frame.remove()};
}
