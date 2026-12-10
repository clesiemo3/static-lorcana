"""Build the Events hub (tools/events/index.html) and one page per event.

events.toml lists the events; update.py writes their data to data/<slug>.json.
Each event page loads <slug>-data.json, and <slug>-version.json says when it
last changed, so open pages can offer fresh results past GitHub Pages' cache.
Events with `link` (Worlds) only get a card on the hub. Standard library only.
"""

import html
import json
import shutil
import tomllib
from datetime import datetime
from pathlib import Path

from events.update import data_path, load_events

HERE = Path(__file__).resolve().parent
TEMPLATE = HERE / "template.html"
PLANNER = HERE / "planner.js"
HUB = HERE / "hub.html"
SUBDIR = "events"
KIND = {"ccq": "CCQ", "dlc": "DLC", "worlds": "Worlds"}


def esc(s) -> str:
    return html.escape(str(s or ""), quote=True)


def script_json(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")


def planner(ev: dict) -> str:
    """The Ticket planner's data and code, for events with side events
    (events.toml `side = "side/<slug>.toml"`); empty otherwise."""
    if not ev.get("side"):
        return ""
    with open(HERE / ev["side"], "rb") as f:
        side = tomllib.load(f)
    side.update(slug=ev["slug"], name=ev["name"], location=ev.get("location"))
    return (f'<script id="side-data" type="application/json">{script_json(side)}</script>\n'
            f"<script>\n{PLANNER.read_text(encoding='utf-8')}</script>")


def build(out_dir: Path) -> Path:
    out = out_dir / SUBDIR
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    cards = []
    for ev in load_events():
        p = data_path(ev["slug"])
        data = json.loads(p.read_text(encoding="utf-8")) if p.exists() else None
        if ev.get("link"):
            href, status = ev["link"], "complete"
        elif data:
            href, status = f"{ev['slug']}.html", data.get("status", "upcoming")
            payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
            (out / f"{ev['slug']}-data.json").write_text(payload, encoding="utf-8")
            (out / f"{ev['slug']}-version.json").write_text(json.dumps({"updated": data["updated"]}) + "\n", encoding="utf-8")
            meta = {k: ev.get(k) for k in ("slug", "name", "kind", "location", "timezone", "start", "end", "streams", "pending")}
            meta.update(updated=data["updated"], data=f"{ev['slug']}-data.json", version=f"{ev['slug']}-version.json")
            desc = f"{ev['name']}: live standings, pairings, OMW% and tiebreakers" + (
                ", ink meta and matchups" if ev.get("kind") == "dlc" else "") + ", with team tag search" + (
                ", and a Prize Tix planner for side events." if ev.get("side") else ".")
            page = (TEMPLATE.read_text(encoding="utf-8")
                    .replace("__TITLE__", esc(ev["name"]))
                    .replace("__DESCRIPTION__", esc(desc))
                    .replace("__EVENT_META__", json.dumps(meta, ensure_ascii=False).replace("</", "<\\/"))
                    .replace("__PLANNER__", planner(ev)))
            (out / href).write_text(page, encoding="utf-8")
        else:
            continue  # no data yet: update.py hasn't fetched it
        players = sum((d.get("players") or 0) for d in data["divisions"]) if data else None
        cards.append({
            "href": href, "name": ev["name"], "kind": KIND.get(ev.get("kind"), ""), "status": status,
            "start": ev["start"], "end": ev["end"], "tz": ev.get("timezone"), "location": ev.get("location"),
            "players": players, "divisions": [d["name"] for d in data["divisions"]] if data and len(data["divisions"]) > 1 else [],
            "streams": ev.get("streams") or [],
        })

    order = {"live": 0, "upcoming": 1, "complete": 2}
    cards.sort(key=lambda c: (order.get(c["status"], 1), c["start"] if c["status"] != "complete" else -datetime.fromisoformat(c["start"]).timestamp()))
    hub = HUB.read_text(encoding="utf-8").replace("__EVENTS_JSON__", json.dumps(cards, ensure_ascii=False).replace("</", "<\\/"))
    index = out / "index.html"
    index.write_text(hub, encoding="utf-8")
    return index
