import unittest

from eh_client import (
    EhClient, EhError, build_search_params, collect_auth_cookies, extract_image_url,
    format_cookie_header, is_allowed_thumbnail_url, parse_cookie_header,
    parse_gallery_list, parse_gallery_page, parse_list_rating, parse_page_links,
)
from library_service import LibraryService

LIST_HTML = """
<div class="searchtext"><p>Found about 3,404 results. </p></div>
<script>var prevurl=""; var nexturl="https://e-hentai.org/?f_search=test&next=4380427";</script>
<div class="searchnav">
  <div><span id="uprev">&lt; Prev</span></div>
  <div><a id="unext" href="https://e-hentai.org/?f_search=test&amp;next=4380427">Next &gt;</a></div>
</div>
<table class="itg gltc"><tr><th></th><th>Published</th><th>Title</th></tr>
<tr>
  <td class="gl1c glcat"><div class="cn ct2" onclick="document.location='https://e-hentai.org/doujinshi'">Doujinshi</div></td>
  <td class="gl2c"><div class="glthumb" id="it1001"><div><img src="data:image/gif;base64,AAAA" data-src="https://ehgt.org/t/1.webp" alt="First &amp; Title" /></div>
    <div><div id="posted_1001">2026-12-17 09:35</div><div class="ir" style="background-position:-32px -21px;opacity:1"></div><div>179 pages</div></div></div></td>
  <td class="gl3c glname"><a href="https://e-hentai.org/g/1001/abcdef1234/"><div class="glink">First &amp; Title</div>
    <div><div class="gt" title="female:swimsuit">f:swimsuit</div></div></a></td>
  <td class="gl4c glhide"><div><a href="https://e-hentai.org/uploader/tester">tester</a></div><div>179 pages</div></td>
</tr>
<tr>
  <td class="gl1c glcat"><div class="cn cta">Western</div></td>
  <td class="gl2c"><div class="glthumb"><div><img src="https://ehgt.org/t/2.webp" /></div></div></td>
  <td class="gl3c glname"><a href="https://e-hentai.org/g/1002/ffeeddccbb/"><div class="glink">Second Title</div></a></td>
  <td class="gl4c glhide"><div><a href="https://e-hentai.org/uploader/other">other</a></div><div>56 pages</div></td>
</tr>
</table>
"""

GALLERY_HTML = """
<h1 id="gn">Sample Gallery</h1>
<div id="gdc"><div class="cs ct2" onclick="document.location='https://e-hentai.org/doujinshi'">Doujinshi</div></div>
<div id="gdn"><a href="https://e-hentai.org/uploader/velius11">velius11</a></div>
<div id="gdd"><table>
<tr><td class="gdt1">Posted:</td><td class="gdt2">2026-12-17 09:35</td></tr>
<tr><td class="gdt1">Visible:</td><td class="gdt2">Yes</td></tr>
<tr><td class="gdt1">Language:</td><td class="gdt2">Japanese &nbsp;</td></tr>
<tr><td class="gdt1">File Size:</td><td class="gdt2">86.08 MiB</td></tr>
<tr><td class="gdt1">Length:</td><td class="gdt2">179 pages</td></tr>
<tr><td class="gdt1">Favorited:</td><td class="gdt2" id="favcount">78 times</td></tr>
</table></div>
<div id="gdr"><table><tr><td id="grt3"><span id="rating_count">20</span></td></tr>
<tr><td id="rating_label" colspan="3">Average: 2.88</td></tr></table></div>
<div id="taglist"><table>
<tr><td class="tc">female:</td><td><div id="td_female:swimsuit" class="gtl"><a href="https://e-hentai.org/tag/female:swimsuit">swimsuit</a></div></td></tr>
<tr><td class="tc">parody:</td><td><div class="gtw"><a href="https://e-hentai.org/tag/parody:test">test series</a></div></td></tr>
</table></div>
<div><a href="https://e-hentai.org/g/1001/abcdef1234/?p=1">&gt;</a><a href="https://e-hentai.org/g/1001/abcdef1234/?p=8">&gt;&gt;</a></div>
<div id="gdt" class="gt200">
<a href="https://e-hentai.org/s/aaaa1111/1001-1"><div title="Page 1: one.jpg" style="width:171px;height:300px;background:transparent url(https://img.example/sprite.webp) -0px 0 no-repeat"></div></a>
<a href="https://e-hentai.org/s/bbbb2222/1001-2"><div title="Page 2: two.jpg" style="width:200px;height:114px;background:transparent url(https://img.example/sprite.webp) -200px -100px no-repeat"></div></a>
</div>
"""


