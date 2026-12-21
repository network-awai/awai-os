// Ongaku's on-device ontology runtime: osdk/ (ontology.json, domain rules, Functions) behind the
// generated OSDK client. See src/awai-osdk/engine.ts.
import ir from "../../osdk/ontology.json" with { type: "json" };
import metadata from "../../osdk/ontology-metadata.json" with { type: "json" };
import { createOntologyStore, runQuery } from "../../osdk/ontology-runtime.mts";
import { RULES } from "../../osdk/domain-rules.mts";
import { QUERY_TYPES } from "../../osdk/functions.mts";
import { ONTOLOGY_API_NAME, ONTOLOGY_RID } from "../../osdk/constants.mts";
import { LocalOntologyEngine, type EngineConfig } from "./awai-osdk/engine.ts";
import { describeError } from "./errors.ts";

export const STORAGE_KEY = "network.awai.ongaku:ontology-journal";
/** The person using Ongaku on this device (an opaque handle). */
export const ME = "watashi";

export function createOngakuEngine(opts: { storage?: EngineConfig["storage"]; now?: () => Date } = {}) {
  return new LocalOntologyEngine({
    ontologyRid: ONTOLOGY_RID,
    ontologyApiName: ONTOLOGY_API_NAME,
    displayName: "音楽",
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
export const DEVICE = "this-device";
