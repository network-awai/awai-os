// AWAI-4098: the source patch profile of the arm64 VM (android/desktop/vm-arm64/README.md). fleet-builders.mts lists it
// as "vm-arm64"; apply-source-patches runs it after the shared profiles, "pc-ab-device-vm-arm64" and the standard apps.
import { readdirSync, readFileSync } from "node:fs";

const PC_AB = "android/desktop/pc-ab-device";
const VM = "android/desktop/vm-arm64";
const root = new URL("../../../../", import.meta.url);
const overlay = `${PC_AB}/framework-defaults-overlay`;
const overlayFiles = readdirSync(new URL(overlay, root), { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile()).map((e) => `${overlay}${e.parentPath.split(overlay)[1]}/${e.name}`).sort();
// The Updater patches stay listed in one place, updater-feed.py RELEASE_PATCHES.
const updaterPatches = [...readFileSync(new URL(`${PC_AB}/updater-feed.py`, root), "utf8")
  .split("RELEASE_PATCHES = (")[1].split("\n)")[0].matchAll(/"([a-z0-9-]+\.patch)"/g)].map((m) => m[1]);

export const VM_ARM64_PROFILE = {
  script: `${VM}/stage-vm-arm64.py`,
  files: [
    ...["stage-vm-arm64.py", "product.mk", "board.mk", "file_contexts"].map((f) => `${VM}/${f}`),
    `${PC_AB}/updater-feed.py`, ...overlayFiles,
    ...["virtio-x86-64-awai-avb-build.patch", "virt-common-awai-vbmeta-stock.patch", ...updaterPatches].map((f) => `${PC_AB}/patches/${f}`),
  ],
};
