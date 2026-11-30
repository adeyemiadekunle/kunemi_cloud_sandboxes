# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim

# Claude Code 2.1.332, official npm package tarball.
ADD --checksum=sha256:8d8ac8379d14f7de86bff9c3a687d70c3f3487f734e7cda66f563da1fd176d36 https://registry.npmjs.org/@anthropic-ai/claude-code/-/claude-code-2.1.332.tgz /tmp/claude-code.tgz

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git tmux \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g /tmp/claude-code.tgz \
  && rm -f /tmp/claude-code.tgz \
  && npm cache clean --force \
  && mkdir -p /sandbox

WORKDIR /sandbox
