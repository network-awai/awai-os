// Sample the central 24 CSS px of this run's control in WebView coordinates.
// This does not attest to overlays outside the document.
export function stopReachable(button:HTMLButtonElement|null,stepId:string):boolean {
  try {
    if(!button?.isConnected || button.dataset.stepId!==stepId || button.matches(":disabled") ||
        button.closest("[hidden],[inert],[aria-hidden='true']")) return false;
    const doc=button.ownerDocument,view=doc.defaultView;
    if(!view || !button.checkVisibility({opacityProperty:true,visibilityProperty:true}) ||
        view.getComputedStyle(button).pointerEvents==="none") return false;
    const {left,top,width,height}=button.getBoundingClientRect();
    const x=left+width/2,y=top+height/2;
    const vp=view.visualViewport;
    const vx=vp?.offsetLeft??0,vy=vp?.offsetTop??0;
    const vw=vp?.width??view.innerWidth,vh=vp?.height??view.innerHeight;
    if(![width,height,x,y,vx,vy,vw,vh].every(Number.isFinite) || width<24 || height<24 ||
        x-12<vx || y-12<vy || x+12>vx+vw || y+12>vy+vh) return false;
    for(const [dx,dy] of [[0,0],[-11,-11],[-11,11],[11,-11],[11,11]]) {
      if(!button.contains(doc.elementFromPoint(x+dx,y+dy))) return false;
    }
    return true;
  } catch { return false; }
}
