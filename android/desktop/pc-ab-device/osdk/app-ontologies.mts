// Compiles the ontology of every app that lives in this repository (AWAI-4687).
//
//   node app-ontologies.mts           write <app>/osdk/ontology.json
//   node app-ontologies.mts --check   exit 1 when a committed ontology.json differs from a fresh compile
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { defineOntology } from "@osdk/maker";
import type { AppOntology } from "./app-ontology-kit.mts";

export const ROOT = new URL("../../../../", import.meta.url);
export const APPS = [
  "android/home", "android/store", "android/shirohan", "android/torihiki", "android/yotei",
  "apps/itonami", "apps/murakumo", "apps/murakumo-net",
] as const;

export const jsonUrl = (app: string) => new URL(`${app}/osdk/ontology.json`, ROOT);

/** One app at a time: maker keeps the ontology being defined in module state. The JSON is what the maker CLI writes. */
export async function compileApp(app: string): Promise<{ app: AppOntology; json: string }> {
  let loaded: { app: AppOntology } | undefined;
  const ir = await defineOntology("", async () => { loaded = await import(new URL(`${app}/osdk/ontology.mts`, ROOT).href); },
    undefined, undefined, undefined, undefined, undefined, undefined);
  return { app: loaded!.app, json: JSON.stringify(ir, (key, value) => (key === "linkedInterfaces" ? undefined : value), 2) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const check = process.argv.includes("--check");
  for (const app of APPS) {
    const { json } = await compileApp(app);
    const url = jsonUrl(app);
    const same = existsSync(url) && readFileSync(url, "utf8") === json;
    if (!check && !same) writeFileSync(url, json);
    if (check && !same) process.exitCode = 1;
    console.log(`${same ? "unchanged" : check ? "STALE" : "written"}  ${app}/osdk/ontology.json`);
  }
}
