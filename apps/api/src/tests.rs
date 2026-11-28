use super::*;
use axum::{
    body::{Body, to_bytes},
    http::{Method, header},
};
use serde_json::{Value, Value::Null};
use tower::ServiceExt;

const ORIGIN: &str = "http://127.0.0.1:3000";
const PASSWORD: &str = "local-contract-test-password";

async fn demo(db: PgPool) -> (App, Router) {
    sqlx::query("INSERT INTO settings VALUES ('mode', 'demo')")
        .execute(&db)
        .await
        .unwrap();
    let app = App(Arc::new(Config {
        db,
        origin: ORIGIN.into(),
        demo: true,
        invite: String::new(),
        stripe: None,
        billing_lock: tokio::sync::Mutex::new(()),
        sandbox_slots: tokio::sync::Semaphore::new(8),
        policy: String::new(),
        image: String::new(),
        cli: String::new(),
    }));
    (app.clone(), api_router(app))
}

async fn call(
    api: &Router,
    method: Method,
    path: &str,
    cookie: Option<&str>,
    origin: Option<&str>,
    body: Value,
) -> (StatusCode, HeaderMap, Value) {
    let mut request = Request::builder().method(method).uri(path);
    if let Some(cookie) = cookie {
        request = request.header(header::COOKIE, cookie);
    }
    if let Some(origin) = origin {
        request = request.header(header::ORIGIN, origin);
    }
    let request = if body.is_null() {
        request.body(Body::empty()).unwrap()
    } else {
        request
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    };
    let response = api.clone().oneshot(request).await.unwrap();
    let (parts, body) = response.into_parts();
    let body = to_bytes(body, 128 * 1024).await.unwrap();
    let body = if body.is_empty() {
        Null
    } else {
        serde_json::from_slice(&body).unwrap()
    };
    (parts.status, parts.headers, body)
}

async fn register(api: &Router, email: &str) -> String {
    let (status, headers, _) = call(
        api,
        Method::POST,
        "/api/register",
        None,
        Some(ORIGIN),
        json!({"email":email,"password":PASSWORD}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let cookie = headers[header::SET_COOKIE].to_str().unwrap();
    assert!(cookie.contains("HttpOnly"));
    assert!(cookie.contains("SameSite=Lax"));
    cookie.split(';').next().unwrap().to_owned()
}

#[sqlx::test(migrations = "./migrations")]
async fn health_uses_the_control_plane_database(db: PgPool) {
    let (app, api) = demo(db).await;
    let (status, headers, body) = call(&api, Method::GET, "/api/health", None, None, Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(body, json!({"status":"ok"}));

    sqlx::query("DELETE FROM settings WHERE key = 'mode'")
        .execute(app.db())
        .await
        .unwrap();
    let (status, _, _) = call(&api, Method::GET, "/api/health", None, None, Null).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
}

#[sqlx::test(migrations = "./migrations")]
async fn session_lifecycle_requires_the_configured_origin_for_writes(db: PgPool) {
    let (_, api) = demo(db).await;
    let credentials = json!({"email":"owner@example.com","password":PASSWORD});
    let (status, _, _) = call(
        &api,
        Method::POST,
        "/api/register",
        None,
        Some("https://other.example"),
        credentials.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    let cookie = register(&api, "owner@example.com").await;
    let (status, _, account) =
        call(&api, Method::GET, "/api/account", Some(&cookie), None, Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(account["email"], "owner@example.com");

    let (status, _, _) = call(
        &api,
        Method::POST,
        "/api/logout",
        Some(&cookie),
        Some(ORIGIN),
        Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _, _) = call(&api, Method::GET, "/api/account", Some(&cookie), None, Null).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, headers, _) = call(
        &api,
        Method::POST,
        "/api/login",
        None,
        Some(ORIGIN),
        credentials,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        !headers[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .starts_with(&cookie)
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn sandbox_access_requires_ownership_and_entitlement(db: PgPool) {
    let (app, api) = demo(db).await;
    let owner = register(&api, "owner@example.com").await;
    let other = register(&api, "other@example.com").await;

    let (status, _, sandbox) = call(
        &api,
        Method::POST,
        "/api/sandboxes",
        Some(&owner),
        Some(ORIGIN),
        json!({"label":"Python workspace"}),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(sandbox["state"], "ready");
    let sandbox_path = format!("/api/sandboxes/{}", sandbox["id"].as_str().unwrap());
    let exec_path = format!("{sandbox_path}/exec");

    let (status, _, sandboxes) = call(
        &api,
        Method::GET,
        "/api/sandboxes",
        Some(&other),
        None,
        Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(sandboxes, json!([]));
    let (status, _, _) = call(
        &api,
        Method::DELETE,
        &sandbox_path,
        Some(&other),
        Some(ORIGIN),
        Null,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _, _) = call(
        &api,
        Method::POST,
        &exec_path,
        Some(&other),
        Some(ORIGIN),
        json!({"command":"pwd"}),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (status, _, result) = call(
        &api,
        Method::POST,
        &exec_path,
        Some(&owner),
        Some(ORIGIN),
        json!({"command":"pwd"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(result["stdout"], "/sandbox");

    sqlx::query("UPDATE users SET subscribed = FALSE WHERE email = 'owner@example.com'")
        .execute(app.db())
        .await
        .unwrap();
    let (status, _, _) = call(
        &api,
        Method::POST,
        &exec_path,
        Some(&owner),
        Some(ORIGIN),
        json!({"command":"pwd"}),
    )
    .await;
    assert_eq!(status, StatusCode::PAYMENT_REQUIRED);
    let (status, _, _) = call(
        &api,
        Method::DELETE,
        &sandbox_path,
        Some(&owner),
        Some(ORIGIN),
        Null,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
}

#[sqlx::test(migrations = "./migrations")]
async fn simultaneous_launches_respect_account_capacity(db: PgPool) {
    let (_, api) = demo(db).await;
    let cookie = register(&api, "owner@example.com").await;
    let launch = |label: &'static str| {
        call(
            &api,
            Method::POST,
            "/api/sandboxes",
            Some(&cookie),
            Some(ORIGIN),
            json!({"label":label}),
        )
    };
    let (first, second, third) = tokio::join!(launch("one"), launch("two"), launch("three"));
    let mut statuses = [first.0, second.0, third.0];
    statuses.sort();
    assert_eq!(
        statuses,
        [
            StatusCode::ACCEPTED,
            StatusCode::ACCEPTED,
            StatusCode::CONFLICT
        ]
    );
}
