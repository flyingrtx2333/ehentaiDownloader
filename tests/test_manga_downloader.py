import unittest
from types import SimpleNamespace
from unittest.mock import patch

from manga_downloader import MangaDownloader

GALLERY_HTML = (
    '<a href="https://e-hentai.org/s/second/999-2">'
    '<div title="Page 2: 002.jpg" style="width:100px;height:140px;'
    'background:url(https://ehgt.org/t/2.webp) -0px -0px"></div></a>'
    '<a href="https://e-hentai.org/s/first/999-1">'
    '<div title="Page 1: 001.jpg" style="width:100px;height:140px;'
    'background:url(https://ehgt.org/t/1.webp) -0px -0px"></div></a>'
)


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


class SiteAndGalleryUrlTests(unittest.TestCase):
    def setUp(self):
        self.downloader = MangaDownloader()

    def test_default_site_and_cookie_are_applied_to_session(self):
        downloader = MangaDownloader()
        self.assertEqual(downloader.site, "e-hentai")
        self.assertEqual(downloader.base_url, "https://e-hentai.org")

        ex = MangaDownloader(site="ex-hentai", cookie="igneous=abc; ipb_member_id=7")
        self.assertEqual(ex.site, "ex-hentai")
        self.assertEqual(ex.base_url, "https://exhentai.org")
        self.assertEqual(ex.session.cookies.get("igneous"), "abc")
        self.assertEqual(ex.session.cookies.get("ipb_member_id"), "7")
        self.assertEqual(MangaDownloader(site="unknown").site, "e-hentai")

    def test_blank_proxy_host_disables_proxy(self):
        downloader = MangaDownloader(proxy_host="")
        self.assertEqual(downloader.proxies, {})
        self.assertFalse(downloader.session.trust_env)
        proxied = MangaDownloader(proxy_host="127.0.0.1", proxy_port=7890)
        self.assertEqual(proxied.proxies["https"], "127.0.0.1:7890")

    def test_resolve_first_page_url_keeps_reader_url_without_request(self):
        with patch.object(self.downloader.session, "get") as get:
            url = self.downloader._resolve_first_page_url(" https://e-hentai.org/s/abc/999-3 ")
        self.assertEqual(url, "https://e-hentai.org/s/abc/999-3")
        get.assert_not_called()

    def test_resolve_first_page_url_fetches_first_reader_page_for_gallery_url(self):
        response = SimpleNamespace(text=GALLERY_HTML)
        with patch.object(self.downloader.session, "get", return_value=response) as get:
            url = self.downloader._resolve_first_page_url("https://e-hentai.org/g/999/abc/")
        self.assertEqual(url, "https://e-hentai.org/s/first/999-1")
        get.assert_called_once()

    def test_resolve_first_page_url_rejects_gallery_without_pages(self):
        response = SimpleNamespace(text="<html><body>empty</body></html>")
        with patch.object(self.downloader.session, "get", return_value=response):
            with self.assertRaisesRegex(ValueError, "未能从画廊页面解析第一页地址"):
                self.downloader._resolve_first_page_url("https://e-hentai.org/g/999/abc/")

    def test_resolve_first_page_url_reports_banned_ip(self):
        response = SimpleNamespace(text="Your IP address has been temporarily banned")
        with patch.object(self.downloader.session, "get", return_value=response):
            with self.assertRaisesRegex(ValueError, "临时封禁"):
                self.downloader._resolve_first_page_url("https://e-hentai.org/g/999/abc/")

    def test_download_rejects_malformed_url(self):
        with self.assertRaisesRegex(ValueError, "链接格式无效"):
            self.downloader.download_manga_from_url("https://example.com/not-a-page")


if __name__ == "__main__":
    unittest.main()
