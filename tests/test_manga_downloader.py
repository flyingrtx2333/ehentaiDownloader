import unittest

from manga_downloader import MangaDownloader


class MangaDownloaderParsingTests(unittest.TestCase):
    def setUp(self):
        self.downloader = MangaDownloader()

    def test_parse_url_info_extracts_book_page_and_id(self):
        self.assertEqual(
            self.downloader.parse_url_info("https://e-hentai.org/s/abc123/999-42"),
            ("999", 42, "abc123"),
        )

    def test_safe_folder_name_replaces_illegal_characters_and_trims(self):
        self.assertEqual(MangaDownloader._safe_folder_name('A/B:C*?"<>| . '), "A_B_C______")
        self.assertEqual(MangaDownloader._safe_folder_name(" . "), "Unknown_Title")

    def test_extract_total_pages_from_page_indicator(self):
        html = '<div><span>1</span> / <span>207</span></div>'
        self.assertEqual(self.downloader._extract_total_pages(html), 207)
        self.assertEqual(self.downloader._extract_total_pages("<p>no indicator</p>"), 0)

    def test_find_next_page_id_reads_load_image_call(self):
        html = "load_image(2, 'next-page-id');"
        self.assertEqual(self.downloader._find_next_page_id(html, 2), "next-page-id")
        self.assertIsNone(self.downloader._find_next_page_id(html, 3))

    def test_extract_image_url_prefers_image_after_jads_script(self):
        html = '<script src="https://cdn.example/jads.js"></script><img src="https://img.example/1.jpg">'
        self.assertEqual(self.downloader._extract_image_url(html), "https://img.example/1.jpg")

    def test_extract_image_url_falls_back_to_img_tag(self):
        html = '<img id="img" src="https://img.example/2.png">'
        self.assertEqual(self.downloader._extract_image_url(html), "https://img.example/2.png")

    def test_extract_title_uses_title_tag_or_fallback(self):
        self.assertEqual(self.downloader._extract_title("<title>Example</title>"), "Example")
        self.assertEqual(self.downloader._extract_title("<p>none</p>"), "Unknown_Title")


if __name__ == "__main__":
    unittest.main()
