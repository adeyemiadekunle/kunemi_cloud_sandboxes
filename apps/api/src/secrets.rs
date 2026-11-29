use super::*;
use axum::extract::Path;
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const ALLOWED_SECRETS: &[&str] = &[
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "OPENCODE_API_KEY",
    "GITHUB_TOKEN",
    "GIT_SIGNING_KEY",
];

const ENC_PREFIX: &str = "enc:v1:";

fn cipher_key() -> LessSafeKey {
    let material = env::var("SECRETS_ENCRYPTION_KEY")
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| {
            let db = env::var("DATABASE_URL").unwrap_or_default();
            format!("kunemi-local-secrets:{db}")
        });
    let digest = Sha256::digest(material.as_bytes());
    let unbound = UnboundKey::new(&AES_256_GCM, &digest).expect("valid AES-256-GCM key");
    LessSafeKey::new(unbound)
}

fn encrypt_value(owner: &str, name: &str, plaintext: &str) -> Result<String> {
    use rand::RngCore;
    let mut nonce_bytes = [0u8; 12];
    rand::rngs::OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let aad = Aad::from(format!("{owner}:{name}"));
    let mut in_out = plaintext.as_bytes().to_vec();
    cipher_key()
        .seal_in_place_append_tag(nonce, aad, &mut in_out)
        .map_err(|_| Error::unavailable("Secret encryption failed"))?;
    Ok(format!(
        "{ENC_PREFIX}{}:{}",
        hex::encode(nonce_bytes),
        hex::encode(in_out)
    ))
}

fn decrypt_value(owner: &str, name: &str, stored: &str) -> Result<String> {
    let Some(rest) = stored.strip_prefix(ENC_PREFIX) else {
        return Ok(stored.to_owned());
    };
    let Some((nonce_hex, body_hex)) = rest.split_once(':') else {
        return Err(Error::unavailable("Stored secret format is invalid"));
    };
    let nonce_vec = hex::decode(nonce_hex)
        .map_err(|_| Error::unavailable("Stored secret nonce is invalid"))?;
    let nonce_arr: [u8; 12] = nonce_vec
        .try_into()
        .map_err(|_| Error::unavailable("Stored secret nonce length is invalid"))?;
    let mut body = hex::decode(body_hex)
        .map_err(|_| Error::unavailable("Stored secret payload is invalid"))?;
    let aad = Aad::from(format!("{owner}:{name}"));
    let plain = cipher_key()
        .open_in_place(Nonce::assume_unique_for_key(nonce_arr), aad, &mut body)
        .map_err(|_| Error::unavailable("Secret decryption failed"))?;
    String::from_utf8(plain.to_vec())
        .map_err(|_| Error::unavailable("Stored secret is not valid UTF-8"))
}

pub fn accepted_for_profile(profile: &str) -> &'static [&'static str] {
    match profile {
        "claude" => &["ANTHROPIC_API_KEY"],
        "codex" => &["OPENAI_API_KEY"],
        "antigravity" => &["GEMINI_API_KEY"],
        "opencode" => &[
            "OPENCODE_API_KEY",
            "ANTHROPIC_API_KEY",
            "OPENAI_API_KEY",
            "GEMINI_API_KEY",
        ],
        _ => &[],
    }
}

pub async fn has_any_secret(app: &App, owner: &str, names: &[&str]) -> Result<bool> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM user_secrets WHERE owner=$1 AND name = ANY($2))",
    )
    .bind(owner)
    .bind(names)
    .fetch_one(app.db())
    .await?;
    Ok(exists)
}

pub async fn owner_secrets(app: &App, owner: &str) -> Result<Vec<(String, String)>> {
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT name, value FROM user_secrets WHERE owner=$1")
            .bind(owner)
            .fetch_all(app.db())
            .await?;
    let mut decrypted = Vec::with_capacity(rows.len());
    for (name, stored) in rows {
        if let Ok(plain) = decrypt_value(owner, &name, &stored) {
            decrypted.push((name, plain));
        }
    }
    Ok(decrypted)
}

#[derive(Serialize)]
pub struct SecretSummary {
    name: String,
    configured: bool,
    hint: Option<String>,
    updated: Option<i64>,
}

#[derive(Deserialize)]
pub struct PutSecret {
    value: String,
}

fn validate_name(name: &str) -> Result<&'static str> {
    ALLOWED_SECRETS
        .iter()
        .copied()
        .find(|allowed| *allowed == name)
        .ok_or(Error::invalid("Secret name is not supported"))
}

fn mask_hint(value: &str) -> String {
    let chars: Vec<char> = value.chars().collect();
    if chars.len() >= 14 {
        let prefix: String = chars[..6].iter().collect();
        let suffix: String = chars[chars.len() - 4..].iter().collect();
        format!("{prefix}••••{suffix}")
    } else {
        "••••••••".to_owned()
    }
}

pub async fn list(
    State(app): State<App>,
    headers: HeaderMap,
) -> Result<Json<Vec<SecretSummary>>> {
    let user = auth::user(&app, &headers).await?;
    let rows: Vec<(String, String, i64)> =
        sqlx::query_as("SELECT name, value, updated FROM user_secrets WHERE owner=$1")
            .bind(&user.id)
            .fetch_all(app.db())
            .await?;

    let summaries = ALLOWED_SECRETS
        .iter()
        .map(|&name| {
            if let Some((_, stored, updated)) = rows.iter().find(|(n, _, _)| n == name) {
                let hint = decrypt_value(&user.id, name, stored)
                    .map(|plain| mask_hint(&plain))
                    .unwrap_or_else(|_| "••••••••".to_owned());
                SecretSummary {
                    name: name.to_owned(),
                    configured: true,
                    hint: Some(hint),
                    updated: Some(*updated),
                }
            } else {
                SecretSummary {
                    name: name.to_owned(),
                    configured: false,
                    hint: None,
                    updated: None,
                }
            }
        })
        .collect();
    Ok(Json(summaries))
}

pub async fn put(
    State(app): State<App>,
    Path(name): Path<String>,
    headers: HeaderMap,
    Json(input): Json<PutSecret>,
) -> Result<Json<SecretSummary>> {
    let user = auth::user(&app, &headers).await?;
    let canonical = validate_name(&name)?;
    let value = input.value.trim();
    if value.is_empty() || value.len() > 8192 || value.bytes().any(|b| b == 0) {
        return Err(Error::invalid(
            "Secret value must be between 1 and 8192 bytes",
        ));
    }
    let encrypted = encrypt_value(&user.id, canonical, value)?;
    let updated = now();
    sqlx::query(
        "INSERT INTO user_secrets (owner, name, value, updated)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (owner, name) DO UPDATE SET value = EXCLUDED.value, updated = EXCLUDED.updated",
    )
    .bind(&user.id)
    .bind(canonical)
    .bind(&encrypted)
    .bind(updated)
    .execute(app.db())
    .await?;

    Ok(Json(SecretSummary {
        name: canonical.to_owned(),
        configured: true,
        hint: Some(mask_hint(value)),
        updated: Some(updated),
    }))
}

pub async fn remove(
    State(app): State<App>,
    Path(name): Path<String>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    let canonical = validate_name(&name)?;
    sqlx::query("DELETE FROM user_secrets WHERE owner=$1 AND name=$2")
        .bind(&user.id)
        .bind(canonical)
        .execute(app.db())
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
