#!/bin/sh
# mailbox.awai.network is no longer deployed as a Worker with a Durable Object (ADR 0031 decision 1,
# AWAI-4280). It runs on an Awai node behind a Cloudflare Tunnel; see deploy/topic-node/README.md.
# Choosing the node, creating the Tunnel and moving the name each need the owner's approval.
echo "mailbox.awai.network runs on an Awai node now: see deploy/topic-node/README.md" >&2
exit 1
