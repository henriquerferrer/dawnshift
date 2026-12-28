# What an agent works with, and the gate between it and the internet. `just agent-image` builds it,
# with src/runner/container as the folder that COPY reads from.

FROM node:24-trixie-slim AS node
# The version that @anthropic-ai/claude-agent-sdk 0.3.358 names as its `claudeCodeVersion`.
RUN npm install --global @anthropic-ai/claude-code@2.1.358

# The version in Caduceus's go.mod.
FROM golang:1.26.0-trixie AS go

# Not from one of the two above: they set variables of their own, and an agent's are a fixed list.
FROM debian:trixie-slim
# Go's race detector, which Caduceus's tests use, needs a C compiler.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends \
    ca-certificates gcc git just libc6-dev libstdc++6 \
  && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/ /usr/local/bin/
COPY --from=node /usr/local/lib/node_modules/ /usr/local/lib/node_modules/
COPY --from=go /usr/local/go/ /usr/local/go/
# Git makes no commit without a name.
RUN git config --system user.name Dawnshift \
  && git config --system user.email dawnshift@localhost
COPY gate.ts probe.ts /opt/dawnshift/
