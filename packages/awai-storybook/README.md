# @awai/storybook

Shared Storybook foundation for React apps on awai.network and in Itonami: the Awai theme, a story decorator that wraps stories in the real `@osdk/react` `OsdkProvider` and the OSDK theme provider, an in-memory OSDK transport, and state components. Design rules: [docs/design/awai-storybook-design.md](../../docs/design/awai-storybook-design.md).

The package contains no generated SDK, ontology identifier, app fixture or credential. Apps keep those and seed them through the fixture contract below.

## Exports

| Entry | Contents |
| -- | -- |
| `@awai/storybook` | everything below except `config` |
| `@awai/storybook/osdk` | `withAwaiOsdk`, `OsdkStoryProvider`, `createFixtureClient`, `createFixtureTransport`, `objectFixtureRoutes`, `fixtureError`, `osdkLoadState` |
| `@awai/storybook/config` | `defineAwaiStorybookMain`, `awaiViteFinal`, `awaiGlobalTypes`, `awaiInitialGlobals`, `installStoryNetworkGuard`. Safe to import in `main.ts` (no React import). |
| `@awai/storybook/tokens` | Awai color, spacing, radius, type and focus tokens, plus `contrastRatio` |
| `@awai/storybook/theme.css` | `--awai-*` variables for `[data-awai-theme="light" \| "dark" \| "hiru"]`, state and chip styles |

Peers: `react`/`react-dom` 18.3+ or 19, `@osdk/client`, `@osdk/api` and `@osdk/react` 2.96+, `@osdk/react-components` 0.74+, and optionally `storybook` 11.

## Adopt in an app

`.storybook/main.ts`:

```ts
import { defineAwaiStorybookMain } from "@awai/storybook/config";
export default defineAwaiStorybookMain({ stories: ["../src/**/*.stories.@(ts|tsx)"] });
```

`.storybook/preview.ts`:

```ts
import "@osdk/react-components/styles.css";
import "@awai/storybook/theme.css";
import { awaiGlobalTypes, awaiInitialGlobals, installStoryNetworkGuard } from "@awai/storybook/config";
import { withAwaiOsdk } from "@awai/storybook/osdk";

installStoryNetworkGuard();
export default { decorators: [withAwaiOsdk()], globalTypes: awaiGlobalTypes, initialGlobals: awaiInitialGlobals };
```

A story seeds its own data with the app's generated object type:

```tsx
import { objectFixtureRoutes, fixtureError } from "@awai/storybook/osdk";

const reviewType = { apiName: "MyReview", primaryKey: "reviewId", titleProperty: "summary", properties: { reviewId: "string", summary: "string" } } as const;

export const Ready = { parameters: { awaiOsdk: { fixtures: objectFixtureRoutes(reviewType, [{ reviewId: "sample-1", summary: "Sample review" }]) } } };
export const Denied = { parameters: { awaiOsdk: { fixtures: objectFixtureRoutes(reviewType, [], { list: fixtureError(403, "PermissionDenied") }) } } };
export const Loading = { parameters: { awaiOsdk: { fixtures: objectFixtureRoutes(reviewType, [], { list: "pending" }) } } };
```

`parameters.awaiOsdk` also accepts `client` (caller-owned), `clientFactory` (called once per story mount), `theme`, `themeTarget: "story"` (scope `data-bp-color-scheme` to the story root), `disable` and `onTransport`. `withAwaiOsdk({ clientFactory })` sets the default for stories that seed nothing. Without one, stories get an empty fixture client that refuses every request.

Outside Storybook, for example in Vitest, wrap a component in `<OsdkStoryProvider clientFactory={...} theme="dark">`.

### Fixture transport contract

- Routes are `{ method, path, reply }`. `path` is a string or RegExp relative to `/api/v2/ontologies/{ontologyRid}`. `reply` is `{ status, json }`, `"pending"` or a function of the request.
- The origin must be `https://<name>.invalid`. The transport never calls the global `fetch`. The token is the placeholder `fixture-no-credential`.
- An unmatched request throws and is recorded in `transport.unexpected`. `transport.calls` records every request in order. `reset()` clears both and rejects pending requests. The decorator resets on story change and unmount.
- `objectFixtureRoutes` serves metadata, `loadObjects` and single-object reads for one type. It does not evaluate filters, ordering or paging, so seed the rows the story should show. Rows with undeclared properties are rejected.
- The package ships no action fixture. If an app adds one, follow the action rules in the design document: `VALIDATE_ONLY` first and no implied write.

## Develop and verify

Node 22.18 or later and pnpm 10.17.1. From this directory:

```
pnpm install --frozen-lockfile
pnpm run check            # tsc --noEmit over src, stories, tests and config
pnpm test                 # vitest (jsdom), no network
pnpm run build            # dist/ with declarations and theme.css
pnpm run check:consumer   # pack, unpack under .agent-output/, import every export
pnpm run build-storybook  # static Storybook in storybook-static/
```

`pnpm run verify` runs all of them. The tests render the composed `OSDK/Note list` stories through the preview decorator, the real `OsdkProvider` and the real `useOsdkObjects` hook over the in-memory transport, while a spy on the global `fetch` fails the test if it is called. They also check the token mirror against `packages/awai-ui/tokens/*.json`, the contrast pairs, theme selection, reset between stories, the network guard and the config helper.

Not covered here: rendering the built Storybook in the Awai OS Android VM WebView, assistive technology passes and comparison with Figma.
