# Changelog

## Unreleased

### Added

- Backend-first implementation plan for the Rust control plane, live OpenShell verification, Stripe subscriptions, and the TanStack Start dashboard.
- API-only startup via `APP_SERVE_WEB=false` and a database health endpoint at `GET /api/health`.
- HTTP contract tests for database health, session lifecycle, request origin, sandbox ownership, and subscription gating.
- GitHub Actions CI for Rust, the frontend, PostgreSQL integration tests, and Chromium end-to-end tests.
- Release binary smoke checks, binary and frontend bundle size budgets, startup timing, and a database-backed latency check.
- Dedicated release startup tests for API-only readiness and missing PostgreSQL configuration.
- Tag-based delivery of a verified Linux x86-64 release bundle and SHA-256 checksum.

### Changed

- Renamed the project, executable, dashboard, and release artifacts to Kunemi Cloud Sandboxes. Local Docker Compose uses a new PostgreSQL volume and development database.
- Separated pull request and main-branch CI from tag-triggered release publishing. Releases reuse the same verification workflow.
- Replaced SQLite with PostgreSQL and versioned SQLx migrations. The API requires `DATABASE_URL`.
- Added TanStack Query for frontend API data and Prettier for web and workflow formatting.

## Initial scaffold

- Rust/Axum control plane with SQLite accounts and sessions, Stripe subscription endpoints, and NVIDIA OpenShell sandbox lifecycle.
- TanStack Start dashboard with sign-in, sandbox management, billing, and a browser command console.
- Local demo mode with simulated sandbox execution.
