"""Pictures, videos and web pages open as they are, and a page can do nothing else."""
import base64
import re

import httpx
from acp.schema import ContentToolCallContent, ImageContentBlock, ToolCallStart

from tests.test_api.test_phone import door, enter  # noqa: F401
from tests.test_api.test_work import new_chat

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)


def raw(client, space, path, **headers):
    return client.get("/work/raw", params={"space": str(space), "path": str(path)}, headers=headers)


def test_a_picture_is_sent_once_and_a_video_in_parts(serve, project, tmp_path):
    client = serve()
    (project / "shot.png").write_bytes(PNG)
    (project / "clip.mp4").write_bytes(bytes(range(200)))
    first = raw(client, project, "shot.png")
    assert (first.content, first.headers["content-type"]) == (PNG, "image/png")
    assert first.headers["x-content-type-options"] == "nosniff"
    assert first.headers["cross-origin-resource-policy"] == "same-origin"
    assert raw(client, project, "shot.png", **{"If-None-Match": first.headers["etag"]}
               ).status_code == 304
    part = raw(client, project, "clip.mp4", Range="bytes=10-19")
    assert (part.status_code, part.content) == (206, bytes(range(10, 20)))
    # Agents keep their screenshots in other folders too.
    (tmp_path / "elsewhere.png").write_bytes(PNG)
    assert raw(client, project, tmp_path / "elsewhere.png").content == PNG


def test_only_what_a_browser_shows_is_sent_as_it_is(serve, project, tmp_path):
    client = serve()
    (project / "page.html").write_text("<script>alert(1)</script>")
    (project / "drawing.svg").write_text("<svg xmlns='http://www.w3.org/2000/svg'/>")
    (tmp_path / "keys.txt").write_text("secret")
    assert raw(client, project, "page.html").status_code == 422
    assert raw(client, project, tmp_path / "keys.txt").status_code == 422
    assert raw(client, project, "../elsewhere.png").status_code == 422
    assert raw(client, project, "gone.png").status_code == 404
    # A drawing can hold scripts. It runs none, also when it is opened by itself.
    rules = raw(client, project, "drawing.svg").headers["content-security-policy"]
    assert "default-src 'none'" in rules and rules.endswith("sandbox")


def preview(client, project, path="site/index.html"):
    answer = client.post("/work/preview", json={"space": str(project), "path": path})
    assert answer.status_code == 200, answer.text
    return answer.json()["address"]


def site(project):
    (project / "site").mkdir()
    (project / "site" / "index.html").write_text(
        "<!DOCTYPE html>\n<meta charset=utf-8><link rel=stylesheet href=../look.css>",
        newline="\n")
    (project / "look.css").write_text("p {}")
    (project / ".env").write_text("KEY=secret")
    (project / "data.json").write_text("{}")


def test_a_web_page_opens_in_a_sandbox_with_its_own_files(serve, project):
    client = serve()
    site(project)
    address = preview(client, project)
    page = client.get(address)
    assert page.headers["content-type"].startswith("text/html")
    # Its storage comes first, and the page stays in standards mode.
    assert re.match(r"<!DOCTYPE html><script>.*</script>\n<meta charset", page.text, re.DOTALL)
    rules = page.headers["content-security-policy"]
    assert rules.startswith("sandbox allow-scripts") and "allow-same-origin" not in rules
    root = address.removesuffix("site/index.html")
    # Its own files, and no other address of this server.
    [own] = re.findall(r"http://\S+", rules)
    assert own.endswith(root)
    assert own not in rules.split("connect-src")[1]
    # A page in a sandbox says that it comes from nowhere.
    look = client.get(root + "look.css", headers={"Origin": "null"})
    assert (look.text, look.headers["access-control-allow-origin"]) == ("p {}", "*")
    assert "access-control-allow-origin" not in page.headers
    for path in (".env", "data.json", ".git/config", "%2e%2e/elsewhere.png", "gone.css", ""):
        assert client.get(root + path).status_code == 404, path
    assert client.get("/work/page/guess/look.css").status_code == 404
    assert client.post(address, headers={"Origin": "null"}).status_code == 405
    assert client.get("/work/spaces", headers={"Origin": "null"}).status_code == 403
    refused = client.post("/work/preview", json={"space": str(project), "path": ".env"})
    assert refused.status_code == 422


def test_a_phone_opens_a_page_and_a_stranger_does_not(door, project):  # noqa: F811
    site(project)
    phone = enter(door)
    stranger = httpx.Client(base_url=door.address)
    address = preview(phone, project)
    look = address.replace("site/index.html", "look.css")
    # The page's own requests bring no cookie, only the key.
    assert stranger.get(look, headers={"Origin": "null"}).text == "p {}"
    assert stranger.get(look.replace(look.split("/")[3], "guess")).status_code == 401
    # A key made on this computer does not open the door.
    assert stranger.get(preview(door, project)).status_code == 401
    [device] = door.get("/phone").json()["devices"]
    door.delete(f"/phone/devices/{device['id']}")
    assert stranger.get(look).status_code == 401


def test_a_picture_from_a_step_is_kept_with_its_flow(serve, project):
    client = serve(turns=[{"chunks": ["ok"]}])
    chat = client.app.state.workspace.chat(new_chat(client, project))

    def step(name, data, mime="image/png"):
        block = ImageContentBlock(type="image", data=data, mime_type=mime)
        chat._tool(ToolCallStart(
            tool_call_id=name, title="Screenshot", kind="other", status="completed",
            session_update="tool_call",
            content=[ContentToolCallContent(type="content", content=block)]))
        return chat._items[f"tool-{name}"].get("pictures")

    [kept] = step("one", base64.b64encode(PNG).decode())
    assert step("two", base64.b64encode(PNG).decode()) == [kept]
    assert client.get(f"/work/kept/{kept['id']}/{kept['name']}").content == PNG
    assert step("three", "no picture") is None
    assert step("four", base64.b64encode(b"<html>").decode(), "text/html") is None
    assert client.get("/work/kept/guess/picture.png").status_code == 422
    folder = client.app.state.workspace.attached / kept["id"]
    assert folder.exists()
    client.delete(f"/work/chats/{chat.id}")
    assert not folder.exists()