class CookieAndParamTests(unittest.TestCase):
    def test_parse_cookie_header_keeps_pairs_and_skips_empty(self):
        self.assertEqual(
            parse_cookie_header("igneous=abc; ipb_member_id=1 ; ;broken"),
            {"igneous": "abc", "ipb_member_id": "1"},
        )

    def test_build_search_params_encodes_categories_as_excluded_mask(self):
        params = build_search_params("test", categories=["Doujinshi", "Manga"], min_rating=3)
        self.assertEqual(params["f_search"], "test")
        self.assertEqual(params["f_cats"], "1017")
        self.assertEqual(params["f_srdd"], "3")
        self.assertEqual(params["advsearch"], "1")

    def test_build_search_params_omits_mask_when_all_categories_selected(self):
        params = build_search_params("", categories=["Doujinshi", "Manga"])
        self.assertEqual(params["f_cats"], "1017")
        all_names = ["Doujinshi", "Manga", "Artist CG", "Game CG", "Western", "Non-H", "Image Set", "Cosplay", "Asian Porn", "Misc"]
        self.assertNotIn("f_cats", build_search_params("", categories=all_names))
        self.assertNotIn("advsearch", build_search_params(""))

    def test_build_search_params_appends_cursor_and_advanced_filters(self):
        params = build_search_params("x", page_from=10, page_to=50, torrent=True, expunged=True, cursor="next:4380427")
        self.assertEqual(params["next"], "4380427")
        self.assertEqual(params["f_spf"], "10")
        self.assertEqual(params["f_spt"], "50")
        self.assertEqual(params["f_sto"], "on")
        self.assertEqual(params["f_sh"], "on")
        self.assertEqual(params["advsearch"], "1")

    def test_collect_auth_cookies_prefers_site_domain_and_formats_header(self):
        from types import SimpleNamespace

        jar = [
            SimpleNamespace(name="ipb_member_id", value="7", domain=".e-hentai.org"),
            SimpleNamespace(name="ipb_pass_hash", value="hash", domain=".e-hentai.org"),
            SimpleNamespace(name="igneous", value="eh", domain=".e-hentai.org"),
            SimpleNamespace(name="igneous", value="ex", domain=".exhentai.org"),
            SimpleNamespace(name="other", value="ignored", domain=".e-hentai.org"),
        ]
        self.assertEqual(collect_auth_cookies(jar, "exhentai.org"), {
            "ipb_member_id": "7", "ipb_pass_hash": "hash", "igneous": "ex",
        })
        self.assertEqual(collect_auth_cookies(jar, "e-hentai.org")["igneous"], "eh")
        self.assertEqual(
            format_cookie_header({"ipb_member_id": "7", "ipb_pass_hash": "h", "igneous": "i"}),
            "ipb_member_id=7; ipb_pass_hash=h; igneous=i",
        )

    def test_complete_login_rejects_incomplete_cookies_without_network(self):
        with self.assertRaises(EhError) as ctx:
            EhClient().complete_login("igneous=abc")
        self.assertIn("登录", str(ctx.exception))


