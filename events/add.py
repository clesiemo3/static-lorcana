"""Add an event to events.toml from its Play Hub link(s).

    uv run python3 events/add.py https://tcg.ravensburgerplay.com/events/980288
    uv run python3 events/add.py <ME1 url> <ME2 url> <CCQ url> --stream https://www.twitch.tv/disneylorcana

Several links make one page with a division per link (a DLC's main events,
CCQ and youth divisions). The name, kind, location, dates and division names
come from Play Hub; check them in events.toml afterwards. Options:
--slug, --name, --kind ccq|dlc, --location, and --stream (repeatable).
Then fetch it: uv run python3 events/update.py <slug>
"""

from __future__ import annotations

import argparse
import re
import sys
from datetime import datetime, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from events.update import CONFIG, load_events  # noqa: E402
from lorcana_common.playhub import Client, parse_event_id  # noqa: E402


def slugify(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def stream_name(url: str) -> str:
    """"https://www.twitch.tv/disneylorcana" -> "disneylorcana on Twitch"."""
    m = re.search(r"(twitch\.tv|youtube\.com|youtu\.be)/(?:@|c/|channel/)?([^/?#]+)", url)
    if not m:
        return "Stream"
    return f"{m.group(2)} on {'Twitch' if 'twitch' in m.group(1) else 'YouTube'}"


def q(s: str) -> str:
    return '"' + str(s).replace("\\", "\\\\").replace('"', '\\"') + '"'


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("links", nargs="+")
    ap.add_argument("--slug"), ap.add_argument("--name"), ap.add_argument("--kind", choices=["ccq", "dlc"])
    ap.add_argument("--location"), ap.add_argument("--stream", action="append", default=[])
    a = ap.parse_args()

    client = Client()
    evs = [client.event(parse_event_id(x)) for x in a.links]
    first = evs[0]
    names = [e["name"] for e in evs]
    is_dlc = any(re.search(r"\bDLC\b|Disney Lorcana Challenge", n) for n in names)
    kind = a.kind or ("dlc" if is_dlc else "ccq")
    # "DLC London: Main Event 1" -> event "DLC London", division "Main Event 1".
    prefix = names[0].split(":")[0].strip() if len(evs) > 1 and ":" in names[0] else names[0]
    name = a.name or prefix
    divisions = [(e["id"], (e["name"].split(":", 1)[1].strip() if ":" in e["name"] and len(evs) > 1 else "Main event")) for e in evs]

    store = first.get("store") or {}
    parts = [p.strip() for p in (first.get("event_address_override") or first.get("full_address") or "").split(",")]
    city = ", ".join(parts[1:3]) if len(parts) >= 4 else ", ".join(parts[:2])
    location = a.location or ", ".join(x for x in (store.get("name"), city) if x)

    start = min(datetime.fromisoformat(e["start_datetime"]) for e in evs)
    end = max(datetime.fromisoformat(e["end_datetime"] or e["start_datetime"]) for e in evs)
    if all((e.get("number_of_days") or 1) == 1 for e in evs) and len({e["start_datetime"][:10] for e in evs}) == 1:
        end = min(end, start + timedelta(hours=14))  # one day: Play Hub's end estimates run past midnight
    if kind == "dlc":
        # DLCs run Friday to Sunday, with the top cuts on Sunday afternoon, but
        # Play Hub's end estimates stop on Saturday. Refreshing stops anyway once
        # every division is complete, so a long window costs nothing.
        end = max(end, start + timedelta(hours=60))
    slug = a.slug or f"{kind}-{slugify(name.replace('DLC', '').replace('CCQ', ''))}-{start:%Y-%m}"

    if any(e["slug"] == slug for e in load_events()):
        sys.exit(f"{slug} is already in events.toml")
    streams = ", ".join(f"{{ name = {q(stream_name(u))}, url = {q(u)} }}" for u in a.stream)
    block = (f"\n[[event]]\nslug = {q(slug)}\nname = {q(name)}\nkind = {q(kind)}\nlocation = {q(location)}\n"
             f"timezone = {q(first.get('timezone') or store.get('timezone') or 'UTC')}\n"
             f"start = {q(start.isoformat())}\nend = {q(end.isoformat())}\nstreams = [{streams}]\ndivisions = [\n"
             + "".join(f"  {{ id = {i}, name = {q(n)} }},\n" for i, n in divisions) + "]\n")
    with open(CONFIG, "a", encoding="utf-8") as f:
        f.write(block)
    print(block)
    print(f"Added to {CONFIG.name}. Fetch it with: uv run python3 events/update.py {slug}")


if __name__ == "__main__":
    main()
