# Awai design for React and Storybook

Tracking: `codex:awai-storybook` (Bot item 1259). Written 2026-12-18. Applies to React apps on awai.network and in Itonami that use `@awai/storybook` (`packages/awai-storybook`).

This document turns the existing Awai rules into working guidance for people who design, build or review React screens and their Storybook stories. It does not replace the [Awai design system](awai-design-system.md) or the [interface principles](interface-principles.md). If this document disagrees with them, they win until an owner decision changes them. The architecture, authorization and consent contract in the workspace `AGENTS.md` takes precedence over all three.

## How to read this document

Each rule carries one of three labels:

- **Established**: already an Awai rule or already implemented. The source is named. Follow it.
- **Proposal**: new in this document. Use it as the default for new React work. It is not an owner decision, and an owner can change or reject it.
- **Unverified**: something we have not checked, such as a Figma comparison, a physical device or assistive technology. Never report it as done.

Where sources disagree, the section says so, keeps both values and names the rule that applies.

## Purpose and audience

- **Designers** use it to see which tokens and states a component must cover before it reaches Storybook.
- **Engineers** use it to build components that read their colors and sizes from Awai variables and their data from OSDK React through the shared decorator.
- **Reviewers** use the acceptance lists (sections 17 and 18) to decide whether a story set is complete.

The intended outcome: a React screen built for Itonami and one built for awai.network look like the same product, report state the same way and never imply that something happened when it did not.

## 1. Principles

1. **Lead with the subject.** A screen shows what is here, what is happening and what the person can do. Explanations go in a disclosure or inspector. *Established: interface-principles.md, "Content before commentary".*
2. **Say only what is known.** A value that was not fetched is not shown. Unknown, stale, denied and failed are different states with different words. *Established: design system rule 4.*
3. **Ask before acting outside the device.** Every external operation goes through the canonical consent host. Components never draw their own approval. *Established: design system rule 3.*
4. **Never rely on one cue.** Color is always paired with a word, a shape or an arrow. *Established: rule 5.*
5. **One definition, many products.** Tokens and states come from one shared source. An app does not fork a token to fit its brand. *Proposal.*

## 2. Semantic tokens and light/dark

**Established.** Colors come from the Android v2 semantic variables (Figma `umqCqP5KSjLWh9fhCI1HaN`, collection `VariableCollectionId:192:4`) recorded in `packages/awai-ui/tokens/figma-android-v2.json`, plus the market and status collection (`VariableCollectionId:311:1995`) named in the design system. No hard-coded colors (rule 10).

| Role | Light | Dark | Use |
| -- | -- | -- | -- |
| `background` | `#ffffff` | `#14110f` | page ground |
| `surface` | `#f5f6f8` | `#272422` | cards, grouped regions, table headers |
| `text` | `#182332` | `#ffffff` | body and headings |
| `muted` | `#485c74` | `#b8b8b7` | secondary text, **control boundaries** |
| `primary` | `#1e50a2` | `#b5cfff` | primary action, links, focus ring, selected state |
| `onPrimary` | `#ffffff` | `#182332` | content on `primary` |
| `container` | `#e1eaff` | `#26354e` | tonal buttons, selected pills, chips |
| `onContainer` | `#182332` | `#ffffff` | content on `container` |
| `border` | `#d9dee7` | `#4f4d4b` | dividers only |
| `error` | `#bc002d` | `#ffd1cb` | error text and marks |
| `errorContainer` | `#ffe3e1` | `#502a2c` | error and denied panels |
| `market/up` | `#0f7a55` | `#5fd3a4` | rise or buy, always with ▲ and a word |
| `market/down` | `#bc002d` | `#ff8fa6` | fall or sell, always with ▼ and a word |

**Hiru** is a third theme used by the Itonami shell. It is the light scheme with five overrides from `figma-hiru.json`: `background #eaf7ff`, `surface #dceffc`, `text #102b43`, `muted #355b76`, `border #7a9db7`. OSDK components render in light under Hiru. *Established: @awai/ui 0.2.*

Rules for use:

- Pick a role by meaning, not by the hex value. A selected tab is `container` + `primary` because it is selected, not because it is blue.
- Light and dark are complete sets. Do not adjust one role in one mode only.
- **Established (measured in `test/tokens.test.ts`):** in light, dark and Hiru, `text`, `muted`, `primary` and `error` reach at least 4.5:1 on `background` and `surface`. `onPrimary`/`primary` and `onContainer`/`container` reach 4.5:1 as well.
- **Established (measured):** `border` is below 3:1 against `background` in light (1.35:1) and dark (2.23:1). It is a divider color. The edge of anything a person must find or operate, such as an input or a toggle, uses `muted`, which clears 3:1. This matches the @awai/ui field style.
- Only the semantic roles above and market `up`/`down` are mirrored in `@awai/storybook`. The other market/status variables named in the design system (`up-container`, `down-container`, `grid`, `neutral`, `status/warning`, `status/warning-container`, `status/info-container`, `status/scrim`) are not in the repository as values. **Unverified:** add them only after reading them from Figma.