class ListParserTests(unittest.TestCase):
    def test_parse_gallery_list_reads_rows_and_cursor(self):
        result = parse_gallery_list(LIST_HTML)
        self.assertEqual(len(result["galleries"]), 2)
        first = result["galleries"][0]
        self.assertEqual(first["galleryUrl"], "https://e-hentai.org/g/1001/abcdef1234/")
        self.assertEqual(first["gid"], "1001")
        self.assertEqual(first["token"], "abcdef1234")
        self.assertEqual(first["title"], "First & Title")
        self.assertEqual(first["category"], "Doujinshi")
        self.assertEqual(first["thumbnail"], "https://ehgt.org/t/1.webp")
        self.assertEqual(first["pages"], 179)
        self.assertEqual(first["uploader"], "tester")
        self.assertEqual(first["posted"], "2026-12-17 09:35")
        self.assertEqual(first["tags"], ["female:swimsuit"])
        self.assertEqual(first["rating"], 2.5)
        self.assertIsNone(result["galleries"][1]["rating"])
        self.assertEqual(result["galleries"][1]["category"], "Western")
        self.assertEqual(result["galleries"][1]["thumbnail"], "https://ehgt.org/t/2.webp")
        self.assertEqual(result["nextCursor"], "next:4380427")
        self.assertIsNone(result["prevCursor"])
        self.assertEqual(result["totalText"], "Found about 3,404 results.")


class GalleryParserTests(unittest.TestCase):
    def test_parse_gallery_page_extracts_metadata_tags_and_thumbs(self):
        detail = parse_gallery_page(GALLERY_HTML, "https://e-hentai.org/g/1001/abcdef1234/")
        self.assertEqual(detail["title"], "Sample Gallery")
        self.assertEqual(detail["category"], "Doujinshi")
        self.assertEqual(detail["pages"], 179)
        self.assertEqual(detail["uploader"], "velius11")
        self.assertEqual(detail["language"], "Japanese")
        self.assertEqual(detail["fileSize"], "86.08 MiB")
        self.assertEqual(detail["favorited"], "78 times")
        self.assertEqual(detail["rating"], 2.88)
        self.assertEqual(detail["ratingCount"], 20)
        self.assertEqual(detail["tags"], [
            {"namespace": "female", "tag": "swimsuit"},
            {"namespace": "parody", "tag": "test series"},
        ])
        self.assertEqual(detail["thumbPages"], 9)
        self.assertEqual(len(detail["thumbnails"]), 2)
        first = detail["thumbnails"][0]
        self.assertEqual(first["index"], 1)
        self.assertEqual(first["url"], "https://e-hentai.org/s/aaaa1111/1001-1")
        self.assertEqual(first["thumb"], {
            "sprite": "https://img.example/sprite.webp", "x": 0, "y": 0, "width": 171, "height": 300,
        })
        second = detail["thumbnails"][1]["thumb"]
        self.assertEqual((second["x"], second["y"], second["width"], second["height"]), (200, 100, 200, 114))
        self.assertEqual(detail["firstPageUrl"], "https://e-hentai.org/s/aaaa1111/1001-1")

    def test_parse_page_links_sorts_by_index(self):
        pages = parse_page_links(GALLERY_HTML)
        self.assertEqual([page["index"] for page in pages], [1, 2])


class ImageUrlTests(unittest.TestCase):
    def test_extract_image_url_prefers_img_tag_over_ads(self):
        html = '<img id="img" src="https://img.example/1.jpg" /><script src="//ad/jads.js"></script><img src="https://other/x.png">'
        self.assertEqual(extract_image_url(html), "https://img.example/1.jpg")

    def test_extract_image_url_falls_back_to_jads_neighbour(self):
        html = '<script src="//ad/jads.js"></script><img src="https://img.example/2.png">'
        self.assertEqual(extract_image_url(html), "https://img.example/2.png")
        self.assertIsNone(extract_image_url("<p>nothing</p>"))


