# Changelog

## Unreleased

### Fixed

- Apply stop-on-timeout to errored sandboxes and retry until OpenShell confirms the runtime stopped or disappeared.

### Added

- Dark sandbox inventory, searchable agent kits with copyable CLI commands, and a dedicated launch page with a live run summary built with UI SDK and Tailwind CSS.
- On-demand interactive browser terminal with detach and reconnect controls.

- Docker-style sandbox run timers with stop or delete on expiry, workspace-retaining stop/start on supported gateways, and separate active and stored quotas.
- Background OpenShell state reconciliation to surface stopped, missing, or unconfirmed runtimes in the dashboard and CLI.

- OpenCode profile and a checksum-pinned OpenCode 2.4.2 image recipe for Linux x86-64.
- Google Antigravity agent kit and CLI profile with a checksum-pinned `agy` 1.5.19 image recipe for Linux x86-64.

- Rust `kunemi` CLI for sign-in, agent sandbox launch, terminal attach, and deletion. Interactive live sessions use OpenShell and reconnect through `tmux` when installed in the sandbox image.
- CLI terminal smoke test in CI and client binary in the Linux release bundle.
- Shell, Codex, and Claude Code profiles with operator-configured images for live sandboxes.

- Backend-first implementation plan for the Rust control plane, live OpenShell verification, Stripe subscriptions, and the TanStack Start dashboard.
- API-only startup via `APP_SERVE_WEB=false` and a database health endpoint at `GET /api/health`.
- HTTP contract tests for database health, session lifecycle, request origin, sandbox ownership, and subscription gating.
- GitHub Actions CI for Rust, the frontend, PostgreSQL integration tests, and Chromium end-to-end tests.
- Release binary smoke checks, binary and frontend bundle size budgets, startup timing, and a database-backed latency check.
- Dedicated release startup tests for API-only readiness and missing PostgreSQL configuration.
- Tag-based delivery of a verified Linux x86-64 release bundle and SHA-256 checksum.

### Changed

- Loaded UI SDK defaults through the global Tailwind stylesheet.
- The launcher and inventory read compute, time, and quota limits from the Rust API.
- Interactive terminals send keepalive pings and distinguish OpenShell failures from clean exits.

- Renamed the project, executable, dashboard, and release artifacts to Kunemi Cloud Sandboxes. Local Docker Compose uses a new PostgreSQL volume and development database.
- Separated pull request and main-branch CI from tag-triggered release publishing. Releases reuse the same verification workflow.
- Replaced SQLite with PostgreSQL and versioned SQLx migrations. The API requires `DATABASE_URL`.
- Added TanStack Query for frontend API data and Prettier for web and workflow formatting.

## Initial scaffold

- Rust/Axum control plane with SQLite accounts and sessions, Stripe subscription endpoints, and NVIDIA OpenShell sandbox lifecycle.
- TanStack Start dashboard with sign-in, sandbox management, billing, and a browser command console.
- Local demo mode with simulated sandbox execution.
