# Awai VM CI replacement plan for GitHub-hosted workflows (2026-12-16)

Scope `codex:AWAI-4352`. Rule `awai-ci-execution-plane-2026-12-16` (west-manifest ontology): CI, CS and CD for the owned 4 orgs run on the Awai VM, network and OS plane with OSDK receipts. GitHub Actions is never the canonical plane.

Inventory: 78 repositories and 130 workflows that use GitHub-hosted runners (cloud-itonami, network-awai, kotoba-lang and com-junkawasaki; mithril-lang and external orgs excluded). The machine-readable copy is `awai-vm-ci-replacement-plan-20261216.json`.

## Lanes

| Lane | Workflows | Action |
|---|---|---|
| Replaced (`done`) | 2 | Already moved to `.awai/ci.json` + `awai-repo-ci.mts` (status `awai-vm/<job>`). The hosted file is dispatch-only. |
| Generator osdk-ci.yml (`main-sweep`) | 6 | Removed by the step-3 default-branch migration (`awai-pr-ci.mts migrate-batch`, branch `bot/awai-ci-plane`). Gated by `awai-vm/osdk-check`. |
| Repo CI on gad (`repo-ci`) | 64 | Port the job steps to `.awai/ci.json` (image `awai-ci-node24:YYYYMMDD`). Dependency install gets reviewed egress, and steps run with `--network none`. Then set the hosted workflow to `workflow_dispatch` only, or delete it. |
| Scheduled job on gad (`awai-vm-scheduled`) | 20 | Move cron or bot work to an Awai VM scheduled job with an OSDK receipt in the itonami-vm ledger. Pushes go through a normal-commit PR and never a force push. |
| CD with Handan deploy-gate (`awai-vm-cd`) | 9 | Move to Awai VM CD under `handan-deploy-policy.mts`: deploy-gate, verified rollback and a live HTTP probe. Provisioning credentials or tokens is `requiresOwner: true` and is not done by agents. |
| Native or multi-arch image (`native-image`) | 24 | Needs a new allowlisted CI image (for example `awai-ci-native:YYYYMMDD` with rust, nix or arm64) or an Awai OS Cuttlefish lane. Add the image to `ALLOWED_IMAGE_RE` first, then port the job like repo-ci. |
| Mac mini Awai VM host (`mac-host`) | 5 | These workflows have only macOS or Windows runners. They need a Mac mini Awai VM host executor (headless, with no macOS GUI, Keychain or TCC verification). Until that exists, they stay as dispatch-only comparisons. |

## Order

1. `main-sweep`: already running (step 3). Nothing else to do per repo.
2. `repo-ci`: the cheapest lane, because the runner and image already exist. Port in waves of 10 repos. Each PR carries its own `awai-vm/<job>` status and is squash-merged.
3. `awai-vm-scheduled`: these are mostly `regenerate.yml` bots. Fold them into the Ontologic fleet worker schedule on gad.
4. `native-image`: build and allowlist the native image, then port.
5. `awai-vm-cd`: agents prepare the deploy-gate wiring, and the owner provisions credentials (`requiresOwner: true`).
6. `mac-host`: blocked until a Mac mini Awai VM host executor exists. They stay as dispatch-only comparisons.

## Per-repository plan

