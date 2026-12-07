# lineage_Generic_x86_64_awai_ab: the development image of ./awai-pc.nix as
# the Generic x86_64 A/B product (./awai-ab.nix).
{
  imports = [
    ./awai-pc.nix
    ./awai-ab.nix
  ];
}
