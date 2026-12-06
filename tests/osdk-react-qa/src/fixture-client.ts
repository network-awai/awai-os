import { createClient } from "@osdk/client";

type ActionMode = "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE";

interface ActionRequest {
  options: { mode: ActionMode };
  parameters: { summary: string; actorKind: string };
}

const base = "https://osdk-qa.invalid";
const ontology = "ri.ontology.qa.ontology.fixture";
const ontologyPath = `/api/v2/ontologies/${ontology}`;

export function makeFixtureClient(observe: (request: ActionRequest) => void = () => {}) {
  const fetchFixture: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    if (url.origin === base && url.pathname === `${ontologyPath}/actionTypes/create-review-item` && request.method === "GET") {
      const stringParameter = { dataType: { type: "string" }, required: true };
      return Response.json({
        apiName: "create-review-item",
        rid: "ri.ontology.qa.action-type.fixture",
        displayName: "Record review",
        status: "ACTIVE",
        operations: [],
        parameters: { summary: stringParameter, actorKind: stringParameter },
      });
    }

    if (url.origin === base && url.pathname === `${ontologyPath}/actions/create-review-item/apply` && request.method === "POST") {
      const body: ActionRequest = await request.json();
      observe(body);
      const { mode } = body.options;
      const { summary } = body.parameters;
      if (mode !== "VALIDATE_ONLY" && mode !== "VALIDATE_AND_EXECUTE") {
        throw new Error("Unexpected synthetic action mode");
      }
      const invalid = summary === "検証失敗" || (mode === "VALIDATE_AND_EXECUTE" && summary === "適用失敗");
      return Response.json({ validation: { result: invalid ? "INVALID" : "VALID", parameters: {}, sections: {} } });
    }

    throw new Error(`Unexpected fixture request: ${request.method} ${url.pathname}`);
  };

  return createClient(base, ontology, async () => "synthetic-fixture", undefined, fetchFixture);
}
