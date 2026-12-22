# The Generic x86_64 A/B product lineage_Generic_x86_64_awai_ab, on top of
# ./awai-pc.nix (AWAI-4314). It evaluates; it has not been built.
#
# Nothing here restates the hand build. The source changes come from the
# existing scripts, run on the three pinned projects they touch:
#   ../../mainline-bootanimation/apply-bootanimation.py
#   ../ab/stage-build-candidate.py stage (and check)
# The `staging` derivation keeps only the files those scripts change, and
# the robotnix source directories copy them in. The Generic A/B kernel
# comes from ../ab/kernel-manifest.xml.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.awai.abProduct;
  desktop = ../..;
  ab = ../ab;
  product = "lineage_Generic_x86_64_awai_ab";

  projects = import ./manifest.nix { inherit lib; } (desktop + "/manifest/pinned-manifest.xml");
  kernelProjects = import ./manifest.nix { inherit lib; } (ab + "/kernel-manifest.xml");

  # The revisions stage-build-candidate.py refuses to stage anything else on.
  script = builtins.readFile (ab + "/stage-build-candidate.py");
  scriptPin =
    name:
    let
      found = builtins.match ''.*${name} = "([0-9a-f]{40})".*'' script;
    in
    if found == null then throw "stage-build-candidate.py: no ${name} revision" else builtins.head found;
  staged = {
    "device/mainline/generic" = scriptPin "GENERIC";
    "vendor/mainline" = scriptPin "VENDOR";
    "external/zstd" = scriptPin "ZSTD";
  };

  # The scripts check `git rev-parse HEAD`, so these keep their .git.
  withGit =
    path:
    pkgs.fetchgit {
      inherit (projects.${path}) url;
      rev = projects.${path}.revision;
      leaveDotGit = true;
      hash = cfg.stagingSourceHashes.${path};
    };

  device = lib.importJSON (desktop + "/pc-ab-device/devices/${cfg.device}.json");
  # awai.pc.device.v1 counts 512-byte sectors (gen-efi-profile.py assumes the same).
  partitionBytes =
    name:
    let
      found = builtins.filter (p: p.name == name) device.gpt.partitions;
    in
    assert lib.assertMsg (builtins.length found == 1) "${cfg.device}: expected one ${name} partition";
    (builtins.head found).sectors * 512;

  # The candidate input file of ../ab/stage-build-candidate.md. The key is
  # the AOSP test key in the source tree; no product key is referenced.
  candidateConfig = pkgs.writeText "awai-ab-candidate-${cfg.device}.mk" (
    ''
      BOARD_BOOTIMAGE_PARTITION_SIZE := ${toString (partitionBytes "boot_a")}
      BOARD_VENDOR_BOOTIMAGE_PARTITION_SIZE := ${toString (partitionBytes "vendor_boot_a")}
      AWAI_GENERIC_AB_AVB_KEY_PATH := external/avb/test/data/testkey_rsa4096.pem
      BOARD_AVB_ALGORITHM := SHA256_RSA4096
      BOARD_AVB_ROLLBACK_INDEX := ${toString cfg.avbRollbackIndex}
    ''
    + lib.optionalString (cfg.slotGroupBytes != null) ''
      AWAI_GENERIC_AB_SUPER_SIZE_BYTES := ${toString (partitionBytes "super")}
      AWAI_GENERIC_AB_SLOT_GROUP_BYTES := ${toString cfg.slotGroupBytes}
    ''
  );

  stageFlags =
    lib.optional (cfg.slotGroupBytes != null) "--ota-layout"
    ++ lib.optional (cfg.standardApps != null) "--standard-apps";

  # stage-build-candidate.py reads ../../pc-ab-device/{userdata-grow,wagara-icon-overlays,framework-defaults-overlay}; keep that layout.
  stageTool = pkgs.runCommand "awai-ab-stage-tool" { } ''
    mkdir -p $out/mainline-generic $out/pc-ab-device
    cp -r ${ab} $out/mainline-generic/ab
    cp -r ${desktop + "/pc-ab-device/userdata-grow"} $out/pc-ab-device/userdata-grow
    cp -r ${desktop + "/pc-ab-device/wagara-icon-overlays"} $out/pc-ab-device/wagara-icon-overlays
    cp -r ${desktop + "/pc-ab-device/framework-defaults-overlay"} $out/pc-ab-device/framework-defaults-overlay
  '';

  staging =
    pkgs.runCommand "awai-ab-staging-${cfg.device}"
      {
        nativeBuildInputs = [
          pkgs.git
          pkgs.python3
        ];
      }
      ''
        export HOME=$TMPDIR
        src=$TMPDIR/src
        ${lib.concatStrings (
          lib.mapAttrsToList (path: _: ''
            mkdir -p $src/${dirOf path}
            cp -r ${withGit path} $src/${path}
            chmod -R u+w $src/${path}
            # fetchgit drops the index for a reproducible hash; rebuild it from HEAD.
            git -C $src/${path} reset -q
          '') staged
        )}
        ${lib.optionalString (cfg.standardApps != null) ''
          cp -r ${cfg.standardApps} $src/device/mainline/generic/awai-standard-apps
          chmod -R u+w $src/device/mainline/generic/awai-standard-apps
        ''}
        python3 ${desktop + "/mainline-bootanimation"}/apply-bootanimation.py $src
        python3 ${stageTool}/mainline-generic/ab/stage-build-candidate.py stage $src ${candidateConfig} ${toString stageFlags}
        python3 ${stageTool}/mainline-generic/ab/stage-build-candidate.py check $src ${candidateConfig} ${toString stageFlags}

        # Keep the changed and added files only.
        ${lib.concatStrings (
          lib.mapAttrsToList (path: _: ''
            mkdir -p $out/${path}
            git -C $src/${path} ls-files -z --modified --others \
              | (cd $src/${path} && xargs -0 -r cp -P --parents -t $out/${path})
          '') staged
        )}
        grep -q '^PRODUCT_NAME := ${product}$' $out/device/mainline/generic/Generic_x86_64/${product}.mk
      '';

  copyStaged = path: ''
    cp -r --no-preserve=mode ${staging}/${path}/. .
  '';
