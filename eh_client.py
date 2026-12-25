"""Client and HTML parsers for browsing e-hentai.org and exhentai.org.

The site markup is parsed with regular expressions so the packaged engine
keeps its small dependency set.  Every parser works on HTML strings and is
covered by offline fixture tests; network access only happens in ``EhClient``.
"""

from __future__ import annotations

import base64
import re
import time
from html import unescape
from typing import Any, Optional
from urllib.parse import parse_qs, urlencode, urljoin, urlsplit

import requests
from requests.adapters import HTTPAdapter
from loguru import logger

SITE_BASES = {
    "e-hentai": "https://e-hentai.org",
    "ex-hentai": "https://exhentai.org",
}

CATEGORIES = [
    ("Doujinshi", 2),
    ("Manga", 4),
    ("Artist CG", 8),
    ("Game CG", 16),
    ("Western", 512),
    ("Non-H", 256),
    ("Image Set", 32),
    ("Cosplay", 64),
    ("Asian Porn", 128),
    ("Misc", 1),
]
ALL_CATEGORY_MASK = 1023
CATEGORY_BY_CLASS = {
    "ct2": "Doujinshi", "ct3": "Manga", "ct4": "Artist CG", "ct5": "Game CG",
    "cta": "Western", "ct9": "Non-H", "ct6": "Image Set", "ct7": "Cosplay",
    "ct8": "Asian Porn", "ct1": "Misc",
}

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36"
)


class EhError(Exception):
    """User-facing error raised for failed site requests or parsing."""


def base_url_for(site: str) -> str:
    return SITE_BASES.get((site or "e-hentai").strip(), SITE_BASES["e-hentai"])


def build_proxies(proxy_host: str, proxy_port: int) -> dict[str, str]:
    """Return a requests proxy mapping, or an empty dict for direct access."""
    host = (proxy_host or "").strip()
    if not host:
        return {}
    return {
        "http": f"{host}:{proxy_port}",
        "https": f"{host}:{proxy_port}",
    }


def parse_cookie_header(raw: str) -> dict[str, str]:
    cookies: dict[str, str] = {}
    for part in (raw or "").split(";"):
        if "=" not in part:
            continue
        name, value = part.split("=", 1)
        name = name.strip()
        if name:
            cookies[name] = value.strip()
    return cookies


AUTH_COOKIE_NAMES = ("ipb_member_id", "ipb_pass_hash", "igneous")
SITE_COOKIE_DOMAINS = ("e-hentai.org", "exhentai.org")


def collect_auth_cookies(cookies, prefer_domain: str = "") -> dict[str, str]:
    """Pick the login cookies out of a requests cookie jar or cookie list.

    The same cookie name can exist for several domains after a browser login;
    prefer values for ``prefer_domain`` (e.g. exhentai.org), then the site's
    own domains, then domain-less cookies.
    """
    picked: dict[str, str] = {}
    ranks: dict[str, int] = {}
    prefer = (prefer_domain or "").lower()
    for cookie in cookies:
        name = getattr(cookie, "name", "")
        value = getattr(cookie, "value", "")
        if name not in AUTH_COOKIE_NAMES or not value:
            continue
        domain = (getattr(cookie, "domain", "") or "").lstrip(".").lower()
        rank = 0
        if not domain:
            rank = 1
        if prefer and (domain == prefer or prefer.endswith(f".{domain}")):
            rank = 2
        elif any(domain == item or domain.endswith(f".{item}") for item in SITE_COOKIE_DOMAINS):
            rank = max(rank, 1)
        if name not in picked or rank >= ranks[name]:
            picked[name] = value
            ranks[name] = rank
    return picked


def format_cookie_header(cookies: dict[str, str]) -> str:
    return "; ".join(
        f"{name}={cookies[name]}" for name in AUTH_COOKIE_NAMES if cookies.get(name)
    )


def clean_text(value: str) -> str:
    return unescape(re.sub(r"<[^>]+>", "", value or "")).strip()


