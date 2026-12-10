# Juice for Awai OS design drafts

[AWAI-4310](https://linear.app/kotobalabs/issue/AWAI-4310) tracks the first use
of [Juice Platform](https://tryjuice.ai/platform/docs). Start with the
[Awai Home brief](juice-awai-home-brief.md) for Manimani on phone and desktop.
Juice returns a standalone HTML draft. Use it to explore hierarchy, spacing,
copy and states before making an editable proposal alongside the existing
Figma design.

## Generate a private draft

Use Node.js 22+ and expose a Juice API key as `JUICE_API_KEY` in your
development shell via your secret manager. Keep the key out of the brief and
repository. The submit command sends the brief to Juice and starts one
credit-billed job. Use public product information and synthetic fixtures in the
brief. Leave out private Figma exports, real conversations and account details.

From the repository root, run:

```sh
node scripts/design/juice.mjs submit docs/design/juice-awai-home-brief.md awai-4310-pilot-01
node scripts/design/juice.mjs status GENERATION_ID
node scripts/design/juice.mjs download GENERATION_ID /tmp/awai-4310-juice.html
```

Use the returned `gen_…` ID in place of `GENERATION_ID`. Check status while
pending or processing and download after completion. A retry of `submit` uses
the same idempotency key for the same brief and run ID. If the result of a
submit is uncertain, keep both inputs identical. Use a new run ID deliberately
when requesting another paid generation.

The tool does not publish a share link. Treat downloaded HTML as untrusted.
Review it in an isolated browser profile with network access disabled. Juice
can include hosted images even when the brief asks to omit them. If a reviewed
proposal needs an image, bring a vetted copy into the design workflow. Juice
keeps jobs and hosted assets until deleted. Use the provider dashboard to
delete a draft when it is no longer needed.

## Review in Figma

Compare the draft with [AWAI-3773](https://linear.app/kotobalabs/issue/AWAI-3773)
and the [Awai design system](awai-design-system.md). Check phone and desktop
layouts, Japanese text at 200%, keyboard focus, the route to classic home and
the unavailable-model state. Rebuild selected ideas as editable Figma frames
using the existing components and tokens. Record the generation ID, completion
time, credits, proposed node and accepted differences in AWAI-4310.

The [Figma-first workflow](../otehon/design-first.md) applies to product UI
changes. Juice runs on the developer workstation and requires no Android
runtime integration.
