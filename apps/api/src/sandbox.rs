use super::*;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
};

#[derive(Serialize)]
pub struct Sandbox {
    id: String,
    label: String,
    state: String,
    expires: i64,
}

fn row(record: &rusqlite::Row<'_>) -> rusqlite::Result<Sandbox> {
    Ok(Sandbox {
        id: record.get(0)?,
        label: record.get(1)?,
        state: record.get(2)?,
        expires: record.get(3)?,
    })
}

fn owned(app: &App, user: &auth::User, id: &str) -> Result<Sandbox> {
    app.db()
        .query_row(
            "SELECT id,label,state,expires FROM sandboxes WHERE id=?1 AND owner=?2",
            params![id, user.id],
            row,
        )
        .optional()?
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
    let user = auth::user(&app, &headers)?;
    let db = app.db();
    let mut query = db.prepare(
        "SELECT id,label,state,expires FROM sandboxes WHERE owner=?1 ORDER BY created DESC",
    )?;
    let records = query
        .query_map([user.id], row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Json(records))
}

#[derive(Deserialize)]
pub struct Create {
    label: String,
}

pub async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Create>,
) -> Result<(StatusCode, Json<Sandbox>)> {
    let user = auth::user(&app, &headers)?;
    entitlement(&user)?;
    let label = input.label.trim();
    if label.is_empty() || label.chars().count() > 40 || label.chars().any(char::is_control) {
        return Err(Error::invalid(
            "Use a sandbox name between 1 and 40 characters",
        ));
    }
    let id = format!("cloud-{}", &token()[..24]);
    let expires = now() + 3600;
    let state = if app.0.demo { "ready" } else { "queued" };
    let added = app.db().execute(
        "INSERT INTO sandboxes SELECT ?1,?2,?3,?4,?5,?6
         WHERE (SELECT count(*) FROM sandboxes WHERE owner=?2)<2
         AND (SELECT count(*) FROM sandboxes)<32",
        params![id, user.id, label, state, expires, now()],
    )?;
    if added == 0 {
        return Err(Error(
            StatusCode::CONFLICT,
            "Sandbox capacity reached. Delete a sandbox or try again later.",
        ));
    }
    Ok((
        StatusCode::ACCEPTED,
        Json(Sandbox {
            id,
            label: label.into(),
            state: state.into(),
            expires,
        }),
    ))
}

pub async fn remove(
    State(app): State<App>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<StatusCode> {
    let user = auth::user(&app, &headers)?;
    let sandbox = owned(&app, &user, &id)?;
    if app.0.demo {
        app.db()
            .execute("DELETE FROM sandboxes WHERE id=?1", [&id])?;
    } else if sandbox.state != "deleting" {
        app.db()
            .execute("UPDATE sandboxes SET state='deleting' WHERE id=?1", [&id])?;
    }
    Ok(StatusCode::NO_CONTENT)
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
    let mut child = Command::new(&app.0.cli)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .env_remove("STRIPE_SECRET_KEY")
        .env_remove("STRIPE_WEBHOOK_SECRET")
        .env_remove("REGISTRATION_CODE")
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

pub async fn exec(
    State(app): State<App>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
    Json(input): Json<Execution>,
) -> Result<Json<serde_json::Value>> {
    let user = auth::user(&app, &headers)?;
    let sandbox = owned(&app, &user, &id)?;
    entitlement(&user)?;
    if sandbox.state != "ready" || sandbox.expires <= now() {
        return Err(Error(StatusCode::CONFLICT, "Sandbox is unavailable"));
    }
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
        let stdout = match command {
            "pwd" => "/sandbox".into(),
            "whoami" => "sandbox".into(),
            "ls" | "ls -la" => "workspace".into(),
            "uname -a" => "Linux openshell-demo [simulated]".into(),
            _ => "Demo commands: pwd, whoami, ls, uname -a".into(),
        };
        return Ok(Json(json!(Output {
            stdout,
            stderr: String::new(),
            exit_code: Some(0)
        })));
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

fn pending(app: &App) -> Result<Option<(String, String)>> {
    let db = app.db();
    db.execute("DELETE FROM sessions WHERE expires<=?1", [now()])?;
    if app.0.demo {
        db.execute("DELETE FROM sandboxes WHERE expires<=?1", [now()])?;
        return Ok(None);
    }
    db.execute(
        "UPDATE sandboxes SET state='deleting' WHERE expires<=?1 AND state!='deleting'",
        [now()],
    )?;
    Ok(db.query_row("SELECT id,state FROM sandboxes WHERE state IN ('queued','deleting') ORDER BY CASE state WHEN 'queued' THEN 0 ELSE 1 END, created LIMIT 1",
        [], |row| Ok((row.get(0)?,row.get(1)?))).optional()?)
}

async fn reconcile(app: &App) -> Result<()> {
    let Some((id, state)) = pending(app)? else {
        return Ok(());
    };
    if state == "queued" {
        if app.db().execute(
            "UPDATE sandboxes SET state='provisioning' WHERE id=?1 AND state='queued'",
            [&id],
        )? == 0
        {
            return Ok(());
        }
        let result = run(
            app,
            &[
                "sandbox",
                "create",
                "--name",
                &id,
                "--detach",
                "--cpu",
                "1",
                "--memory",
                "512Mi",
                "--policy",
                &app.0.policy,
                "--from",
                &app.0.image,
                "--",
                "sleep",
                "3600",
            ],
            90,
        )
        .await;
        let state = if result.as_ref().is_ok_and(|out| out.exit_code == Some(0)) {
            "ready"
        } else {
            if let Ok(output) = result {
                eprintln!("Provisioning {id} failed: {}", output.stderr);
            }
            "deleting"
        };
        app.db().execute(
            "UPDATE sandboxes SET state=?1 WHERE id=?2 AND state='provisioning'",
            params![state, id],
        )?;
    } else {
        let result = run(app, &["sandbox", "delete", &id], 30).await?;
        if result.exit_code == Some(0)
            && !result.stdout.to_ascii_lowercase().contains("pending")
            && !result.stderr.to_ascii_lowercase().contains("pending")
        {
            app.db()
                .execute("DELETE FROM sandboxes WHERE id=?1", [&id])?;
        } else if result.exit_code != Some(0) {
            let check = run(app, &["sandbox", "get", &id, "--output", "json"], 15).await?;
            let message = check.stderr.to_ascii_lowercase();
            if check.exit_code != Some(0)
                && (message.contains("notfound") || message.contains("not found"))
                && message.contains(&id)
            {
                app.db()
                    .execute("DELETE FROM sandboxes WHERE id=?1", [&id])?;
            }
        }
        app.db().execute(
            "UPDATE sandboxes SET created=?1 WHERE id=?2 AND state='deleting'",
            params![now(), id],
        )?;
    }
    Ok(())
}

pub fn start_cleanup(app: App) {
    tokio::spawn(async move {
        if let Err(error) = app.db().execute(
            "UPDATE sandboxes SET state='deleting' WHERE state='provisioning'",
            [],
        ) {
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
