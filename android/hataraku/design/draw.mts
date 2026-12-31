#!/usr/bin/env node
/**
 * Draws the states of the Hataraku screen as one HTML page, with the texts and colours of `res/` (AWAI-4961). It is the
 * drawing the screen is built from. There is none in Figma.
 *
 *   node android/hataraku/design/draw.mts --out <file.html> [--only 01]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values: a } = parseArgs({ options: { out: { type: "string" }, only: { type: "string" } } });
if (!a.out) throw new Error("--out is needed");
const res = join(import.meta.dirname, "../res");
const read = (dir: string, file: string, tag: string): Record<string, string> => Object.fromEntries([...readFileSync(join(res, dir, file), "utf8").matchAll(new RegExp(`<${tag} name="(\\w+)">([^<]*)</${tag}>`, "g"))].map((m) => [m[1]!, m[2]!]));
const css = Object.entries(read("values", "colors.xml", "color")).map(([k, v]) => `--${k.replace(/_/g, "-")}:${v}`).join(";");
type Lang = "ja" | "en";
const T = { ja: read("values-ja", "strings.xml", "string"), en: read("values", "strings.xml", "string") };
const say = (l: Lang, key: string, ...args: (string | number)[]): string => { const s = T[l][key]; if (s === undefined) throw new Error(`no text ${key}`); return s.replace(/%(\d)\$[sd]/g, (_, i: string) => String(args[Number(i) - 1])).replace(/%%/g, "%"); };
const END = { ja: "2027年3月31日", en: "31 March 2027" }, MODEL = "Qwen3 · 0.6B";
type Tone = "good" | "info" | "warn" | "bad" | "off";
const chip = (t: Tone, s: string): string => `<span class="chip ${t}">${s}</span>`, button = (kind: string, s: string): string => `<span class="button ${kind}">${s}</span>`;
const banner = (t: Tone, title: string, body: string, action = ""): string => `<div class="banner ${t}"><b>${title}</b><p>${body}</p>${action}</div>`;
const frame = (name: string, l: Lang, wide: boolean, body: string, actions: string): string => `<section><h6>${name}</h6><div class="screen ${wide ? "wide" : "phone"}" id="${name.split(" ")[0]}"><header><h1>${say(l, "app_name")}<small>${say(l, "app_what")}</small></h1>${chip("warn", say(l, "test_only"))}</header><main>${body}</main><footer>${actions}</footer></div></section>`;

/** Beside every number that is made up for the drawing. It is not part of the app. */
const EX = '<i class="ex">例</i>';
const agreement = (name: string, l: Lang, o: { wide?: boolean; top?: string; off?: boolean } = {}): string => {
  const hours = `<div class="choice"><span class="radio on">${say(l, "t_when_always")}</span><span class="radio">${say(l, "t_when_night")}</span></div>`;
  const rows = ([["runs", MODEL, "640 MB"], ["when", END[l]], ["turn"], ["stop"], ["power", 54], ["whom"], ["text"], ["read"], ["earn", 10], ["wallet"], ["sent", "mailbox.awai.network"]] as (string | number)[][]).map(([k, ...v]) => `<dt>${say(l, `t_${k}`)}</dt><dd>${k === "when" ? hours : ""}${say(l, `t_${k}_v`, ...v)}</dd>`).join("");
  return frame(name, l, o.wide ?? true, `${o.top ?? ""}<h2>${say(l, "ask_title")}</h2><p>${say(l, "ask_first")}${l === "en" ? " " : ""}${say(l, "ask_lead")}</p><ul>${["idle", "stop", "income"].map((k) => `<li>${say(l, `ask_point_${k}`)}</li>`).join("")}</ul><dl>${rows}</dl>`, `<small>${say(l, "ask_pin")}</small>${button("tonal", say(l, "ask_no"))}${button(o.off ? "primary disabled" : "primary", say(l, "ask_yes"))}`);
};
const others = (name: string, l: Lang, wide = true): string => frame(name, l, wide, `<h2>${say(l, "net_title")}</h2><p>${say(l, "net_lead")}</p><dl>${[["net_key", "net_key_v"], ["net_far", "net_far_v"], ["net_limit", "net_limit_v"], ["net_fixed", "net_fixed_v"], ["t_stop", "net_stop_v"]].map(([k, v]) => `<dt>${say(l, k!)}</dt><dd>${say(l, v!)}</dd>`).join("")}</dl>${banner("warn", say(l, "net_plain"), say(l, "net_plain_body"))}`,
  `<small>${say(l, "net_pin")}</small>${button("tonal", say(l, "net_no"))}${button("primary", say(l, "net_yes"))}`);
