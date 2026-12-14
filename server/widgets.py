"""Widget registry.

Adding a widget = one entry in WIDGETS (+ an optional async fetch for server-side data)
and one renderer in static/player.js. The admin UI builds the settings form from "schema".
Secrets (API tokens) belong in container env vars read by fetch(), never in tile config,
because tile config is sent to the screens.
"""
import json
import time
import xml.etree.ElementTree as ET

import httpx

UA = {"User-Agent": "SwipBox-Signage/1.0"}


async def _get(url, **params):
    async with httpx.AsyncClient(timeout=10, headers=UA, follow_redirects=True) as client:
        r = await client.get(url, params=params or None)
        r.raise_for_status()
        return r


async def fetch_weather(c):
    r = await _get(
        "https://api.open-meteo.com/v1/forecast",
        latitude=c["latitude"], longitude=c["longitude"],
        current="temperature_2m,weather_code,wind_speed_10m",
        daily="weather_code,temperature_2m_max,temperature_2m_min",
        timezone="auto", forecast_days=4, wind_speed_unit="ms",
    )
    j = r.json()
    return {"current": j["current"], "daily": j["daily"]}


def _local(tag):
    return tag.rsplit("}", 1)[-1]


def parse_feed(xml_bytes, limit):
    """RSS 2.0 and Atom: returns feed title and item titles."""
    root = ET.fromstring(xml_bytes)
    feed_title, items = "", []
    for el in root.iter():
        name = _local(el.tag)
        if name in ("item", "entry"):
            title = next((c.text for c in el if _local(c.tag) == "title"), None)
            if title and title.strip():
                items.append(title.strip())
        elif name == "title" and not feed_title and not items:
            feed_title = (el.text or "").strip()
    return {"title": feed_title, "items": items[: int(limit)]}


async def fetch_rss(c):
    r = await _get(c["url"])
    return parse_feed(r.content, c.get("limit", 8))


WIDGETS = {
    "clock": {
        "label": "Clock",
        "schema": {
            "timezone": {"type": "string", "default": "Europe/Copenhagen"},
            "locale": {"type": "string", "default": "da-DK"},
            "seconds": {"type": "bool", "default": False},
            "show_date": {"type": "bool", "default": True},
        },
    },
    "weather": {
        "label": "Weather (Open-Meteo)",
        "schema": {
            "title": {"type": "string", "default": "Sønderborg"},
            "latitude": {"type": "number", "default": 54.909},
            "longitude": {"type": "number", "default": 9.792},
        },
        "fetch": fetch_weather,
        "ttl": 900,
    },
    "rss": {
        "label": "RSS / Atom news",
        "schema": {
            "url": {"type": "string", "default": ""},
            "limit": {"type": "number", "default": 8},
            "mode": {"type": "select", "options": ["list", "ticker"], "default": "list"},
        },
        "fetch": fetch_rss,
        "ttl": 600,
    },
    "text": {
        "label": "Text",
        "schema": {
            "text": {"type": "text", "default": ""},
            "size": {"type": "number", "default": 48},
            "align": {"type": "select", "options": ["left", "center", "right"], "default": "center"},
            "background": {"type": "color", "default": "#1d2a3a"},
        },
    },
    "media": {
        "label": "Image / video",
        "schema": {
            "url": {"type": "string", "default": ""},
            "fit": {"type": "select", "options": ["cover", "contain"], "default": "cover"},
        },
    },
    "webpage": {
        "label": "Web page",
        "schema": {
            "url": {"type": "string", "default": ""},
            "refresh_minutes": {"type": "number", "default": 0},
        },
    },
}

# Panel styling shared by every widget that draws a panel (media and web page fill their tile instead).
# opacity None = follow the layout's tile opacity.
STYLE = {
    "background": {"type": "color", "default": "#16212e"},
    "text_color": {"type": "color", "default": "#f2f4f7"},
    "opacity": {"type": "percent", "default": None},
}
for _name in ("clock", "weather", "rss", "text"):
    WIDGETS[_name]["schema"] = {**WIDGETS[_name]["schema"],
                                **{k: v for k, v in STYLE.items() if k not in WIDGETS[_name]["schema"]}}

_cache = {}


async def cached(name, config):
    """Server-side cache; on fetch failure serve the last good data so screens never blank."""
    w = WIDGETS[name]
    key = name + json.dumps(config, sort_keys=True)
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < w["ttl"]:
        return hit[1]
    try:
        data = await w["fetch"](config)
    except Exception:
        if hit:
            return hit[1]
        raise
    _cache[key] = (time.time(), data)
    return data


def public_registry():
    return {k: {"label": v["label"], "schema": v["schema"], "data": "fetch" in v} for k, v in WIDGETS.items()}
