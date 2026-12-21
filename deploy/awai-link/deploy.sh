#!/bin/sh
# Publishes awai.network/link/ from the merged default branch. relay.awai.network is no longer a Worker:
# it runs on an Awai node (deploy/topic-node, AWAI-4280), so this script does not deploy it.
set -e
cd "$(dirname "$0")"
if [ -n "$(git status --porcelain)" ] || [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
  echo "publish only from a clean, pushed main" >&2
  exit 1
fi
(cd ../../otehon/shell && npm ci --silent --no-audit --no-fund && node build.mjs)
grep -q "https://relay.awai.network" ../otehon/shell/dist/link/index.html
rm -rf site/public
mkdir -p site/public
cp -R ../otehon/shell/dist/link site/public/link
cp site/_headers site/public/_headers
(cd site && wrangler deploy)
