/**
 * In-memory Fetch transport for Storybook stories and unit tests.
 *
 * Contract: apps seed routes (method + path relative to
 * `/api/v2/ontologies/{ontologyRid}`) with JSON replies. Anything else fails
 * loudly and is recorded in `unexpected`. The transport never calls the global
 * fetch, accepts only an origin under the reserved `.invalid` TLD, and carries
 * no credentials. It knows nothing about any app's generated SDK.
 */

export const DEFAULT_FIXTURE_ORIGIN = "https://awai-storybook.invalid";
export const DEFAULT_FIXTURE_ONTOLOGY = "ri.ontology.fixture.awai-storybook";
/** Placeholder bearer value. It is not a credential and grants nothing. */
export const FIXTURE_TOKEN = "fixture-no-credential";

export type FixtureMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface FixtureRequest {
  readonly method: string;
  /** Path after `/api/v2/ontologies/{ontologyRid}`, e.g. `/objectSets/loadObjects`. */
  readonly path: string;
  readonly search: string;
  readonly body: unknown;
}

export interface FixtureReply {
  readonly status?: number;
  readonly json?: unknown;
}

/** `"pending"` keeps the request open until the transport is reset or the request aborts. */
export type FixtureResponder =
  | FixtureReply
  | "pending"
  | ((request: FixtureRequest) => FixtureReply | "pending" | Promise<FixtureReply>);

export interface FixtureRoute {
  readonly method: FixtureMethod;
  readonly path: string | RegExp;
  readonly reply: FixtureResponder;
  /** Optional label for call logs and error messages. */
  readonly name?: string;
}

export interface FixtureCall extends FixtureRequest {
  readonly route: string | undefined;
  readonly sequence: number;
}

export interface FixtureTransportOptions {
  readonly routes: readonly FixtureRoute[];
  readonly origin?: string;
  readonly ontologyRid?: string;
}

export interface FixtureTransport {
  readonly origin: string;
  readonly ontologyRid: string;
  readonly fetch: typeof fetch;
  /** Every request the client made, in order. */
  readonly calls: readonly FixtureCall[];
  /** Requests that matched no route or used another origin. */
  readonly unexpected: readonly FixtureCall[];
  /** Clear logs and reject every pending request. Called between stories. */
  reset(): void;
}

export class FixtureRequestError extends Error {
  override readonly name = "FixtureRequestError";
}

function assertFixtureOrigin(origin: string): string {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new FixtureRequestError(`Fixture origin is not a URL: ${origin}`);
  }
  if (url.protocol !== "https:" || !url.hostname.endsWith(".invalid") || url.origin !== origin) {
    throw new FixtureRequestError(`Fixture origin must be https://<name>.invalid with no path, received ${origin}`);
  }
  return origin;
}

function matches(route: FixtureRoute, method: string, path: string): boolean {
  if (route.method !== method) return false;
  return typeof route.path === "string" ? route.path === path : route.path.test(path);
}

async function readBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function createFixtureTransport(options: FixtureTransportOptions): FixtureTransport {
  const origin = assertFixtureOrigin(options.origin ?? DEFAULT_FIXTURE_ORIGIN);
  const ontologyRid = options.ontologyRid ?? DEFAULT_FIXTURE_ONTOLOGY;
  const prefix = `/api/v2/ontologies/${ontologyRid}`;
  const routes = [...options.routes];
  const calls: FixtureCall[] = [];
  const unexpected: FixtureCall[] = [];
  const pending = new Set<(reason: Error) => void>();
  let sequence = 0;
  let generation = 0;

  const fixtureFetch: typeof fetch = async (input, init) => {
    const started = generation;
    // Keep the caller's signal separate: test DOMs may supply a non-native AbortSignal.
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const request = new Request(input, { ...init, signal: undefined });
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const path = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) || "/" : url.pathname;
    const body = await readBody(request);
    if (started !== generation) throw new FixtureRequestError("Fixture transport reset");
    const route = url.origin === origin && url.pathname.startsWith(prefix) ? routes.find((r) => matches(r, method, path)) : undefined;
    const call: FixtureCall = { method, path, search: url.search, body, route: route?.name ?? (route ? String(route.path) : undefined), sequence: sequence++ };
    calls.push(call);

    if (!route) {
      unexpected.push(call);
      throw new FixtureRequestError(
        url.origin === origin ? `No fixture route for ${method} ${path}` : `Blocked request outside the fixture origin: ${method} ${url.origin}`,
      );
    }

    const fixtureRequest: FixtureRequest = { method, path, search: url.search, body };
    const responder = route.reply;
    const reply = typeof responder === "function" ? await responder(fixtureRequest) : responder;
    const settled = reply === "pending" ? await waitForever(signal ?? undefined, started) : reply;
    return Response.json(settled.json ?? {}, { status: settled.status ?? 200 });
  };

  function waitForever(signal: AbortSignal | undefined, started: number): Promise<never> {
    return new Promise<never>((_, reject) => {
      const stop = (reason: Error) => {
        pending.delete(stop);
        reject(reason);
      };
      if (started !== generation) return stop(new FixtureRequestError("Fixture transport reset"));
      const aborted = () => stop(new DOMException("Fixture request aborted", "AbortError"));
      if (signal?.aborted) return aborted();
      pending.add(stop);
      signal?.addEventListener("abort", aborted, { once: true });
    });
  }

  return {
    origin,
    ontologyRid,
    fetch: fixtureFetch,
    calls,
    unexpected,
    reset() {
      calls.length = 0;
      unexpected.length = 0;
      sequence = 0;
      generation++;
      for (const stop of [...pending]) stop(new FixtureRequestError("Fixture transport reset"));
    },
  };
}

/** A Foundry-shaped error body so OSDK surfaces `statusCode` and `errorName`. */
export function fixtureError(status: number, errorName: string, errorCode = status === 403 ? "PERMISSION_DENIED" : "INTERNAL"): FixtureReply {
  return { status, json: { errorCode, errorName, errorInstanceId: "00000000-0000-4000-8000-000000000000", parameters: {} } };
}
