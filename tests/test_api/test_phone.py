"""Phones pair with a one-time code, and get nothing without it."""
import asyncio
import json
import sys
import time

import httpx
import pytest
import websockets

from flow_atelier.services.api import phone as phones
from tests.test_api.test_work import chat_view, new_chat, said, wait

PAGE = {"Accept": "text/html"}


@pytest.fixture
def door(serve, project, monkeypatch):
    """Open the second port, and return a client that comes in through it."""
    monkeypatch.setattr(phones, "_run", lambda *command: "")
    monkeypatch.setattr(phones, "FIRST_PORT", 18470)
    here = serve(turns=[{"chunks": ["hello phone"]}])
    state = here.put("/phone", json={"on": True}).json()
    assert state["on"], state
    here.port = state["port"]
    here.address = f"http://127.0.0.1:{here.port}"
    return here


def enter(here, **more):
    """Pair a device and return its client."""
    device = httpx.Client(base_url=here.address)
    code = here.post("/phone/code").json()["code"]
    answer = device.post("/phone/pair", json={"code": code, "name": "iPhone", **more})
    assert answer.status_code == 200, answer.text
    return device


def test_a_stranger_gets_the_pairing_page_and_nothing_else(door):
    stranger = httpx.Client(base_url=door.address)
    page = stranger.get("/", headers=PAGE)
    assert "Pair this device" in page.text and "NONCE" not in page.text
    assert "atelier-workspace" not in page.text
    for path in ("/work/spaces", "/phone", "/assets/index.js", "/openapi.json", "/conduits"):
        assert stranger.get(path).status_code == 401, path
    assert stranger.post("/work/terminals", json={"space": "/"}).status_code == 401
    assert stranger.post("/mcp", json={}).status_code == 401
    assert stranger.get("/work/spaces", cookies={phones.COOKIE: "guess"}).status_code == 401
    # The main address still belongs to this computer alone.
    assert door.get("/work/spaces", headers={"Host": "192.168.1.5"}).status_code == 400


def test_a_code_pairs_one_device_once(door):
    code = door.post("/phone/code").json()["code"]
    typed = f"{code[:4]} {code[4:].lower()}"
    first, second = httpx.Client(base_url=door.address), httpx.Client(base_url=door.address)
    answer = first.post("/phone/pair", json={"code": typed, "name": "iPhone"})
    cookie = answer.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=lax" in cookie and "secure" not in cookie
    assert first.get("/work/spaces").status_code == 200
    assert "atelier-workspace" in first.get("/", headers=PAGE).text
    assert first.get("/pair", headers=PAGE).headers["location"] == "/#"
    assert second.post("/phone/pair", json={"code": code}).status_code == 403
    [device] = door.get("/phone").json()["devices"]
    assert (device["name"], device["connected"]) == ("iPhone", False)
    # Neither the file nor the page has the key itself.
    key = first.cookies[phones.COOKIE]
    saved = door.app.state.phone.path.read_text()
    assert key not in saved and "key" not in device


def test_wrong_and_old_codes_do_not_pair(door, monkeypatch):
    device = httpx.Client(base_url=door.address)
    code = door.post("/phone/code").json()["code"]
    for _ in range(phones.CODE_TRIES):
        assert device.post("/phone/pair", json={"code": "AAAAAAAA"}).status_code == 403
    assert device.post("/phone/pair", json={"code": code}).status_code == 403
    code = door.post("/phone/code").json()["code"]
    door.app.state.phone._code["until"] = time.time() - 1
    assert device.post("/phone/pair", json={"code": code}).status_code == 403
    for body in ("[]", "{}", "no", json.dumps({"code": "A" * 5000})):
        assert device.post("/phone/pair", content=body).status_code in (413, 422), body[:9]
    assert door.get("/phone").json()["devices"] == []


def test_a_paired_device_does_all_but_pair_others(door, project):
    device = enter(door)
    chat = new_chat(door, project, "Say hello")
    wait(door, chat)
    assert said(chat_view(door, chat)) == ["hello phone"]
    made = device.post("/work/terminals", json={"space": str(project)})
    assert made.status_code == (422 if sys.platform == "win32" else 200)  # It has none yet.
    for method, path, body in (("GET", "/phone", None), ("PUT", "/phone", {"on": False}),
                               ("POST", "/phone/code", None)):
        assert device.request(method, path, json=body).status_code == 403, path
    # Over the air, long answers are sent small.
    big = device.get("/openapi.json", headers={"Accept-Encoding": "gzip"})
    assert big.headers["content-encoding"] == "gzip" and big.json()["paths"]
    # Another page that is open on the phone may not use its cookie.
    evil = {"Origin": f"http://127.0.0.1:{door.port + 1}"}
    assert device.get("/work/spaces", headers=evil).status_code == 403
    assert device.get("/work/spaces", headers={"Origin": door.address}).status_code == 200


