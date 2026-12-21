import { createClient } from "@osdk/client";
import {
  $ontologyRid, $Actions, AuditRecord, ConsultationDraft, PublicGuidanceResource,
} from "../sdk/index.ts";
import { SOUDAN_BINDING } from "../sdk/binding.ts";
import { ACTIONS, ONTOLOGY_RID, resolveOntology, VIRTUAL_ORIGIN } from "./ontology-contract.ts";
import { createInProcessFetch, type ActionName, type ObjectName, type Row } from "./in-process.ts";
import { createSemanticStore } from "./semantic.ts";
import { assembleMemo, draftProblems } from "./model.ts";
import { translator } from "./messages.ts";
import { DEFAULT_INFERENCE_CONFIG, OFFICIAL_ROUTE_KEYS } from "./inference.ts";

type SemanticStore = ReturnType<typeof createSemanticStore>;
type Invocation = Parameters<SemanticStore["execute"]>;
type Result = Awaited<ReturnType<SemanticStore["execute"]>>;
type ParametersMap = Record<string, string | number | { $primaryKey: string; $apiName: string }>;
type ApplyClient = (definition: typeof $Actions[keyof typeof $Actions]) => {
  applyAction(values: ParametersMap): Promise<unknown>;
};

const actionDefinitions = {
  "update-draft": $Actions.updateDraft,
  "add-timeline-event": $Actions.addTimelineEvent,
  "remove-timeline-event": $Actions.removeTimelineEvent,
  "add-evidence-item": $Actions.addEvidenceItem,
  "attach-evidence-hash": $Actions.attachEvidenceHash,
  "set-recipient": $Actions.setRecipient,
  "assemble-memo": $Actions.assembleMemo,
  "send-consultation-memo": $Actions.sendConsultationMemo,
  "clear-draft": $Actions.clearDraft,
  "assist-text-organization": $Actions.assistTextOrganization,
};
const actionByOperation = new Map(Object.entries(ACTIONS).map(([key, value]) => [value as string, key as ActionName]));
const str = (value: unknown) => typeof value === "string" ? value : "";

function rowsFor(store: SemanticStore, t: ReturnType<typeof translator>, name: ObjectName): Row[] {
  const state = store.getState();
  if (name === "PublicGuidanceResource") {
    const publicUrls = [
      "https://www.moj.go.jp/JINKEN/jinken20.html",
      "https://ihaho.jp/",
      "https://www.npa.go.jp/bureau/cyber/soudan.html",
    ];
    return OFFICIAL_ROUTE_KEYS.slice(3).map((key, index) => ({
      id: `guidance-${index + 4}`, title: t(key), url: publicUrls[index],
    }));
  }
  if (name === "AuditRecord") {
    return state.audit.map(entry => ({
      id: entry.id, draftId: entry.draftId ?? "", actorKind: entry.actor.kind,
      operation: entry.op, occurredAt: entry.timestamp, outcome: entry.outcome,
      targetKind: entry.targetKind, gateName: entry.gateName ?? "",
    }));
  }
  return state.drafts.flatMap(({ id, title, draft }): Row[] => {
    if (name === "ConsultationDraft") {
      return [{ id, title, jurisdiction: draft.jurisdiction, category: draft.category, summary: draft.summary, questions: draft.wish }];
    }
    if (name === "TimelineEvent") {
      return draft.timeline.map((event, index) => ({
        id: `${id}-timeline-${index}`, draftId: id, when: event.date, description: event.event,
      }));
    }
    if (name === "EvidenceItem") {
      return draft.evidence.map((item, index) => ({
        id: `${id}-evidence-${index}`, draftId: id, sourceUrl: item.url, observedAt: item.postedAt,
        label: item.authorName, fileName: item.shotName, byteSize: item.shotSize, sha256: item.sha256,
      }));
    }
    if (name === "RecipientLawyer") {
      const { name, office, contact } = draft.recipient;
      return [name, office, contact].some(Boolean)
        ? [{ id: `${id}-recipient`, draftId: id, name, office, contact }]
        : [];
    }
    return draftProblems(draft).length ? [] : [{ id: `${id}-memo`, draftId: id, text: assembleMemo(draft, t).text }];
  });
}

function reference($apiName: string, $primaryKey: string) {
  return { $apiName, $primaryKey };
}

