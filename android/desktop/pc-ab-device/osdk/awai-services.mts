// Awai Services rules (AWAI-4337). Pure functions: no network, no device, no clock of their own.
//
//   node awai-services.mts check                 # the module table and the measured nodes are complete
//   node awai-services.mts transports <a> <b>    # which transports these two units can use, best first
//   node awai-services.mts objects               # OSDK rows (awai-services-ontology.mts)
//
// Everything fails closed: what was not measured is not available, and a refusal says why.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { decide, type Decisions } from "./decide.mts";

export type Capability = "lan" | "ble" | "wifiDirect" | "wifiAware" | "screen" | "mic" | "speaker";
export type MeshNode = { nodeId: string; issueKey: string; source: string; measuredAt: string; capabilities: Partial<Record<Capability, boolean>> };
export type ServiceModule = {
  moduleId: string; issueKey: string; replaces: string; aidl: string; recipient: string; dataCategories: string[];
  consent: "each-operation" | "none-leaves-device"; defaultState: "off" | "local-only"; version: string;
};
export type Doc = { schema: string; issueKey: string; modules: ServiceModule[]; nodes: MeshNode[] };

/** What each unit needs for a transport. Ids are the options of q-proximity in decisions-7735hs.json. */
const NEEDS: Record<string, Capability[]> = {
  "prox-qr": ["screen"], "prox-mdns-lan": ["lan"], "prox-ble": ["ble"],
  "prox-wifi-direct": ["wifiDirect"], "prox-wifi-aware": ["wifiAware"], "prox-ultrasound": ["mic", "speaker"],
};
/** These carry a code or a nonce only. They never count as the path the pairing data travels on. */
export const SIDE_CHANNELS = ["prox-qr", "prox-ultrasound"];

export type Transport = { transport: string; role: "data" | "side-channel"; state: "available" | "unavailable" | "unmeasured"; missing: string[] };

/** The order comes from decide.mts (q-proximity); this only removes what the two units cannot do or never measured. */
export function transports(a: MeshNode, b: MeshNode, decisions: Decisions): Transport[] {
  const q = decide(decisions).find((r) => r.questionId === "q-proximity");
  if (!q) throw new Error("q-proximity is not in the decision data");
  return q.ranking.filter((s) => s.feasible && NEEDS[s.optionId]).map(({ optionId }) => {
    const seen = [a, b].flatMap((n) => NEEDS[optionId].map((c) => ({ at: `${n.nodeId}.${c}`, value: n.capabilities[c] })));
    const absent = seen.filter((s) => s.value === false), unknown = seen.filter((s) => s.value === undefined);
    const state = absent.length ? "unavailable" : unknown.length ? "unmeasured" : "available";
    return { transport: optionId, role: SIDE_CHANNELS.includes(optionId) ? "side-channel" : "data", state, missing: (absent.length ? absent : unknown).map((s) => s.at) } as Transport;
  });
}

export type Pairing = {
  transport: string; nonce: string; openedAt: number; expiresAt: number;
  approvedByA: boolean; approvedByB: boolean; codeA: string; codeB: string; signatureAValid: boolean; signatureBValid: boolean;
};
export const MAX_SESSION_MS = 120_000; // nearby-device-pairing-design-20261117.md, owner decision 2026-11-17

/** Empty = both units may store the MeshLink. Any reason = the session is dropped and nothing is sent. */
export function pairingRefusals(p: Pairing, now: number, usedNonces: ReadonlySet<string>, usable: Transport[]): string[] {
  const r: string[] = [];
  if (!usable.some((t) => t.transport === p.transport && t.state === "available" && t.role === "data")) r.push("transport-not-available");
  if (!/^[a-f0-9]{32,}$/.test(p.nonce)) r.push("nonce-too-short");
  if (usedNonces.has(p.nonce)) r.push("nonce-replayed");
  if (!(p.openedAt <= now && now < p.expiresAt)) r.push("expired");
  if (!(p.expiresAt - p.openedAt <= MAX_SESSION_MS)) r.push("window-too-long");
  if (!p.approvedByA || !p.approvedByB) r.push("not-approved-on-both");
  if (!/^\d{6}$/.test(p.codeA) || p.codeA !== p.codeB) r.push("code-mismatch");
  if (!p.signatureAValid || !p.signatureBValid) r.push("signature-invalid");
  return r;
}