def test_the_page_may_reach_its_own_sockets(door):
    device = enter(door)
    policy = device.get("/", headers=PAGE).headers["content-security-policy"]
    assert f" ws://127.0.0.1:{door.port} wss://127.0.0.1:{door.port};" in policy
    policy = device.get("/", headers={**PAGE, "Host": "x; script-src *"}).headers[
        "content-security-policy"]
    assert "script-src *" not in policy


def test_unpairing_a_device_ends_what_it_has_open(door, project):
    device, other = enter(door), enter(door, name="iPad")

    async def follow():
        def connect(client):
            return websockets.connect(
                f"ws://127.0.0.1:{door.port}/ws/work",
                additional_headers={"Cookie": f"{phones.COOKIE}={client.cookies[phones.COOKIE]}"})

        async with connect(device) as first, connect(other) as second:
            assert json.loads(await first.recv())["type"] == "sessions"
            await second.recv()
            listed = {d["name"]: d for d in
                      (await asyncio.to_thread(door.get, "/phone")).json()["devices"]}
            assert listed["iPhone"]["connected"] and listed["iPad"]["connected"]
            await asyncio.to_thread(door.delete, f"/phone/devices/{listed['iPhone']['id']}")
            with pytest.raises(websockets.ConnectionClosed) as closed:
                async with asyncio.timeout(5):
                    while True:
                        await first.recv()
            assert closed.value.rcvd.code == 4401
            # The other one goes on.
            await second.ping()
        with pytest.raises(websockets.InvalidStatus):
            async with connect(device):
                pass

    asyncio.run(follow())
    assert device.get("/work/spaces").status_code == 401
    assert other.get("/work/spaces").status_code == 200


def test_devices_survive_a_restart_but_not_a_month_unused(door, serve):
    device = enter(door)
    port = door.port
    assert door.put("/phone", json={"on": False}).json()["on"] is False
    with pytest.raises(httpx.TransportError):
        device.get("/work/spaces")
    assert door.put("/phone", json={"on": True}).json()["port"] == port
    assert device.get("/work/spaces").status_code == 200
    phone = door.app.state.phone
    again = phones.Phone(phone.path)
    assert (again.on, again.port, len(again.devices)) == (True, port, 1)
    next(iter(phone.devices.values()))["seen"] -= phones.UNUSED_SECONDS + 1
    assert device.get("/work/spaces").status_code == 401
    assert door.get("/phone").json()["devices"] == []


def test_the_addresses_of_this_computer(monkeypatch):
    status = json.dumps({"Self": {"DNSName": "mac.tail1.ts.net."}})
    answers = {
        "status": status, "serve": "", "scutil": "Mac-of-Ann\n",
        "ifconfig": "inet 127.0.0.1\n inet 192.168.1.5 \n inet 100.101.2.3\n inet 169.254.1.1",
    }
    monkeypatch.setattr(phones, "_run", lambda *c: answers.get((*c, "")[1]) or answers.get(c[0], ""))
    monkeypatch.setattr(phones.shutil, "which", lambda name: name if name == "tailscale" else None)
    monkeypatch.setattr(phones.sys, "platform", "darwin")
    monkeypatch.setattr(phones.socket, "socket", lambda *_: (_ for _ in ()).throw(OSError()))
    found = phones.addresses(8470)
    assert [(a["url"], a["where"], a["secure"]) for a in found["addresses"]] == [
        ("http://mac.tail1.ts.net:8470", "tailscale", False),
        ("http://Mac-of-Ann.local:8470", "name", False),
        ("http://192.168.1.5:8470", "network", False),
        ("http://100.101.2.3:8470", "tailscale", False),
    ]
    answers["serve"] = '{"Web": {"x": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8470"}}}}}'
    assert phones.addresses(8470)["addresses"][0] == {
        "url": "https://mac.tail1.ts.net", "where": "tailscale", "secure": True}


def test_only_this_computer_says_whether_atelier_starts_at_login(door, monkeypatch, tmp_path):
    from flow_atelier.services import at_login
    from flow_atelier.services.scheduler.service import Launchd, ServiceError
    from tests.cli.test_schedule_service import FakeLaunchctl

    agent = Launchd(tmp_path, FakeLaunchctl(), uid=501, kind="server")
    monkeypatch.setattr(at_login, "login_service", lambda kind: agent)
    assert door.get("/phone/at-login").json() == {"supported": True, "on": False}
    assert door.put("/phone/at-login", json={"on": True}).json()["on"] is True
    assert agent.definition.exists()
    device = enter(door)
    assert device.get("/phone/at-login").status_code == 403
    assert device.put("/phone/at-login", json={"on": False}).status_code == 403
    assert door.put("/phone/at-login", json={"on": False}).json()["on"] is False

    def unsupported(kind):
        raise ServiceError("not here")

    monkeypatch.setattr(at_login, "login_service", unsupported)
    assert door.get("/phone/at-login").json() == {"supported": False, "on": False}
    refused = door.put("/phone/at-login", json={"on": True})
    assert (refused.status_code, refused.json()["detail"]) == (409, "not here")
