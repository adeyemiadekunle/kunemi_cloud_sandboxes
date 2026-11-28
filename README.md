# Kunemi Cloud Sandboxes

Kunemi Cloud Sandboxes is a self-hosted platform for launching isolated environments on NVIDIA OpenShell. Users sign in, manage their subscriptions, and run commands from a browser console. A Rust/Axum service serves the TanStack Start dashboard and API on the same origin. PostgreSQL stores accounts, sessions, and sandbox records. Stripe Checkout and the customer portal handle subscription payments.

See the [implementation plan](PLAN.md) and [changelog](CHANGELOG.md) for project status.

| Directory | Contents |
| --- | --- |
| `apps/api` | Rust control plane, accounts, billing, and OpenShell lifecycle |
| `apps/web` | TanStack Start dashboard |

## Quick start

You’ll need stable Rust, Node.js 22.12 or newer, and PostgreSQL. The following commands use Docker Compose to start the development database.

```sh
git clone https://github.com/adeyemiadekunle/kunemi_cloud_sandboxes.git
cd kunemi_cloud_sandboxes
docker compose up -d --wait db
export DATABASE_URL=postgresql://kunemi_cloud_sandboxes:kunemi_cloud_sandboxes@127.0.0.1:5432/kunemi_cloud_sandboxes
npm ci
npm run build
cargo run --locked
```

Open [the local dashboard](http://127.0.0.1:3000), register with a password of at least 12 characters, and launch a sandbox. Select **Connect** and try `pwd`, `ls`, or `whoami`. Demo mode stores accounts in the development PostgreSQL database and simulates command output. It runs without Stripe or OpenShell credentials. Use a separate database for live mode.

The renamed Compose configuration starts a fresh development database. To reuse an existing PostgreSQL database, point `DATABASE_URL` at it.

## Backend development

With PostgreSQL running and `DATABASE_URL` exported, start the Rust API by itself.

```sh
APP_SERVE_WEB=false cargo run --locked
```

From another terminal, run `curl -fsS http://127.0.0.1:3000/api/health`. The endpoint returns `{"status":"ok"}` when it can query the migrated PostgreSQL database. The API applies SQLx migrations from `apps/api/migrations` at startup.

For frontend hot reload, run `APP_BIND=127.0.0.1:3001 APP_SERVE_WEB=false cargo run --locked` in one terminal and `npm run dev` in another. Open the local dashboard on port 3000. Vite proxies `/api` to Axum.

## Run verification checks

Use the local development database or a disposable PostgreSQL instance. The SQLx test role needs permission to create temporary test databases.

```sh
cargo fmt --all --check
cargo test --locked
npm ci
npm run format:check
npm run build
npm run typecheck
cargo build --release --locked
npm run test:startup
npm run test:release
npx playwright install chromium
npm run test:e2e
```

Use `npm run format` to apply Prettier. The startup test verifies that the release binary serves the API by itself with PostgreSQL and exits with a clear error if `DATABASE_URL` is missing. The release check boots the full app, loads the dashboard shell, verifies its PostgreSQL-backed health response, and measures 100 sequential health requests after warmup. Its budgets are 15 MiB for the binary, 160 KiB for all gzipped frontend JavaScript, 10 seconds to readiness, and 100 ms for health-request p95. These timings measure the local control plane and database.

[CI](.github/workflows/ci.yml) runs these checks on pull requests and pushes to `main`.

## Publish a release

The [release workflow](.github/workflows/release.yml) runs on `v*` tags. It calls CI for the tagged commit, checks the resulting bundle checksum, and publishes the verified Linux x86-64 bundle and checksum to GitHub Releases.

To create the bundle locally after building and testing, run `bash scripts/package-release.sh`. For self-hosting, verify the checksum, extract the bundle, and run `./kunemi_cloud_sandboxes` from its root with the service environment configured. Live sandbox execution uses the OpenShell CLI installed on the deployment host.

## Set up a live pilot

1. Install a matching OpenShell CLI, gateway, and supervisor release with `sandbox create --detach` and `sandbox exec --no-login-shell`. Under the service account, register and select a dedicated gateway. Use a supported driver that enforces CPU and memory limits. Keep gateway credentials and the management endpoint private.
2. Choose a digest-pinned image with `sleep` and `/bin/sh`. Supply a reviewed OpenShell policy file with restricted egress and filesystem access. Verify effective isolation on the gateway before inviting users. See the [OpenShell gateway guide](https://docs.nvidia.com/openshell/latest/sandboxes/manage-gateways) and [sandbox commands](https://docs.nvidia.com/openshell/latest/how-it-works/sandboxes/overview).
3. Create a recurring Stripe price and enable the Customer Portal. Configure `/api/stripe/webhook` on your domain for `checkout.session.completed` and `customer.subscription.created`, `customer.subscription.updated`, and `customer.subscription.deleted`. Start with Stripe test credentials. The platform activates access when Stripe reports the configured price on an active or trialing subscription. See [Stripe Checkout subscriptions](https://docs.stripe.com/payments/checkout/build-subscriptions) and [Stripe webhooks](https://docs.stripe.com/webhooks).
4. Supply the settings in [`.env.example`](.env.example) through the service environment. Set a random registration code of at least 24 characters. Build with `npm ci && npm run build && cargo build --release --locked`. Run `target/release/kunemi_cloud_sandboxes` from the repository root behind an HTTPS reverse proxy and preserve the request Origin header. Provide a PostgreSQL database for live mode. The startup role needs schema migration permissions. Back up the database, rate-limit registration and login at the proxy, and run one API instance against each database and dedicated gateway.
5. Verify registration, Stripe test checkout, webhook delivery, launch, command execution, deletion, and subscription cancellation on your deployment.

## How customers connect

1. Sign in and subscribe under **Billing**.
2. Launch a named sandbox and wait for **ready**.
3. Select **Connect** and run a command. The API checks the account session, sandbox ownership, and subscription before it calls OpenShell.

The browser console returns output after each command. Each command opens a separate shell with a 20-second execution limit. Files exist for the life of the sandbox. The pilot defaults to two sandboxes per account, 32 total tracked sandboxes, and a one-hour expiry. The default plan uses CPU only. Interactive terminals, customer SSH credentials, usage-based billing, and horizontal scaling are outside this implementation.
