use super::*;
use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
};

const SHELL: &str = "shell";
const SANDBOX_COLUMNS: &str = "id,label,state,expires,profile,ttl_seconds,on_timeout,last_activity,idle_timeout_seconds,repo_url,compute_tier,vcpus,memory_mib";
const RUNTIME_DEADLINE_GRACE: i64 = 300;
const DEFAULT_IDLE_TIMEOUT_SECONDS: i64 = 1800;
const GLOBAL_ACTIVE_LIMIT: i64 = 32;
const GLOBAL_STORED_LIMIT: i64 = 128;

#[derive(Serialize)]
struct SandboxLimits {
    vcpus: u8,
    memory_mib: u16,
    active_per_account: i64,
    stored_per_account: i64,
    min_ttl_hours: u8,
    max_ttl_hours: u8,
    default_ttl_hours: u8,
}

const LIMITS: SandboxLimits = SandboxLimits {
    vcpus: 1,
    memory_mib: 512,
    active_per_account: 2,
    stored_per_account: 10,
    min_ttl_hours: 1,
    max_ttl_hours: 24,
    default_ttl_hours: 1,
};
pub(crate) const PRIVATE_ENV: &[&str] = &[
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "REGISTRATION_CODE",
    "DATABASE_URL",
    "SECRETS_ENCRYPTION_KEY",
];

#[derive(Serialize)]
pub struct Profile {
    id: &'static str,
    label: &'static str,
    #[serde(skip)]
    image: Option<String>,
}

pub fn load_profiles(demo: bool, docker: bool) -> std::result::Result<Vec<Profile>, String> {
    let mut profiles = Vec::new();
    let default_docker_image = setting("DOCKER_SANDBOX_IMAGE", "node:22-bookworm-slim");
    for (id, label, variable) in [
        (SHELL, "Shell", "OPENSHELL_IMAGE"),
        ("codex", "Codex", "OPENSHELL_CODEX_IMAGE"),
        ("claude", "Claude Code", "OPENSHELL_CLAUDE_IMAGE"),
        ("opencode", "OpenCode", "OPENSHELL_OPENCODE_IMAGE"),
        ("antigravity", "Antigravity", "OPENSHELL_ANTIGRAVITY_IMAGE"),
    ] {
        let image = if demo {
            None
        } else if docker {
            let override_img = setting(variable, "");
            Some(if override_img.is_empty() {
                default_docker_image.clone()
            } else {
                override_img
            })
        } else {
            let image = setting(variable, "");
            if image.is_empty() && id != SHELL {
                continue;
            }
            let pinned = image.split_once("@sha256:").is_some_and(|(name, digest)| {
                !name.is_empty()
                    && !name.starts_with('-')
                    && !name.contains(char::is_whitespace)
                    && digest.len() == 64
                    && digest.bytes().all(|byte| byte.is_ascii_hexdigit())
            });
            if !pinned {
                return Err(format!(
                    "{variable} must contain a digest-pinned image reference"
                ));
            }
            Some(image)
        };
        profiles.push(Profile { id, label, image });
    }
    Ok(profiles)
}

#[derive(Serialize)]
struct ComputeTier {
    id: &'static str,
    label: &'static str,
    description: &'static str,
    vcpus: u8,
    memory_mib: u16,
}

const COMPUTE_TIERS: &[ComputeTier] = &[
    ComputeTier {
        id: "micro",
        label: "Micro",
        description: "Quick scripts and small experiments",
        vcpus: 1,
        memory_mib: 512,
    },
    ComputeTier {
        id: "small",
        label: "Small",
        description: "Light coding tasks",
        vcpus: 2,
        memory_mib: 2048,
    },
    ComputeTier {
        id: "medium",
        label: "Medium",
        description: "Good for most tasks",
        vcpus: 4,
        memory_mib: 4096,
    },
    ComputeTier {
        id: "large",
        label: "Large",
        description: "Bigger codebases and heavier workflows",
        vcpus: 8,
        memory_mib: 8192,
    },
];

