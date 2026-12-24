# Test fixtures of the archived NixOS checks

The private test keys were removed (AWAI-4195): no private key is tracked in this repository, not even one for tests. The route is archived and its checks no longer run.

To run an old check, make your own keys outside the repository. The `.pub` files, `test-tls.pem` and `base-secret.yaml` belong to the removed keys, so replace them in your working copy too.

| Was here | Make one with |
|---|---|
| `test-age.key`, `test-wrong-age.key` | `age-keygen`, then encrypt `base-secret.yaml` again with `sops` |
| `backup/test-restic.key`, `backup/test-wrong-restic.key` | `openssl rand -base64 32` |
| `update/test-manifest.key`, `update/test-wrong.key` | `minisign -G -W` |
| `update/test-cache.key`, `update/test-wrong-cache.key` | `nix-store --generate-binary-cache-key` |
| `update-network/test-tls.key` | `openssl req -x509 -newkey rsa:2048 -nodes` for `publisher.test` |
