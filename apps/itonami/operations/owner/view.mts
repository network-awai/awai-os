import type {applicationCore, SetPin,WorkspaceInput,SyncInput} from "./core.mts";
import type {Labels} from "./labels.mts";
type View=ReturnType<ReturnType<typeof applicationCore>["list"]>;
import type {mountWorkspace} from "./workspace.mts";
export interface WorkspacePort {
  mount:typeof mountWorkspace;
  en:boolean;
  get:(id:string)=>Promise<ReturnType<ReturnType<typeof applicationCore>["getWorkspace"]>>;
  put:(s:WorkspaceInput)=>Promise<unknown>;
  exportSync:()=>Promise<string>;
  merge:(s:SyncInput)=>Promise<unknown>;
}
export interface LibraryPort {records?:{has:(id:string)=>boolean;open:(id:string,root:HTMLElement)=>()=>void};workspace?:WorkspacePort;list:()=>Promise<View>;setPin:(input:SetPin)=>Promise<unknown>}

// Self-contained so the MCP host can use exactly the same view in its opaque sandbox.
export function mountLibrary(root:HTMLElement,port:LibraryPort,t:Labels) {
  const el=<K extends keyof HTMLElementTagNameMap>(tag:K,text="")=>{
    const node=document.createElement(tag);node.textContent=text;return node;
  };
  const button=(name:string,fn:()=>void)=>{
    const b=el("button",name);b.type="button";b.onclick=fn;return b;
  };
  const heading=el("div"),search=el("input"),filters=el("div"),info=el("p"),list=el("ul");
  const reload=button(t.reload,()=>{void refresh()});
  search.type="search";search.setAttribute("aria-label",t.search);search.placeholder=t.search;
  info.setAttribute("role","status");
  heading.append(search,reload);
  root.className="itonami-library";
  root.replaceChildren(heading,filters,info,list,el("small",t.note));
  let current:View|undefined,alive=true,busy=false,generation=0,limit=12;
  let tab:"all"|"declared"|"pinned"|"conflict"="all";
  let detach:(()=>void)|undefined;
  const ws=port.workspace;
  const label=(ja:string,en:string)=>ws?.en?en:ja;
  const editor=el("section");
  editor.hidden=true;
  if(ws){
    const sync=el("details"),code=el("textarea"),message=el("p");
    code.id="sync-"+crypto.randomUUID();
    code.rows=3;code.maxLength=3000000;code.spellcheck=false;
    const hint=el("label",label("同期コードには全アプリのメモ・種別・固定状態が平文で含まれます。信頼できる端末間だけで共有してください。同じ項目は更新回数で決まります。",
      "Includes all workspace notes, types and pins in plaintext. Share only between trusted devices. The higher edit count wins per field."));
    hint.htmlFor=code.id;
    message.setAttribute("role","status");
    const transfer=async(importing:boolean)=>{
      if(!current||busy)return;
      busy=code.disabled=send.disabled=receive.disabled=true;
      try{
        if(importing){
          await ws.merge({code:code.value.trim(),expectedRevision:current.state.revision});
          code.value="";await refresh();
          message.textContent=label("取り込みました。もう一方にも反映するには、書き出して送り返してください。","Merged. Export back to update the other device.");
        }else{
          code.value=await ws.exportSync();
          code.disabled=false;code.focus();code.select();
          message.textContent=label("選択したコードをもう一方の端末にコピーしてください。","Copy the selected code to your other device.");
        }
      }catch{message.textContent=t.unavailable}
      finally{busy=code.disabled=send.disabled=receive.disabled=false}
    };
    const send=button(label("書き出す","Export"),()=>void transfer(false));
    const receive=button(label("貼り付けた内容を統合","Merge pasted code"),()=>void transfer(true));
    sync.append(el("summary",label("共通メモの手動転送","Transfer workspace notes")),hint,code,send,receive,message);
    sync.ontoggle=()=>{if(!sync.open){code.value="";message.textContent=""}};
    root.insertBefore(sync,info);
    root.prepend(editor);
  }
  const opened=new Set<string>();
  function render(){
    if(!alive||!current)return;
    const {applications,state}=current;
    const pins=new Set(state.pins);
    const matches=(item:View["applications"][number],key:typeof tab)=>key==="all" ||
      (key==="pinned"?pins.has(item.id):item.mapping===key);
    filters.replaceChildren();
    for(const key of ["all","declared","pinned","conflict"] as const){
      const b=button(t[key]+"  "+applications.filter(r=>matches(r,key)).length,()=>{
        tab=key;limit=12;render();filters.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
      });
      b.setAttribute("aria-pressed",String(tab===key));filters.append(b);
    }
    const q=search.value.trim().toLowerCase();
    const visible=applications.filter(r=>matches(r,tab)&&
      [r.id,r.title,...r.actions,...r.functions,...r.screens].some(s=>s.toLowerCase().includes(q)))
      .sort((a,b)=>Number(pins.has(b.id))-Number(pins.has(a.id)) ||
        Number(b.binding==="host")-Number(a.binding==="host") || b.screens.length-a.screens.length);
    list.replaceChildren();
    info.textContent=visible.length?"":t.empty;
    for(const r of visible.slice(0,limit)){
      const li=el("li"),details=el("details"),summary=el("summary",r.title+"  ");
      details.open=opened.has(r.id)||!!port.records?.has(r.id)&&visible.length===1;
      details.ontoggle=()=>{if(details.isConnected)details.open?opened.add(r.id):opened.delete(r.id)};
      summary.append(el("small",t[r.mapping as keyof Labels]));details.append(summary,el("code",r.id));
      if(ws){
        const supported=port.records?.has(r.id);
        const openEditor=(business:boolean)=>{
          if(busy)return;
          const close=button(label("一覧に戻る","Back to apps"),()=>{
            detach?.();detach=undefined;editor.replaceChildren();editor.hidden=true;
            for(const n of Array.from(root.children))if(n!==editor)(n as HTMLElement).hidden=false;
            void refresh();
          });
          for(const n of Array.from(root.children))(n as HTMLElement).hidden=n!==editor;
          editor.replaceChildren(close);
          if(business)detach=port.records!.open(r.id,editor);
          else ws.mount(editor,r.title,r.kinds??["Note"],{read:()=>ws.get(r.id),write:data=>ws.put({...data,id:r.id})},ws.en);
          close.focus();
        };
        if(supported)details.append(button(label("アプリを開く","Open app"),()=>openEditor(true)));
        details.append(button(label("作業メモを開く","Open workspace"),()=>openEditor(false)));
        if(!supported&&r.binding==="workspace")details.append(el("small",label("  共通メモのみ","  Shared workspace only")));
      }
      const fields=[
        [t.source,r.tauri.map(s=>s.repo+(s.repo===r.ownerRepo?" ✓":"")+" / "+s.path)],
        [t.catalog,r.apk.map(a=>a.catalog+" · APK "+a.code+" · "+a.sha256.slice(0,12))],
        ["MCP",r.screens],[t.functions,r.functions],[t.actions,r.actions],
        [t.state,[r.stateTools||r.binding==="host"?t.local:t.unknown]]
      ] as const;
      for(const [key,values] of fields)if(values.length){
        const p=el("p");p.append(el("b",key+"  "),document.createTextNode(values.join(" · ")));details.append(p);
      }
      const pinned=pins.has(r.id);
      const b=button(pinned?t.unpin:t.pin,async()=>{
        if(busy)return;
        busy=true;b.disabled=true;
        let failed=false;
        try{await port.setPin({id:r.id,pinned:!pinned,expectedRevision:state.revision})}
        catch{failed=true}
        finally{busy=false}
        await refresh();
        if(failed)info.textContent=t.unavailable;
        Array.from(list.querySelectorAll("button")).find(item=>item.dataset.key===r.id)?.focus();
      });
      b.dataset.key=r.id;b.setAttribute("aria-pressed",String(pinned));
      b.setAttribute("aria-label",r.title+" · "+b.textContent);
      li.append(details,b);list.append(li);
    }
    if(limit<visible.length){
      const li=el("li");li.append(button(t.more,()=>{limit+=12;render()}));list.append(li);
    }
  }
  async function refresh(){
    const n=++generation;
    try{
      const next=await port.list();
      if(!alive||n!==generation)return;
      current=next;render();
    }catch{
      if(!alive||n!==generation)return;
      current=undefined;list.replaceChildren();filters.replaceChildren();info.textContent=t.error;
    }
  }
  search.oninput=()=>{limit=12;render()};
  void refresh();
  return ()=>{alive=false;detach?.();root.replaceChildren()};
}