pub async fn config(State(app): State<App>) -> Json<serde_json::Value> {
    Json(json!({
        "demo": app.0.demo,
        "registration_code_required": !app.0.demo && !app.0.docker,
        "profiles": app.0.profiles,
        "can_stop": app.0.retain_workspace,
        "sandbox_limits": LIMITS,
        "compute_tiers": COMPUTE_TIERS,
    }))
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Sandbox {
    id: String,
    label: String,
    state: String,
    pub(crate) expires: i64,
    pub(crate) profile: String,
    ttl_seconds: i64,
    on_timeout: String,
    last_activity: i64,
    idle_timeout_seconds: i64,
    repo_url: String,
    compute_tier: String,
    vcpus: i16,
    memory_mib: i32,
}

pub(crate) async fn touch_activity(app: &App, id: &str) {
    let _ = sqlx::query("UPDATE sandboxes SET last_activity=$2 WHERE id=$1")
        .bind(id)
        .bind(now())
        .execute(app.db())
        .await;
}

async fn owned(app: &App, user: &auth::User, id: &str) -> Result<Sandbox> {
    sqlx::query_as(&format!(
        "SELECT {SANDBOX_COLUMNS} FROM sandboxes WHERE id=$1 AND owner=$2"
    ))
    .bind(id)
    .bind(&user.id)
    .fetch_optional(app.db())
    .await?
    .ok_or(Error(StatusCode::NOT_FOUND, "Sandbox not found"))
}

fn entitlement(user: &auth::User) -> Result<()> {
    if user.subscribed {
        return Ok(());
    }
    Err(Error(
        StatusCode::PAYMENT_REQUIRED,
        "An active subscription is required",
    ))
}

pub async fn list(State(app): State<App>, headers: HeaderMap) -> Result<Json<Vec<Sandbox>>> {
    let user = auth::user(&app, &headers).await?;
    let records = sqlx::query_as(&format!(
        "SELECT {SANDBOX_COLUMNS} FROM sandboxes WHERE owner=$1 ORDER BY created DESC"
    ))
    .bind(user.id)
    .fetch_all(app.db())
    .await?;
    Ok(Json(records))
}

#[derive(Deserialize)]
pub struct Create {
    label: String,
    profile: Option<String>,
    ttl_hours: Option<u8>,
    on_timeout: Option<TimeoutAction>,
    repo_url: Option<String>,
    compute: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum TimeoutAction {
    Stop,
    Delete,
}

async fn lock_capacity(tx: &mut sqlx::PgTransaction<'_>) -> Result<()> {
    sqlx::query("SELECT key FROM settings WHERE key='mode' FOR UPDATE")
        .fetch_one(&mut **tx)
        .await?;
    Ok(())
}

async fn claim_capacity(tx: &mut sqlx::PgTransaction<'_>, owner: &str, new: bool) -> Result<()> {
    let (running, active, owned, stored): (i64, i64, i64, i64) = sqlx::query_as(
        "SELECT count(*) FILTER (WHERE owner=$1 AND state NOT IN ('stopped','missing')),
                count(*) FILTER (WHERE state NOT IN ('stopped','missing')),
                count(*) FILTER (WHERE owner=$1), count(*)
         FROM sandboxes",
    )
    .bind(owner)
    .fetch_one(&mut **tx)
    .await?;
    if new && (owned >= LIMITS.stored_per_account || stored >= GLOBAL_STORED_LIMIT) {
        return Err(Error(
            StatusCode::CONFLICT,
            "Saved sandbox capacity reached. Delete a sandbox to continue.",
        ));
    }
    if running >= LIMITS.active_per_account || active >= GLOBAL_ACTIVE_LIMIT {
        return Err(Error(
            StatusCode::CONFLICT,
            "Running sandbox capacity reached. Stop or delete a sandbox to continue.",
        ));
    }
    Ok(())
}

pub async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Create>,
) -> Result<(StatusCode, Json<Sandbox>)> {
    let user = auth::user(&app, &headers).await?;
    entitlement(&user)?;
    let requested = input.profile.as_deref().unwrap_or(SHELL);
    let profile = app
        .0
        .profiles
        .iter()
        .find(|profile| profile.id == requested)
        .ok_or(Error::invalid("Sandbox profile is unavailable"))?;
    let accepted = secrets::accepted_for_profile(profile.id);
    if (app.0.demo || app.0.docker)
        && !accepted.is_empty()
        && !secrets::has_any_secret(&app, &user.id, accepted).await?
    {
        return Err(Error::invalid(match profile.id {
            "claude" => "Save your Anthropic API key in Secrets before launching Claude Code",
            "codex" => "Save your OpenAI API key in Secrets before launching Codex",
            "antigravity" => "Save your Gemini API key in Secrets before launching Antigravity",
            "opencode" => "Save a model provider API key in Secrets before launching OpenCode",
            _ => "Save the required API key in Secrets before launching this sandbox",
        }));
    }
    let label = input.label.trim();
    if label.is_empty() || label.chars().count() > 40 || label.chars().any(char::is_control) {
        return Err(Error::invalid(
            "Use a sandbox name between 1 and 40 characters",
        ));
    }
    let repo_url = input.repo_url.as_deref().unwrap_or("").trim().to_owned();
    if !repo_url.is_empty() {
        let valid_url = repo_url.len() <= 512
            && !repo_url
                .chars()
                .any(|c| c.is_whitespace() || c.is_control())
            && reqwest::Url::parse(&repo_url)
                .ok()
                .is_some_and(|u| u.scheme() == "https" && u.host_str().is_some());
        if !valid_url {
            return Err(Error::invalid(
                "Repository URL must be a valid https:// Git URL",
            ));
        }
    }
    let (compute_tier, vcpus, memory_mib) = match input.compute.as_deref() {
        None | Some("") | Some("default") => (
            "micro".to_owned(),
            i16::from(LIMITS.vcpus),
            i32::from(LIMITS.memory_mib),
        ),
        Some(requested_tier) => {
            let tier = COMPUTE_TIERS
                .iter()
                .find(|t| t.id == requested_tier)
                .ok_or(Error::invalid("Compute tier is unavailable"))?;
            (
                tier.id.to_owned(),
                i16::from(tier.vcpus),
                i32::from(tier.memory_mib),
            )
        }
    };
    let hours = input.ttl_hours.unwrap_or(LIMITS.default_ttl_hours);
    if !(LIMITS.min_ttl_hours..=LIMITS.max_ttl_hours).contains(&hours) {
        return Err(Error::invalid("Run duration is outside the allowed range"));
    }
    let on_timeout = match input.on_timeout {
        Some(TimeoutAction::Stop) if !app.0.retain_workspace => {
            return Err(Error::invalid(
                "This gateway has no verified workspace retention",
            ));
        }
        Some(TimeoutAction::Delete) => "delete",
        _ if app.0.retain_workspace => "stop",
        _ => "delete",
    };
    let id = format!("cloud-{}", &token()[..24]);
    let timestamp = now();
    let ttl_seconds = i64::from(hours) * 3600;
    let expires = if app.0.demo {
        timestamp + ttl_seconds
    } else {
        0
    };
    let state = if app.0.demo { "ready" } else { "queued" };
    let idle_timeout_seconds = if app.0.retain_workspace {
        setting(
            "SANDBOX_IDLE_TIMEOUT_SECONDS",
            &DEFAULT_IDLE_TIMEOUT_SECONDS.to_string(),
        )
        .parse::<i64>()
        .unwrap_or(DEFAULT_IDLE_TIMEOUT_SECONDS)
        .max(0)
    } else {
        0
    };
    let mut tx = app.db().begin().await?;
    lock_capacity(&mut tx).await?;
    claim_capacity(&mut tx, &user.id, true).await?;
    sqlx::query(
        "INSERT INTO sandboxes (id,owner,label,state,expires,created,profile,image_ref,ttl_seconds,on_timeout,last_activity,idle_timeout_seconds,repo_url,compute_tier,vcpus,memory_mib)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)",
    )
    .bind(&id)
    .bind(&user.id)
    .bind(label)
    .bind(state)
    .bind(expires)
    .bind(timestamp)
    .bind(profile.id)
    .bind(profile.image.as_deref())
    .bind(ttl_seconds)
    .bind(on_timeout)
    .bind(timestamp)
    .bind(idle_timeout_seconds)
    .bind(&repo_url)
    .bind(&compute_tier)
    .bind(vcpus)
    .bind(memory_mib)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((
        StatusCode::ACCEPTED,
        Json(Sandbox {
            id,
            label: label.into(),
            state: state.into(),
            expires,
            profile: profile.id.into(),
            ttl_seconds,
            on_timeout: on_timeout.into(),
            last_activity: timestamp,
            idle_timeout_seconds,
            repo_url,
            compute_tier,
            vcpus,
            memory_mib,
        }),
    ))
}

pub async fn remove(
    State(app): State<App>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    let sandbox = owned(&app, &user, &id).await?;
    if app.0.demo {
        sqlx::query("DELETE FROM sandboxes WHERE id=$1")
            .bind(&id)
            .execute(app.db())
            .await?;
    } else if sandbox.state != "deleting" {
        sqlx::query(
            "UPDATE sandboxes SET state='deleting',retry_at=0 WHERE id=$1 AND state!='deleting'",
        )
        .bind(&id)
        .execute(app.db())
        .await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn stop(
    State(app): State<App>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    let sandbox = owned(&app, &user, &id).await?;
    if !app.0.retain_workspace {
        return Err(Error(
            StatusCode::CONFLICT,
            "Stop is unavailable on this gateway",
        ));
    }
    if matches!(sandbox.state.as_str(), "stopped" | "stopping") {
        return Ok(StatusCode::ACCEPTED);
    }
    let changed = sqlx::query(
        "UPDATE sandboxes SET state=$2,retry_at=0,
                     expires=CASE WHEN $2='stopped' THEN 0 ELSE expires END
                     WHERE id=$1 AND state='ready'",
    )
    .bind(&id)
    .bind(if app.0.demo { "stopped" } else { "stopping" })
    .execute(app.db())
    .await?
    .rows_affected();
    if changed == 0
        && !matches!(
            owned(&app, &user, &id).await?.state.as_str(),
            "stopped" | "stopping"
        )
    {
        return Err(Error(StatusCode::CONFLICT, "Sandbox is not ready to stop"));
    }
    Ok(StatusCode::ACCEPTED)
}

pub async fn start(
    State(app): State<App>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<StatusCode> {
    let user = auth::user(&app, &headers).await?;
    let mut tx = app.db().begin().await?;
    // Serialize resume and create operations before checking the current sandbox state.
    sqlx::query("SELECT key FROM settings WHERE key='mode' FOR UPDATE")
        .fetch_one(&mut *tx)
        .await?;
    let sandbox: Sandbox = sqlx::query_as(&format!(
        "SELECT {SANDBOX_COLUMNS} FROM sandboxes WHERE id=$1 AND owner=$2"
    ))
    .bind(&id)
    .bind(&user.id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(Error(StatusCode::NOT_FOUND, "Sandbox not found"))?;
    entitlement(&user)?;
    if sandbox.state == "starting" || sandbox.state == "ready" && sandbox.expires > now() {
        return Ok(StatusCode::ACCEPTED);
    }
    if !app.0.retain_workspace || sandbox.state != "stopped" {
        return Err(Error(StatusCode::CONFLICT, "Sandbox is not ready to start"));
    }
    claim_capacity(&mut tx, &user.id, false).await?;
    let changed = sqlx::query(
        "UPDATE sandboxes SET state=$2,expires=$3,last_activity=$4,retry_at=0 WHERE id=$1 AND state='stopped'",
    )
    .bind(&id)
    .bind(if app.0.demo { "ready" } else { "starting" })
    .bind(if app.0.demo {
        now() + sandbox.ttl_seconds
    } else {
        0
    })
    .bind(now())
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if changed == 0 {
        return Err(Error(StatusCode::CONFLICT, "Sandbox is not ready to start"));
    }
    tx.commit().await?;
    Ok(StatusCode::ACCEPTED)
}

#[derive(Deserialize)]
pub struct Execution {
    command: String,
}

#[derive(Serialize)]
struct Output {
    stdout: String,
    stderr: String,
    exit_code: Option<i32>,
}

async fn bounded(mut stream: impl AsyncRead + Unpin) -> std::io::Result<String> {
    const LIMIT: usize = 64 * 1024;
    let mut captured = Vec::new();
    let mut buffer = [0; 4096];
    let mut truncated = false;
    loop {
        let count = stream.read(&mut buffer).await?;
        if count == 0 {
            break;
        }
        let kept = count.min(LIMIT.saturating_sub(captured.len()));
        captured.extend_from_slice(&buffer[..kept]);
        truncated |= kept < count;
    }
    let mut output = String::from_utf8_lossy(&captured).into_owned();
    if truncated {
        output.push_str("\n[output truncated at 64 KiB]");
    }
    Ok(output)
}

async fn run(app: &App, args: &[&str], timeout: u64) -> Result<Output> {
    use std::process::Stdio;
    let mut command = Command::new(&app.0.cli);
    for key in PRIVATE_ENV {
        command.env_remove(key);
    }
    let mut child = command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|err| {
            eprintln!("OpenShell CLI failed to start: {err}");
            Error::unavailable("OpenShell gateway client unavailable")
        })?;
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    let (status, stdout, stderr) = tokio::time::timeout(Duration::from_secs(timeout), async {
        tokio::try_join!(child.wait(), bounded(stdout), bounded(stderr))
    })
    .await
    .map_err(|_| Error(StatusCode::GATEWAY_TIMEOUT, "OpenShell operation timed out"))?
    .map_err(|_| Error::unavailable("OpenShell gateway client unavailable"))?;
    Ok(Output {
        stdout,
        stderr,
        exit_code: status.code(),
    })
}

pub(crate) async fn ready(app: &App, headers: &HeaderMap, id: &str) -> Result<Sandbox> {
    let user = auth::user(app, headers).await?;
    let sandbox = owned(app, &user, id).await?;
    entitlement(&user)?;
    if sandbox.state != "ready" || sandbox.expires <= now() {
        return Err(Error(StatusCode::CONFLICT, "Sandbox is unavailable"));
    }
    Ok(sandbox)
}

pub(crate) fn demo_output(command: &str) -> &'static str {
    match command {
        "pwd" => "/sandbox",
        "whoami" => "sandbox",
        "ls" | "ls -la" => "workspace",
        "uname -a" => "Linux openshell-demo [simulated]",
        _ => "Demo commands: pwd, whoami, ls, uname -a",
    }
}

pub async fn exec(
    State(app): State<App>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
    Json(input): Json<Execution>,
) -> Result<Json<serde_json::Value>> {
    let sandbox = ready(&app, &headers, &id).await?;
    touch_activity(&app, &sandbox.id).await;
    let command = input.command.trim();
    if command.is_empty() || command.len() > 4096 || command.contains('\0') {
        return Err(Error::invalid("Enter a command up to 4096 bytes"));
    }
    let _permit = app
        .0
        .sandbox_slots
        .try_acquire()
        .map_err(|_| Error::unavailable("Command capacity reached"))?;
    if app.0.demo {
        return Ok(Json(json!(Output {
            stdout: demo_output(command).into(),
            stderr: String::new(),
            exit_code: Some(0)
        })));
    }
    if app.0.docker {
        let output = run(
            &app,
            &[
                "exec",
                "-w",
                "/sandbox",
                &sandbox.id,
                "/bin/sh",
                "-c",
                command,
            ],
            25,
        )
        .await?;
        return Ok(Json(json!(output)));
    }
    let output = run(
        &app,
        &[
            "sandbox",
            "exec",
            "-n",
            &sandbox.id,
            "--no-tty",
            "--no-login-shell",
            "--timeout",
            "20",
            "--",
            "/bin/sh",
            "-c",
            command,
        ],
        25,
    )
    .await?;
    Ok(Json(json!(output)))
}

#[derive(sqlx::FromRow)]
struct PendingSandbox {
    id: String,
    owner: String,
    state: String,
    image_ref: Option<String>,
    ttl_seconds: i64,
    repo_url: String,
    vcpus: i16,
    memory_mib: i32,
}

async fn pending(app: &App) -> Result<Option<PendingSandbox>> {
    let db = app.db();
    let timestamp = now();
    sqlx::query("DELETE FROM sessions WHERE expires<=$1")
        .bind(timestamp)
        .execute(db)
        .await?;
    if app.0.demo {
        sqlx::query("DELETE FROM sandboxes WHERE expires>0 AND expires<=$1 AND state='ready' AND on_timeout='delete'")
            .bind(timestamp).execute(db).await?;
        sqlx::query("UPDATE sandboxes SET state='stopped',expires=0 WHERE expires>0 AND expires<=$1 AND state='ready'")
            .bind(timestamp).execute(db).await?;
        sqlx::query(
            "UPDATE sandboxes SET state='stopped',expires=0
             WHERE state='ready' AND idle_timeout_seconds>0 AND last_activity>0
               AND last_activity + idle_timeout_seconds <= $1",
        )
        .bind(timestamp)
        .execute(db)
        .await?;
        return Ok(None);
    }
    sqlx::query(
        "UPDATE sandboxes SET state=CASE WHEN on_timeout='stop' THEN 'stopping' ELSE 'deleting' END,
             retry_at=0
         WHERE expires>0 AND expires<=$1
           AND state IN ('ready','unknown','error')",
    )
    .bind(timestamp)
    .execute(db)
    .await?;
    if app.0.retain_workspace {
        sqlx::query(
            "UPDATE sandboxes SET state='stopping',retry_at=0
             WHERE state='ready' AND idle_timeout_seconds>0 AND last_activity>0
               AND last_activity + idle_timeout_seconds <= $1",
        )
        .bind(timestamp)
        .execute(db)
        .await?;
    }
    Ok(sqlx::query_as(
        "SELECT id,owner,state,image_ref,ttl_seconds,repo_url,vcpus,memory_mib FROM sandboxes
         WHERE state IN ('queued','stopping','starting','deleting') AND retry_at<=$1
         ORDER BY retry_at,created LIMIT 1",
    )
    .bind(timestamp)
    .fetch_optional(db)
    .await?)
}

fn runtime_phase(output: &Output) -> &'static str {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&output.stdout) else {
        return "unknown";
    };
    let phase = value
        .pointer("/status/phase")
        .or_else(|| value.get("phase"));
    if let Some(number) = phase.and_then(serde_json::Value::as_i64) {
        return match number {
            2 => "ready",
            7 => "stopped",
            3 | 9 => "error",
            _ => "unknown",
        };
    }
    match phase
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase()
        .trim_start_matches("sandbox_phase_")
    {
        "ready" => "ready",
        "stopped" => "stopped",
        "error" | "completed" => "error",
        _ => "unknown",
    }
}

fn runtime_missing(output: &Output, id: &str) -> bool {
    let message = output.stderr.to_ascii_lowercase();
    output.exit_code != Some(0)
        && (message.contains("notfound") && message.contains("sandbox not found")
            || message.contains("not found") && message.contains(id))
}

async fn runtime_state(app: &App, id: &str) -> &'static str {
    if app.0.docker {
        return match run(app, &["inspect", "--format", "{{.State.Status}}", id], 5).await {
            Ok(output) if output.exit_code == Some(0) => match output.stdout.trim() {
                "running" => "ready",
                "exited" | "created" | "paused" => "stopped",
                "dead" => "error",
                _ => "unknown",
            },
            Ok(output)
                if output
                    .stderr
                    .to_ascii_lowercase()
                    .contains("no such object") =>
            {
                "missing"
            }
            _ => "unknown",
        };
    }
    match run(app, &["sandbox", "get", id, "--output", "json"], 5).await {
        Ok(output) if output.exit_code == Some(0) => runtime_phase(&output),
        Ok(output) if runtime_missing(&output, id) => "missing",
        _ => "unknown",
    }
}

