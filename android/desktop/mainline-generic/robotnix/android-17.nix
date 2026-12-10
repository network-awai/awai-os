# Android 17 / LineageOS 24.0 for robotnix b731f1aa, which knows Android up
# to 16 and LineageOS up to 23.2 (AWAI-4314).
#
# Robotnix's `lineageos` flavor refuses branch 24.0 and has no repo.lock for
# it, so no flavor is selected. This module sets what that flavor would set
# and chooses the patches one by one. Every patch listed here was checked
# with `patch -p1 --dry-run` against the pinned project revision; the rest
# are left out on purpose (see below).
{
  config,
  lib,
  pkgs,
  robotnixSrc,
  ...
}:
let
  lineage = robotnixSrc + "/flavors/lineageos";
  android16 = robotnixSrc + "/modules/16";
in
{
  options.awai.android = {
    lineageBranch = lib.mkOption {
      type = lib.types.str;
      default = "24.0";
      description = "LineageOS branch of the pinned manifest.";
    };
    apiLevel = lib.mkOption {
      type = lib.types.int;
      # build/release c85f4aeb flag_values/cp2a/RELEASE_PLATFORM_SDK_VERSION.textproto
      default = 37;
      description = ''
        SDK version of the pinned source. Robotnix's own `apiLevel` is
        read-only and maps any Android version it does not know to 32; no
        robotnix module reads it, so it is reported next to this value
        instead of being overridden.
      '';
    };
  };

  config = {
    assertions = [
      {
        assertion = config.flavor == null;
        message = "Android 17 is configured by android-17.nix; robotnix's lineageos flavor stops at 23.2.";
      }
      {
        assertion = config.androidVersion == 17;
        message = "android-17.nix only describes Android 17.";
      }
    ];

    androidVersion = 17;
    productNamePrefix = "lineage_";

    # vendor/lineage 5a1814d9 vars/aosp_target_release: aosp_target_release=cp2a.
    # Robotnix passes this to `lunch`; its lineageos flavor leaves it unset.
    release = "cp2a";

    # Same values as robotnix's lineageos flavor for Android 14 and newer.
    envVars = {
      RELEASE_TYPE = lib.mkDefault "EXPERIMENTAL";
      OVERRIDE_TARGET_FLATTEN_APEX = "false";
    };
    signing.apex.enable = true;
    otaArgs = [ "--backup=true" ];

    # Android 16 moved otatools.zip to Soong; robotnix sets this for 16 only.
    # Assumed unchanged in 17 (not built).
    otatoolsOutPath = "$ANDROID_HOST_OUT/obj/ETC/otatools-packagelinux_glibc_x86_64_intermediates/otatools-packagelinux_glibc_x86_64";

    source.dirs = {
      # Robotnix's lineageos flavor patches for 23.x. All four apply to
      # vendor/lineage 5a1814d9.
      "vendor/lineage".patches = [
        # Drops the LineageOS recovery key and vendor/lineage-priv keys, so
        # only the AOSP test keys in build/make are referenced.
        (lineage + "/0001-Remove-LineageOS-keys-21.patch")
        (pkgs.replaceVars (lineage + "/0002-bootanimation-Reproducibility-fix-22_2.patch") {
          inherit (pkgs) imagemagick;
        })
        (lineage + "/0003-kernel-Set-constant-kernel-timestamp-21.patch")
        (lineage + "/0004-dont-run-repo-during-build-22_2.patch")
      ];
      # Applies to system/extras 378b92d7.
      "system/extras".patches = [
        (lineage + "/0005-Revert-mkuserimg_mke2fs.py-Package-mke2fs.conf.patch")
      ];

      # Robotnix's Android 16 read-only-source fixes. They apply to
      # build/make 90d00638, system/core 65d661b1 and external/avb 01ecfc9c.
      #
      # `mkForce` also drops robotnix's release-signing patches for
      # build/make (signing.nix, androidVersion >= 16): 0002 "Use apksigner
      # for most APK and APEX signing" fails on build/make 90d00638 (2 of 6
      # hunks in tools/releasetools/common.py), and 0003/0004 build on it.
      # They serve robotnix's releaseScript (sign_target_files_apks with
      # generated keys), which this configuration does not use: `img` and
      # `ota` sign with the AOSP test keys and do not run
      # sign_target_files_apks.
      "build/make".patches = lib.mkForce [ (android16 + "/0001-Readonly-source-fix.patch") ];
      "system/core".patches = [ (android16 + "/platform_system_core_permissions.patch") ];
      "external/avb".patches = [ (android16 + "/avbtool-set-perms.patch") ];
      # The CalyxOS apksig patches (PKCS#11 signing) belong to the same
      # release-signing set and are left out with it.
      "tools/apksig".patches = lib.mkForce [ ];
    };
  };
}
