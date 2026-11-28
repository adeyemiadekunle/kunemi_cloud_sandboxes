mod auth;
mod billing;
mod sandbox;

use axum::{
    Json, Router,
    extract::{Request, State},
    http::{HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use rusqlite::Connection;
use serde_json::json;
use std::{
    env,
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tower_http::services::ServeDir;

#[derive(Clone)]
struct App(Arc<Config>);

struct Config {
    db: Mutex<Connection>,
    origin: String,
    demo: bool,
    invite: String,
    stripe: Option<billing::Stripe>,
    billing_lock: tokio::sync::Mutex<()>,
    sandbox_slots: tokio::sync::Semaphore,
    policy: String,
    image: String,
    cli: String,
}

impl App {
    fn db(&self) -> MutexGuard<'_, Connection> {
        self.0.db.lock().expect("database lock")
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

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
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

async fn api_guard(State(app): State<App>, request: Request, next: Next) -> Response {
    if request.method() != axum::http::Method::GET
        && request
            .extensions()
            .get::<axum::extract::OriginalUri>()
            .map(|uri| uri.0.path())
            != Some("/api/stripe/webhook")
        && request
            .headers()
            .get("origin")
            .and_then(|origin| origin.to_str().ok())
            != Some(app.0.origin.as_str())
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
    let user = auth::user(&app, &headers)?;
    Ok(Json(
        json!({"email":user.email,"subscribed":user.subscribed,"demo":app.0.demo}),
    ))
}

#[tokio::main]
async fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let demo = match setting("APP_MODE", "demo").as_str() {
        "demo" => true,
        "live" => false,
        _ => return Err("APP_MODE must be demo or live".into()),
    };
    let origin = setting("APP_ORIGIN", "http://127.0.0.1:3000");
    let url = reqwest::Url::parse(&origin)?;
    if url.origin().ascii_serialization() != origin || (!demo && url.scheme() != "https") {
        return Err("APP_ORIGIN must be a canonical origin. Live mode requires HTTPS.".into());
    }
    let invite = setting("REGISTRATION_CODE", "");
    let policy = setting("OPENSHELL_POLICY", "");
    let image = setting("OPENSHELL_IMAGE", "");
    let stripe = if demo {
        None
    } else {
        Some(billing::Stripe::from_env()?)
    };
    if !demo
        && (invite.len() < 24
            || !std::path::Path::new(&policy).is_file()
            || !image.contains("@sha256:"))
    {
        return Err(
            "Live mode requires a registration code, policy file, and digest-pinned image.".into(),
        );
    }
    let database = setting(
        "APP_DATABASE",
        if demo {
            "data/demo.sqlite"
        } else {
            "data/live.sqlite"
        },
    );
    if let Some(parent) = std::path::Path::new(&database)
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
    {
        std::fs::create_dir_all(parent)?;
    }
    let db = Connection::open(database)?;
    db.execute_batch(include_str!("schema.sql"))?;
    let db_mode: String = db.query_row(
        "INSERT INTO settings VALUES ('mode', ?1) ON CONFLICT(key) DO UPDATE SET value = value RETURNING value",
        [if demo {"demo"} else {"live"}], |row| row.get(0))?;
    if db_mode != if demo { "demo" } else { "live" } {
        return Err("Database belongs to another application mode".into());
    }
    let app = App(Arc::new(Config {
        db: Mutex::new(db),
        origin,
        demo,
        invite,
        stripe,
        policy,
        image,
        cli: setting("OPENSHELL_BIN", "openshell"),
        billing_lock: tokio::sync::Mutex::new(()),
        sandbox_slots: tokio::sync::Semaphore::new(8),
    }));
    sandbox::start_cleanup(app.clone());
    let api = Router::new()
        .route("/account", get(account))
        .route(
            "/config",
            get({
                let app = app.clone();
                move || async move { Json(json!({"demo":app.0.demo})) }
            }),
        )
        .route("/register", post(auth::register))
        .route("/login", post(auth::login))
        .route("/logout", post(auth::logout))
        .route("/billing/checkout", post(billing::checkout))
        .route("/billing/portal", post(billing::portal))
        .route("/stripe/webhook", post(billing::webhook))
        .route("/sandboxes", get(sandbox::list).post(sandbox::create))
        .route("/sandboxes/{id}", axum::routing::delete(sandbox::remove))
        .route("/sandboxes/{id}/exec", post(sandbox::exec))
        .fallback(|| async { Error(StatusCode::NOT_FOUND, "API route not found") })
        .layer(middleware::from_fn_with_state(app.clone(), api_guard))
        .with_state(app);
    let frontend = setting("APP_WEB_DIR", "apps/web/dist/client");
    let shell = format!("{frontend}/_shell.html");
    let router = Router::new().nest("/api", api).fallback_service(
        ServeDir::new(frontend).fallback(tower_http::services::ServeFile::new(shell)),
    );
    let listener = tokio::net::TcpListener::bind(setting("APP_BIND", "127.0.0.1:3000")).await?;
    println!("OpenShell Cloud listening on {}", listener.local_addr()?);
    axum::serve(listener, router).await?;
    Ok(())
}
