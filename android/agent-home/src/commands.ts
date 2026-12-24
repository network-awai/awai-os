// The guide and the planner recognise requests in Japanese, and the native review compares the Japanese prompts
// built from them exactly. In English, Home accepts only the fixed sentences below: each is the English text of a
// "command." message, matched as a whole, and becomes the Japanese text of the same message. Everything else is
// passed on unchanged, and the usual checks and confirmations still apply to the result.
import {lang,msg,tables,type Key,type Params} from "./messages.ts";

const aliases=["command.thisApp","command.sourceApp"] as const satisfies readonly Key[];
const keys=(Object.keys(tables.en) as Key[]).filter(key=>key.startsWith("command.") && !(aliases as readonly Key[]).includes(key));
const escape=(text:string)=>text.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
const patterns=keys.map(key=>({key,pattern:new RegExp("^"+(tables.en[key] as string).split(/(\{\w+\})/).map(part=>
  part==="{app}" ? "(?<app>.+?)" : part==="{count}" ? "(?<count>[0-9]{1,2})" : part==="{page}" ? "(?<page>[0-9]{1,2})" :
  escape(part).replace(/times$/,"times?")).join("")+((tables.en[key] as string).endsWith("{app}")?"$":"[.?!]?$"),"iu")}));

const fill=(text:string,params:Params)=>text.replace(/\{(\w+)\}/g,(slot,name)=>Object.hasOwn(params,name)?String(params[name]):slot);
// "このアプリ" and "元のアプリ" are read together with the particle that follows them.
function japanese(key:Key,params:Params) {
  const alias=aliases.map(name=>tables.ja[name] as string).find(name=>name===params.app);
  const text=fill(tables.ja[key] as string,params);
  return alias ? text.replace(alias+" ",()=>alias) : text;
}

/** An example or request in the current language. Pass an app label, or thisApp()/sourceAppName(). */
export const command=(key:Key,params:Params={})=>lang()==="ja" ? japanese(key,params) : msg(key,params);
export const thisApp=()=>msg("command.thisApp");
export const sourceAppName=()=>msg("command.sourceApp");

export function toCommand(input:string):string {
  if (lang()!=="en") return input;
  const text=input.trim();
  if (text.length>300 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)) return input;
  for (const {key,pattern} of patterns) {
    const found=pattern.exec(text);
    if (!found) continue;
    const {app,...rest}=found.groups??{};
    const alias=app===undefined ? undefined : aliases.find(name=>(tables.en[name] as string)===app.toLowerCase());
    return japanese(key,{...rest,...(app===undefined?{}:{app:alias ? tables.ja[alias] as string : app})});
  }
  return input;
}
