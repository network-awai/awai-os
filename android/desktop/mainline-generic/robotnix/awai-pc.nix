# Robotnix configuration for the 7735HS Mainline Generic development image:
# the pinned LineageOS 24.0 source with the Launcher3 taskbar and Awai
# SetupWizard changes, product lineage_Generic_x86_64-userdebug.
#
# It reads the sources and patches from the files the hand build uses. It
# evaluates; it has not been built. See ../README.md, section "Robotnix".
{ lib, ... }:
let
  desktop = ../..;
  patches = ../patches;
  projects = import ./manifest.nix { inherit lib; } (desktop + "/manifest/pinned-manifest.xml");
in
{
  # Robotnix's own LineageOS flavor stops at 23.2, so no flavor is selected
  # and none of its LineageOS patches are applied.
  device = "Generic_x86_64";
  arch = "x86_64";
  productNamePrefix = "lineage_";
  variant = "userdebug";
  androidVersion = 17;
  stateVersion = "3";

  # Generation time of the pinned manifest (2026-11-25T00:59:03Z). Raise it
  # for every build that an OTA has to accept as newer.
  buildDateTime = 1795568343;

  # Keys: robotnix's `img` and `ota` outputs sign with the AOSP test keys in
  # the source tree. Its `releaseScript` and key generation, which take a key
  # directory at run time, are not used here.

  # `repo sync` leaves out the "notdefault" group unless asked for it.
  source.excludeGroups = [
    "darwin"
    "mips"
    "notdefault"
  ];

  source.dirs = lib.mkMerge [
    (lib.mapAttrs (_: p: {
      # Pinned by commit. Robotnix's lock format also carries a content hash
      # per project; producing those needs the full source fetch.
      manifestSrc = builtins.fetchGit {
        inherit (p) url;
        rev = p.revision;
        shallow = true;
      };
      rev = p.revision;
      inherit (p) groups linkfiles copyfiles;
    }) projects)
    {
      # ../apply-taskbar-default.sh
      "packages/apps/Launcher3".patches = [
        (patches + "/launcher3-pin-taskbar-by-default.patch")
        (patches + "/launcher3-show-pinned-taskbar-on-home.patch")
      ];
      # ../apply-graphics-mapper-labels.sh, ../apply-swcodec-seccomp.sh and
      # ../apply-wifi-sta-overlay.sh
      "device/mainline/common".patches = [
        (patches + "/mainline-common-graphics-mapper-labels.patch")
        (patches + "/mainline-common-swcodec-seccomp.patch")
        (patches + "/mainline-common-wifi-sta-p2p-disabled.patch")
      ];
      # ../apply-setupwizard-welcome.sh
      "packages/apps/SetupWizard" = {
        patches = [ (patches + "/setupwizard-awai-desktop-welcome.patch") ];
        postPatch = ''
          install -m 0644 ${../../../client/assets/awai-startup-mark.png} \
            app/src/main/res/drawable-nodpi/awai_desktop_welcome_mark.png
        '';
      };
    }
  ];
}
