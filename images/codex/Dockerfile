# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim

# OpenAI Codex 0.172.0, official npm package tarball.
ADD --checksum=sha256:40777b4155e19f2625bc39a74a94d7d24f84efe006dbdcc4a83fab25de8d7e79 https://registry.npmjs.org/@openai/codex/-/codex-0.172.0.tgz /tmp/codex.tgz

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git ripgrep tmux \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g /tmp/codex.tgz \
  && rm -f /tmp/codex.tgz \
  && npm cache clean --force \
  && mkdir -p /sandbox

WORKDIR /sandbox
