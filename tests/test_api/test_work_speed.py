"""What makes the page fast: long flows in parts, long output on request, small files."""
import gzip
import time

import pytest

from flow_atelier.services.api import app as api
from tests.test_api.test_work import HOST, chat_view, new_chat, said, wait


@pytest.fixture
def long_chat(serve, project):
    """A chat of 100 turns with four items each."""
    client = serve(turns=[])
    chat = new_chat(client, project)
    session = client.app.state.workspace.agents[chat]
    for n in range(100):
        session._add("user", id=f"u{n}", text=f"message {n}", files=[], images=[])
        session._add("tool", id=f"t{n}", title="Read", tool="read", status="completed",
                     text="x" * (5000 if n % 2 else 10))
        session._add("assistant", id=f"a{n}", text="An answer")
        session._add("turn_end", id=f"u{n}-end", reason="end_turn", files=[], seconds=1,
                     before=None, after=None)
    return client, chat, session


def ids(view):
    return [item["id"] for item in view["items"]]


def test_a_long_flow_opens_at_its_end_and_gives_the_rest_in_parts(long_chat):
    client, chat, session = long_chat
    everything = [item["id"] for item in session.items]
    with client.websocket_connect("/ws/work", headers=HOST) as socket:
        def ask(**message):
            socket.send_json({"session": chat, **message})
            while (got := socket.receive_json())["type"] not in ("items", "earlier"):
                pass
            return got

        view = ask(type="watch")
        assert view["items"][0]["kind"] == "user" and 150 <= len(view["items"]) < 160
        assert view["earlier"] == 400 - len(view["items"])
        read = ids(view)
        assert view["before"] == everything[everything.index(read[0]) - 1]
        while view["earlier"]:
            was = read[0]
            view = ask(type="more", **{"from": was})
            assert view["type"] == "earlier" and view["to"] == was
            read = ids(view) + read
        assert read == everything and view["before"] is None

        # After a lost connection, the page gets again all it had.
        assert ids(ask(type="watch", **{"from": "u20"})) == everything[80:]
        # An item that is gone gives the end, and nothing comes before it.
        assert len(ask(type="watch", **{"from": "gone"})["items"]) < 160
        socket.send_json({"type": "more", "session": chat, "from": "gone"})
        assert ask(type="more", **{"from": "u1"})["to"] == "u1"
        # All of it back to an item that a person looked for.
        found = ask(type="more", **{"from": "u90", "to": "u5"})
        assert ids(found) == everything[20:360] and found["earlier"] == 20
        assert len(ask(type="more", **{"from": "u50", "to": "u60"})["items"]) < 160


def test_a_message_is_found_in_a_flow_wherever_it_is(long_chat):
    client, chat, session = long_chat
    session._add("assistant", id="deep", text="The WALRUS of a subagent", within="t1")
    session._add("user", id="report", text="A walrus, it says", files=[], images=[],
                 flows=[{"id": "x", "title": "x"}])
    session._add("assistant", id="last", text="long " * 20 + "the Walrus is here " + "and " * 60)

    def find(**q):
        return client.get(f"/work/chats/{chat}/find", params=q).json()

    (hit,) = find(q="walrus")
    assert (hit["id"], hit["mine"]) == ("last", False)
    assert hit["text"].startswith("…") and "the Walrus is here" in hit["text"] and hit["at"]
    assert [h["id"] for h in find(q="message 9")] == ["u9", *(f"u{n}" for n in range(90, 100))]
    # Without words, what the person wrote.
    assert [h["id"] for h in find()] == [f"u{n}" for n in range(100)]
    assert len(find(q="an answer")) == 100


def test_a_very_long_turn_is_cut_where_it_must_be(long_chat):
    client, chat, session = long_chat
    for n in range(1000):
        session._add("assistant", id=f"more{n}", text="On and on")
    view = chat_view(client, chat)
    assert len(view["items"]) == 150 and view["earlier"] == 1250


