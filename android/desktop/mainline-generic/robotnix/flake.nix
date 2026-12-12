{
  description = "Awai OS 7735HS Mainline Generic development image, described for robotnix";

  inputs.robotnix.url = "github:nix-community/robotnix/b731f1aa2bfd26763714495a12ad50f6a9bd12ca";

  outputs =
    { self, robotnix }:
    let
      pkgs = robotnix.inputs.nixpkgs.legacyPackages.x86_64-linux;
      inherit (pkgs) lib;

      system =
        module:
        robotnix.lib.robotnixSystem {
          imports = [ module ];
          # android-17.nix takes robotnix's own patch files from here.
          _module.args.robotnixSrc = robotnix.outPath;
        };

      # File name of a patch, without the store hash of a generated one.
      patchName =
        p:
        let
          name = baseNameOf (toString p);
          generated = builtins.match "[0-9a-df-np-sv-z]{32}-(.*)" name;
        in
        if generated == null then name else builtins.head generated;

      # What a configuration resolves to, without fetching any source.
      # Reading `config` fails on any robotnix assertion.
      summarize =
        cfg:
        let
          enabled = lib.filterAttrs (_: dir: dir.enable && dir.rev != null) cfg.source.dirs;
          changed = lib.filterAttrs (_: dir: dir.patches != [ ] || dir.postPatch != "") cfg.source.dirs;
        in
        {
          product = "${cfg.productName}-${cfg.release}-${cfg.variant}";
          inherit (cfg) productName;
          inherit (cfg) androidVersion buildDateTime;
          inherit (cfg.awai.android) lineageBranch apiLevel;
          # Robotnix's internal value; it maps Android 17 to 32 and nothing reads it.
          robotnixApiLevel = cfg.apiLevel;
          manifestProjects = builtins.length (
            builtins.attrNames (lib.filterAttrs (_: dir: dir.rev != null) cfg.source.dirs)
          );
          includedProjects = builtins.length (builtins.attrNames enabled);
          excludedByGroup = builtins.attrNames (
            lib.filterAttrs (_: dir: !dir.enable && dir.rev != null) cfg.source.dirs
          );
          # sha256 over "<path> <revision>\n" for the included projects, sorted by path.
          includedRevisionsSha256 = builtins.hashString "sha256" (
            lib.concatMapStrings (path: "${path} ${enabled.${path}.rev}\n") (builtins.attrNames enabled)
          );
          abProduct = cfg.awai.abProduct.summary or null;
          patched = lib.mapAttrs (_: dir: {
            patches = map patchName dir.patches;
            postPatch = dir.postPatch != "";
          }) changed;
        };

      efiProfiles = import ./efi-profiles.nix { inherit pkgs lib; };

      configurations = {
        awai-pc = system ./awai-pc.nix;
        awai-pc-ab = system ./awai-pc-ab.nix;
      };

      prebuiltOverlay = import ./awai-prebuilt-overlay.nix {
        inherit pkgs lib;
        baseSummary = summarize configurations.awai-pc-ab.config;
      };
    in
    {
      robotnixConfigurations = configurations;

      #   nix eval --json ./android/desktop/mainline-generic/robotnix#summary
      summary = lib.mapAttrs (_: c: summarize c.config) configurations;

      # The source files the A/B product's staging scripts produce, built
      # from the three pinned projects they touch (not an image):
      #   nix build ./android/desktop/mainline-generic/robotnix#awai-ab-staging
      #
      # GBL EFI backend profiles from ../../pc-ab-device/devices, one per
      # device and profile (efiProfiles-<device>-<profile>) and all of them
      # together (efiProfiles):
      #   nix build ./android/desktop/mainline-generic/robotnix#efiProfiles
      packages.x86_64-linux = {
        awai-ab-staging = configurations.awai-pc-ab.config.awai.abProduct.staging;
        efiProfiles = efiProfiles.all;
        prebuilt-overlay-manifest = prebuiltOverlay.manifest;
      }
      // efiProfiles.packages;

      checks.x86_64-linux = lib.mapAttrs' (
        name: _:
        lib.nameValuePair "evaluation-${name}" (
          pkgs.writeText "${name}-robotnix-summary.json" (builtins.toJSON self.summary.${name})
        )
      ) configurations
      // {
        # Every generated profile equals devices/golden/<device>.<profile>.c.
        efi-profiles-golden = efiProfiles.goldenCheck;
        # Declarative 2-layer prebuilt app overlay bound to pinned base OS revisions.
        prebuilt-overlay-check = prebuiltOverlay.check;
      };
    };
}
