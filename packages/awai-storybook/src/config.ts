/**
 * Storybook configuration helpers. Type-only imports keep this module free of
 * a Storybook runtime dependency; the shapes match `@storybook/react-vite`.
 */
import { AWAI_THEME_GLOBAL, awaiThemeChoices, type AwaiThemeChoice } from "./theme.js";

export interface AwaiMainOptions {
  /** Story globs relative to the consumer's `.storybook` directory. */
  readonly stories: readonly string[];
  readonly addons?: readonly string[];
  readonly staticDirs?: readonly string[];
  /** Framework module name or absolute path (pnpm workspaces may need an absolute path). */
  readonly framework?: string;
}

interface ViteConfigLike {
  resolve?: { dedupe?: string[] } & Record<string, unknown>;
  define?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Packages that must resolve to a single copy so React context and OSDK caches are shared. */
export const awaiDedupe = ["react", "react-dom", "@osdk/client", "@osdk/api", "@osdk/react", "@osdk/react-components"] as const;

function nodeEnv(): string | undefined {
  return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV;
}

/** Merge Awai's Vite requirements into a Storybook Vite config. */
export function awaiViteFinal<T extends ViteConfigLike>(config: T): T {
  const dedupe = [...new Set([...(config.resolve?.dedupe ?? []), ...awaiDedupe])];
  return {
    ...config,
    resolve: { ...config.resolve, dedupe },
    define: { __DEV__: JSON.stringify(nodeEnv() !== "production"), ...config.define },
  };
}

/** `main.ts` for a React + Vite Storybook with telemetry off and Awai's Vite settings. */
export function defineAwaiStorybookMain(options: AwaiMainOptions) {
  return {
    framework: { name: options.framework ?? "@storybook/react-vite", options: {} },
    stories: [...options.stories],
    addons: [...(options.addons ?? [])],
    staticDirs: options.staticDirs ? [...options.staticDirs] : undefined,
    core: { disableTelemetry: true, disableWhatsNewNotifications: true },
    typescript: { reactDocgen: false as const },
    viteFinal: async (config: ViteConfigLike) => awaiViteFinal(config),
  };
}

const themeTitles: Record<AwaiThemeChoice, string> = { system: "System", light: "Light", dark: "Dark", hiru: "Hiru" };

/** Toolbar global for the Awai theme. */
export const awaiGlobalTypes = {
  [AWAI_THEME_GLOBAL]: {
    description: "Awai theme",
    toolbar: {
      title: "Theme",
      icon: "contrast",
      items: awaiThemeChoices.map((value) => ({ value, title: themeTitles[value] })),
      dynamicTitle: true,
    },
  },
} as const;

export const awaiInitialGlobals = { [AWAI_THEME_GLOBAL]: "system" } as const;

export interface NetworkGuardOptions {
  /** Origins allowed besides the page's own (Storybook's index and HMR). */
  readonly allow?: readonly string[];
  readonly onBlocked?: (detail: { api: string; url: string }) => void;
}

/**
 * Block fetch, XHR, WebSocket, EventSource and sendBeacon to any origin other
 * than the page's own. Install in `preview.ts` so a story that forgets to use
 * the fixture transport fails instead of reaching a real service.
 * Returns an uninstall function.
 */
export function installStoryNetworkGuard(options: NetworkGuardOptions = {}): () => void {
  const g = globalThis as typeof globalThis & { location?: Location };
  const own = g.location?.origin;
  const allowed = new Set([...(own && own !== "null" ? [own] : []), ...(options.allow ?? [])]);
  const report = (api: string, url: string) => {
    options.onBlocked?.({ api, url });
    return new TypeError(`@awai/storybook network guard blocked ${api} to ${url}`);
  };
  const permitted = (raw: string | URL) => {
    try {
      const url = new URL(String(raw), g.location?.href);
      if (url.protocol === "data:" || url.protocol === "blob:") return true;
      return allowed.has(url.origin);
    } catch {
      return false;
    }
  };

  const restore: Array<() => void> = [];
  const originalFetch = g.fetch;
  if (originalFetch) {
    g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!permitted(url)) throw report("fetch", url);
      return originalFetch(input, init);
    }) as typeof fetch;
    restore.push(() => { g.fetch = originalFetch; });
  }
  const xhr = g.XMLHttpRequest?.prototype;
  if (xhr) {
    const open = xhr.open;
    xhr.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
      if (!permitted(url)) throw report("XMLHttpRequest", String(url));
      return (open as (...args: unknown[]) => void).call(this, method, url, ...rest);
    } as typeof xhr.open;
    restore.push(() => { xhr.open = open; });
  }
  for (const name of ["WebSocket", "EventSource"] as const) {
    const Original = g[name] as unknown as (new (url: string | URL, ...rest: unknown[]) => object) | undefined;
    if (!Original) continue;
    const Guarded = new Proxy(Original, {
      construct(target, args: [string | URL, ...unknown[]]) {
        const url = new URL(String(args[0]), g.location?.href);
        const httpOrigin = url.origin.replace(/^ws/, "http");
        if (!allowed.has(httpOrigin) && !permitted(url)) throw report(name, String(args[0]));
        return Reflect.construct(target, args);
      },
    });
    (g as Record<string, unknown>)[name] = Guarded;
    restore.push(() => { (g as Record<string, unknown>)[name] = Original; });
  }
  const nav = g.navigator as (Navigator & { sendBeacon?: Navigator["sendBeacon"] }) | undefined;
  if (nav?.sendBeacon) {
    const beacon = nav.sendBeacon.bind(nav);
    const original = nav.sendBeacon;
    nav.sendBeacon = (url: string | URL, data?: BodyInit | null) => {
      if (!permitted(url)) { report("sendBeacon", String(url)); return false; }
      return beacon(url, data);
    };
    restore.push(() => { nav.sendBeacon = original; });
  }
  return () => { for (const undo of restore.reverse()) undo(); };
}
