# awai-ci-node24:20261216 — base image for awai-repo-ci.mts (AWAI-4352 / AWAI-4466).
# Built on gad: node awai-repo-ci.mts image-build --image awai-ci-node24:20261216
FROM node:24-trixie-slim
RUN mkdir -p /usr/share/man/man1 && apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends git python3 ca-certificates openjdk-21-jdk-headless jq curl unzip python-is-python3 && rm -rf /var/lib/apt/lists/*
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable && corepack prepare pnpm@10.17.1 --activate && chmod -R a+rX /opt/corepack && pnpm --version
RUN git config --system --add safe.directory "*"
