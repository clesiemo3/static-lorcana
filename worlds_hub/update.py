"""Fetch the 2026 World Championship from Play Hub into worlds_hub/data.json.

Three Play Hub events make up Worlds: the main event (Core Constructed
decklists, plus every round, match and standing) and two events that only
hold the Super Sealed and Infinity decklists. Each player's three decks are
joined by Play Hub user id, and every card is matched to lorcanaJSON
(https://lorcanajson.org) for its image and details.

Decklists don't change once submitted, so decks and cards already in
data.json are kept and only new ones are fetched; reruns only refresh rounds
and standings. That keeps a run small enough for CI to do during the event
(see .github/workflows/deploy.yml).

    python3 worlds_hub/update.py            # refresh
    python3 worlds_hub/update.py --if-live  # only between WINDOW's dates (CI)
"""

from __future__ import annotations

import json
import re
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from lorcana_common.playhub import Client  # noqa: E402

DATA = HERE / "data.json"
MAIN_EVENT = 1294131
# Which event holds which format's decklists.
DECK_EVENTS = {"sealed": 1298647, "core": 1294131, "infinity": 1294133}
# The main event's phases, in order: Super Sealed (deckbuilding, then 3 Swiss
# rounds), Core Constructed (4 Swiss), Infinity (4 Swiss), Core top 8.
PHASE_FORMATS = ["sealed", "core", "infinity", "core"]
# Refresh window for --if-live (UTC): the event runs Dec 4–6 in Hawaii.
# Worlds is over and data.json is final, so the window has closed.
WINDOW = ("2026-12-04T16:00:00+00:00", "2026-12-07T00:00:00+00:00")
LORCANAJSON = "https://lorcanajson.org/files/current/en/allCards.json"


def deck_cards(deck: dict) -> list[dict]:
    """Flatten a Play Hub deck into [{qty, key, name, set, num, section}]."""
    out = []
    for section in deck.get("sections", []):
        for entry in section.get("cards", []):
            card = entry["card"]
            attrs = card.get("attribute_values") or {}
            sets = attrs.get("Card Set") or []
            set_opt = sets[0]["option"] if sets else ""
            set_code = set_opt.removeprefix("set") if set_opt.startswith("set") else set_opt
            num = str(attrs.get("Collector Number") or card.get("collector_number") or "")
            out.append({
                "qty": entry["quantity"],
                "name": card.get("display_name") or card.get("name"),
                "set": set_code,
                "num": num,
                "section": section.get("section_type") or section.get("name"),
                "img": attrs.get("Card Image"),
            })
    return out


def norm(s: str) -> str:
    s = s.lower().replace("–", "-").replace("—", "-").replace("’", "'")
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


class CardIndex:
    """Look up lorcanaJSON cards by set and number, falling back to name."""

    def __init__(self, cards: list[dict]):
        self.by_num, self.by_name = {}, {}
        for c in cards:
            self.by_num[(str(c.get("setCode")), str(c.get("number")))] = c
            # For name lookups prefer a main-set printing (numbered, not a
            # promo, not an enchanted or iconic reprint) for the plain art.
            key = norm(c["fullName"])
            best = self.by_name.get(key)
            if best is None or self._rank(c) < self._rank(best):
                self.by_name[key] = c

    @staticmethod
    def _rank(c: dict) -> tuple:
        promo = not str(c.get("setCode", "")).isdigit()
        special = c.get("rarity") in ("Enchanted", "Iconic", "Epic", "Special")
        return (promo, special, -int(c["setCode"]) if not promo else 0)

    def find(self, card: dict) -> dict | None:
        c = self.by_num.get((card["set"], card["num"]))
        if c and norm(c["fullName"]) == norm(card["name"]):
            return c
        return self.by_name.get(norm(card["name"])) or c


def card_info(c: dict) -> dict:
    images = c.get("images") or {}
    return {
        "name": c.get("name"),
        "version": c.get("version"),
        "ink": c.get("color"),
        "cost": c.get("cost"),
        "type": c.get("type"),
        "subtypes": c.get("subtypes") or [],
        "inkable": c.get("inkwell"),
        "rarity": c.get("rarity"),
        "lore": c.get("lore"),
        "strength": c.get("strength"),
        "willpower": c.get("willpower"),
        "text": c.get("fullText"),
        "set": c.get("setCode"),
        "num": c.get("number"),
        "thumb": images.get("thumbnail"),
        "full": images.get("full"),
    }