class ClientValidationTests(unittest.TestCase):
    def test_parse_list_rating_decodes_sprite_positions(self):
        cases = [
            ("background-position:0px -1px;opacity:0.4", 5.0),
            ("background-position:0px -21px;opacity:1", 4.5),
            ("background-position:-16px -1px;opacity:1", 4.0),
            ("background-position:-32px -21px;opacity:0.53", 2.5),
            ("background-position:-48px -1px;opacity:0.73", 2.0),
            ("background-position:-48px -21px;opacity:0.6", 1.5),
            ("background-position:-64px -21px;opacity:0.4", 0.5),
            ("background-position:-80px -1px;opacity:1", None),
        ]
        for style, expected in cases:
            with self.subTest(style=style):
                # style attribute before class attribute must also work
                tag = f'<div style="{style}" class="ir small"></div>'
                self.assertEqual(parse_list_rating(tag), expected)
        self.assertIsNone(parse_list_rating("<div><div>10 pages</div></div>"))

    def test_favorites_without_cookie_raises_login_error(self):
        client = EhClient()
        with self.assertRaises(EhError):
            client.favorites(0)

    def test_reader_page_rejects_invalid_index(self):
        client = EhClient()
        with self.assertRaises(EhError):
            client.reader_page("https://e-hentai.org/g/1/abc/", 0)
        with self.assertRaises(EhError):
            client.reader_page("https://e-hentai.org/g/1/abc/", "not-a-number")

    def test_gallery_rejects_malformed_url(self):
        with self.assertRaises(EhError):
            EhClient().gallery("https://e-hentai.org/favorites.php")

    def test_gallery_follows_content_warning_link(self):
        from types import SimpleNamespace
        from unittest.mock import patch

        warning = (
            '<html><body><h1>Content Warning</h1>'
            '<a href="https://e-hentai.org/g/1001/abcdef1234/?nw=session">View Gallery</a>'
            "</body></html>"
        )
        calls = []

        def fake_fetch(url, timeout=15):
            calls.append(url)
            text = warning if len(calls) == 1 else GALLERY_HTML
            return SimpleNamespace(text=text, url=url, status_code=200)

        client = EhClient()
        with patch.object(client, "_fetch", side_effect=fake_fetch):
            detail = client.gallery("https://e-hentai.org/g/1001/abcdef1234/")
        self.assertEqual(calls, [
            "https://e-hentai.org/g/1001/abcdef1234/",
            "https://e-hentai.org/g/1001/abcdef1234/?nw=session",
        ])
        self.assertEqual(detail["pages"], 179)
        self.assertEqual(len(detail["thumbnails"]), 2)

    def test_gallery_raises_when_content_warning_persists(self):
        from types import SimpleNamespace
        from unittest.mock import patch

        warning = '<h1>Content Warning</h1><a href="?nw=session">View Gallery</a>'
        client = EhClient()
        with patch.object(client, "_fetch", return_value=SimpleNamespace(text=warning, url="u", status_code=200)):
            with self.assertRaises(EhError) as ctx:
                client.gallery("https://e-hentai.org/g/1001/abcdef1234/")
        self.assertIn("内容警告", str(ctx.exception))

    def test_gallery_rejects_page_without_gallery_data(self):
        from types import SimpleNamespace
        from unittest.mock import patch

        client = EhClient()
        with patch.object(client, "_fetch", return_value=SimpleNamespace(
            text="<html><body><p>Gallery not found</p></body></html>", url="u", status_code=200,
        )):
            with self.assertRaises(EhError) as ctx:
                client.gallery("https://e-hentai.org/g/1001/abcdef1234/")
        self.assertIn("未能解析", str(ctx.exception))

    def test_thumbnail_url_allowlist(self):
        self.assertTrue(is_allowed_thumbnail_url("https://ehgt.org/w/02/888/1.webp"))
        self.assertTrue(is_allowed_thumbnail_url("https://s.exhentai.org/t/1.jpg"))
        self.assertFalse(is_allowed_thumbnail_url("https://evil.example/1.jpg"))
        self.assertFalse(is_allowed_thumbnail_url("file:///etc/passwd"))
        with self.assertRaises(EhError):
            EhClient().thumbnail("https://127.0.0.1/secret")

    def test_exhentai_client_uses_exhentai_base(self):
        client = EhClient(site="ex-hentai", cookie="igneous=token; ipb_member_id=7")
        self.assertEqual(client.base_url, "https://exhentai.org")
        self.assertEqual(client.session.cookies.get("igneous"), "token")

    def test_blank_proxy_host_uses_direct_connection(self):
        direct = EhClient(proxy_host="")
        self.assertEqual(direct.session.proxies, {})
        self.assertFalse(direct.session.trust_env)
        proxied = EhClient(proxy_host="127.0.0.1", proxy_port=7890)
        self.assertEqual(proxied.session.proxies["https"], "127.0.0.1:7890")
        self.assertTrue(proxied.session.trust_env)


