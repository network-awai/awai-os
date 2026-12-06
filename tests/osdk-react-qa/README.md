# Itonami OSDK React QA

This package exercises a synthetic review action with the OSDK 2.96.0 React providers, components 0.74.0, React 18.3.1 and devtools 0.19.0. The client has an in-memory Fetch transport and a reserved fixture origin. No credentials, ontology server, UI automation permissions, or physical device are needed for the Web checks.

The schema types and theme approach are seeded from the Itonami OSDK React reference kit. The QA fixture is independent of the [Itonami pilot](https://github.com/cloud-itonami/app-itonami-cloud-itonami-app/pull/480), the [design kit](https://github.com/cloud-itonami/app-itonami-gamen-sekkei/pull/42), and the App Build template. Consuming teams can reuse Vitest configuration and the two provider testing patterns with their own generated ontology and approved UI.

## Run the fixture

Use Node 24, the pinned pnpm version, and Chrome. From this directory:

```sh
pnpm install --frozen-lockfile
pnpm run check
pnpm test
pnpm run build
pnpm run test:browser
```

The headless runner previews the built assets on loopback and fails if Chrome observes page traffic to any other origin. `pnpm run test:browser --dev` runs the same checks against Vite development assets and permits its own loopback WebSocket. Record which mode was used. `OSDK_QA_DEVTOOLS=1 pnpm run dev` enables inspection only in the local development server. Unit tests probe the plugin configuration and use `css: false` with OSDK component and Blueprint dependency inlining.

On 21mbp apply the recorded workspace admission before editing or testing and obtain a separate build admission before bundling or invoking Cargo. Put command logs, resource receipts and run metadata in the task worktree’s `.agent-output`.

## Adoption checklist

| Check | Fixture coverage | Evidence to record for the consuming app |
| --- | --- | --- |
| Providers and cache | TestOsdkProvider with fakeObservableClient and a seeded createMockClient/createMockOsdkObject read. Real createClient/OsdkProvider with hook mocks and one real-hook wire test. | Exact version and peer resolution. Render a real screen with representative seeded rows, hooks, empty states, and a failing action. |
| Theme, contrast, cascade | Explicit light and dark and live system updates. Computed isolation, focus/text contrast, source layer order, and axe in default and confirmation states. | Brand token precedence in the built CSS, including actual Blueprint/OSDK portal stacking, dialogs, errors, and disabled states. Exercise Japanese and English with the app’s real typography. |
| Width, text, targets, motion | 360×640 and 320×568 in both schemes. Includes 200% root text, 44 CSS px fine pointer and 48 CSS px coarse-pointer proxy, native dialog scroll, 3 px keyboard outline, reduced motion, and skip-link focus. | Repeat at both widths and text sizes. Verify native Android targets at 48 dp or larger and capture viewport, density and font-scale settings. Check the keyboard path and assistive technology. |
| G2 `noJpGoDds` | Scans fixture source for forbidden library, stylesheet, lock and selector markers. | Run `noJpGoDds` from `policy.mts` on each app runtime source root plus its packaging inputs. Inspect dependency lock and final artifact for residual Japanese Government DDS markers. |
| Action safety | Only `VALIDATE_ONLY` until explicit confirmation. Same immutable parameters and `VALIDATE_AND_EXECUTE` on apply. Human and agent actor cases, absent and invalid validation, alert and field focus, optimistic state rollback. | Test the app’s actual authority, ledger, and cache. Record validated parameters, confirmation, no writes after cancellation, and state readback after failures. |
| Keyboard | Guards for Japanese IME `isComposing` and key code 229 in jsdom. Chrome exercises native Escape, Cancel focus, focus return, and skip navigation. | Exercise the real Japanese IME and the app’s host sandbox, including Escape/cancel and focus after a failed apply. |
| Offline WebView | Hidden, incognito macOS Tauri v3 probe in `src-tauri`, with a local-only CSP and resource-timing report. | Record the probe result plus the consuming app’s signed artifact and device results as separate evidence. |

## macOS Tauri WebView smoke

From this directory, after the separate build admission, use Rust 1.95 and the Xcode command-line tools. Build the frontend first and keep the Cargo target in the task worktree.

```sh
pnpm run build
export CARGO_TARGET_DIR="$PWD/../../.agent-output/kanji-530/tauri-target"
cargo build --manifest-path src-tauri/Cargo.toml --locked
"$CARGO_TARGET_DIR/debug/osdk-react-qa-webview"
```

The probe creates a hidden launcher with no IPC commands or desktop input. Its embedded React assets load under `tauri://localhost` with network connections disabled by CSP. It exits nonzero unless the DOM and computed isolation are present, at least two local assets loaded, and observed HTTP(S)/WebSocket resources and CSP violations are both zero. Capture the JSON report and exit status. macOS smoke, browser smoke, and Android dp verification are separate evidence.
