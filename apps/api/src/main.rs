mod auth;
mod billing;
mod mcp;
mod sandbox;
mod secrets;
mod terminal;
#[cfg(test)]
mod tests;

use axum::{
    Json, Router,
    extract::{Request, State},
    http::{HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::json;
use sqlx::{PgPool, postgres::PgPoolOptions};
use std::{
    env,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tower_http::services::ServeDir;

#[derive(Clone)]
struct App(Arc<Config>);

struct Config {
    db: PgPool,
    origin: String,
    demo: bool,
    docker: bool,
    invite: String,
    stripe: Option<billing::Stripe>,
    billing_lock: tokio::sync::Mutex<()>,
    sandbox_slots: tokio::sync::Semaphore,
    policy: String,
    retain_workspace: bool,
    profiles: Vec<sandbox::Profile>,
    cli: String,
}

impl App {
    fn db(&self) -> &PgPool {
        &self.0.db
    }
}

#[derive(Debug)]
struct Error(StatusCode, &'static str);
type Result<T> = std::result::Result<T, Error>;

impl Error {
    fn invalid(message: &'static str) -> Self {
        Self(StatusCode::BAD_REQUEST, message)
    }
    fn unavailable(message: &'static str) -> Self {
        Self(StatusCode::SERVICE_UNAVAILABLE, message)
    }
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error": self.1}))).into_response()
    }
}

impl From<sqlx::Error> for Error {
    fn from(error: sqlx::Error) -> Self {
        eprintln!("Database error: {error}");
        Self(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database operation failed",
        )
    }
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
}

fn token() -> String {
    use rand::RngCore;
    let mut bytes = [0; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

fn setting(name: &str, default: &str) -> String {
    env::var(name).unwrap_or_else(|_| default.to_owned())
}

fn matching_origin(app: &App, headers: &HeaderMap) -> bool {
    headers
        .get("origin")
        .and_then(|origin| origin.to_str().ok())
        == Some(app.0.origin.as_str())
}

async fn api_guard(State(app): State<App>, request: Request, next: Next) -> Response {
    if request.method() != axum::http::Method::GET
        && request
            .extensions()
            .get::<axum::extract::OriginalUri>()
            .map(|uri| uri.0.path())
            != Some("/api/stripe/webhook")
        && !matching_origin(&app, request.headers())
    {
        return Error(StatusCode::FORBIDDEN, "Request origin is invalid").into_response();
    }
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .insert("cache-control", "no-store".parse().unwrap());
    response
}

async fn account(State(app): State<App>, headers: HeaderMap) -> Result<Json<serde_json::Value>> {
    let user = auth::user(&app, &headers).await?;
    Ok(Json(
        json!({"email":user.email,"subscribed":user.subscribed,"demo":app.0.demo}),
    ))
}

async fn health(State(app): State<App>) -> Result<Json<serde_json::Value>> {
    sqlx::query_scalar::<_, i32>("SELECT 1 FROM settings WHERE key = 'mode'")
        .fetch_one(app.db())
        .await
        .map_err(|error| {
            eprintln!("Database health check failed: {error}");
            Error::unavailable("Control plane database unavailable")
        })?;
    Ok(Json(json!({"status":"ok"})))
}

fn api_router(app: App) -> Router {
    let api = Router::new()
        .route("/health", get(health))
        .route("/account", get(account))
        .route("/config", get(sandbox::config))
        .route("/register", post(auth::register))
        .route("/login", post(auth::login))
        .route("/logout", post(auth::logout))
        .route("/billing/checkout", post(billing::checkout))
        .route("/billing/portal", post(billing::portal))
        .route("/stripe/webhook", post(billing::webhook))
        .route("/sandboxes", get(sandbox::list).post(sandbox::create))
        .route("/sandboxes/{id}", axum::routing::delete(sandbox::remove))
        .route("/sandboxes/{id}/exec", post(sandbox::exec))
        .route("/sandboxes/{id}/stop", post(sandbox::stop))
        .route("/sandboxes/{id}/start", post(sandbox::start))
        .route("/sandboxes/{id}/terminal", get(terminal::attach))
        .route("/secrets", get(secrets::list))
        .route(
            "/secrets/{name}",
            axum::routing::put(secrets::put).delete(secrets::remove),
        )
        .route("/mcp", get(mcp::list).post(mcp::create))
        .route(
            "/mcp/{id}",
            axum::routing::patch(mcp::toggle).delete(mcp::remove),
        )
        .fallback(|| async { Error(StatusCode::NOT_FOUND, "API route not found") })
        .layer(middleware::from_fn_with_state(app.clone(), api_guard))
        .with_state(app);
    Router::new().nest("/api", api)
}

#[tokio::main]
async fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let serve_web = match setting("APP_SERVE_WEB", "true").as_str() {
        "true" => true,
        "false" => false,
        _ => return Err("APP_SERVE_WEB must be true or false".into()),
    };
    let mode_name = setting("APP_MODE", "demo");
    let (demo, docker) = match mode_name.as_str() {
        "demo" => (true, false),
        "docker" => (false, true),
        "live" => (false, false),
        _ => return Err("APP_MODE must be demo, docker, or live".into()),
    };
    let live = !demo && !docker;
    let origin = setting("APP_ORIGIN", "http://127.0.0.1:3000");
    let url = reqwest::Url::parse(&origin)?;
    if url.origin().ascii_serialization() != origin || (live && url.scheme() != "https") {
        return Err("APP_ORIGIN must be a canonical origin. Live mode requires HTTPS.".into());
    }
    let invite = setting("REGISTRATION_CODE", "");
    let policy = setting("OPENSHELL_POLICY", "");
    let retain_workspace =
        demo || docker || setting("OPENSHELL_RETAIN_WORKSPACE", "false").parse::<bool>()?;
    let profiles = sandbox::load_profiles(demo, docker)?;
    let stripe = if live {
        Some(billing::Stripe::from_env()?)
    } else {
        None
    };
    if live && (invite.len() < 24 || !std::path::Path::new(&policy).is_file()) {
        return Err("Live mode requires a registration code and policy file.".into());
    }
    let database = env::var("DATABASE_URL").map_err(|_| "DATABASE_URL is required")?;
    let db = PgPoolOptions::new()
        .max_connections(10)
        .acquire_timeout(Duration::from_secs(5))
        .connect(&database)
        .await?;
    sqlx::migrate!().run(&db).await?;
    sqlx::query("INSERT INTO settings (key,value) VALUES ('mode', $1) ON CONFLICT(key) DO NOTHING")
        .bind(&mode_name)
        .execute(&db)
        .await?;
    let db_mode: String = sqlx::query_scalar("SELECT value FROM settings WHERE key='mode'")
        .fetch_one(&db)
        .await?;
    if db_mode != mode_name {
        return Err("Database belongs to another application mode".into());
    }
    let app = App(Arc::new(Config {
        db,
        origin,
        demo,
        docker,
        invite,
        stripe,
        policy,
        retain_workspace,
        profiles,
        cli: if docker {
            setting("DOCKER_BIN", "docker")
        } else {
            setting("OPENSHELL_BIN", "openshell")
        },
        billing_lock: tokio::sync::Mutex::new(()),
        sandbox_slots: tokio::sync::Semaphore::new(8),
    }));
    sandbox::start_cleanup(app.clone());
    let mut router = api_router(app);
    if serve_web {
        let frontend = setting("APP_WEB_DIR", "apps/web/dist/client");
        let shell = format!("{frontend}/_shell.html");
        router = router.fallback_service(
            ServeDir::new(frontend).fallback(tower_http::services::ServeFile::new(shell)),
        );
    }
    let listener = tokio::net::TcpListener::bind(setting("APP_BIND", "127.0.0.1:3000")).await?;
    println!(
        "Kunemi Cloud Sandboxes listening on {}",
        listener.local_addr()?
    );
    axum::serve(listener, router)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut signal) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            signal.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
