import { createClient, type Client } from "@osdk/client";
import { createFixtureTransport, FIXTURE_TOKEN, type FixtureTransport, type FixtureTransportOptions } from "./fixture-transport.js";

export interface FixtureClient {
  readonly client: Client;
  readonly transport: FixtureTransport;
}

/**
 * A real `@osdk/client` Client whose only transport is the in-memory fixture.
 * The token provider returns a fixed placeholder, never a credential.
 */
export function createFixtureClient(options: FixtureTransportOptions): FixtureClient {
  const transport = createFixtureTransport(options);
  const client = createClient(transport.origin, transport.ontologyRid, async () => FIXTURE_TOKEN, undefined, transport.fetch);
  return { client, transport };
}
