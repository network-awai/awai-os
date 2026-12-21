// Chosei's on-device ontology runtime: osdk/ (ontology.json, domain rules, Functions) behind the
// generated OSDK client. See src/awai-osdk/engine.ts. Nothing leaves the device.
import ir from "../../osdk/ontology.json";
import metadata from "../../osdk/ontology-metadata.json";
import { createOntologyStore, runQuery } from "../../osdk/ontology-runtime.mts";
import { RULES } from "../../osdk/domain-rules.mts";
import { QUERY_TYPES } from "../../osdk/functions.mts";
import { ONTOLOGY_API_NAME, ONTOLOGY_RID } from "../../osdk/oac-contract.mts";
import { LocalOntologyEngine, type EngineConfig } from "./awai-osdk/engine.js";
import { describeError } from "./errors.js";

export const STORAGE_KEY = "network.awai.chosei:ontology-journal";
/** The person using Chosei on this device: an opaque handle, and their renrakusaki Person id. */
export const ME = "watashi";
export const MY_PERSON_ID = "person-watashi";

export function createChoseiEngine(opts: { storage?: EngineConfig["storage"]; now?: () => Date } = {}) {
  return new LocalOntologyEngine({
    ontologyRid: ONTOLOGY_RID,
    ontologyApiName: ONTOLOGY_API_NAME,
    displayName: "調整",
    metadata: metadata as unknown as EngineConfig["metadata"],
    ir: ir as unknown as EngineConfig["ir"],
    createStore: () => createOntologyStore(ir as never, RULES) as unknown as ReturnType<EngineConfig["createStore"]>,
    queries: QUERY_TYPES as unknown as EngineConfig["queries"],
    runQuery: runQuery as unknown as EngineConfig["runQuery"],
    storageKey: STORAGE_KEY,
    storage: opts.storage,
    now: opts.now,
    describeError,
  });
}
