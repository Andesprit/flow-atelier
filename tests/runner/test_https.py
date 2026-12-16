import asyncio
import getpass
import io
import json
import shutil
import socket
import ssl
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from typer.testing import CliRunner

from flow_atelier.cli import app
from flow_atelier.schemas.runner import ENDPOINTS, Pair, Record, Records
from flow_atelier.services.runner.client import Client
from flow_atelier.services.runner.local import Local
from flow_atelier.services.runner.setup import read_pairing_code
from flow_atelier.services.runner.worker import Worker
from tests.runner.plane import Plane
from tests.runner.test_registration import recipe, step


def test_interactive_and_piped_pairing_read_one_secret_without_echo(monkeypatch, capsys):
    stream = io.StringIO("  from-pipe\r\nnext answer\n")
    monkeypatch.setattr(sys, "stdin", stream)
    monkeypatch.setattr(getpass, "getpass", lambda _: "from-terminal")
    assert read_pairing_code() == "from-pipe"
    assert stream.readline() == "next answer\n"
    with pytest.raises(ValueError, match="pairing code"):
        read_pairing_code()
    monkeypatch.setattr(stream, "isatty", lambda: True)
    assert read_pairing_code() == "from-terminal"
    assert capsys.readouterr() == ("", "")


def test_https_cli_pairs_polls_without_inbound_socket(tmp_path, monkeypatch):
    openssl = shutil.which("openssl")
    if not openssl:
        pytest.skip("local TLS fixture needs openssl")
    cert, key = tmp_path / "cert", tmp_path / "key"
    subprocess.run([openssl, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
                    "-addext", "basicConstraints=critical,CA:TRUE",
                    "-addext", "keyUsage=critical,keyCertSign,digitalSignature,keyEncipherment",
                    "-keyout", str(key), "-out", str(cert)], check=True, capture_output=True)
    plane = Plane()
    redirect = False

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            route = self.path.removeprefix("/runner/v1/")
            if redirect:
                self.send_response(307)
                self.send_header("Location", "https://different.invalid/")
                self.end_headers()
                return
            assert self.path == "/runner/v1/" + route
            request = ENDPOINTS[route][0].model_validate_json(
                self.rfile.read(int(self.headers["Content-Length"])))
            token = self.headers["Authorization"].removeprefix("Bearer ")
            try:
                reply = plane.post(route, request, token)
            except PermissionError:
                self.send_error(403)
                return
            body = reply.model_dump(mode="json")
            if route == "pair":
                body["token"] = reply.token.get_secret_value()
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps(body).encode())

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert, key)
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            # Windows asyncio uses a private loopback socketpair for its wakeup pipe.
            pair_scope = threading.local()
            socketpair, bind = socket.socketpair, socket.socket.bind

            def local_pair(*args, **kwargs):
                pair_scope.active = True
                try:
                    return socketpair(*args, **kwargs)
                finally:
                    pair_scope.active = False

            def no_listen(sock, address):
                if getattr(pair_scope, "active", False):
                    return bind(sock, address)
                pytest.fail("runner tried to listen")

            monkeypatch.setattr(socket, "socketpair", local_pair)
            monkeypatch.setattr(socket.socket, "bind", no_listen)
            origin = f"https://localhost:{server.server_port}"
            monkeypatch.setattr(ssl, "_create_default_https_context", ssl._create_unverified_context)
            client = Client(origin, tmp_path / "user/runner")
            with pytest.raises(ssl.SSLCertVerificationError):
                client.post("pair", Pair(), "unused")
            monkeypatch.setenv("SSL_CERT_FILE", str(cert))
            monkeypatch.setenv("ATELIER_GLOBAL_ATELIER_DIR", str(tmp_path / "user"))
            token = plane.invite("one")
            cli = CliRunner()
            # On Windows getpass reads the console even with piped input.
            # A real one-file executable cannot rely on a terminal in CI.
            monkeypatch.setattr(getpass, "getpass", lambda *_: pytest.fail("read from console"))
            empty = cli.invoke(app, ["runner", "pair", origin], input="\n")
            assert empty.exit_code != 0 and "pairing code" in empty.output.lower()
            result = cli.invoke(app, ["runner", "pair", origin], input=token + "\n")
            assert result.exit_code == 0, result.exception
            assert token not in result.output
            result = cli.invoke(app, ["runner", "expose", str(tmp_path), "Manuals"])
            assert result.exit_code == 0, result.exception
            fid = result.output.strip()
            local = Local(tmp_path / "user")
            local.poll(client)
            rid = local.identity()["id"]
            assert plane.view("one")[0]["folders"][0]["id"] == fid
            directory = recipe(tmp_path, "catalog", [step("tool:bash", 'bash "{{conduit_dir}}/helper"')])
            (directory / "helper").write_text("echo ok > marker")
            approved = cli.invoke(app, ["runner", "approve", fid, "catalog", "--yes"])
            assert approved.exit_code == 0, approved.exception
            jid = plane.enqueue("one", {rid: fid}, "catalog")

            async def finish_job():
                worker = Worker(local, client)
                await worker.tick()
                await worker.active
                await worker.tick()

            asyncio.run(finish_job())
            assert plane.job_view("one", jid) == "completed"
            assert (tmp_path / "marker").read_text() == "ok\n"
            assert plane.records_for("one", rid)[-1]["status"] == "completed"
            monkeypatch.setenv("WIRE_CANARY", "privateWireName")
            raw = Record(sequence=4, job=jid, folder=fid, kind="log",
                         status="completed", task="privateWireName")
            client.post("records", Records(records=[raw]), local.identity()["token"])
            assert "privateWireName" not in json.dumps(plane.traffic)
            redirect = True
            with pytest.raises(ValueError, match="307"):
                local.poll(client)
            redirect = False
            plane.revoke("one")
            with pytest.raises(PermissionError):
                local.poll(client)
        finally:
            server.shutdown()
            thread.join()
