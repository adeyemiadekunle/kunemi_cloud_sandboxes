use super::*;
use axum::extract::{
    Path, WebSocketUpgrade,
    ws::{CloseFrame, Message, WebSocket, close_code},
};
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Deserialize;
use std::io::{Read, Write};
use tokio::{
    sync::{Semaphore, mpsc},
    time::{Instant, interval, interval_at, sleep, timeout},
};

const FRAME_LIMIT: usize = 16 * 1024;
const SEND_TIMEOUT: Duration = Duration::from_secs(5);
const PING_INTERVAL: Duration = Duration::from_secs(20);
static TERMINAL_SLOTS: Semaphore = Semaphore::const_new(16);

#[derive(Deserialize)]
struct Resize {
    rows: u16,
    cols: u16,
}

pub async fn attach(
    State(app): State<App>,
    Path(id): Path<String>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Result<Response> {
    if !matching_origin(&app, &headers) {
        return Err(Error(StatusCode::FORBIDDEN, "Request origin is invalid"));
    }
    sandbox::ready(&app, &headers, &id).await?;
    let permit = TERMINAL_SLOTS
        .try_acquire()
        .map_err(|_| Error::unavailable("Terminal capacity reached"))?;
    Ok(upgrade
        .max_message_size(FRAME_LIMIT)
        .max_frame_size(FRAME_LIMIT)
        .on_upgrade(move |socket| async move {
            let _permit = permit;
            serve(socket, app, headers, id).await;
        }))
}

async fn close(socket: &mut WebSocket, code: u16, reason: &'static str) {
    let _ = timeout(
        SEND_TIMEOUT,
        socket.send(Message::Close(Some(CloseFrame {
            code,
            reason: reason.into(),
        }))),
    )
    .await;
}

async fn serve(mut socket: WebSocket, app: App, headers: HeaderMap, id: String) {
    let Ok(Ok(sandbox)) = timeout(SEND_TIMEOUT, sandbox::ready(&app, &headers, &id)).await else {
        close(&mut socket, close_code::POLICY, "Terminal access ended").await;
        return;
    };
    sandbox::touch_activity(&app, &id).await;
    let mut terminal = if app.0.demo {
        Terminal::demo()
    } else if app.0.docker {
        match Terminal::docker(&app.0.cli, &id, &sandbox.profile) {
            Ok(terminal) => terminal,
            Err(error) => {
                eprintln!("Docker terminal startup failed for {id}: {error}");
                close(
                    &mut socket,
                    close_code::ERROR,
                    "Docker sandbox terminal unavailable",
                )
                .await;
                return;
            }
        }
    } else {
        match Terminal::live(&app.0.cli, &id) {
            Ok(terminal) => terminal,
            Err(error) => {
                eprintln!("Terminal startup failed for {id}: {error}");
                close(
                    &mut socket,
                    close_code::ERROR,
                    "OpenShell terminal unavailable",
                )
                .await;
                return;
            }
        }
    };

    let mut access_check = interval(Duration::from_secs(5));
    access_check.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut ping = interval_at(Instant::now() + PING_INTERVAL, PING_INTERVAL);
    ping.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let expiry = sleep(Duration::from_secs((sandbox.expires - now()).max(0) as u64));
    tokio::pin!(expiry);

    let reason = loop {
        tokio::select! {
            _ = &mut expiry => break Some((close_code::POLICY, "Sandbox expired")),
            _ = access_check.tick() => {
                if !matches!(timeout(SEND_TIMEOUT, sandbox::ready(&app, &headers, &id)).await, Ok(Ok(_))) {
                    break Some((close_code::POLICY, "Terminal access ended"));
                }
            }
            _ = ping.tick() => {
                sandbox::touch_activity(&app, &id).await;
                if !matches!(timeout(SEND_TIMEOUT, socket.send(Message::Ping(Default::default()))).await, Ok(Ok(()))) {
                    break None;
                }
            }
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Binary(bytes))) => {
                    if terminal.input.try_send(bytes.to_vec()).is_err() {
                        break Some((close_code::AGAIN, "Terminal input unavailable"));
                    }
                }
                Some(Ok(Message::Text(message))) => {
                    let Ok(size) = serde_json::from_str::<Resize>(message.as_str()) else {
                        break Some((close_code::INVALID, "Invalid terminal size"));
                    };
                    if !(1..=512).contains(&size.rows) || !(1..=512).contains(&size.cols) {
                        break Some((close_code::POLICY, "Terminal size out of range"));
                    }
                    if let Some(master) = &terminal.master {
                        if master.resize(PtySize {rows: size.rows, cols: size.cols, pixel_width: 0, pixel_height: 0}).is_err() {
                            break Some((close_code::ERROR, "Terminal resize failed"));
                        }
                    }
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                _ => break None,
            },
            output = terminal.output.recv() => {
                let Some(bytes) = output else { break Some(terminal.exit_reason().await); };
                if !matches!(timeout(SEND_TIMEOUT, socket.send(Message::Binary(bytes.into()))).await, Ok(Ok(()))) {
                    break None;
                }
            }
        }
    };
    drop(terminal);
    if let Some((code, reason)) = reason {
        close(&mut socket, code, reason).await;
    }
}

