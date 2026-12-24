// Host operations as OSDK Actions (item 1336, scope codex:osdk-coverage, area script-wrapping).
//
// The operator programs of the 7735HS persistence and PXE install route (android/desktop/persistence) and
// of the LAN netboot (android/desktop/netboot) are reached only through these Actions. Same engine as
// gates.mts: VALIDATE_ONLY (`plan`) resolves the fixed program and digests it into a receipt;
// VALIDATE_AND_EXECUTE (`run --receipt`) refuses without the matching receipt. No shell; the caller
// passes only the program's own arguments after `--`, and every program keeps its own pins and refusals.
//
//   node host-ops.mts list
//   node host-ops.mts plan <op> -- <program arguments>
//   node host-ops.mts run <op> --receipt <receiptDigest> -- <the same arguments>
//
// Payload operations are the BusyBox programs that run inside the device initrd; the host never runs
// them, and `plan` reports their digests for the initrd that carries them.
import { pathToFileURL } from "node:url";
import { gateCli, type Gate } from "./gates.mts";

const P = "android/desktop/persistence", N = "android/desktop/netboot";
// The pc-ab-device tools the virtio Job kit carries (make-kit.sh) and the Job runs (build-inside.sh, make-tf-disk.py):
// their digests go into the receipt, and the guarded kit scripts start them only inside these Actions.
const VIRTIO_KIT_TOOLS = [
  "android/desktop/pc-ab-device/apply.py", "android/desktop/pc-ab-device/apply-shipping-debug-lockdown.py", "android/desktop/pc-ab-device/pc-firmware.py",
  "android/desktop/pc-ab-device/updater-feed.py", "android/desktop/pc-ab-device/make-tf-disk.py", "android/desktop/pc-ab-device/install-product-efi.py",
  "android/release-signing/prepare-target-files.py",
];
const nodeOp = (id: string, kind: "action" | "verifier", runsOn: Gate["runsOn"], program: string, description: string): Gate =>
  ({ id, kind, runsOn, passthrough: true, description, programs: [program], steps: [{ argv: ["node", program] }] });