export type Attestation = { chainValid: boolean; rootSha256: string; challenge: string; verifiedBootState: string; deviceLocked: boolean; verifiedBootKeySha256: string; securityLevel: string };
export type AttestationPolicy = { rootSha256s: string[]; bootKeySha256s: string[]; challenge: string };

/** The verifier is the peer. The report must answer this peer's own challenge, so a copied report is refused. */
export function attestationRefusals(a: Attestation, p: AttestationPolicy): string[] {
  const r: string[] = [];
  if (!a.chainValid || !p.rootSha256s.includes(a.rootSha256)) r.push("unknown-root");
  if (!p.challenge || a.challenge !== p.challenge) r.push("challenge-mismatch");
  if (a.verifiedBootState !== "Verified") r.push("boot-not-verified");
  if (a.deviceLocked !== true) r.push("bootloader-unlocked");
  if (!p.bootKeySha256s.includes(a.verifiedBootKeySha256)) r.push("not-an-awai-image");
  if (!["TrustedEnvironment", "StrongBox"].includes(a.securityLevel)) r.push("software-key");
  return r;
}

/** Push and remote location: a connection exists only to an endpoint the user chose and the descriptor declares. */
export function endpointRefusals(e: { origin: string | null; chosenByUser: boolean; declared: string[]; consented: boolean }): string[] {
  const r: string[] = [];
  if (!e.origin) return ["no-endpoint-chosen"];
  let u: URL | undefined; try { u = new URL(e.origin); } catch { /* reported below */ }
  if (!u || u.protocol !== "https:" || u.origin !== e.origin) r.push("not-an-https-origin");
  if (!e.chosenByUser) r.push("not-chosen-by-user");
  if (!e.declared.includes(e.origin)) r.push("not-declared");
  if (!e.consented) r.push("no-consent");
  return r;
}

export function check(doc: Doc): string[] {
  const e: string[] = [], ids = new Set<string>();
  for (const m of doc.modules) {
    if (ids.has(m.moduleId)) e.push(`${m.moduleId}: listed twice`);
    ids.add(m.moduleId);
    if (!/^AWAI-\d+$/.test(m.issueKey) || !m.replaces || !/^network\.awai\.services\.I[A-Z]\w+$/.test(m.aidl)) e.push(`${m.moduleId}: needs an issue, the API it replaces and an AIDL interface`);
    const leaves = m.dataCategories.length > 0;
    if (leaves !== (m.consent === "each-operation")) e.push(`${m.moduleId}: data that leaves the device needs each-operation consent, and only that`);
    if (leaves && (m.defaultState !== "off" || !m.recipient)) e.push(`${m.moduleId}: must be off by default and name the recipient`);
    if (/google|firebase|gstatic/i.test(m.recipient)) e.push(`${m.moduleId}: Google is not a recipient`);
  }
  for (const n of doc.nodes) if (!n.source || Number.isNaN(Date.parse(n.measuredAt))) e.push(`${n.nodeId}: needs a source and a time`);
  return e;
}

export const objects = (doc: Doc) => ({
  ServiceModule: doc.modules.map((m) => ({ ...m, dataCategories: m.dataCategories.join(", ") })),
  MeshNode: doc.nodes.map(({ capabilities, ...n }) => ({ ...n, ...capabilities })),
});

const read = <T,>(name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8")) as T;
export const load = () => ({ doc: read<Doc>("./awai-services.json"), decisions: read<Decisions>("./decisions-7735hs.json") });

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { doc, decisions } = load();
  const [cmd = "check", x, y] = process.argv.slice(2);
  const node = (id?: string) => { const n = doc.nodes.find((d) => d.nodeId === id); if (!n) throw new Error(`no measured node ${id}; known: ${doc.nodes.map((d) => d.nodeId).join(", ")}`); return n; };
  if (cmd === "check") { const e = check(doc); console.log(e.length ? e.join("\n") : "ok"); process.exitCode = e.length ? 1 : 0; }
  else if (cmd === "transports") console.log(JSON.stringify(transports(node(x), node(y), decisions), null, 1));
  else if (cmd === "objects") console.log(JSON.stringify(objects(doc), null, 1));
  else { console.error("use check | transports <a> <b> | objects"); process.exitCode = 2; }
}
