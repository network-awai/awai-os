import { inferenceOperation, runtimeDescriptor, sendOperation } from "../src/operations.ts";

// Exercises canonical broker consent with synthetic adapters. The distributed descriptor has no external operations.
export function disclosedFixtureDescriptor(locale = "ja") {
  return { ...runtimeDescriptor(locale), operations: [sendOperation(locale), inferenceOperation(locale)] };
}