class LibraryServiceTests(unittest.TestCase):
    class FakeClient:
        def __init__(self, **options):
            self.options = options
            self.calls = []

        def popular(self):
            self.calls.append(("popular", {}))
            return {"galleries": [], "nextCursor": None, "prevCursor": None, "totalText": ""}

        def search(self, **kwargs):
            self.calls.append(("search", kwargs))
            return {"galleries": [], "nextCursor": None, "prevCursor": None, "totalText": ""}

        def favorites(self, **kwargs):
            self.calls.append(("favorites", kwargs))
            return {"galleries": [], "nextCursor": None, "prevCursor": None, "totalText": ""}

        def gallery(self, url):
            self.calls.append(("gallery", url))
            return {"galleryUrl": url}

        def reader_page(self, **kwargs):
            self.calls.append(("reader_page", kwargs))
            return {"index": kwargs["index"]}

        def thumbnail(self, url):
            self.calls.append(("thumbnail", url))
            return {"url": url, "mime": "image/webp", "content": b"RIFF\x00\x00\x00\x00WEBP"}

        def complete_login(self):
            self.calls.append(("complete_login", {}))
            return {"cookie": "ipb_member_id=7; ipb_pass_hash=h; igneous=i", "site": self.options["site"]}

    def test_popular_action_forwards_connection_options(self):
        created = []

        def factory(**options):
            client = self.FakeClient(**options)
            created.append(client)
            return client

        result = LibraryService(client_factory=factory).handle(
            "popular", {"proxy_host": "", "proxy_port": "7890", "site": "e-hentai"},
        )
        self.assertEqual(created[0].options["proxy_host"], "")
        self.assertEqual(created[0].calls[0][0], "popular")
        self.assertEqual(result["galleries"], [])

    def test_search_maps_payload_to_client_options(self):
        created = []

        def factory(**options):
            client = self.FakeClient(**options)
            created.append(client)
            return client

        service = LibraryService(client_factory=factory)
        service.handle("search", {
            "query": "test", "categories": ["Manga"], "min_rating": "4",
            "proxy_host": "127.0.0.1", "proxy_port": "7890", "site": "ex-hentai", "cookie": "a=b",
        })
        self.assertEqual(created[0].options, {
            "proxy_host": "127.0.0.1", "proxy_port": 7890, "site": "ex-hentai", "cookie": "a=b",
        })
        self.assertEqual(created[0].calls[0][0], "search")
        self.assertEqual(created[0].calls[0][1]["min_rating"], 4)

    def test_blank_proxy_host_is_forwarded_to_client(self):
        created = []

        def factory(**options):
            created.append(options)
            return self.FakeClient(**options)

        LibraryService(client_factory=factory).handle(
            "search", {"proxy_host": "", "proxy_port": "7890"},
        )
        self.assertEqual(created[0]["proxy_host"], "")
        self.assertEqual(created[0]["proxy_port"], 7890)

    def test_reuses_client_for_same_connection_options(self):
        created = []

        def factory(**options):
            client = self.FakeClient(**options)
            created.append(client)
            return client

        service = LibraryService(client_factory=factory)
        payload = {
            "proxy_host": "127.0.0.1", "proxy_port": "7890",
            "site": "e-hentai", "cookie": "a=b",
        }
        service.handle("popular", payload)
        service.handle("popular", payload)
        self.assertEqual(len(created), 1)
        self.assertEqual(len(created[0].calls), 2)

    def test_new_client_when_connection_options_change(self):
        created = []

        def factory(**options):
            client = self.FakeClient(**options)
            created.append(client)
            return client

        service = LibraryService(client_factory=factory)
        service.handle("popular", {"proxy_host": "", "proxy_port": "7890"})
        service.handle("popular", {"proxy_host": "", "proxy_port": "7891"})
        service.handle("popular", {"proxy_host": "", "proxy_port": "7890"})
        self.assertEqual(len(created), 2)

    def test_thumbnail_is_cached_on_disk(self):
        import tempfile
        from pathlib import Path

        created = []

        def factory(**options):
            client = self.FakeClient(**options)
            created.append(client)
            return client

        with tempfile.TemporaryDirectory() as tmp:
            service = LibraryService(client_factory=factory, thumb_cache_dir=tmp)
            payload = {
                "url": "https://ehgt.org/w/01/a.webp",
                "proxy_host": "", "proxy_port": "7890",
            }
            first = service.handle("thumbnail", payload)
            second = service.handle("thumbnail", payload)
            self.assertEqual(first["file"], second["file"])
            self.assertTrue(first["file"].endswith(".img"))
            self.assertEqual(
                (Path(tmp) / first["file"]).read_bytes(), b"RIFF\x00\x00\x00\x00WEBP",
            )
            self.assertEqual(len(created), 1)
            self.assertEqual([call[0] for call in created[0].calls], ["thumbnail"])

            created.clear()
            fresh = LibraryService(client_factory=factory, thumb_cache_dir=tmp)
            again = fresh.handle("thumbnail", payload)
            self.assertEqual(again["file"], first["file"])
            self.assertEqual(created, [])

    def test_invalid_proxy_port_raises(self):
        service = LibraryService(client_factory=self.FakeClient)
        with self.assertRaises(EhError):
            service.handle("search", {"proxy_port": "abc"})

    def test_login_forwards_browser_cookies_and_connection_options(self):
        created = []

        def factory(**options):
            client = self.FakeClient(**options)
            created.append(client)
            return client

        result = LibraryService(client_factory=factory).handle("login", {
            "cookie": "ipb_member_id=7; ipb_pass_hash=h",
            "proxy_host": "", "proxy_port": "7890", "site": "ex-hentai",
        })
        self.assertEqual(created[0].options, {
            "proxy_host": "", "proxy_port": 7890, "site": "ex-hentai",
            "cookie": "ipb_member_id=7; ipb_pass_hash=h",
        })
        self.assertEqual(created[0].calls[0][0], "complete_login")
        self.assertEqual(result["site"], "ex-hentai")

    def test_login_requires_browser_cookie(self):
        service = LibraryService(client_factory=self.FakeClient)
        with self.assertRaises(EhError) as ctx:
            service.handle("login", {"cookie": "   "})
        self.assertIn("登录", str(ctx.exception))

    def test_unknown_action_raises(self):
        with self.assertRaises(EhError):
            LibraryService(client_factory=self.FakeClient).handle("download", {})


