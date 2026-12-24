# awai-ci-native:20261224 — awai-ci-node24 plus basilisp for the kotoba-lang/amu native checks (AWAI-4469).
# Built on gad: node awai-repo-ci.mts image-build --image awai-ci-native:20261224
# basilisp and pytest are the versions amu's own ci-gate action installs; every wheel is pinned by SHA-256.
FROM awai-ci-node24:20261216
COPY native-requirements.txt /opt/native-requirements.txt
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends python3-venv \
 && python3 -m venv /opt/basilisp \
 && /opt/basilisp/bin/pip install -q --no-cache-dir --only-binary :all: --require-hashes -r /opt/native-requirements.txt \
 && rm -rf /var/lib/apt/lists/*
ENV PATH=/opt/basilisp/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
# basilisp compiles its core on first use. Bake that in: a step's root filesystem is read-only.
RUN basilisp run -c '(println (+ 1 2))' | grep -qx 3 && chmod -R a+rX /opt/basilisp
