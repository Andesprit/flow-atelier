"""One computer shows the flows of another, and leads the browser there."""
import json
import socket
import sys
import threading
import time
from contextlib import contextmanager
from http import HTTPStatus
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi.testclient import TestClient
from websockets.datastructures import Headers
from websockets.http11 import Response
from websockets.sync.server import serve as listen

from flow_atelier.core.atelier import Atelier
from flow_atelier.core.settings import AtelierSettings
from flow_atelier.services.api import computers, phone
from flow_atelier.services.api.app import FastApiServer
from tests.test_api.test_phone import door, enter  # noqa: F401
from tests.test_api.test_work import new_chat, wait

PAGE = {"Accept": "text/html"}


@pytest.fixture
def desk(door, tmp_path, monkeypatch):  # noqa: F811
    """A second computer, beside the one with a door."""
    monkeypatch.setattr(computers, "AGAIN", (0.1,))
    settings = AtelierSettings(atelier_dir=tmp_path / "desk/.atelier",
                               global_atelier_dir=tmp_path / "desk/user")
    with TestClient(FastApiServer().create_app(Atelier(settings=settings)),
                    base_url="http://localhost", follow_redirects=False) as client:
        yield client


def code(door):  # noqa: F811
    return door.post("/phone/code").json()["code"]


def link(door, desk):  # noqa: F811
    answer = desk.post("/computers", json={"address": f"{door.address}/pair#{code(door)}"})
    assert answer.status_code == 200, answer.text
    return answer.json()


def news(page, fits, seconds=10):
    """Read what the page is told until the only computer fits."""
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        said = page.receive_json()
        if said["type"] == "computers" and any(map(fits, said["computers"])):
            return next(filter(fits, said["computers"]))
    raise AssertionError("it never came")


def test_the_flows_of_another_computer_show_up_and_change(door, desk, project):  # noqa: F811
    chat = new_chat(door, project, "Say hello")
    wait(door, chat)
    with desk.websocket_connect("ws://localhost/ws/work") as page:
        made = link(door, desk)
        assert made["name"] == phone.computer_name() and "key" not in made
        there = news(page, lambda one: one["flows"])
        [flow] = there["flows"]
        assert there["state"] == "open"
        assert (flow["id"], flow["space"], flow["state"]) == (chat, "project", "done")
        door.patch(f"/work/chats/{chat}", json={"title": "Greet"})
        news(page, lambda one: one["flows"] and one["flows"][0]["title"] == "Greet")
        door.patch(f"/work/chats/{chat}", json={"archived": True})
        news(page, lambda one: not one["flows"])
        # It says so when the other one goes away, and finds it again.
        assert door.put("/phone", json={"on": False}).status_code == 200
        news(page, lambda one: one["state"] == "away")
        door.put("/phone", json={"on": True})
        news(page, lambda one: one["state"] == "open")
        [device] = door.get("/phone").json()["devices"]
        assert device["connected"] and device["name"].startswith("Atelier on ")
        door.delete(f"/phone/devices/{device['id']}")
        news(page, lambda one: one["state"] == "refused")
    key = desk.app.state.computers.known[made["id"]]["key"]
    if sys.platform != "win32":
        assert desk.app.state.computers.path.stat().st_mode & 0o77 == 0
    assert key not in str(there)


def test_nothing_is_followed_while_no_page_looks(door, desk):  # noqa: F811
    link(door, desk)
    assert door.get("/phone").json()["devices"][0]["connected"] is False
    with desk.websocket_connect("ws://localhost/ws/work") as page:
        news(page, lambda one: one["state"] == "open")
    until = time.monotonic() + 5
    while door.get("/phone").json()["devices"][0]["connected"]:
        assert time.monotonic() < until
        time.sleep(0.05)


def test_the_browser_gets_in_with_a_pass_that_works_once(door, desk):  # noqa: F811
    id = link(door, desk)["id"]
    way = desk.get(f"/computers/{id}/open", params={"flow": "run:a/b"}).headers["location"]
    parts = urlsplit(way)
    assert f"{parts.scheme}://{parts.netloc}{parts.path}" == f"{door.address}/pair"
    assert parse_qs(parts.query) == {"to": ["/work/flow/run%3Aa%2Fb"]}
    ticket = {"pass": parts.fragment.removeprefix("pass=")}
    browser = httpx.Client(base_url=door.address)
    assert "Pair this device" in browser.get(way, headers=PAGE).text
    assert browser.post("/phone/pair", json=ticket).status_code == 200
    assert browser.get("/work/spaces").status_code == 200
    assert httpx.post(f"{door.address}/phone/pair", json=ticket).status_code == 403
    # The two are one device. A browser that is in already goes straight to the flow.
    assert len(door.get("/phone").json()["devices"]) == 1
    # The end of the address is empty, so that the browser does not keep the pass there.
    assert browser.get(way, headers=PAGE).headers["location"] == "/work/flow/run%3Aa%2Fb#"
    for to in ("//evil.example", "https://evil.example", "/work\\evil", "/phone"):
        assert browser.get("/pair", params={"to": to}).headers["location"] == "/#", to
    # Old, or of a device that was unpaired since.
    old = door.app.state.phone
    ticket = {"pass": old.new_pass("nobody")}
    assert httpx.post(f"{door.address}/phone/pair", json=ticket).status_code == 403
    assert httpx.post(f"{door.address}/phone/pair", json={"pass": "guess"}).status_code == 403