class NetworkResilienceTests(unittest.TestCase):
    def test_popular_requests_path_without_redirecting_query(self):
        client = EhClient(proxy_host="", proxy_port=7890)
        with unittest.mock.patch.object(client, "_list_page", return_value={
            "galleries": [], "nextCursor": "next:1", "prevCursor": "prev:1", "totalText": "",
        }) as mocked:
            result = client.popular()
        mocked.assert_called_once_with("/popular", {})
        self.assertIsNone(result["nextCursor"])
        self.assertIsNone(result["prevCursor"])

    def test_fetch_falls_back_to_direct_and_disables_refused_proxy(self):
        import requests

        client = EhClient(proxy_host="127.0.0.1", proxy_port=1)
        sentinel = object()
        seen_sessions = []

        def fake_once(session, url, headers, timeout, total_timeout):
            seen_sessions.append(session)
            if session.proxies:
                raise requests.exceptions.ProxyError("connection refused")
            return sentinel

        with unittest.mock.patch.object(client, "_fetch_once", side_effect=fake_once), \
             unittest.mock.patch("time.sleep"):
            result = client._fetch("https://e-hentai.org/popular")

        self.assertIs(result, sentinel)
        self.assertTrue(client._proxy_refused)
        # First attempt went through proxy, second through a direct session.
        self.assertTrue(seen_sessions[0].proxies)
        self.assertFalse(seen_sessions[1].proxies)
        # Later requests skip the dead proxy entirely.
        with unittest.mock.patch.object(client, "_fetch_once", side_effect=fake_once):
            client._fetch("https://e-hentai.org/popular")
        self.assertFalse(seen_sessions[-1].proxies)

    def test_fetch_once_aborts_on_total_timeout(self):
        import requests
        from types import SimpleNamespace

        client = EhClient(proxy_host="")

        class SlowResponse:
            headers = {}
            encoding = "utf-8"
            status_code = 200
            url = "https://e-hentai.org/popular"

            def iter_content(self, chunk_size=65536):
                yield b"a"
                yield b"b"

            def close(self):
                pass

        session = requests.Session()
        with unittest.mock.patch.object(session, "get", return_value=SlowResponse()), \
             unittest.mock.patch("eh_client.time.monotonic", side_effect=[0.0, 1.0, 30.0]):
            with self.assertRaises(requests.ReadTimeout):
                client._fetch_once(session, "https://e-hentai.org/popular", {}, (1, 2), 20.0)

    def test_thumbnail_uses_dedicated_pool_and_fetches_bytes(self):
        from types import SimpleNamespace

        client = EhClient(proxy_host="")
        fake_response = SimpleNamespace(
            status_code=200, content=b"webpbytes",
            headers={"Content-Type": "image/webp"},
        )
        with unittest.mock.patch.object(client, "_fetch", return_value=fake_response) as mocked:
            result = client.thumbnail("https://ehgt.org/w/02/1/abc.webp")
        self.assertEqual(result["content"], b"webpbytes")
        self.assertEqual(mocked.call_args.kwargs["kind"], "thumb")


