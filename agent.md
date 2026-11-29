# Kunemi Cloud Sandboxes agent guidance

- Follow the milestone order in [PLAN.md](PLAN.md). Start with the Rust control plane in `apps/api`. The TanStack Start dashboard lives in `apps/web`.
- Run commands from the repository root. Use `cargo fmt --all --check` and `cargo test --locked` with a disposable PostgreSQL test connection. Run `npm run format:check`, `npm run build`, `npm run typecheck`, and `npm run test:e2e` for dashboard changes.
- Start the API alone with `APP_SERVE_WEB=false cargo run --locked` and `DATABASE_URL` set. Use separate PostgreSQL databases for demo and live mode. Add schema changes as new SQLx migrations in `apps/api/migrations`.
- Keep sandbox ownership and subscription authorization in the Rust API. Keep gateway credentials, Stripe secrets, PostgreSQL credentials, and database backups out of source control.
- Register new agent profiles in the Rust catalog and add a SQLx migration for the profile constraint. Keep build recipes checksum-pinned and live image references digest-pinned.
- Use TanStack Query for data fetched from the Rust API. Run `npm run test:release` against a release build to verify startup, artifact sizes, and latency before changing a budget.
- Run `npm run test:startup` after changes to API startup or database configuration.
- Run `npm run test:cli` after changes to the Rust CLI or terminal WebSocket. Build both binaries first with `cargo build --workspace --release --locked`.
- Use a dedicated OpenShell gateway and Stripe test credentials to verify live integrations. Record user-visible changes under **Unreleased** in [CHANGELOG.md](CHANGELOG.md).