export const HOST_OPS: Gate[] = [
  // persistence route (operator host on the isolated direct LAN)
  nodeOp("persistence-patch-ipxe", "action", "lab-lan-host", `${P}/patch-ipxe.mjs`, "Patch the pinned iPXE EFI's embedded script for a boot profile (PE layout preserved): <ipxe.efi> <profile> <out.efi>"),
  nodeOp("persistence-extract-initrd-input", "action", "lab-lan-host", `${P}/extract-initrd-input.mjs`, "Extract one digest-pinned regular file from a concatenated newc initrd: <initrd> <name> <sha256> <out>"),
  nodeOp("persistence-serve-artifacts", "action", "lab-lan-host", `${P}/serve-artifacts.mjs`, "Serve the digest-pinned boot artifacts of a persistence profile: <dir> <manifest.json>"),
  nodeOp("persistence-serve-install", "action", "lab-lan-host", `${P}/serve-install.mjs`, "Serve the PXE installer artifacts and the install image: <dir> <manifest.json>"),
  nodeOp("persistence-activate-route", "action", "lab-lan-host", `${P}/activate-route.mjs`, "Move the operator boot-directory symlink to a new directory, keeping the old one: <plan.json> <record.json>"),
  nodeOp("persistence-switch-route", "action", "lab-lan-host", `${P}/switch-route.mjs`, "Switch the owned boot symlink again: <record.json> <new-dir> <pins.json> <out.json>"),
  nodeOp("persistence-collect-boot-log", "verifier", "lab-lan-host", `${P}/collect-boot-log.mjs`, "Receive the bounded boot log stream of the fixed target: <log> [profile...]"),
  nodeOp("persistence-capture-device", "action", "lab-lan-host", `${P}/capture-device.mjs`, "Capture the fixed device's state, encrypted locally before export: <adb serial> <keychain-helper> <new-dir>"),
  nodeOp("persistence-disk-witness", "verifier", "lab-lan-host", `${P}/disk-witness.mjs`, "Read-only partition identity and protected-region digests: <before.json>"),
  nodeOp("persistence-install-image-models", "action", "lab-lan-host", `${P}/install-image-models.mjs`, "Provision the pinned image models on the handed-off device (no partition, boot or account operations)"),
  nodeOp("persistence-prepare-small-image-templates", "action", "lab-lan-host", `${P}/prepare-small-image-templates.mjs`, "Stage the digest-pinned empty filesystem templates (never user data, never formats a device)"),
  // netboot
  nodeOp("netboot-select-primary-display", "action", "lab-lan-host", `${N}/select-primary-display.mjs`, "Patch the pinned persistent iPXE input to disable the other DRM connector (AWAI-3049)"),
  // repository and SDK tools not owned by build-ops / build-recipes
  { id: "avd-measure", kind: "verifier", runsOn: "operator-mac", passthrough: true, description: "Export a local Awai VM resource snapshot (no traffic, no device identity): <instance folder>", programs: ["android/avd/mac-launcher/measure.py"], steps: [{ argv: ["python3", "-I", "android/avd/mac-launcher/measure.py"] }] },
  { id: "min-sdk-floor", kind: "verifier", runsOn: "android-sdk-host", passthrough: true, description: "List the Android APIs a host's classes reference with their API levels: [--kind K] [--sdk DIR] [--java DIR]", programs: ["android/min-sdk-floor.py"], steps: [{ argv: ["python3", "-I", "android/min-sdk-floor.py"] }] },
  { id: "isco-source-add", kind: "action", runsOn: "gad", passthrough: true, description: "Add a batch of source marks to store/catalog-source/isco-source.tsv and unspsc-source.tsv (clones public repos read-only): <batch> [--extra REPO=COMMIT]", programs: ["android/isco-source-add.py"], steps: [{ argv: ["python3", "android/isco-source-add.py"] }] },
  { id: "nearby-probe-build", kind: "action", runsOn: "android-sdk-host", passthrough: true, description: "Build the AWAI-3058 nearby probe test APK from installed SDK tools: [--sdk DIR] [--java DIR] [--out DIR]", programs: ["android/spikes/nearby-probe/build.py"], steps: [{ argv: ["python3", "-I", "android/spikes/nearby-probe/build.py"] }] },
  { id: "nearby-pair-build", kind: "action", runsOn: "android-sdk-host", passthrough: true, description: "Test the AWAI-4342 pairing protocol on the JVM and build its test APK from installed SDK tools: [--sdk DIR] [--java DIR] [--out DIR]", programs: ["android/spikes/nearby-pair/build.py"], steps: [{ argv: ["python3", "-I", "android/spikes/nearby-pair/build.py"] }] },
  { id: "systemui-pin-recovery", kind: "action", runsOn: "lab-lan-host", passthrough: true, description: "Add or remove only the admitted SystemUI PIN RRO on a device in Recovery over adb (no format, flash, userdata or auth writes): --serial S --apk F --action add|remove", programs: ["android/systemui-pin/recovery.py"], steps: [{ argv: ["python3", "-I", "android/systemui-pin/recovery.py"] }] },
  // AWAI-4089 virtio dry-run Job kit (scripts/operator/virtio-dryrun); environment variables such as DRY_RUN and
  // RELEASE_TYPE pass through to the run, and each script keeps its own approval gate and dry-run default.
  { id: "virtio-dryrun-make-kit", kind: "action", runsOn: "gad", passthrough: true, guarded: true, description: "Build the Job kit tarball from one commit with git archive: <commit> [output.tar.gz]", programs: ["scripts/operator/virtio-dryrun/make-kit.sh", ...VIRTIO_KIT_TOOLS], steps: [{ argv: ["bash", "scripts/operator/virtio-dryrun/make-kit.sh"] }] },
  { id: "virtio-dryrun-build-inside", kind: "action", runsOn: "gad", passthrough: true, guarded: true, description: "lineage_virtio_x86_64 Job build procedure (prints the plan with DRY_RUN=1)", programs: ["scripts/operator/virtio-dryrun/build-inside.sh", ...VIRTIO_KIT_TOOLS], steps: [{ argv: ["bash", "scripts/operator/virtio-dryrun/build-inside.sh"] }] },
  { id: "virtio-dryrun-job", kind: "action", runsOn: "gad", passthrough: true, guarded: true, description: "Render the VKE Job definition to stdout (prints only with DRY_RUN=1)", programs: ["scripts/operator/virtio-dryrun/virtio-job.sh"], steps: [{ argv: ["bash", "scripts/operator/virtio-dryrun/virtio-job.sh"] }] },
  // PXE install disk plan
  { id: "pxe-install-generate-disk-plan", kind: "action", runsOn: "gad", passthrough: true, description: "Generate the PXE install disk plan from the recorded GPT", programs: ["android/desktop/pxe-install/generate-disk-plan.py", "android/desktop/pc-ab-device/awai-pc-install.py"], steps: [{ argv: ["python3", "android/desktop/pxe-install/generate-disk-plan.py"] }] },
  // store.itonami.app DNS cutover (docs/otehon/store-site-dns-cutover-runbook.md)
  nodeOp("store-site-cutover", "action", "operator-mac", "store/site/gad-cutover.mts", "Ask for the Cloudflare DNS token without echo, publish the uploaded store site from gad and turn its sync timer on, or turn the timer off: activate | stop-timer"),
  // a private adb server on gad that asks for a device that is gone
  nodeOp("adb-dead-address", "action", "operator-mac", "android/desktop/pc-ab-device/osdk/adb-dead-address.mts", "Disconnect a dead vsock address from a private adb server on gad; refused while anything uses it: --socket /dev/shm/<folder>/adb.sock --address vsock:<cid>:<port>"),
  // the boot promises of the PC image, in VMs with throwaway keys
  nodeOp("boot-promises-vm", "verifier", "gad", "android/desktop/pc-ab-device/osdk/boot-promises-vm.mts", "Start the factory image in a VM and show that a wrong key, changed bytes and an older image are refused, and that data stays encrypted: --work <folder> --image <raw.zst> --sha256 <raw digest> [--only a,b] [--seconds n]"),
  // initrd payloads (never run on the host)
  { id: "netboot-initrd", kind: "payload", runsOn: "device-initrd", description: "BusyBox /init of the LAN netboot (read-only NBD export, temporary userdata)", programs: [`${N}/init.sh`], steps: [] },
  { id: "persistence-install-initrd", kind: "payload", runsOn: "device-initrd", description: "BusyBox /init of the PXE install profile and its bounded boot-log stream", programs: [`${P}/init-install.sh`, `${P}/stream-boot-log.sh`], steps: [] },
];

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) gateCli(HOST_OPS, process.argv.slice(2), "host-ops.mts");
