"""A paired phone sees the sites that run on this computer, and nobody else does."""
import asyncio
import shutil
import socket
import subprocess
import sys
import threading
import time

import httpx
import pytest
import uvicorn
import websockets
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, RedirectResponse
from starlette.routing import Route, WebSocketRoute

from flow_atelier.services.api import sites
from flow_atelier.services.api.sites import running
from tests.test_api.test_phone import door, enter  # noqa: F401


async def tell(request: Request):
    answer = JSONResponse({"headers": dict(request.headers), "path": request.url.path,
                           "query": request.url.query, "body": (await request.body()).decode()})
    answer.set_cookie("mine", "1", domain="localhost")
    answer.set_cookie("atelier-phone", "stolen")
    answer.headers["X-Frame-Options"] = "DENY"
    return answer


async def move(request: Request):
    return RedirectResponse(f"http://localhost:{request.url.port}/after")


async def talk(socket):
    await socket.accept(subprotocol="hmr")
    while True:
        said = await socket.receive_text()
        await socket.send_text(f"{said} from {socket.headers['origin']}")


@pytest.fixture
def site():
    """A site that runs on this computer, on its own port."""
    server = uvicorn.Server(uvicorn.Config(Starlette(routes=[
        Route("/move", move), WebSocketRoute("/live", talk),
        Route("/{path:path}", tell, methods=["GET", "POST"])]), port=0, log_level="error"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    while not server.started:
        time.sleep(0.01)
    yield server.servers[0].sockets[0].getsockname()[1]
    server.should_exit = True
    thread.join(5)


@pytest.fixture
def visit(door, site, monkeypatch):  # noqa: F811
    """A paired phone's client for the site, let in already."""
    monkeypatch.setattr(sites, "FIRST_PORT", 18500)
    phone = enter(door)
    found = phone.post("/work/sites", json={"port": site}).json()
    client = httpx.Client(base_url=f"http://127.0.0.1:{found['port']}")
    client.key, client.phone = found["key"], phone
    return client


def test_a_phone_sees_a_site_as_this_computer_does(visit, site):
    # The key leaves the address at once.
    first = visit.get("/shop?a=1&atelier-site=" + visit.key)
    assert (first.status_code, first.headers["location"]) == (303, "/shop?a=1")
    here = f"http://127.0.0.1:{visit.base_url.port}"
    answer = visit.post("/shop?a=1", content="hello",
                        headers={"Origin": here, "Referer": f"{here}/shop", "Cookie":
                                 f"atelier-phone=x; theme=dark; atelier-site={visit.key}"})
    seen = answer.json()
    assert (seen["path"], seen["query"], seen["body"]) == ("/shop", "a=1", "hello")
    there = f"http://localhost:{site}"
    assert seen["headers"]["host"] == f"localhost:{site}"
    assert (seen["headers"]["origin"], seen["headers"]["referer"]) == (there, f"{there}/shop")
    # What lets a phone in is no business of the site.
    assert seen["headers"]["cookie"] == "theme=dark"
    assert answer.headers.get_list("set-cookie") == ["mine=1; Path=/; SameSite=lax"]
    assert "x-frame-options" not in answer.headers
    assert visit.get("/move").headers["location"] == f"{here}/after"


def test_a_site_gets_no_visit_without_a_key(door, visit):  # noqa: F811
    stranger = httpx.Client(base_url=visit.base_url)
    assert stranger.get("/").status_code == 401
    assert stranger.get("/?atelier-site=guess").status_code == 401
    assert visit.get("/", params={"atelier-site": visit.key}).status_code == 303
    assert visit.get("/").status_code == 200
    [device] = door.get("/phone").json()["devices"]
    door.delete(f"/phone/devices/{device['id']}")
    assert visit.get("/").status_code == 401


def test_a_live_connection_goes_both_ways_and_ends_with_the_pairing(door, visit):  # noqa: F811
    port = visit.base_url.port
    cookie = {"Cookie": f"atelier-site={visit.key}"}

    async def go():
        async with websockets.connect(
            f"ws://127.0.0.1:{port}/live", subprotocols=["hmr"], additional_headers=cookie,
            origin=f"http://127.0.0.1:{port}",
        ) as live:
            assert live.subprotocol == "hmr"
            await live.send("hi")
            said = await live.recv()
            [device] = (await asyncio.to_thread(door.get, "/phone")).json()["devices"]
            await asyncio.to_thread(door.delete, f"/phone/devices/{device['id']}")
            with pytest.raises(websockets.ConnectionClosed):
                await asyncio.wait_for(live.recv(), 5)
            return said

    assert asyncio.run(go()).startswith("hi from http://localhost:")

    async def other_page():
        async with websockets.connect(f"ws://127.0.0.1:{port}/live", additional_headers=cookie,
                                      origin="http://evil.example"):
            pass

    with pytest.raises(websockets.InvalidStatus):
        asyncio.run(other_page())


def test_a_site_that_is_not_there_yet_says_so(door, monkeypatch):  # noqa: F811
    monkeypatch.setattr(sites, "FIRST_PORT", 18500)
    phone = enter(door)
    with socket.create_server(("127.0.0.1", 0)) as free:
        port = free.getsockname()[1]
    found = phone.post("/work/sites", json={"port": port}).json()
    client = httpx.Client(base_url=f"http://127.0.0.1:{found['port']}",
                          cookies={"atelier-site": found["key"]})
    answer = client.get("/")
    assert answer.status_code == 502 and f"port {port}" in answer.text
    # Not Atelier itself, whose own port trusts everyone on this computer.
    for own in (door.port, found["port"]):
        assert phone.post("/work/sites", json={"port": own}).status_code == 422
    door.app.state.workspace.address = f"http://127.0.0.1:{port}"
    assert phone.post("/work/sites", json={"port": port}).status_code == 422
    assert door.post("/work/sites", json={"port": port}).status_code == 422
    # The page may show what is on the computer's other ports.
    policy = phone.get("/", headers={"Accept": "text/html"}).headers["content-security-policy"]
    assert "frame-src 'self' http://localhost:* http://127.0.0.1:* http://127.0.0.1:*;" in policy
    # Turning phone access off closes the sites too.
    door.put("/phone", json={"on": False})
    with pytest.raises(httpx.TransportError):
        client.get("/")


@pytest.mark.skipif(not shutil.which("lsof"), reason="needs lsof")
def test_lists_the_servers_started_in_a_folder(tmp_path):
    folder = tmp_path / "shop" / "front"
    folder.mkdir(parents=True)
    server = subprocess.Popen(
        [sys.executable, "-u", "-c", "import socket,time;s=socket.create_server(('127.0.0.1',0));"
         "print(s.getsockname()[1]);time.sleep(60)"], cwd=folder, stdout=subprocess.PIPE, text=True)
    try:
        port = int(server.stdout.readline())
        shop = str((tmp_path / "shop").resolve())
        [found] = [one for one in running([shop, str(tmp_path.resolve())]) if one["port"] == port]
        assert (found["folder"], found["space"]) == ("front", shop)
        assert running([str(tmp_path / "other")]) == []
    finally:
        server.kill()
        server.wait()