async fn observe(app: &App) -> Result<()> {
    let before = now() - 30;
    let records: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT id,state,checked_at FROM sandboxes
         WHERE state IN ('ready','unknown') AND expires>$1 AND checked_at<=$2
         ORDER BY checked_at LIMIT 4",
    )
    .bind(now())
    .bind(before)
    .fetch_all(app.db())
    .await?;
    let mut checks = tokio::task::JoinSet::new();
    for (id, previous, checked_at) in records {
        let app = app.clone();
        checks.spawn(async move {
            let state = runtime_state(&app, &id).await;
            sqlx::query(
                "UPDATE sandboxes SET state=$2,checked_at=$3,
                     expires=CASE WHEN $2 IN ('stopped','missing') THEN 0 ELSE expires END
                 WHERE id=$1 AND state=$4 AND checked_at=$5 AND expires>$3",
            )
            .bind(id)
            .bind(state)
            .bind(now())
            .bind(previous)
            .bind(checked_at)
            .execute(app.db())
            .await?;
            Ok::<(), Error>(())
        });
    }
    while let Some(check) = checks.join_next().await {
        match check {
            Ok(Ok(())) => {}
            Ok(Err(error)) => eprintln!("Sandbox observation: {error:?}"),
            Err(error) => eprintln!("Sandbox observation task: {error}"),
        }
    }
    Ok(())
}

