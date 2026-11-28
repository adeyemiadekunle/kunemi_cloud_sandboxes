# Kunemi Cloud Sandboxes implementation plan

Build a self-hosted platform for running coding agents in NVIDIA OpenShell sandboxes. Developers should be able to select an agent, launch a sandbox, and attach from their terminal using their Kunemi account.

| Order | Milestone | Acceptance criteria |
| --- | --- | --- |
| 1 | Rust API and delivery foundation | Start Axum without a frontend build or vendor credentials. Migrate PostgreSQL on startup. Exercise session and sandbox authorization through HTTP tests. Verify formatting, builds, browser tests, release artifacts, and size and speed budgets before publishing a tagged release. |
| 2 | Agent profiles and OpenShell lifecycle | Provision allowlisted, digest-pinned Shell, Codex, Claude Code, OpenCode, and Antigravity images. On a dedicated gateway verify run timers, stop/start workspace persistence, disappearance detection, and deletion. |
| 3 | Stripe subscriptions | Verify Checkout, portal, webhook delivery, entitlement updates, cancellation, and duplicate or out-of-order events using a Stripe test account and recurring test price. |
| 4 | TanStack Start integration | Use TanStack Query for account data and sandbox polling. Verify the live billing and sandbox flows in the browser after the demo browser tests pass. |
| 5 | Developer CLI and interactive sessions | Exercise sign-in, profile selection, launch, and terminal attach in CI. Verify reconnect with `tmux` on a live gateway, workspace delivery, and per-agent credential handling without exposing gateway credentials. |
| 6 | Live pilot | Run the service behind HTTPS with private gateway access. Validate tenant isolation, backup and restore, operational logging, and the full customer flow before inviting users. |

The browser console uses an independent shell per command. The CLI adds an interactive terminal over an authenticated WebSocket. During the OpenShell milestone, verify the exact gateway release, runtime policy, and image that the pilot will use.

The run deadline is independent of terminal activity. Memory-preserving pause and automatic idle shutdown require verified runtime capabilities and reliable workload-activity signals.

## First milestone

Start PostgreSQL and export `DATABASE_URL` as shown in the [README](README.md). Run `APP_SERVE_WEB=false cargo run --locked` from the repository root. The service defaults to demo mode. From another terminal, run the health check and contract tests with the PostgreSQL test connection configured.

```sh
curl -fsS http://127.0.0.1:3000/api/health
cargo test --locked
```

A successful health response confirms Axum can query the migrated PostgreSQL database. Live OpenShell connectivity and Stripe test checkout are verified in their respective milestones.
