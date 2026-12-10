# Robotnix `source.dirs` entries for the projects read by ./manifest.nix.
{ lib }:
lib.mapAttrs (
  _: p: {
    # Pinned by commit. Robotnix's lock format also carries a content hash
    # per project; producing those needs the full source fetch.
    manifestSrc = builtins.fetchGit {
      inherit (p) url;
      rev = p.revision;
      shallow = true;
    };
    rev = p.revision;
    inherit (p) groups linkfiles copyfiles;
  }
)