async fn reconcile(app: &App) -> Result<()> {
    let Some(PendingSandbox {
        id,
        owner,
        state,
        image_ref,
        ttl_seconds,
        repo_url,
        vcpus: sb_vcpus,
        memory_mib: sb_memory_mib,
    }) = pending(app).await?
    else {
        return Ok(());
    };
    if state == "queued" {
        let image = image_ref
            .as_deref()
            .or_else(|| {
                app.0
                    .profiles
                    .iter()
                    .find(|profile| profile.id == SHELL)?
                    .image
                    .as_deref()
            })
            .ok_or(Error::unavailable("Sandbox image is unavailable"))?;
        if sqlx::query("UPDATE sandboxes SET state='provisioning' WHERE id=$1 AND state='queued'")
            .bind(&id)
            .execute(app.db())
            .await?
            .rows_affected()
            == 0
        {
            return Ok(());
        }
        // The workload has its own upper bound if the control plane cannot act on time.
        let watchdog = (ttl_seconds + RUNTIME_DEADLINE_GRACE).to_string();
        let vcpus = sb_vcpus.max(1).to_string();
        let result = if app.0.docker {
            let memory = format!("{}m", sb_memory_mib.max(256));
            let env_pairs = secrets::owner_secrets(app, &owner)
                .await
                .unwrap_or_default();
            let mcp_servers = mcp::enabled_servers(app, &owner).await.unwrap_or_default();
            let opencode_model = if env_pairs.iter().any(|(k, _)| k == "ANTHROPIC_API_KEY") {
                Some("anthropic/claude-sonnet-4-6")
            } else if env_pairs.iter().any(|(k, _)| k == "OPENAI_API_KEY") {
                Some("openai/gpt-5")
            } else if env_pairs.iter().any(|(k, _)| k == "GEMINI_API_KEY") {
                Some("google/gemini-2.5-pro")
            } else {
                None
            };
            let env_file_path = format!("/tmp/kunemi-env-{id}.env");
            let mut env_body = String::from("LANG=C.UTF-8\nLC_ALL=C.UTF-8\nTERM=xterm-256color\n");
            let mut has_signing_key = false;
            for (k, v) in &env_pairs {
                if k == "GIT_SIGNING_KEY" {
                    has_signing_key = true;
                    env_body.push_str(&format!("KUNEMI_SIGNING_KEY_HEX={}\n", hex::encode(v)));
                } else if !v.contains('\n') && !v.contains('\r') {
                    env_body.push_str(&format!("{k}={v}\n"));
                }
            }
            if !repo_url.is_empty() {
                env_body.push_str(&format!("KUNEMI_REPO_URL={repo_url}\n"));
            }
            if !mcp_servers.is_empty() {
                let mut map = serde_json::Map::new();
                for (name, url) in &mcp_servers {
                    map.insert(name.clone(), json!({"type": "http", "url": url}));
                }
                let mcp_json =
                    serde_json::to_string(&json!({"mcpServers": map})).unwrap_or_default();
                env_body.push_str(&format!("KUNEMI_MCP_JSON={mcp_json}\n"));
            }
            let _ = tokio::fs::write(&env_file_path, env_body).await;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(
                    &env_file_path,
                    std::fs::Permissions::from_mode(0o600),
                );
            }
            let mut boot_steps = vec!["mkdir -p /sandbox /root/.config/opencode".to_owned()];
            if let Some(model) = opencode_model {
                boot_steps.push(format!(
                    "printf '{{\"model\":\"{model}\"}}\\n' > /root/.config/opencode/opencode.json"
                ));
            }
            if has_signing_key {
                boot_steps.push(
                    "if [ -n \"$KUNEMI_SIGNING_KEY_HEX\" ]; then mkdir -p /root/.ssh && chmod 700 /root/.ssh && printf '%s' \"$KUNEMI_SIGNING_KEY_HEX\" | sed 's/../\\\\x&/g' | xargs -0 printf '%b' > /root/.ssh/signing_key && chmod 600 /root/.ssh/signing_key && if command -v git >/dev/null 2>&1; then git config --global gpg.format ssh && git config --global user.signingkey /root/.ssh/signing_key && git config --global commit.gpgsign true; fi; fi".to_owned(),
                );
            }
            if !mcp_servers.is_empty() {
                boot_steps.push(
                    "if [ -n \"$KUNEMI_MCP_JSON\" ]; then printf '%s\\n' \"$KUNEMI_MCP_JSON\" > /sandbox/.mcp.json; fi".to_owned(),
                );
            }
            if !repo_url.is_empty() {
                boot_steps.push(
                    "if [ -n \"$GITHUB_TOKEN\" ]; then git config --global credential.helper '!f() { echo \"username=x-access-token\"; echo \"password=$GITHUB_TOKEN\"; }; f'; fi".to_owned(),
                );
                boot_steps.push(
                    "if [ -n \"$KUNEMI_REPO_URL\" ] && [ ! -d /sandbox/repo ] && command -v git >/dev/null 2>&1; then git clone --depth 1 \"$KUNEMI_REPO_URL\" /sandbox/repo || true; fi".to_owned(),
                );
            }
            boot_steps.push(format!("exec sleep {watchdog}"));
            let sleep_cmd = boot_steps.join(" && ");
            let args: Vec<&str> = vec![
                "run",
                "-d",
                "--name",
                &id,
                "--cpus",
                &vcpus,
                "--memory",
                &memory,
                "--pids-limit",
                "256",
                "--cap-drop",
                "ALL",
                "--security-opt",
                "no-new-privileges",
                "--env-file",
                &env_file_path,
                "-w",
                "/sandbox",
                image,
                "/bin/sh",
                "-c",
                &sleep_cmd,
            ];
            let res = run(app, &args, 120).await;
            let _ = tokio::fs::remove_file(&env_file_path).await;
            res
        } else {
            let memory = format!("{}Mi", sb_memory_mib.max(256));
            run(
                app,
                &[
                    "sandbox",
                    "create",
                    "--name",
                    &id,
                    "--detach",
                    "--cpu",
                    &vcpus,
                    "--memory",
                    &memory,
                    "--policy",
                    &app.0.policy,
                    "--from",
                    image,
                    "--",
                    "sleep",
                    &watchdog,
                ],
                90,
            )
            .await
        };
        let state = if result.as_ref().is_ok_and(|out| out.exit_code == Some(0)) {
            "ready"
        } else {
            if let Ok(output) = result {
                eprintln!("Provisioning {id} failed: {}", output.stderr);
            }
            "deleting"
        };
        sqlx::query(
            "UPDATE sandboxes SET state=$1,checked_at=$3,
                 last_activity=CASE WHEN $1='ready' THEN $3 ELSE last_activity END,
                 expires=CASE WHEN $1='ready' THEN $3 + ttl_seconds ELSE 0 END
             WHERE id=$2 AND state='provisioning'",
        )
        .bind(state)
        .bind(&id)
        .bind(now())
        .execute(app.db())
        .await?;
    } else if state == "starting" || state == "stopping" {
        let starting = state == "starting";
        let expected = if starting { "ready" } else { "stopped" };
        let settled = |reported| {
            reported == expected || reported == "missing" || (starting && reported == "error")
        };
        let observed = runtime_state(app, &id).await;
        let next = if settled(observed) {
            observed
        } else {
            let command = if starting { "start" } else { "stop" };
            let result = if app.0.docker {
                if starting {
                    run(app, &["start", &id], 60).await
                } else {
                    run(app, &["stop", "-t", "5", &id], 60).await
                }
            } else {
                run(app, &["sandbox", command, &id], 90).await
            };
            match result {
                Ok(result) if result.exit_code == Some(0) => match runtime_state(app, &id).await {
                    reported if settled(reported) => reported,
                    _ => state.as_str(),
                },
                Ok(result) if runtime_missing(&result, &id) => "missing",
                Ok(result) => {
                    eprintln!("Sandbox {command} for {id} failed: {}", result.stderr);
                    state.as_str()
                }
                Err(error) => {
                    eprintln!("Sandbox {command} for {id} failed: {error:?}");
                    state.as_str()
                }
            }
        };
        sqlx::query(
            "UPDATE sandboxes SET state=$2,checked_at=$3,retry_at=$3+10,
                 last_activity=CASE WHEN $2='ready' THEN $3 ELSE last_activity END,
                 expires=CASE WHEN $2='ready' THEN $3+ttl_seconds
                              WHEN $2 IN ('stopped','missing') THEN 0 ELSE expires END
             WHERE id=$1 AND state=$4",
        )
        .bind(&id)
        .bind(next)
        .bind(now())
        .bind(&state)
        .execute(app.db())
        .await?;
    } else {
        let delete_result = if app.0.docker {
            run(app, &["rm", "-f", &id], 30).await
        } else {
            run(app, &["sandbox", "delete", &id], 30).await
        };
        let deleted = match delete_result {
            Ok(output)
                if output.exit_code == Some(0)
                    && !output.stdout.to_ascii_lowercase().contains("pending")
                    && !output.stderr.to_ascii_lowercase().contains("pending") =>
            {
                true
            }
            Ok(_) => runtime_state(app, &id).await == "missing",
            Err(error) => {
                eprintln!("Sandbox delete for {id} failed: {error:?}");
                false
            }
        };
        if deleted {
            sqlx::query("DELETE FROM sandboxes WHERE id=$1 AND state='deleting'")
                .bind(&id)
                .execute(app.db())
                .await?;
        } else {
            sqlx::query("UPDATE sandboxes SET retry_at=$1 WHERE id=$2 AND state='deleting'")
                .bind(now() + 10)
                .bind(&id)
                .execute(app.db())
                .await?;
        }
    }

    Ok(())
}

