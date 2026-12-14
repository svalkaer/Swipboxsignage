"""SwipBox Digital Signage backend: one container, SQLite in /data."""
import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

import widgets

DATA = Path(os.environ.get("DATA_DIR", "/data"))
MEDIA = DATA / "media"
STATIC = Path(__file__).parent / "static"
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "")
COOKIE_SECURE = os.environ.get("COOKIE_SECURE", "false").lower() == "true"
PAIR_TTL = 900  # pairing codes live 15 minutes
GRID = 12  # layouts are a 12x12 grid on a 1920x1080 canvas
MEDIA_EXT = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".mp4", ".webm"}  # no SVG: it can carry script
MEDIA_MAX = 500 * 1024 * 1024

SCHEMA = """
create table if not exists layouts(id integer primary key, name text not null, tiles text not null default '[]');
create table if not exists playlists(id integer primary key, name text not null, items text not null default '[]');
create table if not exists screens(id integer primary key, name text not null, playlist_id integer,
                                   token_hash text unique, last_seen real);
create table if not exists pairings(nonce text primary key, code text unique, created real, token text);
"""


def _con():
    con = sqlite3.connect(DATA / "signage.db", isolation_level=None)
    con.row_factory = sqlite3.Row
    return con


def q(sql, *args):
    con = _con()
    try:
        return [dict(r) for r in con.execute(sql, args)]
    finally:
        con.close()


def x(sql, *args):
    con = _con()
    try:
        return con.execute(sql, args)
    finally:
        con.close()


def sha(s):
    return hashlib.sha256(s.encode()).hexdigest()


MEDIA.mkdir(parents=True, exist_ok=True)
_c = _con()
_c.executescript(SCHEMA)
if "background" not in {r[1] for r in _c.execute("pragma table_info(layouts)")}:  # migrate pre-background DBs
    _c.execute("alter table layouts add column background text not null default '{}'")
_c.close()

app = FastAPI(title="SwipBox Digital Signage", docs_url=None, redoc_url=None)


@app.middleware("http")
async def revalidate(request: Request, call_next):
    # pages and scripts must pick up updates at once; media names are unique so they may cache
    response = await call_next(request)
    if not request.url.path.startswith("/media/"):
        response.headers.setdefault("Cache-Control", "no-cache")
    return response

# ---------- auth ----------
SESSIONS = set()  # shortcut: in-memory admin sessions, lost on restart; replace with Entra ID OIDC in phase 2


def admin(request: Request):
    if request.cookies.get("sid") not in SESSIONS:
        raise HTTPException(401)


def player(request: Request):
    tok = request.headers.get("authorization", "").removeprefix("Bearer ").strip()
    rows = q("select * from screens where token_hash=?", sha(tok)) if tok else []
    if not rows:
        raise HTTPException(401)
    x("update screens set last_seen=? where id=?", time.time(), rows[0]["id"])
    return rows[0]


class Login(BaseModel):
    password: str


@app.post("/api/login")
def login(body: Login, response: Response):
    if not ADMIN_PASSWORD or not hmac.compare_digest(body.password.encode(), ADMIN_PASSWORD.encode()):
        time.sleep(1)  # slow down guessing
        raise HTTPException(401, "Wrong password" if ADMIN_PASSWORD else "ADMIN_PASSWORD is not set")
    sid = secrets.token_urlsafe(32)
    SESSIONS.add(sid)
    response.set_cookie("sid", sid, httponly=True, samesite="strict", secure=COOKIE_SECURE)
    return {"ok": True}


@app.post("/api/logout")
def logout(request: Request, response: Response):
    SESSIONS.discard(request.cookies.get("sid"))
    response.delete_cookie("sid")
    return {"ok": True}


# ---------- pairing ----------
@app.post("/api/pair")
def pair_request():
    x("delete from pairings where created<?", time.time() - PAIR_TTL)
    nonce = secrets.token_urlsafe(24)
    for _ in range(10):
        code = f"{secrets.randbelow(10**6):06d}"
        try:
            x("insert into pairings(nonce,code,created) values(?,?,?)", nonce, code, time.time())
            return {"nonce": nonce, "code": code}
        except sqlite3.IntegrityError:
            continue
    raise HTTPException(503)


