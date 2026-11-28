# Kunemi Cloud Sandboxes implementation plan

Build a self-hosted control plane for creating, connecting to, and billing for NVIDIA OpenShell sandboxes. The existing monorepo provides a Rust/Axum API and a TanStack Start dashboard. Use the demo to exercise API behavior while preparing the live integrations.

| Order | Milestone | Acceptance criteria |
| --- | --- | --- |
| 1 | Rust API and delivery foundation | Start Axum without a frontend build or vendor credentials. Migrate PostgreSQL on startup. Exercise session and sandbox authorization through HTTP tests. Verify formatting, builds, browser tests, release artifacts, and size and speed budgets before publishing a tagged release. |
| 2 | OpenShell lifecycle | Verify create, command execution, deletion, and expiry on a dedicated test gateway. Cover failed provision, restart recovery, and reconciliation so failed work releases tracked capacity. |
| 3 | Stripe subscriptions | Verify Checkout, portal, webhook delivery, entitlement updates, cancellation, and duplicate or out-of-order events using a Stripe test account and recurring test price. |
| 4 | TanStack Start integration | Use TanStack Query for account data and sandbox polling. Verify the live billing and sandbox flows in the browser after the demo browser tests pass. |
| 5 | Live pilot | Run the service behind HTTPS with private gateway access. Validate tenant isolation, backup and restore, operational logging, and the full customer flow before inviting users. |

The pilot uses a browser command console with an independent shell per command. During the OpenShell milestone, verify the exact gateway release, runtime policy, and image that the pilot will use.

## First milestone

Start PostgreSQL and export `DATABASE_URL` as shown in the [README](README.md). Run `APP_SERVE_WEB=false cargo run --locked` from the repository root. The service defaults to demo mode. From another terminal, run the health check and contract tests with the PostgreSQL test connection configured.

```sh
curl -fsS http://127.0.0.1:3000/api/health
cargo test --locked
```

A successful health response confirms Axum can query the migrated PostgreSQL database. Live OpenShell connectivity and Stripe test checkout are verified in their respective milestones.
