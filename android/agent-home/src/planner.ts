// Home only observes the native decision. No access token, conversation text
// or permission is projected into the ontology or saved conversation.
export type PlannerPort={
  beginPlanner?():string;
  endPlanner?(binding:string):void;
  plannerStatus?(binding:string):string;
  plannerStatusWithReviews?(binding:string):string;
  reviewPlanner?(binding:string):void;
  revokePlanner?(binding:string):void;
  requestPlan?(binding:string,id:string,input:string):void;
};
export type PlannerState={
  sessionId:string;
  mode:"ask"|"active"|"revoked";
  sent:number;
  setup?:{approved:number;declined:number};
};

export function bindPlanner(port:PlannerPort|undefined,sessionId:string) {
  if(!port?.beginPlanner || !port.endPlanner || !port.plannerStatus || !port.reviewPlanner ||
     !port.revokePlanner || !port.requestPlan) return;
  let binding:string;
  try {binding=port.beginPlanner();} catch {return;}
  if(typeof binding!=="string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(binding)) return;
  let live=true;
  function status():PlannerState|undefined {
    if(!live) return;
    try {
      const extended=!!port!.plannerStatusWithReviews;
      const raw=extended?port!.plannerStatusWithReviews!(binding):port!.plannerStatus!(binding);
      const fields=typeof raw==="string"?raw.split(":"):[];
      const [mode,sent,approved,declined]=fields;
      if(fields.length===(extended?4:2) && (mode==="ask" || mode==="active" || mode==="revoked") &&
         fields.slice(1).every(n=>/^(0|[1-9][0-9]{0,9})$/.test(n) && Number(n)<=2147483647)){
        const state={sessionId,mode,sent:Number(sent)} satisfies PlannerState;
        if(!extended) return state;
        if((mode==="ask" && (sent!=="0" || approved!=="0")) ||
           ((mode==="active" || sent!=="0") && approved==="0")) throw Error("Inconsistent planner status");
        return {...state,setup:{approved:Number(approved),declined:Number(declined)}};
      }
    } catch { /* Unknown status can never enable delegated dispatch. */ }
    try {port!.revokePlanner!(binding);} catch { /* No further use. */ }
    close();
  }
  function close() {
    if(!live) return;
    live=false;
    try {port!.endPlanner!(binding);} catch { /* The next binding starts empty. */ }
  }
  return {
    sessionId,status,close,
    review() {if(live) port!.reviewPlanner!(binding);},
    revoke() {if(live) port!.revokePlanner!(binding);},
    // Failed delivery is not retried: the native handoff may already have run.
    submit(current:string,id:string,prompt:string) {
      if(!live || sessionId!==current) throw Error("Inactive conversation");
      port!.requestPlan!(binding,id,prompt);
    },
  };
}
