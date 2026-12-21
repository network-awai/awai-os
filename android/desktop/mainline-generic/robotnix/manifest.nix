# Read the projects of a git-repo manifest in Nix, without a generated copy
# and without import-from-derivation.
#
# Nix has no XML parser, so this accepts only what the pinned manifest uses:
# <remote>, <default remote=…>, <project> with <linkfile>/<copyfile>
# children, double-quoted attributes, no entities and no '<' inside comments
# or attribute values. Evaluation stops when a project lacks a 40-hex
# revision, when a remote is unknown, or when the number of projects read
# differs from the number of "<project" tags in the file.
{ lib }:
manifestFile:
let
  text = builtins.replaceStrings [ "\n" "\t" ] [ " " " " ] (builtins.readFile manifestFile);
  elements = builtins.tail (lib.splitString "<" text);

  attr =
    name: element:
    let
      found = builtins.match ''.* ${name}="([^"]*)".*'' element;
    in
    if found == null then null else builtins.head found;
  is = tag: element: lib.hasPrefix "${tag} " element;

  remotes = builtins.listToAttrs (
    map (e: lib.nameValuePair (attr "name" e) (attr "fetch" e)) (builtins.filter (is "remote") elements)
  );
  defaultRemote =
    let
      defaults = builtins.filter (is "default") elements;
    in
    if defaults == [ ] then null else attr "remote" (builtins.head defaults);

  file = e: {
    src = attr "src" e;
    dest = attr "dest" e;
  };

  project =
    e:
    let
      path = attr "path" e;
      remote =
        let
          named = attr "remote" e;
        in
        if named != null then named else defaultRemote;
      revision = attr "revision" e;
      groups = attr "groups" e;
    in
    assert lib.assertMsg (
      path != null && attr "name" e != null
    ) "${toString manifestFile}: a project has no path or name";
    assert lib.assertMsg (
      revision != null && builtins.match "[0-9a-f]{40}" revision != null
    ) "${toString manifestFile}: ${path} has no 40-hex revision";
    assert lib.assertMsg (
      remote != null && remotes ? ${remote}
    ) "${toString manifestFile}: ${path} names an unknown remote";
    {
      inherit path revision;
      url = "${lib.removeSuffix "/" remotes.${remote}}/${attr "name" e}";
      groups = if groups == null then [ ] else lib.splitString "," groups;
      linkfiles = [ ];
      copyfiles = [ ];
    };

  # <linkfile> and <copyfile> belong to the <project> element before them.
  step =
    state: e:
    if is "project" e then
      {
        done = state.done ++ lib.optional (state.current != null) state.current;
        current = project e;
      }
    else if is "linkfile" e then
      state // { current = state.current // { linkfiles = state.current.linkfiles ++ [ (file e) ]; }; }
    else if is "copyfile" e then
      state // { current = state.current // { copyfiles = state.current.copyfiles ++ [ (file e) ]; }; }
    else
      state;
  folded = builtins.foldl' step {
    done = [ ];
    current = null;
  } elements;
  projects = folded.done ++ lib.optional (folded.current != null) folded.current;

  byPath = builtins.listToAttrs (map (p: lib.nameValuePair p.path p) projects);
  tags = builtins.length (builtins.filter (is "project") elements);
in
assert lib.assertMsg (
  tags > 0 && builtins.length (builtins.attrNames byPath) == tags
) "${toString manifestFile}: read ${toString (builtins.length (builtins.attrNames byPath))} distinct project paths from ${toString tags} project tags";
byPath
