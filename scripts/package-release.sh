#!/usr/bin/env bash
set -euo pipefail

bundle=kunemi_cloud_sandboxes-linux-x86_64
binary=${RELEASE_BINARY:-target/release/kunemi_cloud_sandboxes}
cli=${KUNEMI_CLI_BINARY:-target/release/kunemi}
web=${APP_WEB_DIR:-apps/web/dist/client}
staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT

mkdir -p "$staging/$bundle/apps/web/dist" release
install -m 0755 "$binary" "$staging/$bundle/kunemi_cloud_sandboxes"
install -m 0755 "$cli" "$staging/$bundle/kunemi"
cp -R "$web" "$staging/$bundle/apps/web/dist/client"
cp README.md PLAN.md CHANGELOG.md .env.example compose.yaml "$staging/$bundle/"
cp -R images "$staging/$bundle/"
tar -C "$staging" -czf "release/$bundle.tar.gz" "$bundle"
(cd release && sha256sum "$bundle.tar.gz" > "$bundle.tar.gz.sha256")
