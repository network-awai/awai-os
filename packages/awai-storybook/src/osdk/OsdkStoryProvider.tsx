import type { Client } from "@osdk/client";
import { OsdkProvider } from "@osdk/react";
import { OsdkThemeProvider, useOsdkTheme } from "@osdk/react-components/experimental/theme";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { resolveAwaiTheme, toOsdkThemeMode, type AwaiThemeChoice } from "../theme.js";

/** What a client factory returns: a client, optionally with a disposer (e.g. transport reset). */
export type StoryClientResult = Client | { readonly client: Client; readonly dispose?: () => void };

export interface StoryClientContext {
  /** Storybook story id, or a caller-chosen id outside Storybook. */
  readonly storyId: string;
}

export type StoryClientFactory = (context: StoryClientContext) => StoryClientResult;

export interface OsdkStoryProviderProps {
  /** A caller-owned client. Not disposed by the provider. */
  readonly client?: Client;
  /** Called once per mount; a fresh client per story keeps caches isolated. */
  readonly clientFactory?: StoryClientFactory;
  readonly storyId?: string;
  readonly theme?: AwaiThemeChoice;
  /**
   * Where OSDK writes `data-bp-color-scheme`. `"document"` (default) themes
   * Blueprint portals too; `"story"` scopes it to the story root, for docs
   * pages showing light and dark side by side.
   */
  readonly themeTarget?: "document" | "story";
  readonly children?: ReactNode;
}

function unpack(result: StoryClientResult): { client: Client; dispose?: () => void } {
  return typeof result === "function" ? { client: result } : result;
}

function AwaiThemeRoot({ choice, children }: { choice: AwaiThemeChoice; children?: ReactNode }) {
  const { resolvedTheme } = useOsdkTheme();
  return (
    <div className="awai-sb-root" data-awai-theme={resolveAwaiTheme(choice, resolvedTheme)} data-awai-theme-choice={choice}>
      {children}
    </div>
  );
}

/**
 * Wraps children in the real `@osdk/react` OsdkProvider, the OSDK theme
 * provider and an Awai theme root. Exactly one of `client` or `clientFactory`
 * is required.
 */
export function OsdkStoryProvider({ client, clientFactory, storyId = "story", theme = "system", themeTarget = "document", children }: OsdkStoryProviderProps) {
  if ((client === undefined) === (clientFactory === undefined)) {
    throw new Error("OsdkStoryProvider needs exactly one of `client` or `clientFactory`.");
  }
  const [owned] = useState(() => (clientFactory ? unpack(clientFactory({ storyId })) : undefined));
  useEffect(() => () => owned?.dispose?.(), [owned]);
  const active = owned?.client ?? (client as Client);

  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const scoped = themeTarget === "story";

  return (
    <OsdkProvider client={active}>
      {scoped ? (
        <ScopedTheme choice={theme} target={target} setTarget={setTarget}>
          {children}
        </ScopedTheme>
      ) : (
        <OsdkThemeProvider theme={toOsdkThemeMode(theme)}>
          <AwaiThemeRoot choice={theme}>{children}</AwaiThemeRoot>
        </OsdkThemeProvider>
      )}
    </OsdkProvider>
  );
}

function ScopedTheme({ choice, target, setTarget, children }: { choice: AwaiThemeChoice; target: HTMLDivElement | null; setTarget: (el: HTMLDivElement | null) => void; children?: ReactNode }) {
  // The OSDK theme provider mounts only once the story root exists, so it never writes to <html>.
  return (
    <div className="awai-sb-root" data-awai-theme-choice={choice} ref={setTarget}>
      {target ? (
        <OsdkThemeProvider theme={toOsdkThemeMode(choice)} target={target}>
          <ThemeAttribute choice={choice} target={target} />
          {children}
        </OsdkThemeProvider>
      ) : null}
    </div>
  );
}

function ThemeAttribute({ choice, target }: { choice: AwaiThemeChoice; target: HTMLElement }) {
  const { resolvedTheme } = useOsdkTheme();
  useLayoutEffect(() => {
    target.setAttribute("data-awai-theme", resolveAwaiTheme(choice, resolvedTheme));
  }, [choice, resolvedTheme, target]);
  return null;
}
