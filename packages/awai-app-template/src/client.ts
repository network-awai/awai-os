import { createClient, type Client } from "@osdk/client";

export interface TemplateClientOptions {
  baseUrl?: string;
  ontologyRid?: string;
  tokenProvider?: () => Promise<string>;
  fetchFn?: typeof fetch;
}

/** Build the app's single OSDK client. Do not create clients inside components. */
export function createTemplateClient(options: TemplateClientOptions = {}): Client {
  return createClient(
    options.baseUrl ?? "https://template.invalid",
    options.ontologyRid ?? "ri.ontology.template",
    options.tokenProvider ?? (async () => "fixture-no-credential"),
    undefined,
    options.fetchFn ?? (async () => {
      throw new Error("Connect a generated OSDK client or bounded host transport before data access");
    }),
  );
}
