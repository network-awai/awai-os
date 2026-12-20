// Home only observes the native decision. No access token, conversation text
// or permission is projected into the ontology or saved conversation.
export type PlannerPort={
  beginPlanner?():string;
  endPlanner?(binding:string):void;
  plannerStatus?(binding:string):string;
  reviewPlanner?(binding:string):void;
  revokePlanner?(binding:string):void;
  requestPlan?(binding:string,id:string,input:string):void;
};
export type PlannerState={
  sessionId:string;
  mode:"ask"|"active"|"revoked";
  sent:number;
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
      const raw=port!.plannerStatus!(binding);
      const match=typeof raw==="string" && /^(ask|active|revoked):(0|[1-9][0-9]{0,9})$/.exec(raw);
      if(match) return {sessionId,mode:match[1] as PlannerState["mode"],sent:Number(match[2])};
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
