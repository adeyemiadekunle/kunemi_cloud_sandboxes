mod terminal;

use clap::{Parser, Subcommand};
use reqwest::{Client, Method, Response, Url, header};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{self, BufRead, Write},
    path::{Path, PathBuf},
    time::Duration,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Parser)]
#[command(
    version,
    about = "Launch and connect to coding-agent sandboxes on Kunemi Cloud"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Sign in with a Kunemi Cloud account.
    Login {
        #[arg(long, default_value = "http://127.0.0.1:3000")]
        url: String,
        #[arg(long)]
        email: String,
        /// Read the password from standard input for automation.
        #[arg(long)]
        password_stdin: bool,
    },
    /// Show the sandbox profiles available on this server.
    Profiles,
    /// List your sandboxes.
    List,
    /// Launch a sandbox and optionally attach when it is ready.
    Launch {
        name: String,
        #[arg(long, default_value = "shell")]
        profile: String,
        /// Run time in hours, starting when the sandbox is ready.
        #[arg(long, default_value_t = 1, value_parser = clap::value_parser!(u8).range(1..=24))]
        ttl_hours: u8,
        /// What to do when the run timer expires.
        #[arg(long, value_parser = ["stop", "delete"])]
        on_timeout: Option<String>,
        #[arg(long)]
        attach: bool,
    },
    /// Open or reconnect to a sandbox terminal.
    Attach { id: String },
    /// Stop a sandbox and keep its workspace when the gateway supports it.
    Stop { id: String },
    /// Start a stopped sandbox and reset its run timer.
    Start { id: String },
    /// Delete one of your sandboxes.
    Delete { id: String },
    /// Revoke the current CLI session.
    Logout,
}

#[derive(Deserialize, Serialize)]
struct Session {
    origin: String,
    cookie: String,
}

#[derive(Deserialize)]
struct Configuration {
    profiles: Vec<Profile>,
}

#[derive(Deserialize)]
struct Profile {
    id: String,
    label: String,
}

#[derive(Deserialize)]
struct Sandbox {
    id: String,
    label: String,
    state: String,
    profile: String,
    expires: i64,
    on_timeout: String,
}

fn origin(value: &str) -> Result<String> {
    let url = Url::parse(value)?;
    let loopback = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    if !(url.scheme() == "https" || url.scheme() == "http" && loopback)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
    {
        return Err(
            "Provide an HTTPS server origin, or a loopback HTTP origin for demo mode".into(),
        );
    }
    Ok(url.origin().ascii_serialization())
}

fn session_path() -> Result<PathBuf> {
    if let Some(path) = env::var_os("KUNEMI_SESSION_FILE") {
        return Ok(path.into());
    }
    let base = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| env::home_dir().map(|home| home.join(".config")))
        .ok_or("Set KUNEMI_SESSION_FILE to a private local file")?;
    Ok(base.join("kunemi").join("session.json"))
}

fn save_session(path: &Path, session: &Session) -> Result<()> {
    let parent = path
        .parent()
        .filter(|value| !value.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    fs::create_dir_all(parent)?;
    let mut file = tempfile::Builder::new()
        .prefix(".kunemi-session-")
        .tempfile_in(parent)?;
    serde_json::to_writer(file.as_file_mut(), session)?;
    file.as_file_mut().sync_all()?;
    file.persist(path)?;
    Ok(())
}

fn load_session(path: &Path) -> Result<Session> {
    let session: Session = serde_json::from_slice(&fs::read(path).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            io::Error::new(error.kind(), "Run `kunemi login` first")
        } else {
            error
        }
    })?)?;
    origin(&session.origin)?;
    Ok(session)
}

fn sandbox_path(id: &str) -> Result<String> {
    let valid = id.strip_prefix("cloud-").is_some_and(|suffix| {
        suffix.len() == 24 && suffix.bytes().all(|byte| byte.is_ascii_hexdigit())
    });
    if !valid {
        return Err("Provide a sandbox ID from `kunemi list`".into());
    }
    Ok(format!("/sandboxes/{id}"))
}

async fn checked(response: Response) -> Result<Response> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let body: Value = response.json().await.unwrap_or(Value::Null);
    let message = body["error"]
        .as_str()
        .unwrap_or("The server rejected the request");
    Err(format!("{message} (HTTP {})", status.as_u16()).into())
}