struct Terminal {
    input: mpsc::Sender<Vec<u8>>,
    output: mpsc::Receiver<Vec<u8>>,
    master: Option<Box<dyn MasterPty + Send>>,
    child: Option<Box<dyn Child + Send + Sync>>,
}

impl Terminal {
    async fn exit_reason(&mut self) -> (u16, &'static str) {
        let Some(child) = self.child.as_mut() else {
            return (close_code::NORMAL, "");
        };
        let result = timeout(Duration::from_secs(1), async {
            loop {
                if let Some(status) = child.try_wait()? {
                    return Ok::<_, std::io::Error>(status.success());
                }
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
        if matches!(result, Ok(Ok(_))) {
            self.child.take();
        }
        match result {
            Ok(Ok(true)) => (close_code::NORMAL, ""),
            Ok(Ok(false)) => (close_code::ERROR, "OpenShell terminal exited with an error"),
            _ => (
                close_code::ERROR,
                "OpenShell terminal exit could not be confirmed",
            ),
        }
    }

    fn docker(cli: &str, id: &str, profile: &str) -> anyhow::Result<Self> {
        let pty = native_pty_system().openpty(PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        })?;
        let mut reader = pty.master.try_clone_reader()?;
        let mut writer = pty.master.take_writer()?;
        let agent_cmd = match profile {
            "claude" => {
                "if command -v claude >/dev/null 2>&1; then claude || true; fi; exec bash -l"
            }
            "opencode" => {
                "if command -v opencode >/dev/null 2>&1; then opencode || true; fi; exec bash -l"
            }
            "codex" => "if command -v codex >/dev/null 2>&1; then codex || true; fi; exec bash -l",
            "antigravity" => {
                "if command -v agy >/dev/null 2>&1; then agy || true; fi; exec bash -l"
            }
            _ => "if command -v bash >/dev/null 2>&1; then exec bash -l; else exec /bin/sh -l; fi",
        };
        let attach_script = format!(
            "cd /sandbox/repo 2>/dev/null || cd /sandbox; \
             if command -v tmux >/dev/null 2>&1; then \
               exec tmux -u new-session -A -s kunemi '{agent_cmd}'; \
             else \
               {agent_cmd}; \
             fi"
        );
        let mut command = CommandBuilder::new(cli);
        command.args([
            "exec",
            "-it",
            "-e",
            "LANG=C.UTF-8",
            "-e",
            "LC_ALL=C.UTF-8",
            "-e",
            "TERM=xterm-256color",
            "-w",
            "/sandbox",
            id,
            "/bin/sh",
            "-c",
            &attach_script,
        ]);
        command.env("TERM", "xterm-256color");
        for key in sandbox::PRIVATE_ENV {
            command.env_remove(key);
        }
        let child = pty.slave.spawn_command(command)?;
        drop(pty.slave);

        let (input, mut incoming) = mpsc::channel::<Vec<u8>>(32);
        let (outgoing, output) = mpsc::channel(32);
        tokio::task::spawn_blocking(move || {
            let mut buffer = [0; 4096];
            while let Ok(count) = reader.read(&mut buffer) {
                if count == 0 || outgoing.blocking_send(buffer[..count].to_vec()).is_err() {
                    break;
                }
            }
        });
        tokio::task::spawn_blocking(move || {
            while let Some(bytes) = incoming.blocking_recv() {
                if writer.write_all(&bytes).is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            input,
            output,
            master: Some(pty.master),
            child: Some(child),
        })
    }

    fn live(cli: &str, id: &str) -> anyhow::Result<Self> {
        let pty = native_pty_system().openpty(PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        })?;
        let mut reader = pty.master.try_clone_reader()?;
        let mut writer = pty.master.take_writer()?;
        let mut command = CommandBuilder::new(cli);
        command.args([
            "sandbox", "exec", "-n", id, "--tty", "--no-login-shell", "--timeout", "0", "--",
            "/bin/sh", "-c",
            "if command -v tmux >/dev/null 2>&1; then exec tmux new-session -A -s kunemi; else exec /bin/sh -l; fi",
        ]);
        command.env("TERM", "xterm-256color");
        for key in sandbox::PRIVATE_ENV {
            command.env_remove(key);
        }
        let child = pty.slave.spawn_command(command)?;
        drop(pty.slave);

        let (input, mut incoming) = mpsc::channel::<Vec<u8>>(32);
        let (outgoing, output) = mpsc::channel(32);
        tokio::task::spawn_blocking(move || {
            let mut buffer = [0; 4096];
            while let Ok(count) = reader.read(&mut buffer) {
                if count == 0 || outgoing.blocking_send(buffer[..count].to_vec()).is_err() {
                    break;
                }
            }
        });
        tokio::task::spawn_blocking(move || {
            while let Some(bytes) = incoming.blocking_recv() {
                if writer.write_all(&bytes).is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            input,
            output,
            master: Some(pty.master),
            child: Some(child),
        })
    }

    fn demo() -> Self {
        let (input, mut incoming) = mpsc::channel::<Vec<u8>>(32);
        let (outgoing, output) = mpsc::channel(32);
        tokio::spawn(async move {
            let mut line = Vec::new();
            if outgoing
                .send(b"Kunemi Cloud demo terminal (simulated)\r\n$ ".to_vec())
                .await
                .is_err()
            {
                return;
            }
            while let Some(bytes) = incoming.recv().await {
                let mut response = Vec::new();
                for byte in bytes {
                    match byte {
                        b'\r' | b'\n' => {
                            let command = String::from_utf8_lossy(&line);
                            if command.trim() == "exit" {
                                return;
                            }
                            response.extend_from_slice(b"\r\n");
                            if !command.trim().is_empty() {
                                response.extend_from_slice(
                                    sandbox::demo_output(command.trim()).as_bytes(),
                                );
                                response.extend_from_slice(b"\r\n");
                            }
                            line.clear();
                            response.extend_from_slice(b"$ ");
                        }
                        3 => {
                            line.clear();
                            response.extend_from_slice(b"^C\r\n$ ");
                        }
                        4 if line.is_empty() => return,
                        8 | 127 if line.pop().is_some() => response.extend_from_slice(b"\x08 \x08"),
                        b' '..=b'~' if line.len() < 4096 => {
                            line.push(byte);
                            response.push(byte);
                        }
                        _ => {}
                    }
                }
                if outgoing.send(response).await.is_err() {
                    return;
                }
            }
        });
        Self {
            input,
            output,
            master: None,
            child: None,
        }
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            tokio::task::spawn_blocking(move || {
                let _ = child.wait();
            });
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn live_terminal_distinguishes_clean_and_failed_exits() {
        for (cli, code) in [
            ("/bin/true", close_code::NORMAL),
            ("/bin/false", close_code::ERROR),
        ] {
            let mut terminal = Terminal::live(cli, "test-sandbox").unwrap();
            while timeout(Duration::from_secs(2), terminal.output.recv())
                .await
                .unwrap()
                .is_some()
            {}
            assert_eq!(terminal.exit_reason().await.0, code);
        }
    }
}