Implementation: `@awai/storybook/theme.css` writes these as `--awai-*` custom properties under `[data-awai-theme="light" | "dark" | "hiru"]`, using the same variable names as `@awai/ui`. The decorator sets the attribute. Tokens are also exported as TypeScript from `@awai/storybook/tokens`.

## 3. Typography

**Established (rule 9 and @awai/ui):** the typeface is Noto Sans JP, loaded from a bundled local file. There are no remote fonts.

| Step | Size / line height | Weight | Use |
| -- | -- | -- | -- |
| title | 22 / 33 | 500 | screen title (`h1`) |
| heading | 20 / 30 | 500 | section title (`h2`) |
| body | 16 / 24 | 400 | running text, table cells |
| label | 14 / 22 | 500 | buttons, field labels, state words |
| caption | 12 / 18 | 400 | navigation labels, chips |

- Text is set in `rem`, so the person's text-size setting applies. At 200% text size, text wraps and the screen scrolls vertically; nothing is cut off. *Established: rule 9.*
- **Proposal:** numbers in tables and stats use `font-variant-numeric: tabular-nums` so digits line up.
- **Proposal:** use no more than two weights (400, 500) on one screen. Emphasis comes from position and size, not from bold.
- `@awai/storybook` does not ship the font file. An app copies the @awai/ui font asset or provides its own local copy. Without one, the stack falls back to `Noto Sans CJK JP`, then `system-ui`.

## 4. Spacing

**Established (rule 10):** 4, 8, 16, 24, 32 and 48. The Figma variable `space-compact` adds 12, used inside dense controls (button padding, field padding). Variables are `--awai-space-xs` to `--awai-space-2xl` and `--awai-space-compact`.

- **Proposal:** space inside a group is smaller than space between groups. Use 8 inside, 16 or 24 between, and 32 or 48 between page sections.
- **Proposal:** use logical properties (`padding-inline`, `margin-block`) so a right-to-left locale needs no new layout. *This applies the interface-principles rule on logical CSS.*

## 5. Radius

Sources disagree:

- Design system rule 10 lists **8 / 12 / 16 / 28 / 999**.
- The Figma Android v2 variable `shape-medium` is **20**, and @awai/ui cards use it through `--awai-radius-medium`.

**Rule that applies:** the design system says Figma owns composition and code owns behavior. Both the Figma variable and the shipped code use 20, so 20 stays. The scale is 8 / 12 / 16 / 20 / 28 / 999, and rule 10 is read as an incomplete list. This is a reconciliation, not an owner decision. The design system page should record it the next time an owner reviews it.

| Token | px | Use |
| -- | -- | -- |
| `radius-sm` | 8 | swatches, small marks |
| `radius-md` | 12 | fields, state panels |
| `radius-lg` | 16 | large panels |
| `radius-medium` (Figma `shape-medium`) | 20 | cards |
| `radius-large` (Figma `shape-large`) | 28 | search field, sheets |
| `radius-full` | 999 | buttons, chips, selected pills |

## 6. Elevation and borders

**Established (@awai/ui):** Awai separates regions with color (`surface` on `background`) and with 1px lines, not with shadows. There is no shadow token.

- **Proposal:** a region that needs to stand out uses `surface`. A region that must also be found in forced-colors mode adds a 1px border. In `forced-colors: active` every panel, chip and button gets a `CanvasText` border (implemented in `theme.css`).
- **Proposal:** sheets and dialogs that cover content use the scrim from `status/scrim` once its value is read from Figma. Until then, use the native `<dialog>` backdrop. *Unverified.*

## 7. Focus

**Established (@awai/ui):** keyboard focus is a 3px solid outline in `primary`, offset 3px, shown on `:focus-visible`. In forced-colors mode the outline uses `Highlight`.

- Focus is never removed without a replacement. A composite control such as the search field moves the ring to its container (`:focus-within`).
- **Proposal:** after a dialog closes, focus returns to the control that opened it. After a failed submission, focus moves to the first field with an error. The OSDK React QA fixture already exercises both.

## 8. Motion