function actionInputs(action: ActionName, id: string, params: Record<string, unknown>): ParametersMap {
  const draft = reference("ConsultationDraft", id);
  switch (action) {
    case "update-draft": {
      const patch = params.patch as Record<string, unknown> | undefined;
      const values = { title: params.title, jurisdiction: patch?.jurisdiction, category: patch?.category, summary: patch?.summary, questions: patch?.wish };
      return { objectToModifyParameter: draft, ...Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === "string")) };
    }
    case "add-timeline-event":
      return { id: `${id}-timeline-new`, draftId: id, when: str(params.date), description: str(params.event) };
    case "remove-timeline-event":
      return { objectToDeleteParameter: reference("TimelineEvent", `${id}-timeline-${params.index}`) };
    case "add-evidence-item": {
      const row = params.row as Record<string, unknown> | undefined;
      return { id: `${id}-evidence-new`, draftId: id, sourceUrl: str(row?.url), observedAt: str(row?.postedAt), label: str(row?.authorName) };
    }
    case "attach-evidence-hash":
      return {
        objectToModifyParameter: reference("EvidenceItem", `${id}-evidence-${params.index}`),
        sha256: str(params.sha256), fileName: str(params.shotName),
        ...(typeof params.shotSize === "number" && Number.isSafeInteger(params.shotSize) ? { byteSize: params.shotSize } : {}),
      };
    case "set-recipient":
      return { id: `${id}-recipient`, draftId: id, name: str(params.name), office: str(params.office), contact: str(params.contact) };
    case "send-consultation-memo":
      return { objectToModifyParameter: reference("ConsultationMemo", `${id}-memo`) };
    case "clear-draft":
      return { objectToDeleteParameter: draft };
    default:
      return { objectToModifyParameter: draft };
  }
}

export function createSoudanSdkStore(options: Parameters<typeof createSemanticStore>[0] = {}) {
  resolveOntology([SOUDAN_BINDING], SOUDAN_BINDING, SOUDAN_BINDING.digest);
  if ($ontologyRid !== ONTOLOGY_RID) throw Error("soudan-generated-rid-mismatch");
  // Keep unqualified external inference disabled even if a caller supplies a route.
  const domain = createSemanticStore({ ...options, inferenceConfig: DEFAULT_INFERENCE_CONFIG });
  const t = translator(options.locale ?? "ja");
  let transaction: {
    name: ActionName; used: boolean; parameters: Record<string, string | number>; run: () => Promise<Result>; result?: Result;
  } | undefined;
  const inProcessFetch = createInProcessFetch(name => rowsFor(domain, t, name), async (name, parameters, validateOnly) => {
    const current = transaction;
    if (!current || current.name !== name || current.used ||
        Object.keys(parameters).length !== Object.keys(current.parameters).length ||
        Object.entries(current.parameters).some(([key, value]) => parameters[key] !== value)) return false;
    if (validateOnly) return true;
    current.used = true;
    current.result = await current.run();
    return current.result.ok;
  });
  // The SDK expects a token callback. The constant is a local marker with no authentication authority.
  const client = createClient(VIRTUAL_ORIGIN, ONTOLOGY_RID, async () => "soudan-local", {
    UNSTABLE_DO_NOT_USE_BRANCH: null,
  }, inProcessFetch);
  const applyClient = client as unknown as ApplyClient;
  let tail = Promise.resolve();

  function execute(...[operation, params, context]: Invocation): Promise<Result> {
    const args = structuredClone(params ?? {}) as Record<string, unknown>;
    const actor = { kind: context?.actor?.kind === "agent" ? "agent" : "human" };
    const run = tail.then(async () => {
      if (operation === "soudan.inference.organize") args.config = DEFAULT_INFERENCE_CONFIG;
      const action = actionByOperation.get(operation);
      if (!action) return domain.execute(operation, args, { actor });
      const id = typeof args.id === "string" ? args.id : domain.getActiveDraft()?.id;
      if (!id) return domain.execute(operation, args, { actor });
      const inputs = actionInputs(action, id, args);
      const current: NonNullable<typeof transaction> = {
        name: action, used: false,
        parameters: Object.fromEntries(Object.entries(inputs).map(([key, value]) => [key, typeof value === "object" ? value.$primaryKey : value])),
        run: () => domain.execute(operation, args, { actor }),
      };
      transaction = current;
      try {
        await applyClient(actionDefinitions[action]).applyAction(inputs);
      } catch {
        if (!current.result) {
          return { ok: false, error: "local-action-refused", state: "governor.blocked", disclaimer: t("disclaimer.fixed") } as Result;
        }
      } finally {
        transaction = undefined;
      }
      if (!current.result) throw Error("soudan-action-no-result");
      return current.result;
    });
    tail = run.then(() => {}, () => {});
    return run;
  }

  return Object.freeze({
    ...domain, execute,
    listDrafts: () => client(ConsultationDraft).fetchPage({ $pageSize: 100 }),
    listGuidance: () => client(PublicGuidanceResource).fetchPage({ $pageSize: 100 }),
    listAudit: () => client(AuditRecord).fetchPage({ $pageSize: 100 }),
    async linkedDraft(id: string) {
      const page = await client(ConsultationDraft).fetchPage({ $pageSize: 100 });
      const draft = page.data.find(item => item.$primaryKey === id);
      if (!draft) throw Error("draft-not-found");
      const [timeline, evidence, recipient, memo, audit] = await Promise.all([
        draft.$link.timelineEvents.fetchPage({ $pageSize: 100 }),
        draft.$link.evidenceItems.fetchPage({ $pageSize: 100 }),
        draft.$link.recipientLawyers.fetchPage({ $pageSize: 100 }),
        draft.$link.consultationMemos.fetchPage({ $pageSize: 100 }),
        draft.$link.auditRecords.fetchPage({ $pageSize: 100 }),
      ]);
      return { draft, timeline: timeline.data, evidence: evidence.data, recipient: recipient.data, memo: memo.data, audit: audit.data };
    },
  });
}