def build_search_params(query: str = "", categories: Optional[list[str]] = None,
                        min_rating: int = 0, page_from: Optional[int] = None,
                        page_to: Optional[int] = None, torrent: bool = False,
                        expunged: bool = False, cursor: Optional[str] = None) -> dict[str, str]:
    params: dict[str, str] = {}
    if query.strip():
        params["f_search"] = query.strip()
    if categories:
        selected = {name for name in categories}
        mask = sum(bit for name, bit in CATEGORIES if name in selected)
        excluded = ALL_CATEGORY_MASK & ~mask
        if excluded:
            params["f_cats"] = str(excluded)
    advanced = False
    if min_rating and int(min_rating) > 0:
        params["f_srdd"] = str(int(min_rating))
        advanced = True
    if page_from:
        params["f_spf"] = str(int(page_from))
        advanced = True
    if page_to:
        params["f_spt"] = str(int(page_to))
        advanced = True
    if torrent:
        params["f_sto"] = "on"
        advanced = True
    if expunged:
        params["f_sh"] = "on"
        advanced = True
    if advanced:
        params["advsearch"] = "1"
    if cursor:
        direction, _, token = cursor.partition(":")
        if direction in {"next", "prev"} and token:
            params[direction] = token
    return params


def parse_list_rating(row_html: str) -> Optional[float]:
    """Decode the list-page ``.ir`` star sprite into a 0.5-step star rating.

    The compact list renders rating icons via CSS sprite coordinates:
    ``x`` is ``0, -16, -32, -48, -64`` for ``5, 4, 3, 2, 1`` star bases and
    ``y == -21`` shifts down half a star (vs ``y == -1`` for whole stars).
    ``opacity`` is only a CSS fade style and carries no rating value.  Unrated
    galleries do not render an ``.ir`` tag and yield ``None``.
    """
    for tag in re.findall(r"<[^>]*>", row_html):
        if not re.search(r'class="[^"]*\bir\b[^"]*"', tag):
            continue
        style_match = re.search(r'style="([^"]*)"', tag)
        if not style_match:
            continue
        pos = re.search(r"background-position:\s*(-?\d+)px\s+(-?\d+)px", style_match.group(1))
        if not pos:
            continue
        x, y = int(pos.group(1)), int(pos.group(2))
        if x <= -80:
            return None
        value = (5 + x // 16) - (0.5 if y <= -11 else 0)
        return max(0.5, min(5.0, round(value * 2) / 2))
    return None


def parse_gallery_rows(html_text: str) -> list[dict[str, Any]]:
    """Parse compact search/favorites rows (``table.itg.gltc``)."""
    table = re.search(r'<table class="itg[^"]*gltc[^"]*">(.*?)</table>', html_text, re.S)
    if not table:
        return parse_gallery_cards(html_text)
    galleries: list[dict[str, Any]] = []
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", table.group(1), re.S):
        link = re.search(r'<a href="([^"]*/g/\d+/[0-9A-Za-z]+/?)"', row)
        if not link:
            continue
        gallery_url = urljoin("https://e-hentai.org", unescape(link.group(1)))
        ids = re.search(r"/g/(\d+)/([0-9A-Za-z]+)", gallery_url)
        title_match = re.search(r'<div class="glink">(.*?)</div>', row, re.S)
        title = clean_text(title_match.group(1)) if title_match else ""
        image = re.search(r"<img[^>]+>", row)
        thumbnail = ""
        if image:
            tag = image.group(0)
            source = re.search(r'data-src="([^"]+)"', tag) or re.search(r'src="([^"]+)"', tag)
            if source and not source.group(1).startswith("data:"):
                thumbnail = unescape(source.group(1))
        category = ""
        cat = re.search(r'class="cn\s+(ct\w+)"', row)
        if cat:
            category = CATEGORY_BY_CLASS.get(cat.group(1), "")
        pages_match = re.findall(r"(\d[\d,]*)\s*pages", row)
        pages = int(pages_match[-1].replace(",", "")) if pages_match else 0
        uploader_match = re.search(r'href="[^"]*/uploader/[^"]+"[^>]*>([^<]*)<', row)
        posted_match = re.search(r'id="posted_\d+">([^<]+)<', row)
        tags = [unescape(item) for item in re.findall(r'class="gt"\s+title="([^"]*)"', row)]
        galleries.append({
            "galleryUrl": gallery_url,
            "gid": ids.group(1) if ids else "",
            "token": ids.group(2) if ids else "",
            "title": title,
            "category": category,
            "thumbnail": thumbnail,
            "pages": pages,
            "uploader": unescape(uploader_match.group(1)).strip() if uploader_match else "",
            "posted": posted_match.group(1).strip() if posted_match else "",
            "tags": tags,
            "rating": parse_list_rating(row),
        })
    return galleries


def parse_gallery_cards(html_text: str) -> list[dict[str, Any]]:
    """Fallback parser for the thumbnail-grid layout (``div.itg.gld``)."""
    galleries: list[dict[str, Any]] = []
    pattern = re.compile(
        r'<a href="([^"]*/g/(\d+)/([0-9A-Za-z]+)/?)"[^>]*>(.*?)</a>', re.S,
    )
    for match in pattern.finditer(html_text):
        gallery_url = urljoin("https://e-hentai.org", unescape(match.group(1)))
        body = match.group(4)
        if "/s/" in gallery_url or gallery_url in {item["galleryUrl"] for item in galleries}:
            continue
        image = re.search(r"<img[^>]+>", body)
        if not image:
            continue
        tag = image.group(0)
        alt = re.search(r'(?:title|alt)="([^"]*)"', tag)
        title = unescape(alt.group(1)).strip() if alt else ""
        source = re.search(r'data-src="([^"]+)"', tag) or re.search(r'src="([^"]+)"', tag)
        galleries.append({
            "galleryUrl": gallery_url,
            "gid": match.group(2),
            "token": match.group(3),
            "title": title,
            "category": "",
            "thumbnail": unescape(source.group(1)) if source else "",
            "pages": 0,
            "uploader": "",
            "posted": "",
            "tags": [],
            "rating": parse_list_rating(body),
        })
    return galleries


def _cursor_from_link(html_text: str, link_id: str) -> Optional[str]:
    patterns = [
        rf'<a[^>]*id="{link_id}"[^>]*href="([^"]+)"',
        rf'<a[^>]*href="([^"]+)"[^>]*id="{link_id}"',
    ]
    href = None
    for pattern in patterns:
        match = re.search(pattern, html_text)
        if match:
            href = unescape(match.group(1))
            break
    if not href:
        js = re.search(rf'var {link_id.replace("u", "")}url="([^"]*)"', html_text)
        if js and js.group(1):
            href = unescape(js.group(1))
    if not href:
        return None
    query = parse_qs(urlsplit(href).query)
    for direction in ("next", "prev"):
        values = query.get(direction)
        if values and values[0]:
            return f"{direction}:{values[0]}"
    return None


def parse_gallery_list(html_text: str) -> dict[str, Any]:
    total_match = re.search(r"Found[^<]*?results?\.?", html_text)
    return {
        "galleries": parse_gallery_rows(html_text),
        "nextCursor": _cursor_from_link(html_text, "unext"),
        "prevCursor": _cursor_from_link(html_text, "uprev"),
        "totalText": clean_text(total_match.group(0)) if total_match else "",
    }


def parse_page_links(html_text: str) -> list[dict[str, Any]]:
    """Extract page links and sprite thumbnails from a gallery page chunk."""
    pages: list[dict[str, Any]] = []
    pattern = re.compile(
        r'<a href="([^"]+/s/[^"]+)"[^>]*>\s*<div title="Page (\d+): ([^"]*)" style="([^"]*)"',
        re.S,
    )
    for href, index, filename, style in pattern.findall(html_text):
        width = re.search(r"width:(\d+)px", style)
        height = re.search(r"height:(\d+)px", style)
        sprite = re.search(r"url\(([^)]+)\)", style)
        offsets = re.search(r"url\([^)]+\)\s+(-?\d+)px\s+(-?\d+)(?:px)?", style)
        pages.append({
            "index": int(index),
            "url": urljoin("https://e-hentai.org", unescape(href)),
            "filename": unescape(filename),
            "thumb": {
                "sprite": unescape(sprite.group(1)) if sprite else "",
                "x": abs(int(offsets.group(1))) if offsets else 0,
                "y": abs(int(offsets.group(2))) if offsets else 0,
                "width": int(width.group(1)) if width else 0,
                "height": int(height.group(1)) if height else 0,
            },
        })
    pages.sort(key=lambda item: item["index"])
    return pages


def parse_gallery_page(html_text: str, url: str) -> dict[str, Any]:
    title_match = re.search(r'<h1[^>]*id="gn"[^>]*>(.*?)</h1>', html_text, re.S)
    title = clean_text(title_match.group(1)) if title_match else ""
    ids = re.search(r"/g/(\d+)/([0-9A-Za-z]+)", url)
    category = ""
    cat = re.search(r'id="gdc"[^>]*>\s*<div class="cs\s+(ct\w+)"[^>]*>([^<]+)</div>', html_text, re.S)
    if cat:
        category = clean_text(cat.group(2)) or CATEGORY_BY_CLASS.get(cat.group(1), "")
    info: dict[str, str] = {}
    for label, value in re.findall(
        r'<td class="gdt1">([^<]+?)</td>\s*<td class="gdt2"[^>]*>(.*?)</td>', html_text, re.S,
    ):
        info[clean_text(label).rstrip(":")] = clean_text(value)
    pages = 0
    if info.get("Length"):
        count = re.search(r"(\d[\d,]*)", info["Length"])
        pages = int(count.group(1).replace(",", "")) if count else 0
    uploader_match = re.search(
        r'id="gdn".*?<a href="[^"]*/uploader/[^"]+"[^>]*>([^<]+)</a>', html_text, re.S,
    )
    rating_match = re.search(r'id="rating_label"[^>]*>\s*Average:\s*([\d.]+)', html_text)
    count_match = re.search(r'id="rating_count"[^>]*>([\d,]+)<', html_text)
    tags: list[dict[str, str]] = []
    taglist = re.search(r'id="taglist".*?</table>', html_text, re.S)
    if taglist:
        for row in re.findall(r"<tr>(.*?)</tr>", taglist.group(0), re.S):
            namespace_match = re.search(r'<td class="tc">([^<]+)</td>', row)
            namespace = clean_text(namespace_match.group(1)).rstrip(":") if namespace_match else ""
            for tag in re.findall(r'<div[^>]*class="(?:gtl|gtw|gt)"[^>]*>.*?<a[^>]*>(.*?)</a>', row, re.S):
                tags.append({"namespace": namespace, "tag": clean_text(tag)})
    thumbnails = parse_page_links(html_text)
    chunk_links = [int(value) for value in re.findall(r"\?p=(\d+)", html_text)]
    thumb_pages = (max(chunk_links) + 1) if chunk_links else 1
    canonical_url = f"https://e-hentai.org/g/{ids.group(1)}/{ids.group(2)}/" if ids else url
    return {
        "galleryUrl": canonical_url,
        "gid": ids.group(1) if ids else "",
        "token": ids.group(2) if ids else "",
        "title": title,
        "category": category,
        "pages": pages,
        "uploader": clean_text(uploader_match.group(1)) if uploader_match else "",
        "posted": info.get("Posted", ""),
        "language": info.get("Language", ""),
        "fileSize": info.get("File Size", ""),
        "favorited": info.get("Favorited", ""),
        "rating": float(rating_match.group(1)) if rating_match else None,
        "ratingCount": int(count_match.group(1).replace(",", "")) if count_match else 0,
        "tags": tags,
        "thumbnails": thumbnails,
        "firstPageUrl": thumbnails[0]["url"] if thumbnails else None,
        "thumbPages": thumb_pages,
    }


def extract_image_url(html_text: str) -> Optional[str]:
    """Return the full-size image URL from a /s/ reader page."""
    for pattern in (
        r'<img[^>]*id="img"[^>]*src="([^"]+)"',
        r'<img[^>]*src="([^"]+)"[^>]*id="img"',
    ):
        match = re.search(pattern, html_text)
        if match:
            return unescape(match.group(1))
    sources = re.findall(r'src="(.*?)"', html_text)
    for index, source in enumerate(sources):
        if source.endswith("jads.js") and index + 1 < len(sources):
            return unescape(sources[index + 1])
    return None


ALLOWED_THUMB_DOMAINS = ("ehgt.org", "e-hentai.org", "exhentai.org")
MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024
DEFAULT_TIMEOUT = (5, 10)  # (connect seconds, socket read seconds)
DEFAULT_TOTAL_TIMEOUT = 20.0  # hard wall-clock budget for one HTTP response


def is_allowed_thumbnail_url(url: str) -> bool:
    parsed = urlsplit((url or "").strip())
    if parsed.scheme not in {"http", "https"}:
        return False
    host = (parsed.hostname or "").lower()
    return any(host == domain or host.endswith(f".{domain}") for domain in ALLOWED_THUMB_DOMAINS)


class EhClient:
    """Session-backed client for search, favorites, gallery details and reading."""

    def __init__(self, proxy_host: str = "127.0.0.1", proxy_port: int = 7890,
                 site: str = "e-hentai", cookie: str = ""):
        self.site = site if site in SITE_BASES else "e-hentai"
        self.base_url = base_url_for(self.site)
        self.proxy_host = (proxy_host or "").strip()
        self.proxy_port = proxy_port
        self._raw_cookie = cookie or ""
        # Set to False once the proxy refuses connections so later requests go
        # straight to direct access instead of failing on a dead proxy port.
        self._proxy_refused = False
        self.headers = {
            "User-Agent": USER_AGENT,
            "accept": "text/html",
            "cache-control": "no-cache",
        }
        self.session = self._build_session(
            use_proxy=bool(self.proxy_host), pool_maxsize=16,
        )
        # Lazily created dedicated pools: thumbnails never compete for page
        # connections, and direct fallback never mutates the main session.
        self._direct_session: Optional[requests.Session] = None
        self._thumb_session: Optional[requests.Session] = None

    def _build_session(self, use_proxy: bool, pool_maxsize: int) -> requests.Session:
        session = requests.Session()
        adapter = HTTPAdapter(pool_connections=8, pool_maxsize=pool_maxsize)
        session.mount("https://", adapter)
        session.mount("http://", adapter)
        if use_proxy and self.proxy_host:
            session.proxies = build_proxies(self.proxy_host, self.proxy_port)
        else:
            session.trust_env = False
        cookies = parse_cookie_header(self._raw_cookie)
        if cookies:
            session.cookies.update(cookies)
        return session

    def _proxy_active(self) -> bool:
        return bool(self.proxy_host) and not self._proxy_refused

    def _get_session(self, kind: str) -> requests.Session:
        """kind: 'page', 'thumb', 'direct' or 'direct-thumb'."""
        wants_direct = kind.startswith("direct") or not self._proxy_active()
        if kind.endswith("thumb"):
            if self._thumb_session is None or (
                self._thumb_session.proxies and wants_direct
            ):
                self._thumb_session = self._build_session(
                    use_proxy=not wants_direct, pool_maxsize=32,
                )
            return self._thumb_session
        if wants_direct:
            if self._direct_session is None:
                self._direct_session = self._build_session(use_proxy=False, pool_maxsize=16)
            return self._direct_session
        return self.session

    def complete_login(self, raw_cookie: str = "") -> dict[str, Any]:
        """Validate browser-obtained login cookies and refresh ``igneous``.

        The embedded login window handles the interactive forum login (and any
        Cloudflare challenge), then hands over the ``ipb_*`` cookies.  This
        method replays them with the engine's own User-Agent and proxy so the
        site issues an ``igneous`` cookie that matches subsequent requests.
        """
        cookies = parse_cookie_header(raw_cookie)
        if cookies:
            self.session.cookies.update(cookies)
        current = collect_auth_cookies(self.session.cookies)
        if not current.get("ipb_member_id") or not current.get("ipb_pass_hash"):
            raise EhError("登录信息不完整，请重新登录。")
        try:
            response = self.session.get(
                "https://e-hentai.org/", headers=self.headers, timeout=20, allow_redirects=True,
            )
        except requests.RequestException as exc:
            raise EhError(f"无法连接站点：{exc}") from exc
        final_url = response.url or ""
        text = response.text or ""
        if (
            "bounce_login" in final_url
            or "act=Login" in final_url
            or "This page requires you to log on" in text
            or "You must be logged in" in text
        ):
            raise EhError("登录状态无效，请重新登录。")
        if response.status_code >= 400:
            raise EhError(f"站点返回错误状态码：{response.status_code}")
        # Ask exhentai for its own igneous cookie as well.  It can be
        # unreachable in some networks; keep the e-hentai cookies in that case.
        try:
            self.session.get(
                "https://exhentai.org/", headers=self.headers, timeout=10, allow_redirects=True,
            )
        except requests.RequestException:
            pass
        prefer_domain = urlsplit(self.base_url).hostname or ""
        picked = collect_auth_cookies(self.session.cookies, prefer_domain)
        if not picked.get("ipb_member_id") or not picked.get("ipb_pass_hash"):
            raise EhError("登录状态无效，请重新登录。")
        return {"cookie": format_cookie_header(picked), "site": self.site}

    def _fetch_once(self, session: requests.Session, url: str,
                    headers: dict[str, str], timeout: Any,
                    total_timeout: float) -> requests.Response:
        """GET with a hard wall-clock budget on top of socket timeouts.

        ``requests`` read timeouts apply per socket chunk, so a slow-trickling
        proxy can hold a request open for minutes.  Streaming and buffering the
        body here lets us abort once ``total_timeout`` elapses while still
        returning a normal buffered ``Response`` (``.text`` works as usual).
        """
        start = time.monotonic()
        response = session.get(
            url, headers=headers, timeout=timeout, allow_redirects=True, stream=True,
        )
        try:
            chunks: list[bytes] = []
            for chunk in response.iter_content(chunk_size=65536):
                if time.monotonic() - start > total_timeout:
                    raise requests.ReadTimeout(f"总耗时超过 {total_timeout:.0f}s")
                if chunk:
                    chunks.append(chunk)
            response._content = b"".join(chunks)
            response._content_consumed = True
        finally:
            response.close()
        return response

    def _fetch(self, url: str, timeout: Any = DEFAULT_TIMEOUT, *,
               headers: Optional[dict[str, str]] = None,
               total_timeout: float = DEFAULT_TOTAL_TIMEOUT,
               kind: str = "page") -> requests.Response:
        use_headers = headers if headers is not None else self.headers
        use_proxy = self._proxy_active()
        if use_proxy:
            # Proxy -> direct fallback on the second attempt; proxy once more
            # at the end in case the first hiccup was transient.
            plan = [kind, f"direct-{kind}" if kind != "page" else "direct", kind]
        else:
            plan = [kind, kind]

        last_error: Optional[Exception] = None
        for attempt, session_kind in enumerate(plan):
            session = self._get_session(session_kind)
            try:
                return self._fetch_once(session, url, use_headers, timeout, total_timeout)
            except requests.RequestException as exc:
                last_error = exc
                logger.warning(f"Fetch attempt {attempt + 1} failed ({session_kind}) for {url}: {exc}")
                if use_proxy and isinstance(
                    exc, (requests.exceptions.ProxyError, requests.exceptions.ConnectTimeout,
                          requests.exceptions.ConnectionError),
                ):
                    # Local proxy port unreachable: stop routing new requests
                    # through it for the rest of this client profile's life.
                    self._proxy_refused = True
                    use_proxy = False
                    logger.warning("代理连接被拒绝，后续请求自动回退直连。")
                if attempt < len(plan) - 1:
                    time.sleep(0.3 * (attempt + 1))
        raise EhError(f"网络请求失败或超时：{last_error}") from last_error

    def _get(self, url: str, timeout: Any = DEFAULT_TIMEOUT) -> requests.Response:
        response = self._fetch(url, timeout)
        text = response.text or ""
        # Galleries flagged "Offensive For Everyone" return a Content Warning
        # interstitial instead of the gallery.  Following its "View Gallery"
        # link sets the session-scoped ``nw`` cookie and yields the real page.
        if "Content Warning" in text and "?nw=session" in text:
            separator = "&" if "?" in url else "?"
            response = self._fetch(f"{url}{separator}nw=session", timeout)
            text = response.text or ""
        final_url = response.url or url
        if "forums.e-hentai.org" in final_url or "act=Login" in final_url or "bounce_login" in final_url:
            raise EhError("需要登录：请先在偏好设置中登录 E-Hentai 账号。")
        if "Content Warning" in text:
            raise EhError("该画廊带有内容警告，未能自动确认，请稍后重试。")
        if "Your IP address has been temporarily banned" in text:
            raise EhError("当前 IP 被站点临时封禁，请更换代理节点后重试。")
        if self.site == "ex-hentai" and "sad panda" in text.lower():
            raise EhError("ex-hentai 拒绝访问：登录凭证可能已失效，请在偏好设置中重新登录。")
        if "You must be logged in" in text or 'value="Login"' in text or "This page requires you to log on" in text:
            raise EhError("需要登录：请先在偏好设置中登录 E-Hentai 账号。")
        if response.status_code >= 400:
            raise EhError(f"站点返回错误状态码：{response.status_code}")
        return response

    def _list_page(self, path: str, params: dict[str, str]) -> dict[str, Any]:
        query = urlencode(params)
        url = f"{self.base_url}{path}" + (f"?{query}" if query else "")
        logger.info(f"Fetching list page: {url}")
        result = parse_gallery_list(self._get(url).text)
        for gallery in result["galleries"]:
            if gallery["galleryUrl"].startswith("https://e-hentai.org"):
                gallery["galleryUrl"] = gallery["galleryUrl"].replace(
                    "https://e-hentai.org", self.base_url, 1,
                )
        return result

    def popular(self) -> dict[str, Any]:
        """Return the site's current popular/recommended galleries.

        ``/popular`` answers 200 directly; ``/popular?inline_set=dm_l`` causes a
        302 redirect back to ``/popular`` and wastes a full round trip.
        """
        result = self._list_page("/popular", {})
        result["nextCursor"] = None
        result["prevCursor"] = None
        return result

    def search(self, query: str = "", categories: Optional[list[str]] = None,
               min_rating: int = 0, page_from: Optional[int] = None,
               page_to: Optional[int] = None, torrent: bool = False,
               expunged: bool = False, cursor: Optional[str] = None) -> dict[str, Any]:
        params = build_search_params(
            query=query, categories=categories, min_rating=min_rating,
            page_from=page_from, page_to=page_to, torrent=torrent,
            expunged=expunged, cursor=cursor,
        )
        return self._list_page("/", params)

    def favorites(self, favcat: int = 0, cursor: Optional[str] = None) -> dict[str, Any]:
        if not self.session.cookies:
            raise EhError("浏览收藏夹需要登录：请先在偏好设置中登录 E-Hentai 账号。")
        params = {"favcat": str(max(0, min(9, int(favcat)))), "inline_set": "dm_l"}
        if cursor:
            direction, _, token = cursor.partition(":")
            if direction in {"next", "prev"} and token:
                params[direction] = token
        return self._list_page("/favorites.php", params)

    def gallery(self, url: str) -> dict[str, Any]:
        target = url.strip()
        if not target:
            raise EhError("缺少画廊地址。")
        if not re.search(r"/g/\d+/[0-9A-Za-z]+", target):
            raise EhError("画廊地址格式无效。")
        if target.startswith("/"):
            target = urljoin(self.base_url, target)
        target = target.split("?")[0].split("#")[0]
        html_text = self._get(target).text
        detail = parse_gallery_page(html_text, target)
        if not detail["title"] and not detail["pages"] and not detail["thumbnails"]:
            raise EhError("未能解析画廊详情，站点页面可能已变化，请稍后重试。")
        detail["galleryUrl"] = target.rstrip("/") + "/"
        for thumb in detail["thumbnails"]:
            thumb["url"] = thumb["url"].replace("https://e-hentai.org", self.base_url, 1)
        if detail["firstPageUrl"]:
            detail["firstPageUrl"] = detail["firstPageUrl"].replace("https://e-hentai.org", self.base_url, 1)
        return detail

    def reader_page(self, gallery_url: str, index: int = 1, page_url: Optional[str] = None) -> dict[str, Any]:
        if not gallery_url and not page_url:
            raise EhError("缺少画廊地址。")
        try:
            index = int(index)
        except (TypeError, ValueError) as exc:
            raise EhError("页码必须是数字。") from exc
        if index < 1:
            raise EhError("页码必须从 1 开始。")
        if not page_url:
            gallery_url = gallery_url.strip().split("?")[0].split("#")[0].rstrip("/") + "/"
            chunk = (index - 1) // 20
            chunk_url = f"{gallery_url}?p={chunk}" if chunk else gallery_url
            pages = parse_page_links(self._get(chunk_url).text)
            page = next((item for item in pages if item["index"] == index), None)
            if not page:
                raise EhError("找不到指定页面。")
            page_url = page["url"].replace("https://e-hentai.org", self.base_url, 1)
        page_html = self._get(page_url).text
        image_url = extract_image_url(page_html)
        if not image_url:
            raise EhError("未能从阅读页解析图片地址。")
        if image_url.startswith("//"):
            image_url = f"https:{image_url}"
        try:
            response = self._fetch(
                image_url,
                timeout=(5, 15),
                headers={**self.headers, "Referer": self.base_url + "/", "accept": "image/*"},
                total_timeout=60.0,
                kind="thumb",
            )
        except EhError as exc:
            raise EhError(f"图片下载失败：{exc}") from exc
        if response.status_code >= 400 or not response.content:
            raise EhError(f"图片下载失败：状态码 {response.status_code}")
        mime = (response.headers.get("Content-Type") or "image/jpeg").split(";")[0].strip()
        if not mime.startswith("image/"):
            mime = "image/jpeg"
        encoded = base64.b64encode(response.content).decode("ascii")
        return {
            "index": index,
            "pageUrl": page_url,
            "size": len(response.content),
            "dataUrl": f"data:{mime};base64,{encoded}",
        }

    def thumbnail(self, url: str) -> dict[str, Any]:
        target = (url or "").strip()
        if target.startswith("//"):
            target = f"https:{target}"
        if not is_allowed_thumbnail_url(target):
            raise EhError("缩略图地址不受支持。")
        try:
            response = self._fetch(
                target,
                timeout=(4, 10),
                headers={
                    "User-Agent": USER_AGENT,
                    "accept": "image/*",
                    "Referer": self.base_url + "/",
                },
                total_timeout=14.0,
                kind="thumb",
            )
        except EhError as exc:
            raise EhError(f"缩略图下载失败：{exc}") from exc
        if response.status_code >= 400 or not response.content:
            raise EhError(f"缩略图下载失败：状态码 {response.status_code}")
        if len(response.content) > MAX_THUMBNAIL_BYTES:
            raise EhError("缩略图体积过大。")
        mime = (response.headers.get("Content-Type") or "image/webp").split(";")[0].strip()
        if not mime.startswith("image/"):
            mime = "image/webp"
        return {
            "url": target,
            "mime": mime,
            "content": response.content,
        }
