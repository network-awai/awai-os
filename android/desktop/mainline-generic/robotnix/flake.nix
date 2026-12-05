{
  description = "Awai OS 7735HS Mainline Generic development image, described for robotnix";

  inputs.robotnix.url = "github:nix-community/robotnix/b731f1aa2bfd26763714495a12ad50f6a9bd12ca";

  outputs =
    { self, robotnix }:
    let
      pkgs = robotnix.inputs.nixpkgs.legacyPackages.x86_64-linux;
      inherit (pkgs) lib;
      awai-pc = robotnix.lib.robotnixSystem ./awai-pc.nix;
      # Reading `config` fails on any robotnix assertion.
      cfg = awai-pc.config;
      enabled = lib.filterAttrs (_: dir: dir.enable && dir.rev != null) cfg.source.dirs;
      changed = lib.filterAttrs (_: dir: dir.patches != [ ] || dir.postPatch != "") cfg.source.dirs;
    in
    {
      robotnixConfigurations.awai-pc = awai-pc;

      # What the configuration resolves to, without fetching any source:
      #   nix eval --json ./android/desktop/mainline-generic/robotnix#summary
      summary = {
        product = "${cfg.productName}-${cfg.variant}";
        inherit (cfg) androidVersion apiLevel buildDateTime;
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
        patched = lib.mapAttrs (_: dir: map baseNameOf dir.patches) changed;
      };

      checks.x86_64-linux.evaluation = pkgs.writeText "awai-pc-robotnix-summary.json" (
        builtins.toJSON self.summary
      );
    };
}
