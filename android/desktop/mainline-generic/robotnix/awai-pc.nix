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
  # Android 17 / LineageOS 24.0 settings and robotnix patch selection:
  # ./android-17.nix.
  imports = [ ./android-17.nix ];

  device = "Generic_x86_64";
  arch = "x86_64";
  variant = "userdebug";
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
    (import ./source-dirs.nix { inherit lib; } projects)
    {
      # ../apply-taskbar-default.py
      "packages/apps/Launcher3".patches = [
        (patches + "/launcher3-pin-taskbar-by-default.patch")
        (patches + "/launcher3-show-pinned-taskbar-on-home.patch")
      ];
      # ../apply-graphics-mapper-labels.py, ../apply-swcodec-seccomp.py and
      # ../apply-wifi-sta-overlay.py
      "device/mainline/common".patches = [
        (patches + "/mainline-common-graphics-mapper-labels.patch")
        (patches + "/mainline-common-swcodec-seccomp.patch")
        (patches + "/mainline-common-wifi-sta-p2p-disabled.patch")
      ];
      # ../apply-setupwizard-welcome.py
      "packages/apps/SetupWizard" = {
        patches = [
          (patches + "/setupwizard-awai-desktop-welcome.patch")
          (patches + "/setupwizard-close-factory-reset.patch")
          (patches + "/setupwizard-awai-minimal-branding.patch")
          (patches + "/setupwizard-region-time-zone.patch")
        ];
        postPatch = ''
          install -m 0644 ${../../../client/assets/awai-startup-mark.png} \
            app/src/main/res/drawable-nodpi/awai_desktop_welcome_mark.png
        '';
      };
    }
  ];
}
