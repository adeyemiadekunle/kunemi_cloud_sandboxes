use super::*;
use axum::extract::Path;
use serde::{Deserialize, Serialize};

#[derive(Serialize, sqlx::FromRow)]
pub struct McpServer {
    pub id: String,
    pub name: String,
    pub url: String,
    pub enabled: bool,
    pub updated: i64,
}

#[derive(Deserialize)]
pub struct CreateMcpServer {
    name: String,
    url: String,
}

#[derive(Deserialize)]
pub struct ToggleMcpServer {
    enabled: bool,
}

pub async fn enabled_servers(app: &App, owner: &str) -> Result<Vec<(String, String)>> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT name, url FROM user_mcp_servers WHERE owner=$1 AND enabled=TRUE ORDER BY name",
    )
    .bind(owner)
    .fetch_all(app.db())
    .await?;
    Ok(rows)
}

pub async fn list(State(app): State<App>, headers: HeaderMap) -> Result<Json<Vec<McpServer>>> {
    let user = auth::user(&app, &headers).await?;
    let rows = sqlx::query_as(
        "SELECT id, name, url, enabled, updated FROM user_mcp_servers WHERE owner=$1 ORDER BY name",
    )
    .bind(&user.id)
    .fetch_all(app.db())
    .await?;
    Ok(Json(rows))
}

pub async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<CreateMcpServer>,
) -> Result<(StatusCode, Json<McpServer>)> {
    let user = auth::user(&app, &headers).await?;
    let name = input.name.trim();
    if name.is_empty()
        || name.len() > 48
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(Error::invalid(
            "Server name must be 1–48 letters, digits, '-', '_' or '.'",
        ));
    }
    let url = input.url.trim();
    let valid_url = url.len() <= 512
        && !url.chars().any(|c| c.is_whitespace() || c.is_control())
        && reqwest::Url::parse(url)
            .ok()
            .is_some_and(|u| matches!(u.scheme(), "https" | "http") && u.host_str().is_some());
    if !valid_url {
        return Err(Error::invalid(
            "MCP server URL must be a valid https:// or http:// URL",
        ));
    }
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM user_mcp_servers WHERE owner=$1")
        .bind(&user.id)
        .fetch_one(app.db())
        .await?;
    if count >= 24 {
        return Err(Error(
            StatusCode::CONFLICT,
            "Maximum of 24 MCP servers per account reached",
        ));
    }
    let id = format!("mcp-{}", &token()[..16]);
    let updated = now();
    let row: McpServer = sqlx::query_as(
        "INSERT INTO user_mcp_servers (id, owner, name, url, enabled, updated)
         VALUES ($1, $2, $3, $4, TRUE, $5)
         ON CONFLICT (owner, name) DO UPDATE SET url = EXCLUDED.url, enabled = TRUE, updated = EXCLUDED.updated
         RETURNING id, name, url, enabled, updated",
    )
    .bind(&id)
    .bind(&user.id)
    .bind(name)
    .bind(url)
    .bind(updated)
    .fetch_one(app.db())
    .await?;
    Ok((StatusCode::CREATED, Json(row)))
}

pub async fn toggle(
    State(app): State<App>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<ToggleMcpServer>,
) -> Result<Json<McpServer>> {
    let user = auth::user(&app, &headers).await?;
    let row: McpServer = sqlx::query_as(
        "UPDATE user_mcp_servers SET enabled=$3, updated=$4
         WHERE id=$1 AND owner=$2
         RETURNING id, name, url, enabled, updated",
    )
    .bind(&id)
    .bind(&user.id)
    .bind(input.enabled)
    .bind(now())
    .fetch_optional(app.db())
    .await?
    .ok_or(Error(StatusCode::NOT_FOUND, "MCP server not found"))?;
    Ok(Json(row))
}

pub async fn remove(
    State(app): State<App>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    sqlx::query("DELETE FROM user_mcp_servers WHERE id=$1 AND owner=$2")
        .bind(&id)
        .bind(&user.id)
        .execute(app.db())
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