@app.get("/api/pair/{nonce}")
def pair_status(nonce: str):
    rows = q("select token from pairings where nonce=? and created>?", nonce, time.time() - PAIR_TTL)
    if not rows:
        raise HTTPException(404)
    if not rows[0]["token"]:
        return {"token": None}
    x("delete from pairings where nonce=?", nonce)  # token is handed out exactly once
    return {"token": rows[0]["token"]}


# ---------- models ----------
class Tile(BaseModel):
    id: str = Field(min_length=1, max_length=40)
    widget: str
    x: int = Field(ge=0, lt=GRID)
    y: int = Field(ge=0, lt=GRID)
    w: int = Field(ge=1, le=GRID)
    h: int = Field(ge=1, le=GRID)
    config: dict = {}

    @field_validator("widget")
    @classmethod
    def known_widget(cls, v):
        if v not in widgets.WIDGETS:
            raise ValueError(f"unknown widget {v}")
        return v


class Background(BaseModel):
    url: str = Field("", max_length=500, pattern=r"^(|/media/[\w.-]+|https?://\S+)$")
    fit: Literal["cover", "contain"] = "cover"
    opacity: int = Field(100, ge=0, le=100)
    blur: int = Field(0, ge=0, le=20)
    color: str = Field("#0e1621", pattern=r"^#[0-9a-fA-F]{6}$")
    tile_opacity: int = Field(100, ge=0, le=100)


class Layout(BaseModel):
    name: str = Field(min_length=1)
    tiles: list[Tile] = []
    background: Background = Background()


class PlaylistItem(BaseModel):
    layout_id: int
    seconds: int = Field(ge=5, le=86400)


class Playlist(BaseModel):
    name: str = Field(min_length=1)
    items: list[PlaylistItem] = []


class Claim(BaseModel):
    code: str
    name: str = Field(min_length=1)
    playlist_id: int | None = None


class ScreenUpdate(BaseModel):
    name: str = Field(min_length=1)
    playlist_id: int | None = None


# ---------- admin CRUD: layouts + playlists ----------
def crud(table, model, *fields):  # fields = JSON columns
    cols = ",".join(fields)
    sets = ", ".join(f"{f}=?" for f in fields)

    def load(r):
        return {**r, **{f: json.loads(r[f]) for f in fields}}

    def values(d):
        return [json.dumps(d[f]) for f in fields]

    @app.get(f"/api/admin/{table}", dependencies=[Depends(admin)], name=f"list_{table}")
    def list_():
        return [load(r) for r in q(f"select * from {table} order by name")]

    @app.get(f"/api/admin/{table}/{{id}}", dependencies=[Depends(admin)], name=f"get_{table}")
    def get(id: int):
        rows = q(f"select * from {table} where id=?", id)
        if not rows:
            raise HTTPException(404)
        return load(rows[0])

    @app.post(f"/api/admin/{table}", dependencies=[Depends(admin)], name=f"create_{table}")
    def create(body: model):
        d = body.model_dump()
        return {"id": x(f"insert into {table}(name,{cols}) values(?{',?' * len(fields)})", d["name"], *values(d)).lastrowid}

    @app.put(f"/api/admin/{table}/{{id}}", dependencies=[Depends(admin)], name=f"update_{table}")
    def update(id: int, body: model):
        d = body.model_dump()
        if x(f"update {table} set name=?, {sets} where id=?", d["name"], *values(d), id).rowcount != 1:
            raise HTTPException(404)
        return {"id": id}

    @app.delete(f"/api/admin/{table}/{{id}}", dependencies=[Depends(admin)], name=f"delete_{table}")
    def delete(id: int):
        x(f"delete from {table} where id=?", id)
        return {"ok": True}


crud("layouts", Layout, "tiles", "background")
crud("playlists", Playlist, "items")


@app.get("/api/admin/widgets", dependencies=[Depends(admin)])
def widget_registry():
    return {"grid": GRID, "widgets": widgets.public_registry()}


# ---------- admin: screens ----------
@app.get("/api/admin/screens", dependencies=[Depends(admin)])
def list_screens():
    return q("select id,name,playlist_id,last_seen from screens order by name")


@app.post("/api/admin/screens", dependencies=[Depends(admin)])
def claim_screen(body: Claim):
    tok = secrets.token_urlsafe(32)
    cur = x("update pairings set token=? where code=? and token is null and created>?",
            tok, body.code.strip(), time.time() - PAIR_TTL)
    if cur.rowcount != 1:
        raise HTTPException(404, "Unknown or expired pairing code")
    sid = x("insert into screens(name,playlist_id,token_hash) values(?,?,?)",
            body.name, body.playlist_id, sha(tok)).lastrowid
    return {"id": sid}


