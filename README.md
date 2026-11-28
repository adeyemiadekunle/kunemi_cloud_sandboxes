# OpenSandboxes

A self-hosted sandbox platform with a Rust/Axum API, SQLite, and a TanStack Start dashboard. TanStack Start builds a static application shell that Axum serves on the same origin as the API. A separately installed NVIDIA OpenShell gateway runs sandbox workloads. Stripe Checkout and the customer portal handle subscription payments.

| Directory | Contents |
| --- | --- |
| `apps/api` | Rust control plane, accounts, billing, and OpenShell lifecycle |
| `apps/web` | TanStack Start dashboard |

## Run locally

Install current stable Rust, a C compiler for bundled SQLite, and Node.js 22.12 or newer. From the repository root, run:

```sh
npm ci
npm run build
cargo run --locked
```

Open http://127.0.0.1:3000. Register with an email and a password of at least 12 characters. Launch a sandbox, select **Connect**, then run `pwd`, `ls`, or `whoami`. Demo mode stores accounts locally and simulates command output. It requires zero Stripe or OpenShell credentials.

For frontend hot reload, run `APP_BIND=127.0.0.1:3001 cargo run --locked` in one terminal and `npm run dev` in another. Open the same browser URL. Vite proxies `/api` to Axum.

## Set up a live pilot

1. Install a matching OpenShell CLI, gateway, and supervisor release with `sandbox create --detach` and `sandbox exec --no-login-shell`. Under the service account, register and select a dedicated gateway. Use a supported driver that enforces CPU and memory limits. Keep gateway credentials and the management endpoint private.
2. Choose a digest-pinned image with `sleep` and `/bin/sh`. Supply a reviewed OpenShell policy file with restricted egress and filesystem access. Verify effective isolation on the gateway before inviting users. See the [OpenShell gateway guide](https://docs.nvidia.com/openshell/latest/sandboxes/manage-gateways) and [sandbox commands](https://docs.nvidia.com/openshell/latest/how-it-works/sandboxes/overview).
3. Create a recurring Stripe price and enable the Customer Portal. Configure `/api/stripe/webhook` on your domain for `checkout.session.completed` and `customer.subscription.created`, `customer.subscription.updated`, and `customer.subscription.deleted`. Start with Stripe test credentials. The platform activates access when Stripe reports the configured price on an active or trialing subscription. See [Stripe Checkout subscriptions](https://docs.stripe.com/payments/checkout/build-subscriptions) and [Stripe webhooks](https://docs.stripe.com/webhooks).
4. Supply the settings in [`.env.example`](.env.example) through the service environment. Set a random registration code of at least 24 characters. Build with `npm ci && npm run build && cargo build --release --locked`. Run `target/release/openshell-cloud` from the repository root behind an HTTPS reverse proxy and preserve the request Origin header. Protect the SQLite data directory, rate-limit registration and login at the proxy, and run one API instance against each database and dedicated gateway.
5. Verify registration, Stripe test checkout, webhook delivery, launch, command execution, deletion, and subscription cancellation on your deployment.

## How customers connect

1. Sign in and subscribe under **Billing**.
2. Launch a named sandbox and wait for **ready**.
3. Select **Connect** and run a command. The API checks the account session, sandbox ownership, and subscription before it calls OpenShell.

The browser console returns output after each command. Each command opens a separate shell with a 20-second execution limit. Files exist for the life of the sandbox. The pilot defaults to two sandboxes per account, 32 total tracked sandboxes, and a one-hour expiry. The default plan uses CPU only. Interactive terminals, customer SSH credentials, usage-based billing, and horizontal scaling are outside this implementation.