def test_long_output_and_pictures_come_when_asked_for(long_chat):
    client, chat, session = long_chat
    picture = [{"mime": "image/png", "data": "QUJD"}]
    session._add("user", id="seen", text="Look", files=[], images=picture)
    session._add("tool", id="edit/1", title="Edit", tool="edit", status="completed", text="",
                 patch="--- a\n+++ b\n@@ -1,2 +1,3 @@\n-old\n+new\n+more\n same\n" + " x\n" * 900)
    session._add("tool", id="now", title="Build", tool="execute", status="in_progress",
                 text="y" * 5000)
    view = {item["id"]: item for item in chat_view(client, chat)["items"]}
    assert "held" not in view["t98"] and view["t98"]["text"] == "x" * 10
    assert view["t99"]["held"] and "text" not in view["t99"]
    assert (view["edit/1"]["added"], view["edit/1"]["removed"]) == (2, 1)
    assert "patch" not in view["edit/1"]
    assert view["now"]["text"] == "y" * 5000  # Still being written, so on show.
    assert view["seen"]["held"] and view["seen"]["images"] == [{"mime": "image/png", "data": ""}]

    def read(id):
        return client.get(f"/work/chats/{chat}/item", params={"id": id})

    assert read("t99").json()["text"] == "x" * 5000
    assert read("edit/1").json()["patch"].startswith("--- a")
    assert read("seen").json()["images"] == picture
    assert read("nothing").status_code == 422
    # Leaving them out changed nothing that is kept.
    assert session.items[-3]["images"] == picture


def test_the_page_files_are_small_and_kept_by_the_browser(serve, tmp_path, monkeypatch):
    assets = tmp_path / "dist" / "assets"
    assets.mkdir(parents=True)
    (assets / "index-1.js").write_text("let answer = 42;\n" * 100)
    (assets / "font-1.woff2").write_bytes(b"font")
    (tmp_path / "dist" / "index.html").write_text("<head></head>")
    monkeypatch.setattr(api, "_STATIC_DIR", tmp_path / "dist")
    client = serve()
    with client.stream("GET", "/assets/index-1.js", headers={"Accept-Encoding": "gzip"}) as got:
        assert got.headers["content-encoding"] == "gzip"
        assert "javascript" in got.headers["content-type"]
        assert "immutable" in got.headers["cache-control"] and got.headers["vary"]
        assert gzip.decompress(b"".join(got.iter_raw())).startswith(b"let answer")
    plain = client.get("/assets/index-1.js", headers={"Accept-Encoding": "identity"})
    assert "content-encoding" not in plain.headers and plain.text.startswith("let answer")
    assert "immutable" in client.get("/assets/font-1.woff2").headers["cache-control"]
    missing = client.get("/assets/index-2.js")
    assert missing.status_code == 404 and missing.headers["cache-control"] == "no-store"


def test_a_resting_agent_starts_when_the_person_begins_to_write(serve, project):
    client = serve(turns=[{"chunks": ["ok"]}], resumed_turns=[{"chunks": ["again"]}],
                   reload="resume")
    chat = new_chat(client, project, "one")
    wait(client, chat)
    session = client.app.state.workspace.agents[chat]
    client.portal.call(session.rest)
    assert session._proc is None
    session.last_used -= 10_000
    with client.websocket_connect("/ws/work", headers=HOST) as socket:
        socket.send_json({"type": "writes", "session": "gone"})
        socket.send_json({"type": "writes", "session": chat})
        until = time.monotonic() + 10
        while session._proc is None or session.connecting:
            assert time.monotonic() < until
            time.sleep(0.02)
    # It is in use now, and nothing was said to it.
    assert time.monotonic() - session.last_used < 60
    assert said(chat_view(client, chat)) == ["ok"]
    process = session._proc.pid
    client.post(f"/work/chats/{chat}/messages", json={"text": "two"})
    assert said(wait(client, chat)) == ["ok", "again"] and session._proc.pid == process
