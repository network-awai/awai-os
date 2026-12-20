// AWAI-4534. An evaluation is tied to one surface and environment. Evidence is
// append-only by observation ID. Desktop docs and CLI discovery cannot pass VM acceptance.
import { defineLink, defineObject } from "@osdk/maker";
const text = { type:"string" } as const;
const integer = { type:"integer" } as const;
export const scenario = defineObject({
  apiName:"AgentOsScenario", displayName:"Agent OS scenario", pluralDisplayName:"Agent OS scenarios",
  description:"One repeatable task, its start condition, user intent, observable postcondition and stopping condition.",
  primaryKeyPropertyApiName:"scenarioId", titlePropertyApiName:"title",
  properties:{scenarioId:text,title:text,precondition:text,intent:text,postcondition:text,stopCondition:text}
});
export const observation = defineObject({
  apiName:"AgentOsObservation", displayName:"Agent OS observation", pluralDisplayName:"Agent OS observations",
  description:"Observed evidence for a product and environment. Missing data is not failure. Never store chat contents or credentials.",
  primaryKeyPropertyApiName:"observationId",titlePropertyApiName:"product",
  properties:{observationId:text,scenarioId:text,product:text,environment:text,revision:text,kind:text,
    outcome:text,evidence:text,observedAt:{type:"timestamp"},latencyMs:{...integer,nullable:true}}
});
export const evidence = defineLink({
  apiName:"scenario-observations",
  one:{object:scenario,metadata:{apiName:"observations"}},
  toMany:{object:observation,metadata:{apiName:"scenario"}},manyForeignKeyProperty:"scenarioId"
});

export const interaction = defineObject({
  apiName:"AgentOsInteraction",displayName:"Agent OS interaction",pluralDisplayName:"Agent OS interactions",
  description:"One ordered request and observed result. Use a trial-local session alias. Exclude prompts, screen data and credentials.",
  primaryKeyPropertyApiName:"interactionId",titlePropertyApiName:"operation",
  properties:{interactionId:text,observationId:text,sessionAlias:text,ordinal:integer,revision:text,
    operation:text,route:text,modelChecks:integer,actionChecks:integer,result:text,evidence:text}
});
export const sequence = defineLink({
  apiName:"observation-interactions",
  one:{object:observation,metadata:{apiName:"interactions"}},
  toMany:{object:interaction,metadata:{apiName:"observation"}},manyForeignKeyProperty:"observationId"
});

export const evaluation = defineObject({
  apiName:"AgentOsEvaluation",displayName:"Agent OS evaluation",pluralDisplayName:"Agent OS evaluations",
  description:"One task for one product, revision, environment and measurement kind. Unknown means no matching measurement. References do not establish outcomes.",
  primaryKeyPropertyApiName:"evaluationId",titlePropertyApiName:"outcome",
  properties:{evaluationId:text,scenarioId:text,product:text,revision:text,environment:text,kind:text,
    outcome:text,observationId:{...text,nullable:true},observationCount:integer}
});
export const evaluatedScenario = defineLink({
  apiName:"scenario-evaluations",
  one:{object:scenario,metadata:{apiName:"evaluations"}},
  toMany:{object:evaluation,metadata:{apiName:"scenario"}},manyForeignKeyProperty:"scenarioId"
});
export const evaluationSource = defineLink({
  apiName:"evaluation-observation",
  one:{object:observation,metadata:{apiName:"evaluations"}},
  toMany:{object:evaluation,metadata:{apiName:"observation"}},manyForeignKeyProperty:"observationId"
});
