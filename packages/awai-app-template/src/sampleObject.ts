/** Minimal object type for the template. Real apps replace this with generated SDK types. */
export const SampleItem = {
  type: "object",
  apiName: "SampleItem",
  osdkMetadata: { extraUserAgent: "@awai/app-template" },
  primaryKeyApiName: "itemId",
  primaryKeyType: "string",
} as const;
