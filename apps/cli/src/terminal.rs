use super::{Result, Session, sandbox_path};
use crossterm::terminal::{disable_raw_mode, enable_raw_mode, size};
use futures_util::{SinkExt, StreamExt};
use std::io::{self, IsTerminal, Read, Write};
use tokio::{
    sync::mpsc,
    time::{Duration, interval, timeout},
};
use tokio_tungstenite::tungstenite::{
    Message, client::IntoClientRequest, protocol::frame::coding::CloseCode,
};

struct RawMode;

impl Drop for RawMode {
    fn drop(&mut self) {
        let _ = disable_raw_mode();
        let mut stdout = io::stdout().lock();
        let _ = stdout.write_all(b"\x1b[?1049l\x1b[?25h\x1b[0m");
        let _ = stdout.flush();
    }
}

pub async fn attach(session: &Session, id: &str) -> Result<()> {
    if !io::stdin().is_terminal() || !io::stdout().is_terminal() {
        return Err("Attach needs an interactive terminal".into());
    }
    let path = sandbox_path(id)?;
    let origin = session
        .origin
        .replacen("https://", "wss://", 1)
        .replacen("http://", "ws://", 1);
    let mut request = format!("{origin}/api{path}/terminal").into_client_request()?;
    request
        .headers_mut()
        .insert("origin", session.origin.parse()?);
    request
        .headers_mut()
        .insert("cookie", session.cookie.parse()?);
    let (mut socket, _) = timeout(
        Duration::from_secs(15),
        tokio_tungstenite::connect_async(request),
    )
    .await??;
    enable_raw_mode()?;
    let _raw = RawMode;
    let (input, mut incoming) = mpsc::channel(8);
    std::thread::spawn(move || {
        let mut stdin = io::stdin().lock();
        let mut buffer = [0; 4096];
        while let Ok(count) = stdin.read(&mut buffer) {
            if count == 0 || input.blocking_send(buffer[..count].to_vec()).is_err() {
                break;
            }
        }
    });

    let mut dimensions = interval(Duration::from_millis(250));
    let mut last_size = None;
    loop {
        tokio::select! {
            _ = dimensions.tick() => {
                if let Ok((cols, rows)) = size() {
                    let value = (cols.clamp(1,512), rows.clamp(1,512));
                    if last_size != Some(value) {
                        let (cols, rows) = value;
                        socket.send(Message::Text(serde_json::json!({"cols":cols,"rows":rows}).to_string().into())).await?;
                        last_size = Some(value);
                    }
                }
            },
            frame = socket.next() => match frame {
                Some(Ok(Message::Binary(bytes))) => {
                    let mut stdout = io::stdout().lock();
                    stdout.write_all(&bytes)?;
                    stdout.flush()?;
                },
                Some(Ok(Message::Close(Some(frame)))) if frame.code != CloseCode::Normal => {
                    return Err(format!("Terminal closed: {}", frame.reason).into());
                }
                Some(Ok(Message::Close(_))) | None => return Ok(()),
                Some(Err(error)) => return Err(error.into()),
                _ => {},
            },
            bytes = incoming.recv() => {
                let Some(mut bytes) = bytes else { break; };
                let detach = bytes.iter().position(|&byte| byte == 29);
                if let Some(index) = detach { bytes.truncate(index); }
                if !bytes.is_empty() {
                    socket.send(Message::Binary(bytes.into())).await?;
                }
                if detach.is_some() { break; }
            }
        }
    }
    let _ = timeout(Duration::from_secs(2), socket.close(None)).await;
    Ok(())
}
