# Kanji #530 OSDK React QA readback

## Run

- Host 21mbp, isolated Awai OS task worktree, base `d47f5a77`.
- Node 24.20.0, pnpm 10.17.1, Vitest 3.2.7, Chrome 158.0.8127.91.
- Baseline readback found the separate [pilot](https://github.com/cloud-itonami/app-itonami-cloud-itonami-app/pull/480) and [design handoff](https://github.com/cloud-itonami/app-itonami-gamen-sekkei/pull/42). The App Build template was also in development, so this PR places the common harness in Awai OS test tooling.
- Local logs and the package-manager store are retained in the task evidence directory. The admitted operations were edit and test. Production and native builds each received a separate hold and no build lease.

## Commands and observations

| Command from `tests/osdk-react-qa` | Readback |
| --- | --- |
| `pnpm install --frozen-lockfile` | Passed. Frozen lockfile used. |
| `pnpm run check` | Passed. |
| `pnpm test` | 13 passed across 2 files. Includes mock object/client, real provider and hook, action modes, G2, layer order and devtools opt-in. |
| `pnpm run test:browser --dev` | 8 Chrome scenarios passed. Zero observed non-loopback page requests per scenario. Zero axe violations in the page and open-confirmation states (16 audits). |
| `cargo generate-lockfile --offline --manifest-path src-tauri/Cargo.toml` | Passed lockfile resolution. |
| `rustfmt --check --edition 2021 src-tauri/build.rs src-tauri/src/main.rs` | Passed formatting. |
| `pnpm run build` | 21mbp admission held with 17.41 GiB internal free against a 20 GiB floor. The PR workflow exercises the bundled Web check. |
| `cargo build --manifest-path src-tauri/Cargo.toml --locked` and hidden WebView probe | 21mbp admission held with 17.30 GiB internal free against a 20 GiB floor. The WebView and its resource report remain unmeasured. |

## Chrome development fixture measurements

Both viewport sizes, 360×640 and 320×568, were exercised in light and dark. Each theme exercised system updates and explicit overrides. Normal text measured 14 px and 200% text measured 28 px. The fine-pointer minimum was 44 CSS px. The coarse-pointer 200% cases measured 51 CSS px minimum and met the 48 CSS px proxy floor. The skip-link keyboard outline was 3 px solid with 2 px offset. Normal transition was 120 ms and reduced-motion transition was 0 ms. For long Japanese confirmation text the buttons were reachable inside the viewport.

| Theme | Body text | Primary action text | Focus outline |
| --- | ---: | ---: | ---: |
| Light | 17.51:1 | 6.51:1 | 5.13:1 |
| Dark | 16.59:1 | 10.02:1 | 7.15:1 |

The native 48 dp threshold, a real Japanese OS IME, app-specific Blueprint portals, and hardware acceptance require consuming-app and device evidence.