class ReaderCacheTests(unittest.TestCase):
    def test_reader_page_caches_to_disk_and_serves_repeat_without_network(self):
        import tempfile
        from pathlib import Path
        from library_service import LibraryService

        calls = []

        class FakeReaderClient:
            def reader_page(self, **kwargs):
                calls.append(kwargs)
                return {
                    "index": kwargs["index"], "pageUrl": "https://e-hentai.org/s/abc/1-1",
                    "size": 11, "mime": "image/jpeg", "content": b"jpeg-bytes!",
                }

        with tempfile.TemporaryDirectory() as tmp:
            service = LibraryService(client_factory=lambda **kw: FakeReaderClient(), thumb_cache_dir=tmp)
            payload = {"gallery_url": "https://e-hentai.org/g/1/abc/", "index": 1}
            first = service.handle("reader_page", payload)
            second = service.handle("reader_page", payload)

            self.assertEqual(first["file"], second["file"])
            self.assertNotIn("dataUrl", first)
            self.assertTrue(second.get("cached"))
            self.assertEqual(len(calls), 1, "second read must be served from disk cache")
            self.assertTrue((Path(tmp) / first["file"]).is_file())
            self.assertEqual(first["file"][:7], "reader_")

    def test_reader_cache_prune_respects_file_cap_and_leaves_covers_alone(self):
        import tempfile
        from pathlib import Path
        import library_service as ls

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            old_cap = ls.READER_CACHE_MAX_FILES
            ls.READER_CACHE_MAX_FILES = 5
            try:
                for i in range(8):
                    p = root / f"reader_{i:040d}.img"
                    p.write_bytes(b"x" * 100)
                    import os, time
                    os.utime(p, (time.time() - 100 + i, time.time() - 100 + i))
                cover = root / f"{'a' * 40}.img"
                cover.write_bytes(b"cover")

                service = ls.LibraryService(thumb_cache_dir=root)
                service._prune_reader_cache()
                service._prune_thumb_cache()

                remaining = sorted(p.name for p in root.glob("reader_*.img"))
                self.assertEqual(len(remaining), 5)
                self.assertTrue(cover.exists(), "cover pruning must not delete cover files here")
                self.assertIn(cover.name, [p.name for p in root.glob("*.img")])
            finally:
                ls.READER_CACHE_MAX_FILES = old_cap

    def test_reader_page_rejects_non_positive_index(self):
        from library_service import LibraryService
        from eh_client import EhError

        service = LibraryService()
        with self.assertRaises(EhError):
            service.reader_page({"gallery_url": "https://e-hentai.org/g/1/abc/", "index": 0})


if __name__ == "__main__":
    unittest.main()
