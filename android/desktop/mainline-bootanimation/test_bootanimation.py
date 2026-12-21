import struct
import unittest
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile


class AwaiBootAnimationTest(unittest.TestCase):
    def test_archive_layout_and_frames(self):
        path = Path(__file__).with_name("bootanimation.zip")
        with ZipFile(path) as archive:
            self.assertIsNone(archive.testzip())
            self.assertEqual(archive.read("desc.txt"),
                             b"1280 720 24\np 0 0 part0 #E8EEF6\n")
            frames = [f"part0/{index:03}.png" for index in range(48)]
            self.assertEqual(archive.namelist(), ["desc.txt", "part0/trim.txt", *frames])
            self.assertEqual(archive.read("part0/trim.txt").splitlines(),
                             [b"260x240+510+240"] * len(frames))
            for frame in frames:
                self.assertEqual(archive.getinfo(frame).compress_type, ZIP_STORED)
                image = archive.read(frame)
                self.assertEqual(image[:8], b"\x89PNG\r\n\x1a\n")
                self.assertEqual(image[12:16], b"IHDR")
                self.assertEqual(struct.unpack(">II", image[16:24]), (260, 240))
            self.assertEqual(archive.read(frames[1]), archive.read(frames[-1]))
            self.assertNotEqual(archive.read(frames[0]), archive.read(frames[24]))


if __name__ == "__main__":
    unittest.main()
