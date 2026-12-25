import re
import tempfile
import unittest
from pathlib import Path

from PIL import Image

from cancellation import TaskCancelled
from pdf_generator import PDFGenerator


def write_image(path: Path, size: tuple[int, int], mode: str = "RGB") -> None:
    color = (255, 255, 255, 255) if mode == "RGBA" else (255, 255, 255)
    Image.new(mode, size, color).save(path)


class PDFGeneratorTests(unittest.TestCase):
    def test_generates_pdf_from_mixed_images_with_author_metadata(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            folder = Path(temp_dir)
            write_image(folder / "10.png", (30, 50))
            write_image(folder / "2.jpg", (40, 60))
            write_image(folder / "1.png", (20, 30), mode="RGBA")
            output = folder / "manga.pdf"

            result = PDFGenerator().generate_pdf_from_folder(
                str(folder), str(output), author="Manga Desk Tester",
            )

            self.assertTrue(result)
            data = output.read_bytes()
            self.assertEqual(len(re.findall(rb"/Type\s*/Page\b", data)), 3)
            self.assertIn(b"/Author", data)
            # Pillow writes text metadata as UTF-16BE with a byte-order mark.
            self.assertIn(b"\xfe\xff" + "Manga Desk Tester".encode("utf-16-be"), data)

    def test_rejects_folder_without_images(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            result = PDFGenerator().generate_pdf_from_folder(temp_dir)
        self.assertFalse(result)

    def test_cancellation_propagates_out_of_generation(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            folder = Path(temp_dir)
            write_image(folder / "1.png", (20, 30))
            write_image(folder / "2.png", (20, 30))

            def cancel(_progress, _status):
                raise TaskCancelled()

            with self.assertRaises(TaskCancelled):
                PDFGenerator().generate_pdf_from_folder(
                    str(folder), str(folder / "out.pdf"), progress_callback=cancel,
                )

    def test_get_image_info_counts_unique_images(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            folder = Path(temp_dir)
            write_image(folder / "1.jpg", (10, 10))
            write_image(folder / "2.png", (10, 10))
            (folder / "notes.txt").write_text("ignore", encoding="utf-8")

            info = PDFGenerator().get_image_info(str(folder))

        self.assertEqual(info["total_images"], 2)
        self.assertEqual(info["image_files"], ["1.jpg", "2.png"])

    def test_jpeg_pages_are_embedded_losslessly_and_temp_file_removed(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            folder = Path(temp_dir)
            Image.new("RGB", (64, 96), (120, 40, 60)).save(folder / "1.jpg", quality=95)
            raw_jpeg = (folder / "1.jpg").read_bytes()
            output = folder / "out.pdf"

            self.assertTrue(PDFGenerator().generate_pdf_from_folder(str(folder), str(output)))

            data = output.read_bytes()
            self.assertTrue(data.startswith(b"%PDF-1.4"))
            self.assertIn(b"/Filter /DCTDecode", data)
            self.assertIn(raw_jpeg, data, "JPEG stream should be embedded byte-for-byte")
            self.assertFalse(list(folder.glob("*.part")))
            self.assertTrue(data.rstrip().endswith(b"%%EOF"))

    def test_cmyk_and_grayscale_jpegs_are_converted_to_rgb(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            folder = Path(temp_dir)
            Image.new("CMYK", (20, 30), (0, 128, 0, 0)).save(folder / "1.jpg")
            Image.new("L", (20, 30), 128).save(folder / "2.jpg")
            output = folder / "out.pdf"

            self.assertTrue(PDFGenerator().generate_pdf_from_folder(str(folder), str(output)))
            data = output.read_bytes()
            self.assertEqual(data.count(b"/DeviceRGB"), 2)


if __name__ == "__main__":
    unittest.main()
