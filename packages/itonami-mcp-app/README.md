# Itonami MCP app (pilot, AWAI-4389)

Connects Awai apps (Tauri APK / desktop apps from Itonami Store) to agent hosts. Install this one package into an
agent; it offers each connected Awai app's operations as MCP tools and its screens as MCP Apps `ui://` resources.
Owner decision 2026-12-10; design in `docs/otehon/dapp-package-osdk-design-20261210.md` §6.

- `server.mts`: stdio MCP server (protocol 2025-11-25, no dependencies). Loads the apps in `apps.json`.
- `plugin.json` + `mcp.json` (agent-plugins.org 1.0.0) and `.claude-plugin/plugin.json` (Claude Code; `claude plugin validate` passes).
- Writes ask the user through MCP elicitation, naming the app, operation and change. A host that cannot ask gets no writes.

```sh
node --test test/*.test.mts
claude --plugin-dir packages/itonami-mcp-app   # from the awai-os checkout
```

Screens are the Awai app's own UI (AWAI-4390): `apps/yotei/operations/screen.mts` inlines Yotei's index.html, app.js,
styles and Awai UI into one `ui://network.awai.yotei/app` file and swaps only the Awai Shell host's storage for the
app-only tools `yotei_get_state` / `yotei_put_state` (each save asks the user). The shared `packages/awai-ui/dist`
assets and the 12 standard-app `dist` bundles are checked in so a clean checkout can serve screens without a per-app
build step.

Yotei's bridge/Android identity is `network.awai.yotei`, matching the installed APK. Its Tauri desktop identifier and
Awai Shell host storage key remain `network.itonami.yotei` (`apps/yotei/src-tauri/tauri.conf.json` and
`apps/yotei/src/app.js`), so desktop and Android identities are kept explicit rather than rewritten together.

Pilot limits: operations run in this process against a separate state file (`$YOTEI_STATE`), not the installed app's
data; the plugin runs from an awai-os checkout. Next: device bridge (Android provider, desktop IPC) and the consent
card in the Awai app's own window.

## Preparing the screens from pinned sources

Use a fresh Awai OS checkout, Node 24, pnpm and installed packages/awai-ui
dependencies. Set AWAI_SOURCES to the parent of network-awai and cloud-itonami
with the Git objects pinned in protocol-evidence.json. From this package run
`pnpm run screens:build`. The builder checks the owner, package ID, operation
and screen sources, then builds the same Vite UI used by each Tauri app.
It refuses to replace existing external app bundles. A partial setup can
resume with `node build-screens.mts memo ongaku` for the missing names.
Build workspaces stay in .agent-output/mcp-screens for inspection.

Itonami uses the owner lock in apps/itonami. Yotei uses the Awai OS
apps/yotei implementation together with its own state and bridge. Its separate
app-yotei implementation has the same package ID and different operations.
Tanaoroshi supplies a host screen. Neither an identity match nor a screen
grants access to another installation's state.

Run `pnpm run screens:check` for source verification and
`pnpm run screens:verify` for a stdio read of every registered screen, tool
mode checks and refusal of writes without host elicitation.