in
{
  options.awai.abProduct = {
    device = lib.mkOption {
      type = lib.types.str;
      default = "7735hs-shipment-1";
      description = "Device file (../../pc-ab-device/devices/<name>.json) that gives the boot and vendor_boot slot sizes.";
    };
    avbRollbackIndex = lib.mkOption {
      type = lib.types.ints.unsigned;
      default = 0;
      description = "BOARD_AVB_ROLLBACK_INDEX of the candidate.";
    };
    slotGroupBytes = lib.mkOption {
      type = lib.types.nullOr lib.types.ints.positive;
      default = null;
      description = ''
        Per-slot group size inside `super`. When set, the single-super A/B
        target-files layout is staged (`--ota-layout`); `super` comes from
        the device file. No value has been chosen for the product yet.
      '';
    };
    standardApps = lib.mkOption {
      type = lib.types.nullOr lib.types.path;
      default = null;
      description = ''
        The `device/mainline/generic/awai-standard-apps` directory that
        ../../mainline-standard-apps/stage-standard-apps.py wrote from a
        release APK lock. When set, the product inherits it
        (`--standard-apps`). The APKs are release inputs outside this
        repository.
      '';
    };
    stagingSourceHashes = lib.mkOption {
      type = lib.types.attrsOf lib.types.str;
      internal = true;
      description = "NAR hashes of the staged projects fetched with their .git.";
    };
    staging = lib.mkOption {
      type = lib.types.package;
      readOnly = true;
      description = "The files the staging scripts change, per project.";
    };
    summary = lib.mkOption {
      type = lib.types.attrs;
      readOnly = true;
      description = "What the product adds, for the flake's `summary`.";
    };
  };

  config = {
    assertions = lib.mapAttrsToList (path: rev: {
      assertion = config.source.dirs.${path}.rev == rev;
      message = "${path}: the pinned manifest has ${config.source.dirs.${path}.rev}, stage-build-candidate.py expects ${rev}";
    }) staged;

    productName = product;
    awai.abProduct.staging = staging;
    awai.abProduct.summary = {
      inherit (cfg) device avbRollbackIndex;
      kernelOverlay = lib.mapAttrs (_: p: p.revision) kernelProjects;
      stagedProjects = staged;
      stageFlags = stageFlags;
      otaLayout = cfg.slotGroupBytes != null;
      standardApps = if cfg.standardApps == null then "not staged" else "staged";
      bootanimation = true;
    };
    # From the first fetch (Nix 2.36.0, nixpkgs cf59864e fetchgit). A
    # checkout with .git can hash differently under another git version.
    awai.abProduct.stagingSourceHashes = {
      "device/mainline/generic" = "sha256-6f0eQCUE+wmZLnF39qp4lfxrvtNg45ifYo5JZTe9IGU=";
      "vendor/mainline" = "sha256-6CQaEnVCtsXHPAw2cI32KRGjNa9h05yb3pX3aR30YDE=";
      "external/zstd" = "sha256-8Mag3oxReR6XdHA6AulmxOLQxqbO4G5rIkKHhrMbuSk=";
    };

    source.dirs = lib.mkMerge [
      # The Generic A/B kernel and the Debian packaging source.
      (import ./source-dirs.nix { inherit lib; } kernelProjects)
      (lib.mapAttrs (path: _: { postPatch = copyStaged path; }) staged)
    ];
  };
}
