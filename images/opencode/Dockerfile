# syntax=docker/dockerfile:1
FROM ubuntu:24.04 AS download

# OpenCode 2.4.2, official Linux x86-64 baseline package.
ADD --checksum=sha256:050caaa33e48f95fb76b10e0527750c1f88787bad27c99cceb60d8545e9850fd https://registry.npmjs.org/@opencode/cli-linux-x64-baseline/-/cli-linux-x64-baseline-2.4.2.tgz /tmp/opencode.tgz
RUN test "$(dpkg --print-architecture)" = amd64 \
    && mkdir -p /out \
    && tar -xOzf /tmp/opencode.tgz package/bin/opencode > /out/opencode \
    && chmod 0755 /out/opencode

FROM ubuntu:24.04
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git ripgrep tmux \
    && rm -rf /var/lib/apt/lists/*
COPY --from=download /out/opencode /usr/local/bin/opencode
