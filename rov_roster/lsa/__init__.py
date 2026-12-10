"""Frozen copy of the standings-aggregator package (src/lorcana_standings/), from before it moved
to lorcana-common.

The GitHub Actions scripts (events/update.py, worlds_hub/update.py) use `api` here because they
run on bare python3 and can't install the private lorcana-common repo. rov_roster/update.py uses
`cache` and `report`. New code should use lorcana_common.playhub instead.
"""
