import type { Client } from "@osdk/client";
import type { ComponentType, ReactElement } from "react";
import { AWAI_THEME_GLOBAL, isAwaiThemeChoice, type AwaiThemeChoice } from "../theme.js";
import { createFixtureClient } from "./fixture-client.js";
import type { FixtureRoute, FixtureTransport } from "./fixture-transport.js";
import { OsdkStoryProvider, type StoryClientFactory } from "./OsdkStoryProvider.js";

/** Story parameters read from `parameters.awaiOsdk`. */
export interface AwaiOsdkParameters {
  /** Skip the OSDK and theme wrapper for this story. */
  readonly disable?: boolean;
  /** Seed an in-memory fixture client for this story. A fresh one is built per story. */
  readonly fixtures?: readonly FixtureRoute[];
  /** Per-story factory; overrides `fixtures` and the decorator default. */
  readonly clientFactory?: StoryClientFactory;
  /** A caller-owned client (shared across stories, so caches are not reset). */
  readonly client?: Client;
  readonly theme?: AwaiThemeChoice;
  readonly themeTarget?: "document" | "story";
  /** Receives the fixture transport built from `fixtures`, for play functions and tests. */
  readonly onTransport?: (transport: FixtureTransport) => void;
}

export interface AwaiOsdkDecoratorOptions {
  /** Default factory for stories that seed nothing. Default: an empty fixture client that rejects every request. */
  readonly clientFactory?: StoryClientFactory;
  readonly client?: Client;
  readonly origin?: string;
  readonly ontologyRid?: string;
  readonly defaultTheme?: AwaiThemeChoice;
  /** Name of the Storybook global that selects the theme. Default `awaiTheme`. */
  readonly themeGlobal?: string;
}

/** The parts of the Storybook context the decorator reads (structurally compatible with Storybook). */
export interface AwaiStoryContextLike {
  readonly id: string;
  readonly parameters?: { readonly awaiOsdk?: AwaiOsdkParameters } & Record<string, unknown>;
  readonly globals?: Record<string, unknown>;
}

export function selectStoryTheme(context: AwaiStoryContextLike, options: AwaiOsdkDecoratorOptions = {}): AwaiThemeChoice {
  const fromGlobals = context.globals?.[options.themeGlobal ?? AWAI_THEME_GLOBAL];
  if (isAwaiThemeChoice(fromGlobals)) return fromGlobals;
  const fromParameters = context.parameters?.awaiOsdk?.theme;
  if (isAwaiThemeChoice(fromParameters)) return fromParameters;
  return options.defaultTheme ?? "system";
}

/** Choose the client source for a story. Exactly one source is returned. */
export function selectStoryClient(context: AwaiStoryContextLike, options: AwaiOsdkDecoratorOptions = {}): { client: Client } | { clientFactory: StoryClientFactory } {
  const p = context.parameters?.awaiOsdk ?? {};
  if (p.client) return { client: p.client };
  if (p.clientFactory) return { clientFactory: p.clientFactory };
  if (p.fixtures || (!options.client && !options.clientFactory)) {
    const routes = p.fixtures ?? [];
    return {
      clientFactory: () => {
        const fixture = createFixtureClient({ routes, origin: options.origin, ontologyRid: options.ontologyRid });
        p.onTransport?.(fixture.transport);
        return { client: fixture.client, dispose: () => fixture.transport.reset() };
      },
    };
  }
  return options.client ? { client: options.client } : { clientFactory: options.clientFactory! };
}

/**
 * Storybook decorator: wraps every story in the real OsdkProvider and the
 * OSDK/Awai theme. Each story id gets its own provider instance, so client
 * caches and fixture logs reset when the story changes.
 */
export function withAwaiOsdk(options: AwaiOsdkDecoratorOptions = {}) {
  return function AwaiOsdkDecorator(Story: ComponentType, context: AwaiStoryContextLike): ReactElement {
    const p = context.parameters?.awaiOsdk;
    if (p?.disable) return <Story />;
    const theme = selectStoryTheme(context, options);
    return (
      <OsdkStoryProvider key={context.id} storyId={context.id} theme={theme} themeTarget={p?.themeTarget} {...selectStoryClient(context, options)}>
        <Story />
      </OsdkStoryProvider>
    );
  };
}
