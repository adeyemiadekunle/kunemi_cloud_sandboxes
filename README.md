# Kunemi Cloud Sandboxes

Kunemi Cloud Sandboxes is a self-hosted platform for running coding agents in isolated NVIDIA OpenShell environments. Users sign in, manage their subscriptions, and launch a Shell, Codex, Claude Code, OpenCode, or Antigravity profile. A Rust/Axum service serves the TanStack Start dashboard and API on the same origin. PostgreSQL stores accounts, sessions, and sandbox records. Stripe Checkout and the customer portal handle subscription payments.

See the [implementation plan](PLAN.md) and [changelog](CHANGELOG.md) for project status.

| Directory | Contents |
| --- | --- |
| `apps/api` | Rust control plane, accounts, billing, and OpenShell lifecycle |
| `apps/web` | TanStack Start dashboard with UI SDK components and Tailwind CSS |
| `apps/cli` | Rust client for account login, sandbox lifecycle, and interactive terminals |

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
cargo test --workspace --locked
npm ci
npm run format:check
npm run build
npm run typecheck
cargo build --workspace --release --locked
npm run test:startup
npm run test:release
npm run test:cli
npx playwright install chromium
npm run test:e2e
```

Use `npm run format` to apply Prettier. The startup test verifies API-only readiness and missing database configuration. The CLI test uses Python 3 and a local pseudo-terminal to exercise sign-in, launch, terminal attach, reconnect, and session revocation. The release check boots the full app and measures 100 sequential PostgreSQL-backed health requests after warmup. Its budgets are 15 MiB per binary, 160 KiB of gzipped dashboard JavaScript, 60 KiB for the on-demand launcher, 100 KiB for the on-demand terminal, 10 seconds to readiness, and 100 ms for health-request p95.

[CI](.github/workflows/ci.yml) runs these checks on pull requests and pushes to `main`.

## Publish a release

The [release workflow](.github/workflows/release.yml) runs on `v*` tags. It calls CI for the tagged commit, checks the resulting bundle checksum, and publishes the verified Linux x86-64 bundle and checksum to GitHub Releases.

To create the bundle locally after building and testing, run `bash scripts/package-release.sh`. The bundle includes the server and the `kunemi` client. For self-hosting, verify the checksum, extract the bundle, and run `./kunemi_cloud_sandboxes` from its root with the service environment configured. Live sandbox execution uses the OpenShell CLI installed on the deployment host.

## Set up a live pilot

1. Install a matching OpenShell CLI, gateway, and supervisor release with `sandbox create --detach` and `sandbox exec --no-login-shell`. Under the service account, register and select a dedicated gateway. Use a supported driver that enforces CPU and memory limits. Keep gateway credentials and the management endpoint private.
2. Set `OPENSHELL_IMAGE` to a digest-pinned Shell image. Set the corresponding image variable to enable each agent profile (`OPENSHELL_CODEX_IMAGE`, `OPENSHELL_CLAUDE_IMAGE`, `OPENSHELL_OPENCODE_IMAGE`, or `OPENSHELL_ANTIGRAVITY_IMAGE`). Supply images with `sleep` and `/bin/sh` and install the corresponding agent in each agent image. Include `tmux` for terminal reconnect. The API selects the image for the chosen profile. Supply a reviewed OpenShell policy file and verify effective isolation on the gateway before inviting users. See the [OpenShell gateway guide](https://docs.nvidia.com/openshell/latest/sandboxes/manage-gateways) and [sandbox commands](https://docs.nvidia.com/openshell/latest/how-it-works/sandboxes/overview).
3. Create a recurring Stripe price and enable the Customer Portal. Configure `/api/stripe/webhook` on your domain for `checkout.session.completed` and `customer.subscription.created`, `customer.subscription.updated`, and `customer.subscription.deleted`. Start with Stripe test credentials. The platform activates access when Stripe reports the configured price on an active or trialing subscription. See [Stripe Checkout subscriptions](https://docs.stripe.com/payments/checkout/build-subscriptions) and [Stripe webhooks](https://docs.stripe.com/webhooks).
4. Supply the settings in [`.env.example`](.env.example) through the service environment. Set a random registration code of at least 24 characters. Build with `npm ci && npm run build && cargo build --workspace --release --locked`. Run `target/release/kunemi_cloud_sandboxes` from the repository root behind an HTTPS reverse proxy. Forward WebSocket upgrades for `/api/sandboxes/*/terminal`, preserve the request Origin header, and configure a timeout appropriate for sandbox sessions. Provide a PostgreSQL database for live mode. The startup role needs schema migration permissions. Back up the database, rate-limit registration and login at the proxy, and run one API instance against each database and dedicated gateway.
5. Verify registration, Stripe test checkout, webhook delivery, launch, command execution, deletion, and subscription cancellation on your deployment.

## How customers connect

1. Sign in and subscribe under **Billing**.
2. Choose **New** or configure an **Agent kit**, set the run time and timeout action, and wait for **Running**.
3. Select **Connect** on the inventory or **Terminal** in the sandbox workspace. The API checks the account session, sandbox ownership, and subscription before opening the terminal.

To run a one-off command in a separate shell with a 20-second limit, use the **Run command** tab. The pilot uses CPU only, with up to two active and ten stored sandboxes per account.

### Sandbox lifecycle

- **Detach** leaves the running sandbox and its agent alone. The run timer keeps counting while disconnected.
- **Stop** terminates in-memory processes and keeps the verified persistent workspace. A stopped sandbox releases its active slot and continues to count as stored.
- **Start** reopens a stopped sandbox with the same ID and a fresh run timer. The workspace is available, and the agent and terminal processes start fresh.
- **Delete** removes the sandbox and its owned workspace. Save files you need to retain to Git or external storage first.

The run timer starts when the sandbox is ready. It defaults to one hour and accepts a duration from one to 24 hours. At the deadline the sandbox follows its selected `stop` or `delete` behavior, even if an agent is active. Kunemi checks OpenShell's reported state in the background and blocks access while that state is unknown. Observation is periodic, so an out-of-band change can take time to appear.

Demo mode exercises the lifecycle without gateway credentials. New live sandboxes default to deletion unless `OPENSHELL_RETAIN_WORKSPACE=true`, which enables stop and makes it the default timeout action. Enable it only after validating stop/start persistence on the deployment gateway. For OpenShell's Docker driver, enable `persist_workspace=true` and verify persistence on a newly created `/sandbox` workspace. Existing sandboxes keep their saved timeout policy.

## Connect from your terminal

Install the client with `cargo install --locked --path apps/cli` or put the release bundle’s `kunemi` executable on your `PATH`. Register first in the dashboard and activate billing in live mode.

```sh
kunemi login --url https://sandbox.example.com --email you@example.com
kunemi profiles
kunemi launch my-agent --profile codex --ttl-hours 2 --attach
```

Start the agent inside the sandbox with `codex`, `claude`, `opencode`, or `agy` and configure its model provider there. Press **Ctrl+]** to detach. Run `kunemi list` to get the sandbox ID and then `kunemi attach <id>` to return. With `tmux` installed in the image, Kunemi attaches to the same session while the sandbox stays alive. An image without `tmux` starts a new shell on each attach.

Use `kunemi stop <id>` to release compute and `kunemi start <id>` to start again. Attaching to a stopped sandbox starts it automatically on a retention-enabled gateway. Use `--on-timeout stop` or `--on-timeout delete` when launching to choose the expiry action explicitly. `kunemi delete <id>` removes the sandbox, and `kunemi logout` revokes the CLI account session.

For demo mode, use `http://127.0.0.1:3000` as the login URL. The demo terminal simulates `pwd`, `whoami`, and `ls`. Automated agent credential delivery and workspace upload are tracked in [PLAN.md](PLAN.md).


### OpenCode sandbox image

The [OpenCode image recipe](images/opencode/Dockerfile) pins the official OpenCode 2.4.2 Linux x86-64 package by checksum and includes `tmux` for reconnects. Build and push the image to a registry that your OpenShell gateway can pull from.

```sh
image=registry.example.com/kunemi/opencode:2.4.2
docker buildx build --platform linux/amd64 --push --tag "$image" images/opencode
docker buildx imagetools inspect "$image"
```

Set `OPENSHELL_OPENCODE_IMAGE` to the published image reference with its `@sha256:` digest and restart the Kunemi server. Allow the selected model provider through the sandbox's network policy. Launch with `kunemi launch my-workspace --profile opencode --attach` and run `opencode` in the attached terminal.

### Antigravity sandbox image

The [Antigravity image recipe](images/antigravity/Dockerfile) pins Google's Antigravity CLI 1.5.19 for Linux x86-64 by checksum and includes `tmux`. Build and push it to a registry that your OpenShell gateway can pull from.

```bash
image=registry.example.com/kunemi/antigravity:1.5.19
docker buildx build --platform linux/amd64 --push --tag "$image" images/antigravity
docker buildx imagetools inspect "$image"
```

Set `OPENSHELL_ANTIGRAVITY_IMAGE` to the published image reference with its `@sha256:` digest, then restart the Kunemi server. Select **Antigravity** under **Agent kits**, or run `kunemi launch my-workspace --profile antigravity --attach`. Run `agy` once connected. For a browserless sandbox using a Gemini API key, set `modelProvider` to `gemini` in `~/.gemini/antigravity-cli/settings.json` and provide `GEMINI_API_KEY` inside the sandbox. Allow the Google endpoints required by your authentication method through the OpenShell network policy. [Google Antigravity authentication](https://antigravity.google/docs/install?tab=cli)
