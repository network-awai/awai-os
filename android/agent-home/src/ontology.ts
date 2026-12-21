// Runtime object type definitions for the Awai Home ontology (home-ontology.mts), in the shape
// @osdk/generator emits. @osdk/client reads only these fields at runtime and loads the rest of the
// metadata from the engine (src/engine.ts).
import type { ObjectTypeDefinition } from "@osdk/api";
import { HOME_ONTOLOGY_RID } from "./engine.ts";

const $osdkMetadata = { extraUserAgent: "@awai/home-sdk/1" };

function def(apiName: string, primaryKeyApiName: string): ObjectTypeDefinition {
  return {
    type: "object",
    apiName,
    osdkMetadata: $osdkMetadata,
    primaryKeyApiName,
    primaryKeyType: "string",
    internalDoNotUseMetadata: { rid: `ri.${apiName}` },
  } as unknown as ObjectTypeDefinition;
}

export const HomeAgent = def("HomeAgent", "agentId");
export const HomeApp = def("HomeApp", "appId");
export const HomeDevice = def("HomeDevice", "deviceId");
export const HomeAgendaEvent = def("HomeAgendaEvent", "eventId");
export { HOME_ONTOLOGY_RID };
export const HomeToolProposal = def("HomeToolProposal", "stepId");
export const HomeAppTool = def("HomeAppTool", "toolId");
export const HomePage = def("HomePage", "pageId");
export const HomeSavedSearchHit = def("HomeSavedSearchHit","hitId");
export const HomeSearchHit = def("HomeSearchHit","hitId");
export const HomeSession = def("HomeSession", "sessionId");
export const HomeSessionFork = def("HomeSessionFork", "sessionId");
export const HomeSessionResource = def("HomeSessionResource", "resourceId");
export const HomeRecentMessage = def("HomeRecentMessage","messageId");
export const HomeSessionStep = def("HomeSessionStep", "stepId");
export const HomeSessionCapability = def("HomeSessionCapability", "capabilityId");
export const HomeSavedSession = def("HomeSavedSession", "savedId");
export const HomeLauncherWatch = def("HomeLauncherWatch", "watchId");
export const HomeWebSource = def("HomeWebSource", "service");
export const HomeLaunchObservation = def("HomeLaunchObservation", "stepId");
export const HomeScreenSequence = def("HomeScreenSequence", "stepId");
export const HomeScreenMovement = def("HomeScreenMovement", "movementId");
export const HomeScreenEffect = def("HomeScreenEffect", "stepId");
export const HomeContextUse = def("HomeContextUse", "useId");
export const HomePlannerMandate = def("HomePlannerMandate", "sessionId");
export const HomeReviewSummary = def("HomeReviewSummary", "sessionId");
export const HomeInferenceRoute = def("HomeInferenceRoute", "sessionId");

export const HomeInferenceResult = def("HomeInferenceResult", "stepId");
export const HomeQuestionEdit = def("HomeQuestionEdit", "stepId");

export const HomePageNote = def("HomePageNote", "stepId");
export const HomePageReference = def("HomePageReference", "referenceId");
export const HomeForegroundChange = def("HomeForegroundChange", "resourceId");
export const HomeAgendaReview = def("HomeAgendaReview", "sourceId");
export const HomeActionPlan = def("HomeActionPlan","planId");
export const HomeSourceAction = def("HomeSourceAction","stepId");
export const HomeMemoOrigin = def("HomeMemoOrigin","fileId");
export const HomeSourceRevision = def("HomeSourceRevision","browserId");
export const HomeBrowserTarget = def("HomeBrowserTarget","browserId");
export const HomeAppTarget = def("HomeAppTarget","resourceId");
