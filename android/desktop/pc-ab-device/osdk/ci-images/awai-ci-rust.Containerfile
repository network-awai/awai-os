# awai-ci-rust:20261229 — Rust image for awai-repo-ci.mts (AWAI-4839).
# Built on gad: node awai-repo-ci.mts image-build --image awai-ci-rust:20261229
# Base is digest-pinned for a stable foundation, but the apt packages below float: a
# rebuild is not byte-identical, so the reviewed tag is the fixed point, never a rebuild.
# rustc 1.100.1 clears the itonami MSRV (1.95). WebKit/GTK -dev packages mirror awai-ci-tauri-rust (proven to compile
# src-tauri): libwebkit2gtk-4.1-dev pulls javascriptcore, libsoup-3.0-dev matches its gir set.
# sqlite3, procps (ps) and lsof: src-tauri tests shell out to them (orca_import WAL fixtures,
# workspace_cleanup process checks, agent checks). openssh-client: ssh_sftp tests run real
# ssh/sftp against localhost fixtures. No pnpm/node: Rust jobs carry no JS.
FROM rust:1-slim-bookworm@sha256:647c190e8addc42cc624222b3d676c87bde33d8637c7564df50b9513593df575
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
 git ca-certificates pkg-config build-essential libssl-dev \
 libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libsoup-3.0-dev \
 sqlite3 procps lsof openssh-client \
 && rm -rf /var/lib/apt/lists/*
RUN git config --system --add safe.directory "*"
