"""Cut the player portraits out of the Instagram announcement slides.

One-off: the slides come from https://www.instagram.com/p/DgXlYyoGQp0/
(onemorelore.au), saved as s01.jpg … s17.jpg (2160×2880). Slides 9–15 hold
the portrait tiles, six per slide in a 3×2 grid (two on slide 15), in the
same order as players.toml.

    uv run --with pillow python3 worlds_hub/crop_photos.py <slides dir>
"""

import sys
import tomllib
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
COLS = [(130, 726), (782, 1378), (1434, 2030)]
ROWS = [(575, 1400), (1475, 2300)]
LAST_SLIDE_COLS = [(454, 1054), (1106, 1706)]
WIDTH = 360  # published width; tiles are 596 px wide


def main(slides: Path) -> None:
    with open(HERE / "players.toml", "rb") as f:
        players = tomllib.load(f)["player"]
    out = HERE / "photos"
    out.mkdir(exist_ok=True)
    boxes = []
    for slide in range(9, 16):
        cols = LAST_SLIDE_COLS if slide == 15 else COLS
        rows = ROWS[:1] if slide == 15 else ROWS
        boxes += [(slide, (x0, y0, x1, y1)) for (y0, y1) in rows for (x0, x1) in cols]
    assert len(boxes) == len(players), (len(boxes), len(players))
    for p, (slide, box) in zip(players, boxes):
        tile = Image.open(slides / f"s{slide:02d}.jpg").convert("RGB").crop(box)
        tile = tile.resize((WIDTH, round(WIDTH * tile.height / tile.width)), Image.LANCZOS)
        tile.save(out / f"{p['id']}.jpg", quality=82, optimize=True)
    print(f"Wrote {len(players)} photos to {out.relative_to(HERE.parent)}/")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