# Phases 0-2 are Swiss (Super Sealed, Core, Infinity); later phases are the top 8.
SWISS_PHASES = 3


# The final was three best-of-3 matches (Super Sealed, Core, Infinity), first to
# two. Play Hub only recorded the Core match, so the Super Sealed one is added
# here from the broadcast: Jacob Frank (30715) beat Wojciech Zlomek (30812) 2-1.
FINAL_PHASE = 4
MISSING_FINAL_MATCHES = [
    {"round": 14, "round_id": None, "phase": FINAL_PHASE, "format": "sealed", "table": 1,
     "status": "COMPLETE", "players": [30812, 30715], "winner": 30715, "games": [2, 1],
     "draws": 0, "bye": False, "id_draw": False, "double_loss": False, "manual": True},
]


def add_missing_final_matches(matches: list) -> list:
    """Put the final's unrecorded matches ahead of Play Hub's, in match order."""
    finals = [m for m in matches if m["phase"] == FINAL_PHASE]
    if len(finals) != 1:
        return matches  # Play Hub has them all (or none yet); trust it
    finals[0]["format"] = "core"
    i = matches.index(finals[0])
    extra = [dict(m, round_id=finals[0]["round_id"]) for m in MISSING_FINAL_MATCHES]
    return matches[:i] + extra + matches[i:]


def fetch_rounds(client: Client, event: dict, log) -> tuple[list, list, dict, dict | None]:
    """Return (phases, matches, standings by user id from the latest Swiss round
    with standings, and which round that was as {phase, round, id}).

    Standings stop at the end of Swiss: the top 8 bracket is seeded from them and
    stays fixed, so later (top 8) standings must not reorder it."""
    phases, matches, latest, latest_at = [], [], None, None
    for i, ph in enumerate(sorted(event.get("tournament_phases", []), key=lambda p: p["order_in_phases"])):
        fmt = PHASE_FORMATS[i] if i < len(PHASE_FORMATS) else None
        rounds = []
        for rd in ph.get("rounds", []):
            rounds.append({"id": rd["id"], "number": rd.get("round_number"), "status": rd.get("status"),
                           "type": rd.get("round_type")})
            if rd.get("round_type") == "DECKBUILDING" or not (
                    rd.get("status") in ("COMPLETE", "IN_PROGRESS") or rd.get("standings_status") == "GENERATED"):
                continue
            for m in client.round_matches(rd["id"]):
                rel = sorted(m.get("player_match_relationships") or [], key=lambda r: r.get("player_order") or 0)
                players = [(r.get("player") or {}).get("id") for r in rel] or m.get("players") or []
                matches.append({
                    "round": rd.get("round_number"), "round_id": rd["id"], "phase": i, "format": fmt,
                    "table": m.get("table_number"), "status": m.get("status"),
                    "players": players,
                    "winner": m.get("winning_player"),
                    "games": [m.get("games_won_by_winner"), m.get("games_won_by_loser")],
                    "draws": m.get("games_drawn"),
                    "bye": bool(m.get("match_is_bye")),
                    "id_draw": bool(m.get("match_is_intentional_draw")),
                    "double_loss": bool(m.get("match_is_loss")),
                })
            if rd.get("standings_status") == "GENERATED" and i < SWISS_PHASES:
                latest = rd
                latest_at = {"phase": i, "round": rd.get("round_number"), "id": rd["id"]}
        phases.append({"name": ph.get("phase_name"), "format": fmt, "type": ph.get("round_type"),
                       "status": ph.get("status"), "rounds": rounds,
                       "planned_rounds": ph.get("number_of_rounds"), "cut": ph.get("rank_required_to_enter_phase")})
    standings = {}
    if latest:
        log(f"  standings after round {latest.get('round_number')} (phase round id {latest['id']})")
        for s in client.round_standings(latest["id"]):
            ues = s.get("user_event_status") or {}
            uid = (s.get("player") or {}).get("id") or (ues.get("user") or {}).get("id")
            standings[uid] = {
                "rank": s.get("rank"), "record": s.get("match_record"), "points": s.get("match_points"),
                "omw": s.get("opponent_match_win_percentage"), "gw": s.get("game_win_percentage"),
                "ogw": s.get("opponent_game_win_percentage"), "status": ues.get("registration_status"),
            }
    return phases, matches, standings, latest_at


