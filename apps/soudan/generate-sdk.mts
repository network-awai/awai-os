import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateClientSdkVersionTwoPointZero } from "@osdk/generator";
import { OntologyIrToFullMetadataConverter } from "@osdk/generator-converters.ontologyir";
import { ACTIONS, APP_SCOPE, DRAFT_LINKS, OBJECT_TYPES, ONTOLOGY_RID } from "./src/ontology-contract.ts";

type OntologyIr = Parameters<typeof OntologyIrToFullMetadataConverter.getFullMetadataFromIr>[0];
const root = fileURLToPath(new URL("./", import.meta.url));
const bytes = await readFile(join(root, "ontology.json"));
const { ontology } = JSON.parse(bytes.toString()) as { ontology: OntologyIr };

function exactNames(actual: object, expected: readonly string[], kind: string) {
  if (Object.keys(actual).sort().join("\n") !== [...expected].sort().join("\n")) {
    throw Error(`Unrecognized Soudan maker IR ${kind}`);
  }
}

exactNames(ontology.objectTypes, OBJECT_TYPES, "object types");
exactNames(ontology.linkTypes, Object.keys(DRAFT_LINKS), "link types");
exactNames(ontology.actionTypes, Object.keys(ACTIONS), "action types");
exactNames(ontology.interfaceTypes, [], "interface types");
exactNames(ontology.sharedPropertyTypes, [], "shared properties");
for (const [name, item] of Object.entries(ontology.objectTypes)) {
  if (item.objectType.apiName !== name || item.objectType.primaryKeys.join() !== "id" ||
      item.objectType.propertyTypes.id?.type.type !== "string") {
    throw Error(`Unsupported Soudan object: ${name}`);
  }
}
for (const [name, [apiName, target]] of Object.entries(DRAFT_LINKS)) {
  const definition = ontology.linkTypes[name].linkType.definition;
  if (definition.type !== "oneToMany") throw Error(`Unsupported Soudan link: ${name}`);
  const link = definition.oneToMany;
  const [key, ...others] = link.oneSidePrimaryKeyToManySidePropertyMapping;
  if (link.objectTypeRidOneSide !== "ConsultationDraft" || link.objectTypeRidManySide !== target ||
      link.oneToManyLinkMetadata.apiName !== apiName || link.manyToOneLinkMetadata.apiName !== "draft" ||
      key?.from.apiName !== "id" || key?.to.apiName !== "draftId" || others.length) {
    throw Error(`Unsupported Soudan link mapping: ${name}`);
  }
}
const actionRules = {
  "update-draft": ["modifyObjectRule", ["objectToModifyParameter", "title", "jurisdiction", "category", "summary", "questions"]],
  "add-timeline-event": ["addObjectRule", ["id", "draftId", "when", "description"]],
  "remove-timeline-event": ["deleteObjectRule", ["objectToDeleteParameter"]],
  "add-evidence-item": ["addObjectRule", ["id", "draftId", "sourceUrl", "observedAt", "label", "fileName", "byteSize", "sha256"]],
  "attach-evidence-hash": ["modifyObjectRule", ["objectToModifyParameter", "sha256", "fileName", "byteSize"]],
  "set-recipient": ["addObjectRule", ["id", "draftId", "name", "office", "contact"]],
  "assemble-memo": ["modifyObjectRule", ["objectToModifyParameter"]],
  "send-consultation-memo": ["modifyObjectRule", ["objectToModifyParameter"]],
  "clear-draft": ["deleteObjectRule", ["objectToDeleteParameter"]],
  "assist-text-organization": ["modifyObjectRule", ["objectToModifyParameter"]],
} as const satisfies Record<keyof typeof ACTIONS, readonly [string, readonly string[]]>;

for (const [name, item] of Object.entries(ontology.actionTypes)) {
  const { metadata, actionTypeLogic } = item.actionType;
  const rules = actionTypeLogic.logic.rules;
  const [rule, parameters] = actionRules[name as keyof typeof ACTIONS];
  if (metadata.apiName !== name || rules.length !== 1 || rules[0].type !== rule) {
    throw Error(`Unsupported Soudan action: ${name}`);
  }
  exactNames(metadata.parameters, parameters, `parameters for ${name}`);
}

const binding = { scope: APP_SCOPE, rid: ONTOLOGY_RID, digest: createHash("sha256").update(bytes).digest("hex") };
const metadata = OntologyIrToFullMetadataConverter.getFullMetadataFromIr(ontology);
metadata.ontology = { ...metadata.ontology, apiName: "soudan", rid: ONTOLOGY_RID };
const stage = await mkdtemp(join(root, ".sdk-next-"));
try {
  await generateClientSdkVersionTwoPointZero(metadata, "soudan/1", {
    async mkdir(path, options) { await mkdir(path, options); },
    writeFile,
    readdir,
  }, stage, "module");
  await writeFile(join(stage, "binding.ts"), `export const SOUDAN_BINDING = Object.freeze(${JSON.stringify(binding)});\n`);
  await writeFile(join(stage, "ontology-binding.json"), JSON.stringify(binding, null, 2) + "\n");
  await writeFile(join(stage, "metadata.json"), JSON.stringify(metadata));
  // Failed compiler/converter runs never silently reuse a prior SDK.
  const sdk = join(root, "sdk");
  await rm(sdk, { recursive: true, force: true });
  await rename(stage, sdk);
} finally {
  await rm(stage, { recursive: true, force: true });
}
