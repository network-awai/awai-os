# GBL EFI backend profiles from the device files (AWAI-4314, AWAI-4313).
#
# One derivation per device and profile runs
# ../../pc-ab-device/gen-efi-profile.py DEVICE.json PROFILE; its output is the
# linked-backend-profile.c source. `goldenCheck` compares every output with
# ../../pc-ab-device/devices/golden/DEVICE.PROFILE.c byte for byte and fails
# when a profile has no golden or a golden has no profile. The generator
# reads no key and signs nothing.
{ pkgs, lib }:
let
  pcDevice = ../../pc-ab-device;
  devicesDir = pcDevice + "/devices";
  generator = pcDevice + "/gen-efi-profile.py";

  devices = lib.mapAttrs' (file: _: {
    name = lib.removeSuffix ".json" file;
    value = lib.importJSON (devicesDir + "/${file}");
  }) (lib.filterAttrs (file: type: type == "regular" && lib.hasSuffix ".json" file) (builtins.readDir devicesDir));

  profile =
    device: name:
    pkgs.runCommand "efi-profile-${device}-${name}.c" { nativeBuildInputs = [ pkgs.python3 ]; } ''
      python3 ${generator} ${devicesDir}/${device}.json ${lib.escapeShellArg name} > $out
    '';

  # "<device>.<profile>" -> derivation
  profiles = lib.concatMapAttrs (
    device: data:
    lib.mapAttrs' (name: _: lib.nameValuePair "${device}.${name}" (profile device name)) data.efiProfiles
  ) devices;

  goldens = lib.mapAttrs' (file: _: lib.nameValuePair (lib.removeSuffix ".c" file) file) (
    lib.filterAttrs (file: type: type == "regular" && lib.hasSuffix ".c" file) (
      builtins.readDir (devicesDir + "/golden")
    )
  );
  missingGolden = lib.attrNames (lib.removeAttrs profiles (lib.attrNames goldens));
  missingProfile = lib.attrNames (lib.removeAttrs goldens (lib.attrNames profiles));
in
assert lib.assertMsg (missingGolden == [ ]) "EFI profiles without a golden: ${toString missingGolden}";
assert lib.assertMsg (missingProfile == [ ]) "goldens without an EFI profile: ${toString missingProfile}";
{
  # efiProfiles-<device>-<profile>
  packages = lib.mapAttrs' (
    key: drv: lib.nameValuePair "efiProfiles-${builtins.replaceStrings [ "." ] [ "-" ] key}" drv
  ) profiles;

  # All profiles in one directory, named like the goldens.
  all = pkgs.linkFarm "efi-profiles" (
    lib.mapAttrsToList (key: drv: {
      name = "${key}.c";
      path = drv;
    }) profiles
  );

  goldenCheck = pkgs.runCommand "efi-profiles-match-goldens" { } ''
    ${lib.concatStrings (
      lib.mapAttrsToList (key: drv: ''
        cmp ${drv} ${devicesDir + "/golden/${goldens.${key}}"}
        echo "identical: ${key}.c"
      '') profiles
    )}
    touch $out
  '';
}
