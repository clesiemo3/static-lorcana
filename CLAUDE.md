# Static Lorcana

Small standalone public Lorcana tools on GitHub Pages: `https://clesiemo3.com/static-lorcana/`.
Public only; team-only pages go to `rov.jcm3.dev` instead. Every push to `main` deploys.

## Layout
- `tools/`: hand-written single-file HTML tools (inline CSS/JS, public CORS APIs only), each
  with a `<title>`, `<meta name="description">` and a `← All tools` link to `../`.
- `draft_tools/`: committed, never deployed (e.g. Lore Watcher, waiting on LoreBot's OK).
- Generated tools: `for_sale/`, `events_calendar/`, `rov_roster/`, `events/` (Events hub),
  `worlds_hub/` (Worlds 2026, finished; `data.json` is final).
- `promo/`: promo images. Use only real cards and no real player names in simulated content.

## Commands
- Build: `uv run python3 scripts/build.py` (`--drafts` to include drafts). Output `_site/`.
- Preview: `.claude/launch.json` → `python3 -m http.server -d _site 8765`.
- No tests; the build's own data checks are the gate. Build clean before pushing.

## Skills
- `/add-event` (`.claude/skills/add-event/`): add a DLC/CCQ/store event to the Events hub,
  including side events and the Ticket planner. Follow it instead of studying past events.
- `/deploy`: commit, push, watch the Pages run, check the live page.

## Events hub
- `events/events.toml` lists events; `uv run python3 events/add.py <url>... --stream <url>`,
  then `uv run python3 events/update.py <slug>` and commit `events/data/`.
- While an event is live, `.github/workflows/events-refresh.yml` starts the deploy every
  10 minutes (`events/update.py --ci`); nothing is committed mid-event.
  `gh workflow run events-refresh.yml` starts it sooner. GitHub's own cron is often late.
- Brackets seed from final Swiss ranks (1v8, 4v5, 3v6, 2v7). Standings use Play Hub tiebreakers.

## Other generated tools
- Events calendar: `events_calendar/events.json` (one event per line, hand-editable). Weekly
  update via `scripts/update-events.sh` (Claude Code web search; refuses unverified sources or
  >6 vanished events), launchd Monday 9:30 (`scripts/install-schedule.sh`), log
  `~/Library/Logs/static-lorcana-events.log`. `../rov-team-digest` reads this file.
- RoV roster: `rov_roster/team.toml`, `uv run python3 rov_roster/update.py`, commit
  `results.json`.
  Highlight thresholds live in `rov_roster/build.py`.
- For Sale: edit `for_sale/inventory.toml` (`qty = 0` when sold); prices from tcgcsv.com,
  refreshed by the daily deploy run. Commit `tcgplayer_lookup.json`.
- Worlds Hub: results from the core main event (1294131), decklists from the Super Sealed
  (1298647) and Infinity (1294133) events; `players.toml` holds full names.

## Play Hub client
- Local scripts (`rov_roster/update.py`, `events/add.py`) use `lorcana-common`
  (`lorcana_common.playhub`, `../lorcana-common`, git dependency in `pyproject.toml`; `uv run`
  installs it). New Play Hub code should do the same.
- The Actions scripts (`events/update.py`, `worlds_hub/update.py`) run on bare `python3` with no
  installs and can't fetch the private repo, so they still use `rov_roster/lsa/` (an old copy of
  `../standings-aggregator`'s package). `rov_roster/update.py` also uses its bundle cache and report.

## Gotchas
- The build fetches TCGplayer prices over HTTPS; use `uv run` to avoid python.org cert errors.
- A bad Pages artifact has broken a deploy before; check the deploy run and the live page.
- Deploy workflow splits upload and deploy into two jobs on purpose; keep it that way.
