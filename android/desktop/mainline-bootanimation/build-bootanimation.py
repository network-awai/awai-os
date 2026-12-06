#!/usr/bin/env python3
"""Render the Awai OS Meiji startup animation as an Android ZIP."""
import argparse
import math
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo


REPO = Path(__file__).resolve().parents[3]
LOGO = REPO / "android/client/assets/setup-logo.png"
FONT = REPO / "android/desktop/pc-ab-device/installer/fonts/NotoSansJP-Medium.ttf"
BACKGROUND = "#E8EEF6"
CANVAS = (1280, 720)
CROP = (260, 240, 510, 240)
FPS = 24
FRAME_COUNT = 48


def magick(*args):
    subprocess.run(["magick", *map(str, args)], check=True)


def render(output, previews):
    crop_width, crop_height, crop_x, crop_y = CROP
    with TemporaryDirectory(prefix=".bootanimation-", dir=output.parent) as temp:
        work = Path(temp)
        mark = work / "mark.png"
        base = work / "base.png"
        mask = work / "mark-mask.png"
        frame = work / "frame.png"
        archive_path = work / output.name
        magick("-size", "132x132", "xc:none", "-fill", "white",
               "-draw", "roundrectangle 0,0 131,131 24,24", mask)
        magick(LOGO, "-resize", "132x132", mask, "-alpha", "off",
               "-compose", "CopyAlpha", "-composite", mark)
        magick("-size", f"{crop_width}x{crop_height}", f"xc:{BACKGROUND}",
               mark, "-geometry", "+64+8", "-composite",
               "-font", FONT, "-pointsize", 28, "-fill", "#13233D",
               "-gravity", "North", "-annotate", "+0+152", "Awai OS Meiji",
               "-gravity", "NorthWest", "-fill", "#C9D6E8",
               "-draw", "roundrectangle 90,227 169,230 2,2", base)
        with ZipFile(archive_path, "w") as archive:
            width, height = CANVAS
            archive.writestr(ZipInfo("desc.txt"),
                             f"{width} {height} {FPS}\np 0 0 part0 {BACKGROUND}\n")
            archive.writestr(ZipInfo("part0/trim.txt"),
                             f"{crop_width}x{crop_height}+{crop_x}+{crop_y}\n" * FRAME_COUNT)
            for index in range(FRAME_COUNT):
                offset = round(28 * (1 - math.cos(math.tau * index / FRAME_COUNT)))
                start = 90 + offset
                magick(base, "-fill", "#204E9E", "-draw",
                       f"roundrectangle {start},227 {start + 23},230 2,2",
                       "-strip", "-define", "png:exclude-chunks=all", f"PNG24:{frame}")
                archive.writestr(ZipInfo(f"part0/{index:03}.png"), frame.read_bytes())
                if previews and index in (0, FRAME_COUNT // 2):
                    magick("-size", f"{width}x{height}", f"xc:{BACKGROUND}",
                           frame, "-geometry", f"+{crop_x}+{crop_y}", "-composite",
                           previews / f"boot-{index:03}.png")
        archive_path.replace(output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="output bootanimation.zip")
    parser.add_argument("--previews", type=Path, help="existing directory for first/midpoint PNGs")
    args = parser.parse_args()
    render(args.output, args.previews)


if __name__ == "__main__":
    main()