pub fn start_cleanup(app: App) {
    if !app.0.demo {
        let app = app.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(3));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                interval.tick().await;
                if let Err(error) = observe(&app).await {
                    eprintln!("Sandbox observation: {error:?}");
                }
            }
        });
    }
    tokio::spawn(async move {
        if let Err(error) =
            sqlx::query("UPDATE sandboxes SET state='deleting' WHERE state='provisioning'")
                .execute(app.db())
                .await
        {
            eprintln!("Could not recover pending sandboxes: {error}");
        }
        let mut interval = tokio::time::interval(Duration::from_secs(3));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            interval.tick().await;
            if let Err(error) = reconcile(&app).await {
                eprintln!("Sandbox cleanup: {error:?}");
            }
        }
    });
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt};

    #[sqlx::test(migrations = "./migrations")]
    async fn errored_sandbox_retries_stop_on_timeout_and_keeps_its_record(db: PgPool) {
        let directory = env::temp_dir().join(format!("kunemi-timeout-{}", token()));
        fs::create_dir(&directory).unwrap();
        let cli = directory.join("openshell");
        fs::write(
            &cli,
            r#"#!/bin/sh
phase="$0.phase"
case "$1:$2:$3" in
  sandbox:get:cloud-test)
    if [ -f "$phase" ]; then
      printf '{"phase":"Stopped"}\n'
    else
      printf '{"phase":"Error"}\n'
    fi
    ;;
  sandbox:stop:cloud-test)
    if [ -f "$0.attempted" ]; then
      touch "$phase"
    else
      touch "$0.attempted"
    fi
    ;;
  *) exit 1 ;;
