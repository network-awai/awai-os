# awai-ci-clj24:20261217 — awai-ci-node24 plus Clojure tooling and kbb for the repo-ci lane (AWAI-4466, AWAI-4164).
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
# curl and unzip come from awai-ci-node24.
RUN cd /tmp \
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
# kbb (AWAI-4164): the JVM-free kotoba script door used by cloud-murakumo packages/api (test:cljs, test:bundle,
# test:economy-gate). kotoba-lang/kotoba and its engine kotoba-lang/org-babashka-nbb are pinned by commit and laid out
# as west siblings under /opt/kotoba-lang, which is what bin/kbb resolves (KBB_HOME/../org-babashka-nbb/cli.js).
# The engine's compiled lib/ and its one runtime dependency (node_modules/import-meta-resolve) are committed upstream,
# so nothing is installed from a registry.
ARG KOTOBA_SHA=b643932fe94915b60758f275f4952dcbaf80514c
ARG NBB_SHA=1675e6aab65d5a99e37840cc5012bc2eca6f4a07
RUN fetch() { mkdir -p "$1" && git -C "$1" init -q && git -C "$1" fetch -q --depth 1 "$2" "$3" \
      && git -C "$1" checkout -q FETCH_HEAD && test "$(git -C "$1" rev-parse HEAD)" = "$3" && rm -rf "$1/.git"; } \
 && fetch /opt/kotoba-lang/kotoba https://github.com/kotoba-lang/kotoba "${KOTOBA_SHA}" \
 && fetch /opt/kotoba-lang/org-babashka-nbb https://github.com/kotoba-lang/org-babashka-nbb "${NBB_SHA}" \
 && ln -s /opt/kotoba-lang/kotoba/bin/kbb /usr/local/bin/kbb \
 && chmod -R a+rX /opt/kotoba-lang \
 && KBB_NO_STDLIB=1 kbb --backend sci -e '(println :kbb-ok)' | grep -q kbb-ok
ENV KBB_HOME=/opt/kotoba-lang/kotoba \
    XDG_CACHE_HOME=/tmp/.cache
