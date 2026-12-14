import os
import sys
import tempfile
from pathlib import Path

os.environ["DATA_DIR"] = tempfile.mkdtemp()
os.environ["ADMIN_PASSWORD"] = "test-pw"
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))

from fastapi.testclient import TestClient  # noqa: E402

import app as signage  # noqa: E402
import widgets  # noqa: E402

c = TestClient(signage.app)


def login():
    assert c.post("/api/login", json={"password": "test-pw"}).status_code == 200


def test_admin_requires_login():
    fresh = TestClient(signage.app)
    assert fresh.get("/api/admin/screens").status_code == 401
    signage.time.sleep = lambda s: None  # skip the anti-guessing delay in tests
    assert fresh.post("/api/login", json={"password": "nope"}).status_code == 401


def test_full_flow_pair_and_play():
    login()
    layout = {"name": "Support", "tiles": [
        {"id": "c1", "widget": "clock", "x": 0, "y": 0, "w": 4, "h": 3, "config": {}},
        {"id": "t1", "widget": "text", "x": 4, "y": 0, "w": 8, "h": 3, "config": {"text": "Hej"}},
    ]}
    lid = c.post("/api/admin/layouts", json=layout).json()["id"]
    pid = c.post("/api/admin/playlists", json={"name": "Main", "items": [{"layout_id": lid, "seconds": 30}]}).json()["id"]

    # player asks for a code, admin claims it, player collects its token once
    p = TestClient(signage.app).post("/api/pair").json()
    assert len(p["code"]) == 6
    assert c.get(f"/api/pair/{p['nonce']}").json() == {"token": None}
    assert c.post("/api/admin/screens", json={"code": p["code"], "name": "Support 1", "playlist_id": pid}).status_code == 200
    assert c.post("/api/admin/screens", json={"code": p["code"], "name": "dupe"}).status_code == 404  # single use
    token = c.get(f"/api/pair/{p['nonce']}").json()["token"]
    assert token and c.get(f"/api/pair/{p['nonce']}").status_code == 404

    player = TestClient(signage.app, headers={"Authorization": f"Bearer {token}"})
    cfg = player.get("/api/player/config").json()
    assert cfg["name"] == "Support 1" and cfg["items"][0]["layout"]["tiles"][1]["config"]["text"] == "Hej"
    assert player.get(f"/api/player/tile/{lid}/t1").json() == {}  # client-side widget: no server data

    # revoking stops the token
    sid = c.get("/api/admin/screens").json()[0]["id"]
    c.delete(f"/api/admin/screens/{sid}")
    assert player.get("/api/player/config").status_code == 401


def test_layout_validation():
    login()
    bad_widget = {"name": "x", "tiles": [{"id": "a", "widget": "nope", "x": 0, "y": 0, "w": 1, "h": 1}]}
    off_grid = {"name": "x", "tiles": [{"id": "a", "widget": "clock", "x": 12, "y": 0, "w": 1, "h": 1}]}
    assert c.post("/api/admin/layouts", json=bad_widget).status_code == 422
    assert c.post("/api/admin/layouts", json=off_grid).status_code == 422


def test_media_upload_rules():
    login()
    assert c.post("/api/admin/media", files={"file": ("x.svg", b"<svg/>")}).status_code == 400
    url = c.post("/api/admin/media", files={"file": ("a.png", b"\x89PNG")}).json()["url"]
    assert c.get(url).status_code == 200
    assert c.delete("/api/admin/media/..%2Fsignage.db").status_code in (400, 404)
    assert (Path(os.environ["DATA_DIR"]) / "signage.db").exists()


def test_parse_rss_and_atom():
    rss = b"<rss><channel><title>DR</title><item><title>A</title></item><item><title>B</title></item></channel></rss>"
    atom = b'<feed xmlns="http://www.w3.org/2005/Atom"><title>F</title><entry><title>X</title></entry></feed>'
    assert widgets.parse_feed(rss, 1) == {"title": "DR", "items": ["A"]}
    assert widgets.parse_feed(atom, 5) == {"title": "F", "items": ["X"]}


def test_cache_serves_stale_on_failure():
    import asyncio
    calls = {"n": 0}

    async def flaky(cfg):
        calls["n"] += 1
        if calls["n"] > 1:
            raise RuntimeError("down")
        return {"ok": 1}

    widgets.WIDGETS["flaky"] = {"label": "f", "schema": {}, "fetch": flaky, "ttl": 0}
    assert asyncio.run(widgets.cached("flaky", {})) == {"ok": 1}
    assert asyncio.run(widgets.cached("flaky", {})) == {"ok": 1}  # fetch failed, last good copy served


def test_layout_background():
    login()
    bg = {"url": "/media/abc123.jpg", "fit": "contain", "opacity": 40, "blur": 6, "color": "#112233", "tile_opacity": 70}
    lid = c.post("/api/admin/layouts", json={"name": "Bg", "tiles": [], "background": bg}).json()["id"]
    assert c.get(f"/api/admin/layouts/{lid}").json()["background"] == bg
    assert c.get(f"/api/admin/layouts/{lid}").status_code == 200
    # defaults when the editor sends no background; bad values are rejected
    plain = c.post("/api/admin/layouts", json={"name": "Plain", "tiles": []}).json()["id"]
    assert c.get(f"/api/admin/layouts/{plain}").json()["background"]["opacity"] == 100
    for bad in ({"url": "javascript:alert(1)"}, {"color": "red;x"}, {"opacity": 101}, {"blur": 99}):
        assert c.put(f"/api/admin/layouts/{lid}", json={"name": "Bg", "background": bad}).status_code == 422
    assert signage.playlist_payload(
        c.post("/api/admin/playlists", json={"name": "P", "items": [{"layout_id": lid, "seconds": 10}]}).json()["id"]
    )[0]["layout"]["background"]["blur"] == 6


def test_pages_revalidate_but_media_may_cache():
    assert c.get("/static/player.js").headers["cache-control"] == "no-cache"
    assert c.get("/player").headers["cache-control"] == "no-cache"
    login()
    url = c.post("/api/admin/media", files={"file": ("b.png", b"\x89PNG")}).json()["url"]
    assert "cache-control" not in c.get(url).headers


def test_panel_widgets_get_style_fields():
    reg = widgets.public_registry()
    for name in ("clock", "weather", "rss", "text"):
        assert {"background", "text_color", "opacity"} <= reg[name]["schema"].keys()
    assert reg["text"]["schema"]["background"]["default"] == "#1d2a3a"  # widget's own default wins
    assert "opacity" not in reg["media"]["schema"]  # full-bleed tiles have no panel