**Established:** respect reduced motion. A changed price is shown once with color and an arrow and never blinks (rule 12). Under `prefers-reduced-motion: reduce`, `theme.css` turns animations and transitions off inside Awai roots.

- **Proposal:** motion confirms a change that the person caused, such as opening a disclosure. It is never the only sign of a change.
- **Proposal:** no motion token exists yet. Keep transitions at or under 200ms with a standard ease, and the loading mark at 1.2s per turn. When Figma defines motion variables, replace these values.

## 9. State language

**Established (rule 4 and interface principles):** loading, empty, error (with retry), denied, stale, unknown and unavailable are different states. Each state shows a word, not only a color.

| State | Means | Must show | Must not show |
| -- | -- | -- | -- |
| loading | a request is in progress | a state word and the subject being loaded | placeholder numbers |
| empty | the request succeeded and returned nothing | what will appear here, and one first action if it helps | an error tone |
| error | the request failed | what failed, that nothing changed, and a retry | raw stack traces |
| denied | the person or agent has no access, or declined consent | that nothing was loaded or sent | a retry that bypasses the decision |
| unavailable | the service could not be reached | that no value is shown because none was fetched | old values presented as current |
| stale | values may be out of date | when they were last fetched, and that they do not refresh automatically | a live indicator |
| unknown | the value was never fetched or measured | the word "unknown" or "not measured" | zero |

- `StateNotice` in `@awai/storybook` implements this. The mark shape differs for each state (solid, dashed, dotted or square) and every state has a visible word supplied by the app. Error and denied are announced as alerts; the others as polite status.
- `osdkLoadState()` maps an OSDK hook result to these states. HTTP 401/403 become denied. HTTP 404/503 and transport failures become unavailable. Any other error becomes error. Data that is `undefined` and not loading becomes unknown, never empty.

## 10. Actions and consent boundaries

**Established (rules 3, 7 and 8):**

- Only the canonical `kotoba-client-runtime` consent host asks for approval of an external operation. Components do not draw an approval button, batch approvals or remember them.
- Orders, transfers and deletions use the destructive style or a confirmation and say what cannot be undone.
- Demo and devnet content always carries a chip. Nothing pretends to be production or real money.

For OSDK actions (*Established: tests/osdk-react-qa*): the first call is `VALIDATE_ONLY`. Only after explicit confirmation is the same unchanged parameter set applied with `VALIDATE_AND_EXECUTE`. A cancelled confirmation sends nothing.

For Storybook (*Proposal*):

- Stories are read-only by default. The shared package ships no action story.
- If an app adds an action story, its fixture answers `VALIDATE_ONLY` only. The story says the result is a validation and that nothing was recorded. Any route for `VALIDATE_AND_EXECUTE` returns an explicit fixture response, and the story text says it is a fixture.
- A story never shows "saved", "sent" or "approved" for a write that did not happen.

## 11. Numbers and units

**Established (rule 6):** thousands separators, right-aligned numbers and a stated unit. Raw integers from a node are labeled 生値 (raw value) and are never shown as a currency.

- **Proposal:** format with `Intl.NumberFormat` for the active locale. Do not build number strings by hand.
- **Proposal:** put the unit in the column header or label when every row shares it ("Items (count)"). Otherwise put it next to each value.
- **Proposal:** a missing value is "—" with an accessible name such as "no value". It is never `0`.

## 12. Data visualization

**Established:** never color alone (rule 5). Charts show illustrative data only when they are labeled as illustrative (the Torihiki proposal does this).

- **Proposal:** every chart has a text title, labeled axes with units, and a table or summary that gives the same values to people who cannot see the chart.
- **Proposal:** series are told apart by position, label or pattern as well as by color. Up and down use `market/up` and `market/down` with ▲/▼ and a word.
- **Proposal:** a chart built from fixture data carries the same demo chip as any other fixture content.

## 13. Density and adaptive layout

**Established:** touch targets are at least 48dp; buttons are 52px tall in @awai/ui. Primary actions sit within thumb reach at the bottom (rule 7). Inside an app, use 3 to 5 bottom tabs. Back is top left and the OS back gesture also works (rule 11).

Sources disagree on targets: the OSDK React QA fixture uses 44 CSS px for a fine pointer and 48 for a coarse pointer. That is a fixture setting for its own test matrix. **Rule that applies:** the Awai minimum is 48 (Figma `target-min`) for every pointer. `--awai-target` is 48.

- **Proposal:** design at 360 and 320 CSS px wide first, then let content grow to a readable line length (about 40rem for text-heavy views).
- **Proposal:** tables that do not fit at 320px either scroll horizontally inside a labeled region or switch to stacked label–value rows. They never shrink the text.

