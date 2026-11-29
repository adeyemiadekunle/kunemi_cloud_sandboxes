# syntax=docker/dockerfile:1
FROM ubuntu:24.04 AS download

# Google's Antigravity CLI 1.5.19 Linux x86-64 release archive.
ADD --checksum=sha256:971a4aa707fb0886d4e1df5f1f50bad7b01aa492d0b1f13df4ea7402e96dae90 https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.19-4821414830800896/linux-x64/cli_linux_x64.tar.gz /tmp/antigravity.tgz
RUN test "$(dpkg --print-architecture)" = amd64 \
    && mkdir -p /out \
    && tar -xOzf /tmp/antigravity.tgz antigravity > /out/agy \
    && chmod 0755 /out/agy

FROM ubuntu:24.04
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git ripgrep tmux \
    && rm -rf /var/lib/apt/lists/*
COPY --from=download /out/agy /usr/local/bin/agy
