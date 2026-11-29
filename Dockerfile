FROM node:22-bookworm-slim AS web-builder
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
RUN npm ci
COPY apps/web apps/web
RUN npm run build

FROM rust:1-bookworm AS api-builder
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY apps/api apps/api
COPY apps/cli apps/cli
RUN cargo build --release --locked -p kunemi_cloud_sandboxes

FROM docker:27-cli AS docker-cli

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --system --create-home --home-dir /app kunemi

WORKDIR /app
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=api-builder /src/target/release/kunemi_cloud_sandboxes /usr/local/bin/kunemi_cloud_sandboxes
COPY --from=web-builder /src/apps/web/dist/client /app/web
RUN chown -R kunemi:kunemi /app

USER kunemi
ENV APP_BIND=0.0.0.0:3000 \
    APP_SERVE_WEB=true \
    APP_WEB_DIR=/app/web

EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD curl -fsS http://127.0.0.1:3000/api/health || exit 1

ENTRYPOINT ["/usr/local/bin/kunemi_cloud_sandboxes"]