impl Session {
    async fn request(
        &self,
        client: &Client,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<Response> {
        let mut request = client
            .request(method, format!("{}/api{path}", self.origin))
            .header(header::ORIGIN, &self.origin)
            .header(header::COOKIE, &self.cookie);
        if let Some(body) = body {
            request = request.json(&body);
        }
        checked(request.send().await?).await
    }

    async fn list(&self, client: &Client) -> Result<Vec<Sandbox>> {
        Ok(self
            .request(client, Method::GET, "/sandboxes", None)
            .await?
            .json()
            .await?)
    }

    async fn wait_ready(&self, client: &Client, id: &str) -> Result<()> {
        tokio::time::timeout(Duration::from_secs(150), async {
            loop {
                let list = self.list(client).await?;
                match list
                    .iter()
                    .find(|sandbox| sandbox.id == id)
                    .map(|sandbox| sandbox.state.as_str())
                {
                    Some("ready") => return Ok(()),
                    Some("queued" | "provisioning" | "starting" | "unknown") => {
                        tokio::time::sleep(Duration::from_secs(2)).await
                    }
                    _ => return Err("Sandbox provisioning ended before it was ready".into()),
                }
            }
        })
        .await
        .map_err(|_| "Timed out waiting for the sandbox. Check `kunemi list`.")?
    }

    async fn lifecycle(&self, client: &Client, id: &str, action: &str) -> Result<()> {
        self.request(
            client,
            Method::POST,
            &format!("{}/{}", sandbox_path(id)?, action),
            None,
        )
        .await?;
        Ok(())
    }
}

fn password(stdin: bool) -> Result<String> {
    if !stdin {
        return Ok(rpassword::prompt_password("Password: ")?);
    }
    let mut password = String::new();
    io::stdin().lock().read_line(&mut password)?;
    if password.ends_with('\n') {
        password.pop();
        if password.ends_with('\r') {
            password.pop();
        }
    }
    Ok(password)
}

async fn run(command: Command) -> Result<()> {
    let path = session_path()?;
    let client = Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    if let Command::Login {
        url,
        email,
        password_stdin,
    } = command
    {
        let origin = origin(&url)?;
        let response = checked(
            client
                .post(format!("{origin}/api/login"))
                .header(header::ORIGIN, &origin)
                .json(&json!({"email":email,"password":password(password_stdin)?}))
                .send()
                .await?,
        )
        .await?;
        let cookie = response
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .filter_map(|cookie| cookie.to_str().ok()?.split(';').next())
            .find(|cookie| cookie.starts_with("cloud_session="))
            .ok_or("Kunemi did not return a session cookie")?
            .to_owned();
        save_session(&path, &Session { origin, cookie })?;
        println!("Signed in to Kunemi Cloud");
        return Ok(());
    }

    let session = load_session(&path)?;
    match command {
        Command::Login { .. } => unreachable!(),
        Command::Profiles => {
            let config: Configuration = session
                .request(&client, Method::GET, "/config", None)
                .await?
                .json()
                .await?;
            for profile in config.profiles {
                println!("{}\t{}", profile.id, profile.label);
            }
        }
        Command::List => {
            let list = session.list(&client).await?;
            if list.is_empty() {
                println!("No sandboxes");
            }
            for sandbox in list {
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)?
                    .as_secs() as i64;
                let timer = if sandbox.expires > 0 && sandbox.state != "stopped" {
                    let minutes = ((sandbox.expires - now).max(0) + 59) / 60;
                    format!("{} in {minutes}m", sandbox.on_timeout)
                } else {
                    "—".into()
                };
                println!(
                    "{}\t{}\t{}\t{}\t{}",
                    sandbox.id, sandbox.state, sandbox.profile, sandbox.label, timer
                );
            }
        }
        Command::Launch {
            name,
            profile,
            ttl_hours,
            on_timeout,
            attach,
        } => {
            let sandbox: Sandbox = session
                .request(
                    &client,
                    Method::POST,
                    "/sandboxes",
                    Some(json!({"label":name,"profile":profile,"ttl_hours":ttl_hours,"on_timeout":on_timeout})),
                )
                .await?
                .json()
                .await?;
            println!("{}", sandbox.id);
            if attach {
                eprintln!("Waiting for the sandbox. Press Ctrl+] to detach once connected.");
                session.wait_ready(&client, &sandbox.id).await?;
                terminal::attach(&session, &sandbox.id).await?;
            }
        }
        Command::Attach { id } => {
            let list = session.list(&client).await?;
            let sandbox = list
                .iter()
                .find(|sandbox| sandbox.id == id)
                .ok_or("Sandbox not found")?;
            if sandbox.state == "stopped" {
                eprintln!("Starting the sandbox. The saved workspace will be reopened.");
                session.lifecycle(&client, &id, "start").await?;
            }
            session.wait_ready(&client, &id).await?;
            eprintln!("Press Ctrl+] to detach.");
            terminal::attach(&session, &id).await?;
        }
        Command::Stop { id } => {
            session.lifecycle(&client, &id, "stop").await?;
            println!("Stop requested");
        }
        Command::Start { id } => {
            session.lifecycle(&client, &id, "start").await?;
            println!("Start requested");
        }
        Command::Delete { id } => {
            session
                .request(&client, Method::DELETE, &sandbox_path(&id)?, None)
                .await?;
            println!("Sandbox deletion requested");
        }
        Command::Logout => {
            session
                .request(&client, Method::POST, "/logout", None)
                .await?;
            fs::remove_file(path)?;
            println!("Signed out");
        }
    }
    Ok(())
}

#[tokio::main]
async fn main() {
    if let Err(error) = run(Cli::parse().command).await {
        let _ = writeln!(io::stderr(), "kunemi: {error}");
        std::process::exit(1);
    }
}