@app.put("/api/admin/screens/{id}", dependencies=[Depends(admin)])
def update_screen(id: int, body: ScreenUpdate):
    x("update screens set name=?, playlist_id=? where id=?", body.name, body.playlist_id, id)
    return {"id": id}


@app.delete("/api/admin/screens/{id}", dependencies=[Depends(admin)])
def revoke_screen(id: int):
    x("delete from screens where id=?", id)  # the player's token stops working at its next poll
    return {"ok": True}


# ---------- admin: media ----------
@app.get("/api/admin/media", dependencies=[Depends(admin)])
def list_media():
    return [{"name": p.name, "url": f"/media/{p.name}", "size": p.stat().st_size}
            for p in sorted(MEDIA.iterdir(), key=lambda p: -p.stat().st_mtime) if p.is_file()]


@app.post("/api/admin/media", dependencies=[Depends(admin)])
def upload_media(file: UploadFile):
    ext = Path(file.filename or "").suffix.lower()
    if ext not in MEDIA_EXT:
        raise HTTPException(400, f"Allowed: {', '.join(sorted(MEDIA_EXT))}")
    dest = MEDIA / f"{uuid.uuid4().hex[:12]}{ext}"
    size = 0
    with open(dest, "wb") as out:
        while chunk := file.file.read(1 << 20):
            size += len(chunk)
            if size > MEDIA_MAX:
                out.close()
                dest.unlink()
                raise HTTPException(413, "File too large")
            out.write(chunk)
    return {"url": f"/media/{dest.name}"}


@app.delete("/api/admin/media/{name}", dependencies=[Depends(admin)])
def delete_media(name: str):
    p = (MEDIA / name).resolve()
    if p.parent != MEDIA.resolve():
        raise HTTPException(400)
    p.unlink(missing_ok=True)
    return {"ok": True}


# ---------- player ----------
def playlist_payload(playlist_id):
    rows = q("select items from playlists where id=?", playlist_id) if playlist_id else []
    items = json.loads(rows[0]["items"]) if rows else []
    layouts = {r["id"]: {"id": r["id"], "tiles": json.loads(r["tiles"]), "background": json.loads(r["background"])}
               for r in q("select id,tiles,background from layouts")}
    return [{"seconds": i["seconds"], "layout": layouts[i["layout_id"]]}
            for i in items if i["layout_id"] in layouts]


@app.get("/api/player/config")
def player_config(screen=Depends(player)):
    items = playlist_payload(screen["playlist_id"])
    body = {"name": screen["name"], "grid": GRID, "items": items}
    body["version"] = sha(json.dumps(body, sort_keys=True))[:16]
    return body


async def tile_data(layout_id, tile_id):
    rows = q("select tiles from layouts where id=?", layout_id)
    tile = next((t for t in json.loads(rows[0]["tiles"]) if t["id"] == tile_id), None) if rows else None
    if not tile:
        raise HTTPException(404)
    if "fetch" not in widgets.WIDGETS[tile["widget"]]:
        return {}
    try:
        return await widgets.cached(tile["widget"], tile["config"])
    except Exception as e:
        raise HTTPException(502, f"{tile['widget']} data unavailable: {e}")


@app.get("/api/player/tile/{layout_id}/{tile_id}")
async def player_tile(layout_id: int, tile_id: str, screen=Depends(player)):
    return await tile_data(layout_id, tile_id)


@app.get("/api/admin/tile/{layout_id}/{tile_id}", dependencies=[Depends(admin)])
async def admin_tile(layout_id: int, tile_id: str):
    return await tile_data(layout_id, tile_id)


# ---------- pages ----------
@app.get("/healthz")
def healthz():
    return {"ok": True}


@app.get("/")
def root():
    return RedirectResponse("/admin")


@app.get("/admin")
def admin_page():
    return FileResponse(STATIC / "admin.html")


@app.get("/player")
def player_page():
    return FileResponse(STATIC / "player.html")


@app.get("/sw.js")
def service_worker():
    # served from / so it can cache the player page and media
    return FileResponse(STATIC / "sw.js", media_type="application/javascript")


app.mount("/static", StaticFiles(directory=STATIC), name="static")
app.mount("/media", StaticFiles(directory=MEDIA), name="media")
