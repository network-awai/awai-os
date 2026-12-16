# awai-ci-clj24:20261216 — awai-ci-node24 plus Clojure tooling for the repo-ci lane (AWAI-4466).
# Static binaries with pinned sha256 (no shell installers): deps.clj as `clojure`/`clj`, babashka, clj-kondo.
# Maven and gitlib caches live under /awai-store (the runner's per-run store mount), so the install
# phase (reviewed egress) can prefetch with `clojure -P ...` and egress-off steps reuse it.
FROM awai-ci-node24:20261216
ARG DEPS_CLJ=1.12.8.1686
ARG DEPS_CLJ_SHA256=19c6afa362edd5d26207527b08236a8445a656fbfca86defddcba7a3bf45f4e3
ARG BB=1.13.231
ARG BB_SHA256=9ab4211e8570044ce0d92521393ee38a15a5acacbf694f9cce98a88c5cdcbfa8
ARG KONDO=2026.12.07
ARG KONDO_SHA256=cdfbfac3e03661aaf6d6c8a052109430371d571bb41ef2ec12d3c529242bd46e
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends curl unzip && rm -rf /var/lib/apt/lists/* \
 && cd /tmp \
 && curl -fsSLo deps.zip "https://github.com/borkdude/deps.clj/releases/download/v${DEPS_CLJ}/deps.clj-${DEPS_CLJ}-linux-amd64.zip" \
 && echo "${DEPS_CLJ_SHA256}  deps.zip" | sha256sum -c - \
 && unzip -q deps.zip -d /usr/local/bin && chmod 755 /usr/local/bin/deps \
 && ln -s deps /usr/local/bin/clojure && ln -s deps /usr/local/bin/clj \
 && curl -fsSLo bb.tgz "https://github.com/babashka/babashka/releases/download/v${BB}/babashka-${BB}-linux-amd64-static.tar.gz" \
 && echo "${BB_SHA256}  bb.tgz" | sha256sum -c - \
 && tar -xzf bb.tgz -C /usr/local/bin bb && chmod 755 /usr/local/bin/bb \
 && curl -fsSLo kondo.zip "https://github.com/clj-kondo/clj-kondo/releases/download/v${KONDO}/clj-kondo-${KONDO}-linux-static-amd64.zip" \
 && echo "${KONDO_SHA256}  kondo.zip" | sha256sum -c - \
 && unzip -q kondo.zip -d /usr/local/bin && chmod 755 /usr/local/bin/clj-kondo \
 && rm -f /tmp/*.zip /tmp/*.tgz
ENV DEPS_CLJ_TOOLS_DIR=/opt/deps.clj/tools \
    CLJ_CONFIG=/opt/clj-config \
    GITLIBS=/awai-store/gitlibs \
    CLJ_CACHE=/awai-store/clj-cache
COPY clj-config/deps.edn /opt/clj-config/deps.edn
# Bake the tools jar into the image (deps.clj installs it on first resolve; the runtime rootfs is read-only).
RUN mkdir -p /opt/deps.clj/tools /tmp/bake/cfg && cd /tmp/bake && echo '{}' > deps.edn \
 && HOME=/tmp/bake clojure -P \
 && test -f /opt/deps.clj/tools/clojure-tools-${DEPS_CLJ}.jar && test -f /opt/clj-config/tools/tools.edn \
 && cd / && rm -rf /tmp/bake /awai-store \
 && chmod -R a+rX /opt/deps.clj /opt/clj-config \
 && bb --version && clj-kondo --version