## 14. Content and localization

**Established (interface principles, "Language as a component"):** product copy lives behind stable keys using MessageFormat 2. Translate whole messages with named placeholders. Do not join a number, a unit and a verb in a fixed order. Let text wrap.

- Components in `@awai/storybook` take every visible string from the caller. They have no built-in Japanese or English copy.
- **Proposal:** every component with text has at least one Japanese story and one longer English story, so line breaking and growth are reviewed early.
- **Proposal:** labels name the action ("Try again", "再試行"). They do not use internal terms ("refetch", "ObjectSet").

## 15. Storybook naming and story-state coverage

*Proposal.*

- Titles use `Area/Component`: `Foundations/…`, `Components/…`, `OSDK/…` and `Screens/…`. Apps add their product as the first segment when they share a Storybook (`Itonami/Screens/Review`).
- Story names describe the state, not the test: `Ready`, `Empty`, `Loading`, `Denied`, `Error`, `Unavailable`, `Stale`, `Ready (dark)`.
- A data-driven component has a story for every state in section 9 that it can reach. The minimum is ready, empty, loading and error. Add denied when access can be refused and unavailable when the service can be unreachable.
- At least one story per component runs in dark, using `globals: { awaiTheme: "dark" }`.
- Fixture rows are obviously synthetic ("Sample note A"). They never copy real people, organizations, prices or device identifiers, and the screen shows a demo chip.

## 16. OSDK React composition

*Established in this package (`packages/awai-storybook`) and tested in `test/`.*

```
OsdkProvider (real @osdk/react)
└─ OsdkThemeProvider (@osdk/react-components/experimental/theme)
   └─ [data-awai-theme] root (light | dark | hiru)
      └─ story
```

- `withAwaiOsdk()` is the Storybook decorator. For each story it builds a fresh client, so caches and fixture logs reset when the story changes. It disposes the client on unmount, which rejects any pending fixture request.
- A story chooses its client with `parameters.awaiOsdk`: a `client`, a `clientFactory`, or `fixtures` (routes for the in-memory transport). Without any of these, it gets an empty fixture client that refuses every request.
- The fixture transport accepts only an `https://<name>.invalid` origin, never calls the global `fetch` and uses a placeholder token that is not a credential. A request without a route fails and is recorded in `transport.unexpected`.
- `installStoryNetworkGuard()` in `preview.ts` blocks fetch, XHR, WebSocket, EventSource and beacons to any origin except the page's own.
- Generated SDKs, ontology identifiers, fixtures and credentials stay in the app. The shared package ships only the contract (`FixtureRoute`, `objectFixtureRoutes`, `fixtureError`) and no ontology of its own. Its stories use a synthetic `FixtureNote` type that is not exported.

## 17. Accessibility acceptance

A component story set is accepted when:

1. Every interactive element has an accessible name and is reachable and operable by keyboard. Focus is visible (section 7).
2. Text contrast is at least 4.5:1, and control boundaries are at least 3:1, in light, dark and Hiru. The token pairs are checked in `test/tokens.test.ts`. A component that adds a new pair adds it there.
3. State is given in words as well as color or shape (section 9). Errors are announced.
4. The layout survives 200% text and 320 CSS px width without clipping.
5. Reduced motion stops non-essential animation.
6. Japanese and English copy both fit.

**Unverified for this package:** screen reader passes (TalkBack, VoiceOver), real Japanese IME input, Android WebView rendering at 48dp, and comparison with the Figma design-system page. None of these has been run for `@awai/storybook`. Record them as separate evidence when they are done, as the OSDK React QA README asks.

## 18. Change governance

- **Established:** changing navigation, the shell or the visual identity needs an owner design decision. A proposal goes next to the baseline and never edits it. Report a difference between Figma and code; do not silently make one match the other.
- **Proposal:** a token change starts in Figma, then updates `packages/awai-ui/tokens/*.json`. `@awai/storybook` copies the values and its drift test fails until the copy matches. Never change a value only in `@awai/storybook`.
- **Proposal:** a "Proposal" in this document becomes "Established" only when an owner decision is recorded in the design system page with a date and a link. Nothing in this document records an owner decision.
- **Proposal:** a new state, token or naming rule is added here first with its label, then implemented with a story and a test.

## Open items

- Owner review of the radius reconciliation (section 5) and of every proposal in this document.
- Values for the market/status variables other than `up` and `down`.
- Figma library publication, device comparison and assistive technology checks (section 17).
- Rendering the built Storybook inside the Awai OS Android VM WebView. Only the jsdom and static-build checks listed in the package README have run so far.
