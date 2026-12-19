# Awai standard-app React template

This package is the Phase 0 starting point for standard apps on `@osdk/react` and `@awai/ui`. It mirrors the proven `app-yotei` shape: one Vite React entry point, one OSDK client created outside React, `OsdkProvider`, `OsdkThemeProvider`, Vitest with a happy-dom DOM, and Tauri v3 desktop/Android hosts.

## Single version set

Use these versions together in every migrated standard app:

| Package | Version |
| --- | --- |
| `@osdk/react` | `2.101.0` |
| `@osdk/react-components` | `0.75.0` |
| `react` / `react-dom` | `19.x` (`19.2.0` is pinned in this template) |

The matching `@osdk/api` and `@osdk/client` packages are pinned to `2.101.0`. The Storybook foundation in `packages/awai-ui` uses the same version set. Do not silently substitute `2.96.0`.

Known follow-up: `itonami` and `agent-home` still use `@osdk/react 2.96.0`. They are intentionally not upgraded by this Phase 0 change and must move in their own reviewed follow-up.

## What the template wires

- `src/main.tsx` creates the app's single OSDK client and mounts the React root.
- `src/App.tsx` nests `OsdkThemeProvider` and `OsdkProvider` around the screen.
- `src/SampleScreen.tsx` reads through `@osdk/react` (`useOsdkObjects`) and exposes loading, empty, denied, error, stale, and unknown as distinct states. The error state has an explicit retry control. Unconfirmed states never display zero as a substitute for data.
- `@awai/ui/react` supplies the thin React adapter over the existing CLJC component contract. The adapter preserves text-only rendering, native control semantics, local-icon checks, and the `bind_native` path.
- `src-tauri/gen/android/app` includes the Tauri Android host, `uiMode` configuration changes, and `packages/awai-system-bars` wiring.

## Local checks

From this package:

```console
npm ci --ignore-scripts
npm run typecheck
npm test
npm run build
```

The `@awai/ui` dependency is a local workspace package. Build it first (`npm run build` in `packages/awai-ui`) when `dist/awai-ui.css` is absent.

Storybook is not duplicated per app. Run the single library Storybook from `packages/awai-ui`:

```console
npm run storybook
npm run build-storybook
```

The library build is local only. No Storybook site is published by this template.