const open = (l: Lang, key: boolean): string => `<div class="card"><div class="line"><h2>${say(l, "net_title")}</h2>${chip("good", say(l, "c_open"))}</div><p>${say(l, "b_net")}</p><p class="mono">http://192.0.2.20:18900/v1${EX}</p>${key ? `<small>${say(l, "net_key")}</small><h4 class="key">7k2m-9qfx-04wd-tz8n-c5hb-r1ej-6vpa-3gys${EX}</h4>` : ""}
  <small class="warned">${say(l, "net_plain")}<br>${say(l, "net_plain_body")}</small><div class="line">${button("tonal", say(l, "net_close"))}${key ? "" : button("text", say(l, "net_show"))}${button("text", say(l, "net_renew"))}</div></div>`;
interface Part { readonly tone: Tone; readonly chip: string; readonly body: string }
interface State { readonly own?: Part; readonly lend?: Part & { readonly act: "stop" | "again" | "look" }; readonly top?: (l: Lang) => string; readonly wide?: boolean; readonly net?: "key" | "open" }
const OWN: Part = { tone: "good", chip: "c_on", body: "b_own" }, LEND = { tone: "good", chip: "c_waiting", body: "b_ready", act: "stop" } as const;
const JOBS: readonly (readonly [string, number, string, Tone, string])[] = [["14:02", 212, "231 EN", "good", "r_done"], ["13:47", 498, "461 EN", "good", "r_done"], ["13:31", 87, "—", "off", "r_back"], ["13:20", 240, "231 EN", "good", "r_done"]];
const running = (name: string, l: Lang, o: State = {}): string => {
  const own = o.own ?? (o.net ? { ...OWN, body: "b_own_net" } : OWN), lend = o.lend ?? LEND, wide = o.wide ?? true, idle = lend.act === "look";
  const head = (title: string, q: Part): string => `<div class="line"><h2>${say(l, title)}</h2>${chip(q.tone, say(l, q.chip))}</div><p>${say(l, q.body)}</p>`;
  const number = (k: string, v: string): string => `<div><small>${say(l, k)}</small><h3>${v}</h3></div>`;
  const first = number("n_first", own.chip === "c_on" ? say(l, "n_seconds", 41) + EX : say(l, "n_none"));
  const cards = `<div class="card">${head("s_own", own)}<p class="mono">http://127.0.0.1:18900/v1</p><small>${[say(l, "d_model", MODEL), say(l, "d_cpu")].join(" · ")}</small><div class="line push">${button("tonal", say(l, "a_own_stop"))}${o.net ? "" : button("text", say(l, "net_look"))}</div></div>
  <div class="card">${head("s_lend", lend)}${idle ? "" : `<small>${[say(l, "t_when_always"), say(l, "d_until", END[l])].join(" · ")}</small>`}<div class="line push">${lend.act === "look" ? button("primary", say(l, "a_look")) : button(lend.act === "again" ? "primary" : "tonal", say(l, lend.act === "again" ? "a_again" : "a_stop")) + button("text", say(l, "a_end"))}</div></div>`;
  const jobs = `<div class="card wider"><h4>${say(l, "r_title")}${EX}</h4><table><tr>${["r_time", "r_length", "r_units", "r_state"].map((k) => `<th>${say(l, k)}</th>`).join("")}</tr>${JOBS.map(([t, n, u, , st]) => `<tr><td>${t}</td><td>${say(l, "r_tokens", n)}</td><td>${u}</td><td>${say(l, st)}</td></tr>`).join("")}</table></div>`;
  const wallet = `<div class="card"><h4>${say(l, "d_wallet")}</h4><p class="mono">0x7e5f4552091a69125d5dfcb7b8c2659029395bdf${EX}</p><small>${say(l, "d_ledger", "14:03")}${EX}</small>${button("text", say(l, "d_wallet_change"))}</div>`;
  return frame(name, l, wide, `${o.top?.(l) ?? ""}<div class="two">${cards}</div>${o.net ? open(l, o.net === "key") : ""}
  <div class="numbers">${first}${idle ? "" : number("n_jobs", `128${EX}`) + number("n_units", `29,568 EN${EX}`)}${number("n_power", say(l, "n_not_measured"))}</div>
  ${idle ? "" : `<div class="two">${jobs}${wallet}</div>`}`, button("text", say(l, "a_all")));
};
const soon = (l: Lang): string => banner("warn", say(l, "p_soon", END[l]), say(l, "p_soon_body"), button("tonal", say(l, "p_soon_again")));
const lending = (chip: string, tone: Tone, body = "b_wait"): State["lend"] => ({ tone, chip, body, act: "stop" });

