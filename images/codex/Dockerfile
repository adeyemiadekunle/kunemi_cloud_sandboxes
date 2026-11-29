FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git ripgrep tmux \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g @openai/codex \
  && npm cache clean --force \
  && mkdir -p /sandbox

WORKDIR /sandbox
