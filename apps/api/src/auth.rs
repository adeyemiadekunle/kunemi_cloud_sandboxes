use super::*;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::sync::OnceLock;

#[derive(Deserialize)]
pub struct Credentials {
    email: String,
    password: String,
    #[serde(default)]
    code: String,
}

#[derive(sqlx::FromRow)]
pub struct User {
    pub id: String,
    pub email: String,
    pub subscribed: bool,
}

fn hash(value: &str) -> String {
    hex::encode(Sha256::digest(value.as_bytes()))
}

fn session(headers: &HeaderMap) -> Option<String> {
    let cookies = headers.get("cookie")?.to_str().ok()?;
    let raw = cookies
        .split(';')
        .find_map(|cookie| cookie.trim().strip_prefix("cloud_session="))?;
    (raw.len() == 64 && raw.bytes().all(|byte| byte.is_ascii_hexdigit())).then(|| hash(raw))
}

pub async fn user(app: &App, headers: &HeaderMap) -> Result<User> {
    let unauthorized = || Error(StatusCode::UNAUTHORIZED, "Sign in to continue");
    sqlx::query_as(
        "SELECT u.id, u.email, u.subscribed FROM users u JOIN sessions s ON u.id=s.user_id
         WHERE s.hash=$1 AND s.expires>$2",
    )
    .bind(session(headers).ok_or_else(unauthorized)?)
    .bind(now())
    .fetch_optional(app.db())
    .await?
    .ok_or_else(unauthorized)
}

fn cookie(app: &App, value: &str, age: i64) -> String {
    let secure = if app.0.origin.starts_with("https://") {
        "; Secure"
    } else {
        ""
    };
    format!("cloud_session={value}; Path=/; HttpOnly; SameSite=Lax; Max-Age={age}{secure}")
}

async fn start_session<'db>(
    app: &App,
    id: &str,
    db: impl sqlx::PgExecutor<'db>,
) -> Result<Response> {
    const AGE: i64 = 86400;
    let raw = token();
    sqlx::query("INSERT INTO sessions (hash,user_id,expires) VALUES ($1,$2,$3)")
        .bind(hash(&raw))
        .bind(id)
        .bind(now() + AGE)
        .execute(db)
        .await?;
    Ok((
        [("set-cookie", cookie(app, &raw, AGE))],
        Json(json!({"ok":true})),
    )
        .into_response())
}

static PASSWORD_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);

pub async fn register(State(app): State<App>, Json(input): Json<Credentials>) -> Result<Response> {
    let email = input.email.trim().to_ascii_lowercase();
    if email.len() > 254
        || email.bytes().any(|byte| byte.is_ascii_whitespace())
        || !email.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty() && domain.contains('.') && !domain.contains('@')
        })
        || !(12..=128).contains(&input.password.len())
    {
        return Err(Error::invalid(
            "Enter a valid email and a password of 12 to 128 bytes",
        ));
    }
    if !app.0.demo && !app.0.docker && hash(&input.code) != hash(&app.0.invite) {
        return Err(Error(StatusCode::FORBIDDEN, "Registration code is invalid"));
    }
    let permit = PASSWORD_SLOTS
        .try_acquire()
        .map_err(|_| Error::unavailable("Try again shortly"))?;
    let password = tokio::task::spawn_blocking(move || {
        let salt = SaltString::generate(&mut rand::rngs::OsRng);
        Argon2::default()
            .hash_password(input.password.as_bytes(), &salt)
            .map(|value| value.to_string())
    })
    .await
    .map_err(|_| Error::unavailable("Password processing failed"))?
    .map_err(|_| Error::unavailable("Password processing failed"))?;
    drop(permit);
    let id = token();
    let mut tx = app.db().begin().await?;
    let inserted = sqlx::query("INSERT INTO users (id,email,password,subscribed) VALUES ($1,$2,$3,$4) ON CONFLICT(email) DO NOTHING")
        .bind(&id).bind(email).bind(password).bind(app.0.demo || app.0.docker).execute(&mut *tx).await?;
    if inserted.rows_affected() == 0 {
        return Err(Error(StatusCode::CONFLICT, "Email is already registered"));
    }
    let response = start_session(&app, &id, &mut *tx).await?;
    tx.commit().await?;
    Ok(response)
}

pub async fn login(State(app): State<App>, Json(input): Json<Credentials>) -> Result<Response> {
    let denied = || Error(StatusCode::UNAUTHORIZED, "Email or password is incorrect");
    if input.password.len() > 128 {
        return Err(denied());
    }
    let email = input.email.trim().to_ascii_lowercase();
    let user: Option<(String, String)> =
        sqlx::query_as("SELECT id,password FROM users WHERE email=$1")
            .bind(&email)
            .fetch_optional(app.db())
            .await?;
    let permit = PASSWORD_SLOTS
        .try_acquire()
        .map_err(|_| Error::unavailable("Try again shortly"))?;
    let id = tokio::task::spawn_blocking(move || {
        static DUMMY: OnceLock<String> = OnceLock::new();
        let hashed = match &user {
            Some((_, hashed)) => hashed,
            None => DUMMY.get_or_init(|| {
                let salt = SaltString::generate(&mut rand::rngs::OsRng);
                Argon2::default()
                    .hash_password(token().as_bytes(), &salt)
                    .unwrap()
                    .to_string()
            }),
        };
        let valid = PasswordHash::new(hashed).is_ok_and(|value| {
            Argon2::default()
                .verify_password(input.password.as_bytes(), &value)
                .is_ok()
        });
        user.filter(|_| valid).map(|(id, _)| id)
    })
    .await
    .map_err(|_| Error::unavailable("Password processing failed"))?
    .ok_or_else(denied)?;
    drop(permit);
    start_session(&app, &id, app.db()).await
}

pub async fn logout(State(app): State<App>, headers: HeaderMap) -> Result<Response> {
    if let Some(hash) = session(&headers) {
        sqlx::query("DELETE FROM sessions WHERE hash=$1")
            .bind(hash)
            .execute(app.db())
            .await?;
    }
    Ok((
        [("set-cookie", cookie(&app, "", 0))],
        Json(json!({"ok":true})),
    )
        .into_response())
}