const page = [
  agreement("01 agreement-ja", "ja"), agreement("02 agreement-en", "en"),
  agreement("03 no-screen-lock", "ja", { top: banner("warn", say("ja", "lock_title"), say("ja", "lock_body"), button("tonal", say("ja", "lock_open"))), off: true }),
  agreement("04 no-model", "ja", { top: banner("bad", say("ja", "p_no_model"), say("ja", "p_model_body", "Qwen3-0.6B-Q8_0.gguf"), button("tonal", say("ja", "p_model_pick"))), off: true }),
  running("05 getting-ready", "ja", { own: { tone: "info", chip: "c_starting", body: "b_starting" }, lend: lending("c_starting", "info") }),
  running("06 running-ja", "ja"), running("07 running-en", "en", { lend: { ...LEND, chip: "c_working" } }),
  running("08 lending-stopped", "ja", { lend: { tone: "off", chip: "c_paused", body: "b_paused", act: "again" } }),
  running("09 no-connection", "ja", { lend: lending("c_offline", "warn"), top: (l) => banner("warn", say(l, "p_offline"), say(l, "p_offline_body")) }),
  running("10 ledger-says-no", "ja", { lend: lending("c_attention", "bad"), top: (l) => banner("bad", say(l, "p_refused"), say(l, "p_refused_body")) }),
  running("11 disk-full", "ja", { lend: lending("c_attention", "bad"), top: (l) => banner("bad", say(l, "p_disk"), say(l, "p_disk_body")) }),
  agreement("12 agreement-phone", "ja", { wide: false }), running("13 running-phone", "ja", { wide: false }),
  running("14 own-only", "ja", { lend: { tone: "off", chip: "c_not_lending", body: "b_not_lending", act: "look" } }),
  running("15 ends-soon", "ja", { top: soon }), running("16 own-work-first", "ja", { lend: lending("c_rest", "info", "b_in_use") }),
  others("17 network-ask", "ja"), others("18 network-ask-en", "en"), running("19 network-key", "ja", { net: "key" }), running("20 network-open", "ja", { net: "open" }), others("21 network-ask-phone", "ja", false),
];
const shown = page.filter((s) => !a.only || s.includes(`<h6>${a.only}`));
if (!shown.length) throw new Error(`no screen ${a.only}`);
writeFileSync(a.out, `<!doctype html><html lang="ja"><meta charset="utf-8"><title>Hataraku</title><style>
:root{${css}}*{box-sizing:border-box;margin:0}body{background:#888;font:16px/1.5 "Noto Sans JP","Hiragino Sans",sans-serif;color:var(--text);padding:32px}
section{margin-bottom:48px}h6{font-size:14px;color:#fff;margin-bottom:8px}.screen{background:var(--background);display:flex;flex-direction:column}.wide{width:1920px;height:1080px}.phone{width:411px}
header{display:flex;align-items:center;gap:16px;padding:16px 32px}main{flex:1;width:1184px;max-width:100%;margin:0 auto;padding:16px 32px;display:flex;flex-direction:column;gap:16px}footer{display:flex;justify-content:center;align-items:center;gap:16px;padding:16px 32px;border-top:1px solid var(--border);flex-wrap:wrap}
h1{font-size:20px}h1 small{margin-left:8px;font-weight:400}ul{list-style:none;padding:0;display:flex;gap:16px}li{flex:1;font-size:20px;font-weight:600;padding:12px 16px;border-radius:12px;background:var(--surface)}h2{font-size:24px;font-weight:600}h3{font-size:24px;font-weight:600}h4{font-size:16px;font-weight:600}small{font-size:14px;color:var(--muted)}.ex{font:12px/1.4 sans-serif;margin-left:8px;padding:1px 6px;border:1px dashed var(--muted);border-radius:4px;color:var(--muted);font-weight:400;white-space:nowrap}.choice{display:flex;gap:24px;flex-wrap:wrap}.radio{display:inline-flex;align-items:center;gap:8px;min-height:32px}.radio::before{content:"";box-sizing:border-box;width:20px;height:20px;border-radius:50%;border:2px solid var(--muted)}.radio.on::before{border-color:var(--primary);background:radial-gradient(circle,var(--primary) 5px,transparent 5.5px)}table{width:100%;border-collapse:collapse}th{text-align:left;font-size:14px;font-weight:400;color:var(--muted);padding:4px 0}td{padding:10px 0;border-top:1px solid var(--border)}.push{margin-top:auto}.two .wider{flex:2}.card>.text{margin-left:-8px}.phone .line{flex-wrap:wrap}.key{font:600 20px monospace}.warned{color:var(--warning)}dl{display:grid;grid-template-columns:160px 1fr}dt,dd{padding:10px 0;border-bottom:1px solid var(--border)}dt{color:var(--muted);font-size:14px;line-height:24px}
.card{background:var(--surface);border-radius:16px;padding:24px;display:flex;flex-direction:column;gap:8px;align-items:flex-start}.two .card{flex:1;min-width:0}.line{display:flex;gap:16px;align-items:center}.numbers,.two{display:flex;gap:16px}.numbers>div{flex:1;border:1px solid var(--border);border-radius:12px;padding:16px}
.mono{overflow-wrap:anywhere}.chip{font-size:14px;padding:4px 12px;border-radius:999px;background:var(--container)}.chip.good{color:var(--good)}.chip.warn{background:var(--warning-container);color:var(--warning)}.chip.bad{background:var(--error-container);color:var(--error)}
.banner{border-radius:12px;padding:16px;display:flex;flex-direction:column;gap:8px;align-items:flex-start;background:var(--container)}.banner.warn{background:var(--warning-container)}.banner.bad{background:var(--error-container)}
.button{min-height:48px;padding:0 24px;border-radius:999px;display:inline-flex;align-items:center;font-weight:600}.primary{background:var(--primary);color:var(--on-primary)}.text{color:var(--primary);padding:0 8px}.tonal{background:var(--background);color:var(--primary);border:1px solid var(--border)}.disabled{opacity:.4}
.phone header,.phone main,.phone footer{padding:16px}.phone dl{grid-template-columns:1fr}.phone dt{border:0;padding-bottom:0}.phone dd{padding-top:0}.phone ul,.phone .numbers,.phone .two{flex-direction:column}
${a.only ? "body{padding:0}h6{display:none}section{margin:0}" : ""}
</style>${shown.join("\n")}</html>\n`);