esac
"#,
        )
        .unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
        let app = App(Arc::new(Config {
            db,
            origin: String::new(),
            demo: false,
            docker: false,
            invite: String::new(),
            stripe: None,
            billing_lock: tokio::sync::Mutex::new(()),
            sandbox_slots: tokio::sync::Semaphore::new(8),
            policy: String::new(),
            retain_workspace: true,
            profiles: Vec::new(),
            cli: cli.to_str().unwrap().into(),
        }));
        let db = app.db();
        sqlx::query(
            "INSERT INTO users (id,email,password) VALUES ('owner','owner@example.test','')",
        )
        .execute(db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO sandboxes (id,owner,label,state,expires,created,on_timeout)
             VALUES ('cloud-test','owner','Retained workspace','ready',$1,$2,'stop')",
        )
        .bind(now() + 3600)
        .bind(now())
        .execute(db)
        .await
        .unwrap();

        let sandbox = || async {
            sqlx::query_as::<_, (String, i64, i64)>(
                "SELECT state,expires,retry_at FROM sandboxes WHERE id='cloud-test'",
            )
            .fetch_one(db)
            .await
            .unwrap()
        };
        observe(&app).await.unwrap();
        reconcile(&app).await.unwrap();
        assert_eq!(sandbox().await.0, "error");
        assert!(!cli.with_extension("attempted").exists());

        sqlx::query("UPDATE sandboxes SET expires=1 WHERE id='cloud-test'")
            .execute(db)
            .await
            .unwrap();
        reconcile(&app).await.unwrap();
        let (state, expires, retry_at) = sandbox().await;
        assert_eq!((state.as_str(), expires), ("stopping", 1));
        assert!(retry_at > now());
        assert!(cli.with_extension("attempted").exists());

        reconcile(&app).await.unwrap();
        assert_eq!(sandbox().await.0, "stopping");
        sqlx::query("UPDATE sandboxes SET retry_at=0 WHERE id='cloud-test'")
            .execute(db)
            .await
            .unwrap();
        reconcile(&app).await.unwrap();
        let (state, expires, _) = sandbox().await;
        assert_eq!((state.as_str(), expires), ("stopped", 0));
        fs::remove_dir_all(directory).unwrap();
    }
}
