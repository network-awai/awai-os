// Awai 7735HS ship decisions ontology (awai-7735hs-decisions, AWAI-4335).
//
// A question the owner has to decide (DecisionQuestion), the options for it (DecisionOption) and the plan
// tasks each option needs (PlanTask). decide.mts computes the recommendation from these objects with one
// written rule (see README "Ship decisions"): options that break a hard requirement are dropped, then the
// owner's approvals are treated as the constraint of the system (theory of constraints), then the
// expected lead time from the critical path (CPM over PERT estimates) plus expected rework decides,
// and for a reusable investment the break-even count against the forecast use decides.
//
// Every estimate carries its basis and confidence. A fact carries where it was read. Nothing here approves
// anything: the recommendation is a record for the owner, who still decides and approves each gate.
//
// Self-contained: only @osdk/maker is imported, so the Yataverse loopback server can vendor it unchanged.
import { defineCreateObjectAction, defineLink, defineModifyObjectAction, defineObject } from "@osdk/maker";

const string = { type: "string" } as const;
const timestamp = { type: "timestamp" } as const;
const integer = { type: "integer" } as const;
const double = { type: "double" } as const;
const boolean = { type: "boolean" } as const;

/** Who or what a task waits on. owner-approval is the constraint resource of the ship line. */
export const PLAN_TASK_GATES = ["none", "owner-approval", "standing-approval"] as const;
/** How a question is scored after the hard requirements: on the ship path, or as a reusable investment. */
export const DECISION_METHODS = ["toc-cpm", "break-even", "measure-first"] as const;
/** Where a question stands: open (no owner choice yet), decided (the owner chose an option), or
 * awaiting-measurement (measure-first: the ranking is provisional until the listed measurements exist). */
export const DECISION_STATUSES = ["open", "decided", "awaiting-measurement"] as const;

export const decisionQuestion = defineObject({
  apiName: "DecisionQuestion",
  displayName: "Decision Question",
  pluralDisplayName: "Decision Questions",
  description: "A decision the owner has to take, the goal it serves and the recommendation computed for it.",
  primaryKeyPropertyApiName: "questionId",
  titlePropertyApiName: "question",
  properties: {
    questionId: string,
    issueKey: string,
    question: string,
    goal: string,
    /** toc-cpm | break-even | measure-first */
    method: string,
    recommendedOptionId: string,
    /** The computed ranking, best first, as option ids joined by ">". */
    ranking: string,
    rationale: string,
    computedAt: timestamp,
    /** open | decided | awaiting-measurement */
    status: string,
    /** measure-first: the measurements the ranking still waits on, joined by ";". */
    measurementsNeeded: string,
    // the owner's choice (AWAI-4339); empty while open. The choice may differ from the recommendation.
    chosenOptionId: string,
    decidedBy: string,
    decidedAt: timestamp,
    /** Where the choice was given: a Linear issue, comment or session record. */
    decisionSource: string,
  },
});

export const decisionOption = defineObject({
  apiName: "DecisionOption",
  displayName: "Decision Option",
  pluralDisplayName: "Decision Options",
  description: "One way to answer a question: the plan tasks it needs, the requirements it breaks and its risk.",
  primaryKeyPropertyApiName: "optionId",
  titlePropertyApiName: "label",
  properties: {
    optionId: string,
    questionId: string,
    label: string,
    /** Plan task ids of this option, joined by ",". The shared tasks of the question are added by decide.mts. */
    taskIds: string,
    /** Why the option is infeasible; empty when it meets every hard requirement. */
    breaksRequirement: string,
    failureProbability: double,
    reworkHours: double,
    /** break-even only: hours to build once, and hours per use after that. */
    fixedHours: double,
    perUseHours: double,
    /** Why the option is or is not taken, and anything a later comparison needs. */
    note: string,
    // computed by decide.mts
    feasible: boolean,
    ownerApprovals: integer,
    criticalPathHours: double,
    expectedLeadTimeHours: double,
    expectedCostHours: double,
    rank: integer,
  },
});

export const planTask = defineObject({
  apiName: "PlanTask",
  displayName: "Plan Task",
  pluralDisplayName: "Plan Tasks",
  description: "A task of a plan with a three-point estimate (PERT), what it waits on and what it needs first.",
  primaryKeyPropertyApiName: "taskId",
  titlePropertyApiName: "title",
  properties: {
    taskId: string,
    questionId: string,
    title: string,
    issueKey: string,
    /** none | owner-approval | standing-approval */
    gate: string,
    optimisticHours: double,
    likelyHours: double,
    pessimisticHours: double,
    /** Task ids this one needs first, joined by ",". */
    dependsOn: string,
    estimateBasis: string,
    /** low | medium | high */
    confidence: string,
  },
});

function link(
  apiName: string,
  one: ReturnType<typeof defineObject>,
  manyName: string,
  many: ReturnType<typeof defineObject>,
  oneName: string,
  foreignKey: string,
) {
  return defineLink({
    apiName,
    one: { object: one, metadata: { apiName: manyName, displayName: manyName, pluralDisplayName: manyName, visibility: "NORMAL" } },
    toMany: { object: many, metadata: { apiName: oneName, displayName: oneName, pluralDisplayName: oneName, visibility: "NORMAL" } },
    manyForeignKeyProperty: foreignKey,
  } as never);
}

export const questionOptions = link("decision-question-options", decisionQuestion, "options", decisionOption, "question", "questionId");
export const questionTasks = link("decision-question-tasks", decisionQuestion, "tasks", planTask, "question", "questionId");

export const recordDecisionQuestion = defineCreateObjectAction({
  objectType: decisionQuestion,
  apiName: "record-decision-question",
  displayName: "Record Decision Question",
  description: "Record a decision the owner has to take and the goal it serves.",
  primaryKeyOption: "userInput",
});

export const recordDecisionOption = defineCreateObjectAction({
  objectType: decisionOption,
  apiName: "record-decision-option",
  displayName: "Record Decision Option",
  description: "Record one option of a question with its plan tasks, broken requirements and risk.",
  primaryKeyOption: "userInput",
});

export const recordPlanTask = defineCreateObjectAction({
  objectType: planTask,
  apiName: "record-plan-task",
  displayName: "Record Plan Task",
  description: "Record a plan task with its three-point estimate, its gate and its basis.",
  primaryKeyOption: "userInput",
});

export const recordOptionScore = defineModifyObjectAction({
  objectType: decisionOption,
  apiName: "record-option-score",
  displayName: "Record Option Score",
  description: "Record what decide.mts computed for an option: feasibility, owner approvals, lead time, cost and rank.",
});

export const recordRecommendation = defineModifyObjectAction({
  objectType: decisionQuestion,
  apiName: "record-recommendation",
  displayName: "Record Recommendation",
  description: "Record the option decide.mts recommends, the ranking and the rationale. The owner still decides.",
});

export const recordOwnerChoice = defineModifyObjectAction({
  objectType: decisionQuestion,
  apiName: "record-owner-choice",
  displayName: "Record Owner Choice",
  description: "Record the option the owner chose, who chose it, when and where. The other options stay on record for comparison.",
});
