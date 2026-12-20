import type {applicationCore, SetPin} from "./core.mts";
import type {Labels} from "./labels.mts";
type View=ReturnType<ReturnType<typeof applicationCore>["list"]>;
export interface LibraryPort {list:()=>Promise<View>;setPin:(input:SetPin)=>Promise<unknown>}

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
      details.open=opened.has(r.id);
      details.ontoggle=()=>{if(details.isConnected)details.open?opened.add(r.id):opened.delete(r.id)};
      summary.append(el("small",t[r.mapping as keyof Labels]));details.append(summary,el("code",r.id));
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
  return ()=>{alive=false;root.replaceChildren()};
}
