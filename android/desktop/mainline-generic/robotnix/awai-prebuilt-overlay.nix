# Declarative 2-layer Robotnix cache-minimization contract for Awai OS (AWAI-4349).
#
# Separates the immutable Base OS derivation (Android 17 / LineageOS 24.0 + kernel + HAL,
# pinned by includedRevisionsSha256) from the high-churn prebuilt app layer so UI / dApp PRs
# swap APKs without invalidating the ~250 GiB AOSP full build derivation.
{
  pkgs,
  lib,
  baseSummary,
}:
let
  manifestData = {
    schemaVersion = 1;
    strategy = "two-layer-prebuilt-overlay";
    baseOs = {
      product = baseSummary.product;
      productName = baseSummary.productName;
      androidVersion = baseSummary.androidVersion;
      apiLevel = baseSummary.apiLevel;
      lineageBranch = baseSummary.lineageBranch;
      manifestProjects = baseSummary.manifestProjects;
      includedProjects = baseSummary.includedProjects;
      includedRevisionsSha256 = baseSummary.includedRevisionsSha256;
    };
    overlayLayer = {
      avoidsFullAospRebuild = true;
      ccacheRequiredForBaseOnly = true;
      prebuiltAppPackages = [
        "network.awai.agenthome"
        "network.itonami.app"
        "network.awai.yotei"
        "cloud.itonami.torihiki"
        "cloud.itonami.mottai"
        "cloud.itonami.kaikei"
        "network.awai.store"
      ];
      stagingHook = "awai.abProduct.standardApps";
      immutableBaseBinding = baseSummary.includedRevisionsSha256;
    };
  };

  manifestJson = builtins.toJSON manifestData;
  manifestDrv = pkgs.writeText "awai-prebuilt-overlay-manifest.json" manifestJson;
in
{
  manifest = manifestDrv;

  # Zero-fetch check proving the 2-layer manifest binds to a 64-hex base OS digest
  # and declares prebuilt app decoupling without touching base AOSP sources.
  check = pkgs.runCommand "awai-prebuilt-overlay-check" { nativeBuildInputs = [ pkgs.python3 ]; } ''
    python3 - <<'PY' "${manifestDrv}" "$out"
import json, re, sys

manifest_path, out_path = sys.argv[1], sys.argv[2]
with open(manifest_path, "r", encoding="utf-8") as f:
    data = json.load(f)

assert data["schemaVersion"] == 1, "bad schemaVersion"
assert data["strategy"] == "two-layer-prebuilt-overlay", "bad strategy"
base = data["baseOs"]
overlay = data["overlayLayer"]
sha = base["includedRevisionsSha256"]
assert re.fullmatch(r"[0-9a-f]{64}", sha), f"invalid baseOs sha: {sha}"
assert overlay["immutableBaseBinding"] == sha, "overlay base binding mismatch"
assert overlay["avoidsFullAospRebuild"] is True, "must avoid full AOSP rebuild"
assert base["androidVersion"] == 17 and base["apiLevel"] == 37, "expected Android 17 / API 37"
assert len(overlay["prebuiltAppPackages"]) >= 7, "expected >= 7 prebuilt app packages"

with open(out_path, "w", encoding="utf-8") as out:
    json.dump({"ok": True, "baseOsSha256": sha, "prebuiltCount": len(overlay["prebuiltAppPackages"])}, out, indent=2)
    out.write("\n")
PY
  '';
}
