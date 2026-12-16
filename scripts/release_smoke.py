"""Exercise the installed artifact using an isolated project and no agent accounts."""

import json
import os
import re
import secrets
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import tomllib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]


def pair_artifact(sandbox, cli, env, version):
    """Verify the shipped CLI can open a TLS connection with a one-use invitation."""
    key, cert = sandbox / "key.pem", sandbox / "cert.pem"
    subprocess.run(
        [
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-days",
            "1",
            "-subj",
            "/CN=127.0.0.1",
            "-addext",
            "subjectAltName=IP:127.0.0.1",
            "-addext",
            "basicConstraints=critical,CA:TRUE",
            "-addext",
            "keyUsage=critical,keyCertSign,digitalSignature,keyEncipherment",
            "-keyout",
            str(key),
            "-out",
            str(cert),
        ],
        check=True,
        capture_output=True,
    )
    invitation, rid = secrets.token_urlsafe(32), secrets.token_hex(16)
    calls = []

    class Receiver(BaseHTTPRequestHandler):
        def do_POST(self):
            if (
                calls
                or self.path != "/runner/v1/pair"
                or self.headers.get("Authorization") != "Bearer " + invitation
                or self.headers.get("X-Atelier-Runner-Version") != version
                or self.headers.get("X-Atelier-Supports-Control") != "2"
                or self.rfile.read(int(self.headers["Content-Length"])) != b"{}"
            ):
                self.send_error(403)
                return
            calls.append(self.path)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps({"id": rid, "token": secrets.token_urlsafe(32)}).encode())

        def log_message(self, *_args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Receiver) as peer:
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert, key)
        peer.socket = tls.wrap_socket(peer.socket, server_side=True)
        env["SSL_CERT_FILE"] = str(cert)
        thread = threading.Thread(target=peer.serve_forever, daemon=True)
        thread.start()
        try:
            cli("runner", "pair", f"https://127.0.0.1:{peer.server_port}", stdin=invitation + "\n")
            assert calls == ["/runner/v1/pair"]
            assert cli("runner", "status").startswith(rid)
        finally:
            peer.shutdown()
            thread.join(timeout=5)
            del env["SSL_CERT_FILE"]


def smoke(executable: Path, sandbox: Path) -> None:
    project = sandbox / "real project"
    project.mkdir()
    home = sandbox / "home"
    home.mkdir()
    env = {
        name: value
        for name, value in os.environ.items()
        if name.upper() in {"PATH", "SYSTEMROOT", "COMSPEC", "PATHEXT", "TMP", "TEMP", "WINDIR"}
    }
    env.update(
        HOME=str(home),
        USERPROFILE=str(home),
        ATELIER_NO_UPDATE_CHECK="1",
        ATELIER_GLOBAL_ATELIER_DIR=str(home / ".atelier"),
        PYTHONUTF8="1",
        NO_COLOR="1",
        COLUMNS="180",
    )

    def cli(*args, fail=False, stdin=None):
        result = subprocess.run(
            [executable, *args],
            cwd=project,
            env=env,
            encoding="utf-8",
            capture_output=True,
            timeout=120,
            input=stdin or "",
            start_new_session=os.name != "nt",
        )
        if bool(result.returncode) != fail:
            raise RuntimeError(f"{args} failed expectations\n{result.stdout}\n{result.stderr}")
        print("OK", *args, flush=True)
        return result.stdout

    version = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]["version"]
    start = time.monotonic()
    assert cli("--version").strip() == f"flow-atelier {version}"
    cli("init")
    run = json.loads(cli("run", "hello", "--input", "name=world", "--json"))
    assert run["flow_id"].endswith("_hello")
    assert "hello world" in cli("outputs", "latest").lower()
    print(f"Version through first output in {time.monotonic() - start:.2f}s", flush=True)
    cli("status", run["flow_id"])
    demo = cli("demo")
    assert "simulated" in demo and "Passed on retry" in demo
    tutorial = (ROOT / "docs/first-workflow.md").read_text(encoding="utf-8")
    recipe = tutorial.split("<<'YAML'\nname: script-check\n", 1)[1].split("\nYAML", 1)[0]
    folder = project / ".atelier/conduits/script-check"
    folder.mkdir()
    (folder / "conduit.yaml").write_text("name: script-check\n" + recipe + "\n")
    script = project / "demo.sh"
    script.write_text("echo ok\n", newline="\n")
    cli("run", "script-check")
    script.write_text("if true; then\n", newline="\n")
    failed = json.loads(cli("run", "script-check", "--json", fail=True))["flow_id"]
    cli("diagnose", failed)
    script.write_text("echo fixed\n", newline="\n")
    counts = project / "preparation.log"
    cli("run", "--resume", failed)
    assert counts.read_text().splitlines() == ["prepared"] * 2
    cli("run", "--again", failed)
    assert counts.read_text().splitlines() == ["prepared"] * 3
    cli("migrate", "runs", "--dry-run")
    cli("runner", "project-check")
    assert "Eligible" in cli("runner", "check", "project-check")
    assert "service" in cli("runner", "--help")
    pair_artifact(sandbox, cli, env, version)
    # Serve the artifact itself. The source tree is never on the child's import path.
    with (sandbox / "server.log").open("w+", encoding="utf-8") as log:
        server = subprocess.Popen(
            [executable, "serve", "--port", "0", "--no-scheduler"],
            cwd=project,
            env=env,
            stdout=log,
            stderr=log,
            stdin=subprocess.DEVNULL,
        )
        try:
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                text = (sandbox / "server.log").read_text(encoding="utf-8", errors="replace")
                if match := re.search(r"http://127\.0\.0\.1:[0-9]+", text):
                    break
                if server.poll() is not None:
                    raise RuntimeError(text)
                time.sleep(0.1)
            else:
                raise TimeoutError(text)
            url = match[0]
            with urlopen(url, timeout=10) as response:
                html = response.read().decode()
            assert 'name="atelier-workspace"' in html
            assets = re.findall(r'(?:src|href)="(/assets/[^"]+\.(?:css|js))"', html)
            assert assets, html[:250]
            for asset in assets:
                with urlopen(url + asset, timeout=10) as response:
                    assert response.read() == (ROOT / "flow_atelier/dist" / asset[1:]).read_bytes()
            print("OK dashboard served", len(assets), "matching assets")
        finally:
            if os.name == "nt" and server.poll() is None:
                subprocess.run(["taskkill", "/PID", str(server.pid), "/T", "/F"], check=True)
            else:
                server.terminate()
            try:
                server.wait(timeout=10)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait(timeout=5)

    # Use the real packaged ACP client and a deterministic local peer, with no AI account.
    peer = ROOT / "tests/fixtures/fake_acp_agent.py"
    script = json.dumps({"turns": [{"chunks": ["local-protocol-", "verified"]}]})
    env["ATELIER_HARNESSES"] = json.dumps(
        {"offline-test": [sys.executable, "-I", str(peer), "--script", script]}
    )
    test = project / ".atelier/conduits/connect-test"
    test.mkdir()
    (test / "conduit.yaml").write_text(
        "name: connect-test\ndescription: Test a local response\n"
        "tasks:\n  - name: confirm\n    description: Receive both chunks\n"
        "    task: Return the sample answer\n    tool: harness:offline-test\n",
        encoding="utf-8",
    )
    run = json.loads(cli("run", "connect-test", "--json"))
    assert run["flow_id"].endswith("_connect-test")
    assert "local-protocol-verified" in cli("outputs", run["flow_id"])


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="atelier QA ") as temp:
        smoke(Path(sys.argv[1]).resolve(strict=True), Path(temp))