def test_a_computer_can_be_renamed_removed_and_paired_again(door, desk):  # noqa: F811
    first = link(door, desk)
    assert link(door, desk)["id"] == first["id"]
    assert len(door.get("/phone").json()["devices"]) == 1
    assert desk.put(f"/computers/{first['id']}", json={"name": "Attic"}).status_code == 204
    again = computers.Computers(desk.app.state.computers.path, desk.app.state.phone)
    assert [one["name"] for one in again.known.values()] == ["Attic"]
    assert desk.delete(f"/computers/{first['id']}").status_code == 204
    assert door.get("/phone").json()["devices"] == []
    assert desk.get(f"/computers/{first['id']}/open").status_code == 404


def test_what_is_wrong_is_said(door, desk):  # noqa: F811
    def add(address, code=""):
        answer = desk.post("/computers", json={"address": address, "code": code})
        return answer.status_code, answer.json()["detail"]

    assert add(door.address, "AAAAAAAA")[0] == 409
    assert "not right" in add(f"{door.address}/pair#{code(door)[:-1]}")[1]
    assert "no address" in add("ftp://x")[1] and "no address" in add("http://x:y")[1]
    assert "Nothing answers" in add("http://127.0.0.1:1", "AAAAAAAA")[1]
    # Its own address is no other computer.
    own = door.post("/computers", json={"address": f"{door.address}/pair#{code(door)}"})
    assert own.status_code == 409 and "this computer" in own.json()["detail"]
    assert door.get("/phone").json()["devices"] == []


def test_a_phone_sees_no_other_computers(door, desk):  # noqa: F811
    other = enter(door)
    id = link(door, desk)["id"]
    assert other.post("/computers", json={"address": "x"}).status_code == 403
    assert other.get(f"/computers/{id}/open").status_code == 403
    # Only a paired device can make a pass or leave.
    assert door.post("/phone/pass").status_code == 403
    assert httpx.post(f"{door.address}/phone/pass").status_code == 401
    assert other.delete("/phone/me").status_code == 204
    assert other.get("/work/spaces").status_code == 401


@contextmanager
def listening(talk, **more):
    with listen(talk, "127.0.0.1", 0, **more) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        yield server.socket.getsockname()[1]


@contextmanager
def stand_in(desk, talk, **more):  # noqa: F811
    """Put something else in the place of a computer that is known here."""
    with listening(talk, **more) as port:
        desk.app.state.computers.known["x"] = {
            "id": "x", "name": "Attic", "url": f"http://127.0.0.1:{port}", "key": "k"}
        with desk.websocket_connect("ws://localhost/ws/work") as page:
            yield page


def test_a_computer_that_speaks_another_way_breaks_nothing(desk):  # noqa: F811
    def talk(page):
        page.send(json.dumps({"type": "sessions", "sessions": [
            {"id": "a", "kind": "agent", "space": "C:\\Users\\ann\\shop", "title": {"new": 1},
             "state": "dreaming", "updated_at": "now", "created_at": float("nan"), "parent": 7},
            {"id": "b", "kind": "agent", "space": "/code/api", "title": "B", "state": "working",
             "updated_at": 5, "pinned": True},
            {"kind": "agent"}, {"id": "c", "kind": "hologram", "space": "/x"},
        ]}))
        page.send(json.dumps({"type": "weather", "is": "fine"}))
        page.recv()

    with stand_in(desk, talk) as page:
        there = news(page, lambda one: one["flows"])
        json.dumps(there, allow_nan=False)
        assert there["flows"] == [
            {"id": "b", "kind": "agent", "title": "B", "state": "working", "parent": None,
             "pinned": True, "created_at": None, "updated_at": 5, "space": "api"},
            {"id": "a", "kind": "agent", "title": "{'new': 1}", "state": "idle", "parent": "7",
             "pinned": False, "created_at": None, "updated_at": None, "space": "shop"}]


def test_a_computer_cannot_lead_this_one_elsewhere_or_fill_it(desk, monkeypatch):  # noqa: F811
    reached = []
    with listening(reached.append) as port:
        def lead(connection, request):
            return Response(HTTPStatus.FOUND, "Found",
                            Headers({"Location": f"ws://127.0.0.1:{port}/ws/work"}))

        with stand_in(desk, lambda page: None, process_request=lead) as page:
            news(page, lambda one: one["state"] == "away")
            time.sleep(0.3)
            assert not reached

    monkeypatch.setattr(computers, "MESSAGE_BYTES", 1000)
    flow = {"id": "a", "kind": "agent", "space": "/x", "title": "x" * 2000}
    with stand_in(desk, lambda page: page.send(json.dumps(
            {"type": "sessions", "sessions": [flow]}))) as page:
        assert news(page, lambda one: one["state"] == "away")["flows"] == []


def test_a_computer_that_was_there_is_looked_for_at_once(desk, monkeypatch):  # noqa: F811
    monkeypatch.setattr(computers, "AGAIN", (0.05, 60))
    times = []

    def talk(page):
        times.append(page)
        page.send(json.dumps({"type": "sessions", "sessions": []}))

        time.sleep(0.05)
        if len(times) < 4:
            page.socket.shutdown(socket.SHUT_RDWR)  # As when it falls asleep.
        else:
            page.recv()

    with stand_in(desk, talk):
        until = time.monotonic() + 5
        while len(times) < 4:
            assert time.monotonic() < until
            time.sleep(0.05)


@pytest.mark.parametrize(("given", "read"), [
    ("mac.local", ("http://mac.local:8470", "")),
    (" http://mac.local:8471/pair#ABCD2345 ", ("http://mac.local:8471", "ABCD2345")),
    ("https://mac.tail.ts.net/pair#ABCD2345", ("https://mac.tail.ts.net", "ABCD2345")),
    ("http://[fd00::1]:8470/", ("http://[fd00::1]:8470", "")),
])
def test_addresses(given, read):
    assert computers._read(given) == read
