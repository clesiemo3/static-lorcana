"""Build the Worlds Hub page from data.json and players.toml.

data.json is written by update.py (Play Hub standings, matches and the three
decklists per player, with cards matched to lorcanaJSON). players.toml gives
each player's full name and photo (photos/<id>.jpg, cut from the Instagram
announcement by crop_photos.py). Standard library only.
"""

import json
import shutil
import tomllib
from pathlib import Path

HERE = Path(__file__).resolve().parent
DATA = HERE / "data.json"
PLAYERS = HERE / "players.toml"
TEMPLATE = HERE / "template.html"
PHOTOS = HERE / "photos"
OUT_NAME = "worlds-hub.html"
# The same data as its own file, and a tiny file saying when it last changed:
# the page fetches these past GitHub Pages' cache to show the latest results.
DATA_NAME = "worlds-hub-data.json"
VERSION_NAME = "worlds-hub-version.json"
PHOTO_DIR = "worlds-hub-photos"


def build(out_dir: Path) -> Path:
    data = json.loads(DATA.read_text(encoding="utf-8"))
    with open(PLAYERS, "rb") as f:
        profiles = {p["user_id"]: p for p in tomllib.load(f)["player"]}

    photo_out = out_dir / PHOTO_DIR
    photo_out.mkdir(parents=True, exist_ok=True)
    for p in data["players"]:
        prof = profiles.get(p["user_id"], {})
        p["id"] = prof.get("id") or str(p["user_id"])
        p["name"] = prof.get("name") or p.get("display") or p.get("handle")
        if prof.get("native"):
            p["native"] = prof["native"]
        if prof.get("guess"):
            p["name_guess"] = True
        photo = PHOTOS / f"{p['id']}.jpg"
        if photo.exists():
            shutil.copy2(photo, photo_out / photo.name)
            p["photo"] = f"{PHOTO_DIR}/{photo.name}"

    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    (out_dir / DATA_NAME).write_text(payload, encoding="utf-8")
    (out_dir / VERSION_NAME).write_text(json.dumps({"updated": data.get("updated")}) + "\n", encoding="utf-8")
    page = TEMPLATE.read_text(encoding="utf-8").replace("__WORLDS_JSON__", payload)
    out = out_dir / OUT_NAME
    out.write_text(page, encoding="utf-8")
    return out