| Repository | Workflow | Hosted runners | Lane |
|---|---|---|---|
| cloud-itonami/app-itonami-cloud-itonami-app | `ci.yml` | ubuntu-latest, windows-latest | `repo-ci` |
| cloud-itonami/app-itonami-cloud-itonami-app | `leftover-jvm-tests.yml` | ${{ matrix.os }} | `native-image` |
| cloud-itonami/app-itonami-cloud-itonami-app | `mobile-bundle.yml` | ubuntu-latest | `awai-vm-cd` |
| cloud-itonami/app-itonami-cloud-itonami-app | `otehon-workspace.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-cloud-itonami-isco-2423 | `regenerate.yml` | ubuntu-latest | `awai-vm-scheduled` |
| cloud-itonami/app-itonami-cloud-itonami-isic-5820 | `regenerate.yml` | ubuntu-latest | `awai-vm-scheduled` |
| cloud-itonami/app-itonami-cloud-itonami-isic-6202 | `ci.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-cloud-itonami-isic-6202 | `regenerate.yml` | ubuntu-latest | `awai-vm-scheduled` |
| cloud-itonami/app-itonami-cloud-itonami-isic-6310 | `ci.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-cloud-itonami-isic-6310 | `regenerate.yml` | ubuntu-latest | `awai-vm-scheduled` |
| cloud-itonami/app-itonami-cloud-itonami-isic-6810 | `ci.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-cloud-itonami-isic-6810 | `osdk-parity.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-cloud-itonami-isic-6810 | `regenerate.yml` | ubuntu-latest | `awai-vm-scheduled` |
| cloud-itonami/app-itonami-cloud-itonami-isic-6910-legalsupport | `app.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-cloud-itonami-isic-7810 | `ci.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-cloud-itonami-isic-7810 | `regenerate.yml` | ubuntu-latest | `awai-vm-scheduled` |
| cloud-itonami/app-itonami-cloud-itonami-isic-7830 | `ci.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-cloud-itonami-isic-7830 | `regenerate.yml` | ubuntu-latest | `awai-vm-scheduled` |
| cloud-itonami/app-itonami-cloud-itonami-isic-8299 | `ci.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-cloud-itonami-isic-8299 | `regenerate.yml` | ubuntu-latest | `awai-vm-scheduled` |
| cloud-itonami/app-itonami-cloud-itonami-isic-9499 | `app.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-cloud-itonami-isic-9499 | `osdk-parity.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-dougaka | `semantic-studio.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-egov | `test.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-fumibako | `capture.yml` | ubuntu-latest | `awai-vm-scheduled` |
| cloud-itonami/app-itonami-global-collection-dashboard | `app-host.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-global-collection-dashboard | `app.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-global-energy-datoms | `contract.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-global-energy-datoms | `upstream-drift.yml` | ubuntu-latest | `awai-vm-scheduled` |
| cloud-itonami/app-itonami-global-legislation-datoms | `contract.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-gyomu-qa | `host-publisher.yml` | ubuntu-latest | `awai-vm-cd` |
| cloud-itonami/app-itonami-gyomu-qa | `osdk-ci.yml` | ubuntu-latest | `main-sweep` |
| cloud-itonami/app-itonami-itonami-agent | `cron-store-linux-native.yml` | ubuntu-latest | `native-image` |
| cloud-itonami/app-itonami-itonami-agent | `notepad-guest-linux-native.yml` | ubuntu-latest | `native-image` |
| cloud-itonami/app-itonami-itonami-agent | `oracle-otehon-cljc.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-itonami-registry | `pages.yml` | ubuntu-latest | `awai-vm-cd` |
| cloud-itonami/app-itonami-itonami-registry | `validate.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-kokyaku | `osdk-conformance.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-kumade | `osdk-conformance.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-monya | `unit.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-mottai | `osdk-conformance.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-syachi | `ci.yml` | ubuntu-latest, macos-26 | `repo-ci` |
| cloud-itonami/app-itonami-tsukuru | `test.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/app-itonami-ui-review | `live-review.yml` | ubuntu-latest | `awai-vm-scheduled` |
| cloud-itonami/app-itonami-ui-review | `review.yml` | ubuntu-latest | `awai-vm-scheduled` |
| cloud-itonami/itonami | `ci.yml` | ubuntu-latest, macos-15 | `done` |
| cloud-itonami/itonami-agent | `cron-store-linux-native.yml` | ubuntu-latest | `native-image` |
| cloud-itonami/itonami-agent | `foundry-receipt.yml` | ubuntu-latest | `awai-vm-cd` |
| cloud-itonami/itonami-agent | `macos-headless-fixture.yml` | macos-26 | `mac-host` |
| cloud-itonami/itonami-agent | `macos-public-funds-receipt.yml` | macos-26 | `mac-host` |
| cloud-itonami/itonami-agent | `macos-turn-preflight.yml` | macos-26 | `mac-host` |
| cloud-itonami/itonami-agent | `notepad-guest-linux-native.yml` | ubuntu-latest | `native-image` |
| cloud-itonami/itonami-agent | `oracle-otehon-cljc.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/itonami-agent | `otehon-app.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/itonami-lib | `app-host.yml` | macos-latest | `mac-host` |
| cloud-itonami/itonami-lib | `app.yml` | ubuntu-latest | `repo-ci` |
| cloud-itonami/itonami-lib | `ci.yml` | ubuntu-latest, macos-latest | `repo-ci` |
| com-junkawasaki/ghosthacker | `ghost-egg-checks.yml` | ubuntu-24.04 | `repo-ci` |
| com-junkawasaki/ghosthacker | `torishima-review.yml` | ubuntu-24.04 | `awai-vm-scheduled` |
| com-junkawasaki/webmaster | `deploy.yml` | ubuntu-latest | `awai-vm-cd` |
| com-junkawasaki/west-manifest | `agent-rule-ontology.yml` | ubuntu-latest | `repo-ci` |
| com-junkawasaki/west-manifest | `osdk-parity.yml` | ubuntu-latest | `repo-ci` |
| kotoba-lang/aiueos | `ci.yml` | ubuntu-latest | `repo-ci` |
| kotoba-lang/amu | `mac-selfhost-aiueos.yml` | macos-15, ubuntu-24.04-arm, ubuntu-latest | `native-image` |
| kotoba-lang/amu | `native-checked-definition.yml` | ${{ matrix.runner }} | `native-image` |
| kotoba-lang/amu | `native-checked-source.yml` | ${{ matrix.runner }} | `native-image` |
| kotoba-lang/amu | `native-controller-profile.yml` | ubuntu-latest | `native-image` |
| kotoba-lang/amu | `native-definition-build.yml` | ${{ matrix.runner }} | `native-image` |
| kotoba-lang/amu | `native-definition-cid.yml` | ${{ matrix.runner }} | `native-image` |
| kotoba-lang/amu | `native-definition-graph.yml` | ${{ matrix.runner }} | `native-image` |
| kotoba-lang/amu | `selfhost-native.yml` | ubuntu-latest, ubuntu-24.04-arm, ${{ matrix.runner }} | `native-image` |
| kotoba-lang/app-itonami-dynamics | `ci.yml` | ubuntu-latest | `repo-ci` |
| kotoba-lang/app-itonami-global-legislation-datoms | `contract.yml` | ubuntu-latest | `repo-ci` |
| kotoba-lang/app-itonami-kaisha | `ci.yml` | ubuntu-latest | `repo-ci` |
| kotoba-lang/kotoba-lang | `native-site-linux.yml` | ubuntu-24.04 | `native-image` |
| kotoba-lang/kotoba-lang | `native-site-release-observation.yml` | ubuntu-24.04 | `awai-vm-scheduled` |
| kotoba-lang/kotoba-lang | `native-typed.yml` | macos-latest | `mac-host` |
| kotoba-lang/kotobase-peer | `ci.yml` | ubuntu-latest | `repo-ci` |
| kotoba-lang/murakumo | `ci.yml` | ubuntu-latest | `repo-ci` |
| kotoba-lang/murakumo | `leftover-jvm.yml` | ubuntu-latest | `native-image` |
| kotoba-lang/murakumo | `qwen38-runpod-serverless-image.yml` | ubuntu-latest | `awai-vm-cd` |
| network-awai/app-deai | `ci.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-disclosures | `check.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-abaki | `market-watch.yml` | ubuntu-latest | `awai-vm-scheduled` |
| network-awai/app-itonami-adserver | `cljk-parse.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-adserver | `osdk-ci.yml` | ubuntu-latest | `main-sweep` |
| network-awai/app-itonami-bunsho | `browser-selfhost.yml` | macos-15, ubuntu-24.04 | `native-image` |
| network-awai/app-itonami-cloud-itonami-isic-6810 | `ci.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-cloud-itonami-isic-6810 | `regenerate.yml` | ubuntu-latest | `awai-vm-scheduled` |
| network-awai/app-itonami-comet | `test.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-egov | `test.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-hakkou | `verify.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-hibiki | `verify.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-hirameki-etz | `verify.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-hyokeisan | `browser-selfhost.yml` | macos-15, ubuntu-24.04 | `native-image` |
| network-awai/app-itonami-kabi | `verify.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-kaisha | `test.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-ki | `verify.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-kinoko | `verify.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-kiyome | `verify.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-kobo | `verify.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-koke | `verify.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-legal-entity-collector | `test.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-market | `market-data-pages.yml` | ubuntu-latest | `awai-vm-cd` |
| network-awai/app-itonami-market-android | `market-pages.yml` | ubuntu-latest | `awai-vm-cd` |
| network-awai/app-itonami-training | `ci.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-tsukuru | `test.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-yataverse | `ci.yml` | ubuntu-latest | `repo-ci` |
| network-awai/app-itonami-zuhyo | `browser-selfhost.yml` | macos-15, ubuntu-24.04 | `native-image` |
| network-awai/app-mailer | `osdk-ci.yml` | ubuntu-latest | `main-sweep` |
| network-awai/app-world-dynamics | `osdk-ci.yml` | ubuntu-latest | `main-sweep` |
| network-awai/app-world-observatory | `osdk-ci.yml` | ubuntu-latest | `main-sweep` |
| network-awai/awai-format | `otehon-format.yml` | ubuntu-latest | `repo-ci` |
| network-awai/awai-fs | `osdk-ci.yml` | ubuntu-latest | `main-sweep` |
| network-awai/awai-os | `nixos-module.yml` | ubuntu-24.04, ubuntu-latest | `native-image` |
| network-awai/awai-os | `otehon-network-update.yml` | ubuntu-latest | `awai-vm-scheduled` |
| network-awai/awai-os | `otehon-storage-reboot.yml` | ubuntu-latest | `awai-vm-scheduled` |
| network-awai/awai-os | `sanka-vm-gate.yml` | ubuntu-latest | `native-image` |
| network-awai/awai-os | `cicscd-toc-osdk.yml` | ubuntu-latest | `done` |
| network-awai/cloud-itonami | `ci.yml` | ubuntu-latest | `repo-ci` |
| network-awai/cloud-itonami | `deploy.yml` | ubuntu-latest | `awai-vm-cd` |
| network-awai/cloud-itonami | `nudge-scan.yml` | ubuntu-latest | `awai-vm-scheduled` |
| network-awai/cloud-itonami | `ux-quality.yml` | ubuntu-latest | `repo-ci` |
| network-awai/cloud-murakumo-usb-installer | `nixos-module.yml` | ubuntu-latest | `native-image` |
| network-awai/itonami-sdk | `ci.yml` | ubuntu-latest | `repo-ci` |
| network-awai/network-awai-apex | `awai-fs-readiness.yml` | ubuntu-latest | `native-image` |
| network-awai/network-awai-apex | `otehon-car.yml` | ubuntu-latest, macos-15 | `native-image` |
| network-awai/network-awai-apex | `otehon-owner-store.yml` | ubuntu-latest | `native-image` |
| network-awai/nexus-x402 | `ad-slot-reconciliation.yml` | ubuntu-24.04 | `awai-vm-scheduled` |
| network-awai/nexus-x402 | `osdk-conformance.yml` | ubuntu-24.04 | `repo-ci` |
