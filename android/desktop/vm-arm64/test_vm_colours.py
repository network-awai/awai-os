"""The checks of a trial image: swapped colours on the VM's screen (AWAI-4861) and the Esc key (AWAI-5170)."""
from pathlib import Path
import runpy
import struct
import subprocess
from types import SimpleNamespace
import unittest
from unittest import mock
import zlib

TOOL = runpy.run_path(str(Path(__file__).resolve().parent / "vm.py"))
BARS = [(224, 32, 32), (32, 192, 32), (32, 32, 224), (240, 240, 240)]
WIDTH, HEIGHT = 120, 60


def pixels(change=lambda x, y, colour: colour):
    return [change(x, y, BARS[x * len(BARS) // WIDTH]) for y in range(HEIGHT) for x in range(WIDTH)]


def outside(points, width=WIDTH, height=HEIGHT):
    return TOOL["read_ppm"](b"P6\n%d %d\n255\n" % (width, height) + b"".join(map(bytes, points)))


def inside(points, width=WIDTH, height=HEIGHT, kind=1):
    return TOOL["read_screencap"](struct.pack("<IIII", width, height, kind, 1) + b"".join(bytes((*point, 255)) for point in points))


def swap(_x, _y, colour):
    return colour[::-1]


class Colours(unittest.TestCase):
    def judge(self, out, within, **options):
        return TOOL["compare_colours"](outside(out), inside(within), **options)

    def test_equal_pictures_pass(self):
        result = self.judge(pixels(), pixels())
        self.assertTrue(result["ok"])
        self.assertEqual((result["swapped"], result["same"]), (0, result["coloured"]))

    def test_red_and_blue_swapped_fail_also_for_a_video(self):
        for moving in (False, True):
            result = self.judge(pixels(swap), pixels(), moving=moving)
            self.assertFalse(result["ok"])
            self.assertEqual(result["swapped"], result["coloured"])

    def test_a_swapped_window_in_a_right_picture_fails(self):
        part = lambda x, y, colour: colour[::-1] if x < 15 and y < 30 else colour
        self.assertFalse(self.judge(pixels(part), pixels())["ok"])

    def test_a_picture_without_colour_proves_nothing(self):
        grey = pixels(lambda *_: (128, 128, 128))
        self.assertFalse(self.judge(grey, grey)["ok"])

    def test_wrong_colours_that_are_not_swapped_fail(self):
        self.assertFalse(self.judge(pixels(lambda _x, _y, c: (c[0] // 2, c[1], c[2] // 2)), pixels())["ok"])

    def test_a_video_may_change_between_the_two_pictures(self):
        darker = pixels(lambda _x, _y, c: tuple(v * 3 // 4 for v in c))
        self.assertFalse(self.judge(darker, pixels())["ok"])
        self.assertTrue(self.judge(darker, pixels(), moving=True)["ok"])

    def test_other_sizes_and_formats_are_refused(self):
        with self.assertRaisesRegex(RuntimeError, "different sizes"):
            TOOL["compare_colours"](outside(pixels()), inside(pixels(), HEIGHT, WIDTH))
        with self.assertRaisesRegex(RuntimeError, "unexpected picture"):
            inside(pixels(), kind=5)
        with self.assertRaisesRegex(RuntimeError, "no picture"):
            TOOL["read_ppm"](b"")

    def test_the_test_picture_has_colours_that_can_be_judged(self):
        data = TOOL["colour_picture"](16, 2)
        self.assertEqual(struct.unpack(">II", data[16:24]), (16, 2))
        start = data.index(b"IDAT")
        rows = zlib.decompress(data[start + 4:start + 4 + struct.unpack(">I", data[start - 4:start])[0]])
        self.assertEqual(len(rows), 2 * (1 + 16 * 3))
        self.assertEqual((rows[1:4], rows[13:16]), (bytes((224, 32, 32)), bytes((32, 32, 224))))


class Esc(unittest.TestCase):
    def run_step(self, table, *args, ends=True):
        pressed = []

        def run(command, **_):
            if "keylayout" in command[-1]:
                return SimpleNamespace(stdout=table)
            if "echo" in command[-1] and ends and pressed == ["esc", "esc"]:
                raise subprocess.TimeoutExpired(command, 20)
            return SimpleNamespace(stdout="here\n")

        esc = TOOL["esc"]
        with mock.patch.dict(esc.__globals__, serial_of=lambda _: "x"), mock.patch.object(subprocess, "run", run), mock.patch("time.sleep"):
            return esc(None, SimpleNamespace(key=pressed.append), *args), pressed

    def test_the_table_decides_what_the_key_is(self):
        table = "# key 1 BACK\nkey 1     ESCAPE\nkey 11    0\nkey 158   BACK\n"
        self.assertEqual(self.run_step(table), ("esc: ESCAPE", []))
        for other in (table.replace("ESCAPE", "BACK"), "", table + "key 1 BACK\n"):
            with self.assertRaisesRegex(RuntimeError, "not ESCAPE"):
                self.run_step(other)

    def test_twice_has_to_end_the_access(self):
        self.assertEqual(self.run_step("key 1 ESCAPE\n", True)[1], ["esc", "esc"])
        with self.assertRaisesRegex(RuntimeError, "adb still answers"):
            self.run_step("key 1 ESCAPE\n", True, ends=False)


if __name__ == "__main__":
    unittest.main()
