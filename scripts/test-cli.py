"""Exercise the compiled Kunemi CLI against the PostgreSQL-backed demo server."""

import fcntl
import http.client
import json
import os
from pathlib import Path
import pty
import re
import select
import struct
import subprocess
import tempfile
import termios
import time
import uuid

server_binary = os.environ.get("RELEASE_BINARY", "target/release/kunemi_cloud_sandboxes")
cli = os.environ.get("KUNEMI_CLI_BINARY", "target/release/kunemi")
assert os.environ.get("DATABASE_URL"), "Set DATABASE_URL to a disposable demo database"


def read_until(fd, expected, timeout=10):
    output = bytearray()
    deadline = time.monotonic() + timeout
    while expected not in output and time.monotonic() < deadline:
        ready, _, _ = select.select([fd], [], [], max(0, deadline - time.monotonic()))
        if not ready:
            break
        try:
            chunk = os.read(fd, 4096)
        except OSError:
            break
        if not chunk:
            break
        output.extend(chunk)
    assert expected in output, bytes(output)
    return bytes(output)


def api(port, method, path, headers=None, body=None):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        connection.request(method, path, body, headers or {})
        response = connection.getresponse()
        return response.status, response.read()
    finally:
        connection.close()


with tempfile.TemporaryDirectory() as directory:
    session = Path(directory) / "session.json"

    def kunemi(*args, stdin=None, check=True):
        return subprocess.run(
            [cli, *args], text=True, input=stdin, capture_output=True,
            env=os.environ | {"KUNEMI_SESSION_FILE": str(session)}, timeout=15, check=check,
        )

    def attach(sandbox, action):
        master, slave = pty.openpty()
        try:
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
            with subprocess.Popen(
                [cli, "attach", sandbox], stdin=slave, stdout=slave, stderr=slave,
                env=os.environ | {"KUNEMI_SESSION_FILE": str(session)},
            ) as client:
                os.close(slave)
                slave = None
                try:
                    read_until(master, b"demo terminal")
                    action(master, client)
                finally:
                    if client.poll() is None:
                        client.kill()
        finally:
            os.close(master)
            if slave is not None:
                os.close(slave)

    origin = "http://127.0.0.1:3127"
    with subprocess.Popen(
        [server_binary], stdout=subprocess.PIPE,
        env=os.environ | {
            "APP_MODE": "demo", "APP_SERVE_WEB": "false",
            "APP_BIND": "127.0.0.1:3127", "APP_ORIGIN": origin,
        },
    ) as server:
        try:
            read_until(server.stdout.fileno(), b"listening on 127.0.0.1:3127")
            email = f"cli-{uuid.uuid4().hex}@example.test"
            password = "local-cli-contract-password"
            status, result = api(
                3127, "POST", "/api/register",
                {"Origin": origin, "Content-Type": "application/json"},
                json.dumps({"email": email, "password": password}),
            )
            assert status == 200, result
            kunemi("login", "--url", origin, "--email", email, "--password-stdin", stdin=password)
            assert session.stat().st_mode & 0o777 == 0o600
            profiles = kunemi("profiles").stdout
            assert "opencode\tOpenCode" in profiles
            assert "antigravity\tAntigravity" in profiles
            cookie = json.loads(session.read_text())["cookie"]
            assert kunemi("launch", "CLI smoke", "--profile", "opencode", check=False).returncode == 1
            status, result = api(
                3127, "PUT", "/api/secrets",
                {"Origin": origin, "Content-Type": "application/json", "Cookie": cookie},
                json.dumps({"name": "OPENAI_API_KEY", "value": "sk-cli-smoke-test-key"}),
            )
            assert status == 200, result
            sandbox = kunemi("launch", "CLI smoke", "--profile", "opencode").stdout.strip()
            assert re.fullmatch(r"cloud-[a-f0-9]{24}", sandbox)
            assert "ready\topencode\tCLI smoke" in kunemi("list").stdout
            handshake = {
                "Connection": "Upgrade",
                "Upgrade": "websocket",
                "Sec-WebSocket-Version": "13",
                "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
            }
            terminal_path = f"/api/sandboxes/{sandbox}/terminal"
            assert api(3127, "GET", terminal_path, handshake | {"Origin": origin})[0] == 401
            assert api(
                3127, "GET", terminal_path,
                handshake | {"Origin": "https://elsewhere.example", "Cookie": cookie},
            )[0] == 403

            def check_and_detach(master, client):
                os.write(master, b"pwd\r")
                read_until(master, b"/sandbox")
                os.write(master, b"\x1d")
                assert client.wait(timeout=5) == 0

            def revoke_while_attached(master, client):
                kunemi("logout")
                read_until(master, b"Terminal access ended")
                assert client.wait(timeout=5) == 1

            attach(sandbox, check_and_detach)
            kunemi("stop", sandbox)
            assert "stopped\topencode\tCLI smoke" in kunemi("list").stdout
            attach(sandbox, revoke_while_attached)
            assert not session.exists()
            assert kunemi("list", check=False).returncode == 1

            kunemi("login", "--url", origin, "--email", email, "--password-stdin", stdin=password)
            kunemi("delete", sandbox)
            assert kunemi("list").stdout.strip() == "No sandboxes"
            kunemi("logout")
            print("Kunemi CLI sign-in, launch, attach, reconnect, revocation, and deletion passed")
        finally:
            server.terminate()