def main() -> None:
    log = print
    now = datetime.now(timezone.utc)
    if "--if-live" in sys.argv[1:]:
        start, end = (datetime.fromisoformat(t) for t in WINDOW)
        if not start <= now <= end:
            log("Worlds isn't live; keeping data.json as committed.")
            return

    old = json.loads(DATA.read_text(encoding="utf-8")) if DATA.exists() else {}
    decks: dict = old.get("decks", {})
    cards: dict = old.get("cards", {})
    client = Client()

    log(f"Main event {MAIN_EVENT}")
    event = client.event(MAIN_EVENT)
    phases, matches, standings, standings_at = fetch_rounds(client, event, log)
    matches = add_missing_final_matches(matches)

    regs: dict[int, dict] = {}
    for fmt, ev_id in DECK_EVENTS.items():
        log(f"Decklists: {fmt} (event {ev_id})")
        for r in client.registrations(ev_id):
            uid = r["user"]["id"]
            p = regs.setdefault(uid, {"user_id": uid, "display": r["user"].get("best_identifier"),
                                      "handle": r.get("best_identifier"), "decks": {}})
            if ev_id == MAIN_EVENT:
                p.update({"handle": r.get("best_identifier"), "status": r.get("registration_status"),
                          "wins": r.get("matches_won"), "losses": r.get("matches_lost"),
                          "draws": r.get("matches_drawn"), "final_place": r.get("final_place_in_standings")})
            deck_id = r.get("deck_id")
            if not deck_id:
                continue
            p["decks"][fmt] = deck_id
            if deck_id not in decks:
                d = client.get(f"deckbuilder/decks/{deck_id}/")
                decks[deck_id] = {"name": d.get("name"), "format": d.get("format"), "cards": deck_cards(d)}

    missing = {c["name"] for d in decks.values() for c in d["cards"] if norm(c["name"]) not in cards}
    if missing:
        log(f"Matching {len(missing)} new card names to lorcanaJSON")
        req = urllib.request.Request(LORCANAJSON, headers={"User-Agent": "static-lorcana worlds hub"})
        with urllib.request.urlopen(req, timeout=120) as resp:
            index = CardIndex(json.load(resp)["cards"])
        for d in decks.values():
            for c in d["cards"]:
                key = norm(c["name"])
                if key in cards:
                    continue
                found = index.find(c)
                if found:
                    cards[key] = card_info(found)
                else:
                    log(f"  not in lorcanaJSON: {c['name']} ({c['set']}/{c['num']}); using Play Hub's image")
                    name, _, version = c["name"].partition(" - ")
                    cards[key] = {"name": name, "version": version or None, "thumb": c.get("img"),
                                  "full": c.get("img"), "unmatched": True}
    for d in decks.values():
        for c in d["cards"]:
            c["key"] = norm(c["name"])
            c.pop("img", None)

    data = {
        "updated": now.isoformat(timespec="seconds"),
        "event": {"id": MAIN_EVENT, "name": event.get("name"), "status": event.get("display_status"),
                  "players": event.get("starting_player_count"), "deck_events": DECK_EVENTS},
        "phases": phases,
        "standings": {str(k): v for k, v in standings.items()},
        # Play Hub only generates standings once a round closes, so results in
        # the round being played are newer than these; the page checks this.
        "standings_round": standings_at,
        "matches": matches,
        "players": sorted(regs.values(), key=lambda p: p["user_id"]),
        "decks": decks,
        "cards": cards,
    }
    DATA.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    log(f"Wrote {DATA.relative_to(HERE.parent)}: {len(regs)} players, {len(decks)} decks, "
        f"{len(cards)} cards, {len(matches)} matches ({client.request_count} requests)")


if __name__ == "__main__":
    main()
