"""Request handlers for browsing, searching, favorites and the reader.

The desktop worker maps JSON query actions to these methods; each method
returns plain dictionaries ready for JSON serialisation.
"""

from __future__ import annotations

import base64
import hashlib
import os
import sys
import threading
from pathlib import Path
from typing import Any, Callable

from eh_client import EhClient, EhError

QUERY_ACTIONS = {"popular", "search", "favorites", "gallery", "reader_page", "thumbnail", "login"}

# One client (and its keep-alive connection pool) per distinct connection
# profile; bounded so stale cookies or proxies do not accumulate forever.
CLIENT_CACHE_LIMIT = 8
THUMB_CACHE_MAX_FILES = 600
THUMB_PRUNE_EVERY = 40
READER_CACHE_MAX_FILES = 160
READER_CACHE_MAX_BYTES = 300 * 1024 * 1024
READER_PRUNE_EVERY = 8


def default_thumb_cache_dir() -> Path:
    """Return the persistent thumbnail cache directory for this platform."""
    override = os.environ.get("MANGA_DESK_CACHE_DIR")
    if override:
        return Path(override) / "thumbs"
    if sys.platform == "darwin":
        base = Path.home() / "Library" / "Caches"
    elif os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
    else:
        base = Path(os.environ.get("XDG_CACHE_HOME") or (Path.home() / ".cache"))
    return base / "MangaDesk" / "thumbs"


class LibraryService:
    """Builds a site client from request settings and runs library queries."""

    def __init__(self, client_factory: Callable[..., EhClient] = EhClient,
                 thumb_cache_dir: Path | str | None = None):
        self._client_factory = client_factory
        self._clients: dict[tuple[str, int, str, str], EhClient] = {}
        self._clients_lock = threading.Lock()
        self._thumb_cache_dir = Path(thumb_cache_dir) if thumb_cache_dir else default_thumb_cache_dir()
        self._thumb_writes = 0
        self._reader_writes = 0
        self._thumb_lock = threading.Lock()

    @staticmethod
    def _connection(payload: dict[str, Any]) -> tuple[str, int, str]:
        try:
            proxy_port = int(str(payload.get("proxy_port", "7890")).strip() or "7890")
        except ValueError as exc:
            raise EhError("代理端口必须是数字。") from exc
        proxy_host = str(payload.get("proxy_host") or "").strip()
        site = str(payload.get("site") or "e-hentai").strip()
        return proxy_host, proxy_port, site

    def _client(self, payload: dict[str, Any]) -> EhClient:
        proxy_host, proxy_port, site = self._connection(payload)
        cookie = str(payload.get("cookie") or "")
        key = (proxy_host, proxy_port, site, cookie)
        with self._clients_lock:
            client = self._clients.get(key)
            if client is None:
                client = self._client_factory(
                    proxy_host=proxy_host,
                    proxy_port=proxy_port,
                    site=site,
                    cookie=cookie,
                )
                if len(self._clients) >= CLIENT_CACHE_LIMIT:
                    self._clients.pop(next(iter(self._clients)))
                self._clients[key] = client
            return client

    @staticmethod
    def _optional_int(value: Any, label: str) -> int | None:
        if value in (None, ""):
            return None
        try:
            return int(value)
        except (TypeError, ValueError) as exc:
            raise EhError(f"{label}必须是数字。") from exc

    def login(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Exchange browser login cookies for a refreshed engine cookie header."""
        raw_cookie = str(payload.get("cookie") or "").strip()
        if not raw_cookie:
            raise EhError("缺少登录凭证，请重新登录。")
        proxy_host, proxy_port, site = self._connection(payload)
        client = self._client_factory(
            proxy_host=proxy_host, proxy_port=proxy_port, site=site, cookie=raw_cookie,
        )
        return client.complete_login()

    def popular(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._client(payload).popular()

    def search(self, payload: dict[str, Any]) -> dict[str, Any]:
        categories = payload.get("categories")
        if categories is not None and not isinstance(categories, list):
            raise EhError("分类筛选格式无效。")
        return self._client(payload).search(
            query=str(payload.get("query") or ""),
            categories=[str(item) for item in categories] if categories else None,
            min_rating=self._optional_int(payload.get("min_rating"), "最低评分") or 0,
            page_from=self._optional_int(payload.get("page_from"), "最小页数"),
            page_to=self._optional_int(payload.get("page_to"), "最大页数"),
            torrent=bool(payload.get("torrent")),
            expunged=bool(payload.get("expunged")),
            cursor=str(payload.get("cursor") or "") or None,
        )

    def favorites(self, payload: dict[str, Any]) -> dict[str, Any]:
        favcat = self._optional_int(payload.get("favcat"), "收藏夹编号")
        return self._client(payload).favorites(
            favcat=favcat or 0, cursor=str(payload.get("cursor") or "") or None,
        )

    def gallery(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._client(payload).gallery(str(payload.get("url") or ""))

    def reader_page(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Serve a reader page from the bounded on-disk cache via the shell protocol.

        Cached pages return a short file reference instead of a multi-megabyte
        base64 string, so page images never travel through JSON pipes or the JS heap.
        """
        raw_gallery = str(payload.get("gallery_url") or payload.get("page_url") or "").strip()
        clean_gallery = raw_gallery.split("?")[0].split("#")[0].rstrip("/")
        index = self._optional_int(payload.get("index"), "页码")
        index = index if index is not None else 1
        if not clean_gallery:
            raise EhError("缺少画廊地址。")
        if index < 1:
            raise EhError("页码必须从 1 开始。")

        digest = hashlib.sha1(f"{clean_gallery}|{index}".encode("utf-8")).hexdigest()
        name = f"reader_{digest}.img"
        cache_file = self._thumb_cache_dir / name
        try:
            stat = cache_file.stat()
            if stat.st_size > 0:
                os.utime(cache_file, None)
                return {
                    "index": index,
                    "pageUrl": str(payload.get("page_url") or ""),
                    "size": stat.st_size,
                    "file": name,
                    "cached": True,
                }
        except OSError:
            pass

        result = self._client(payload).reader_page(
            gallery_url=str(payload.get("gallery_url") or ""),
            index=index,
            page_url=str(payload.get("page_url") or "") or None,
        )
        content = result.get("content") if isinstance(result, dict) else None
        if not isinstance(content, (bytes, bytearray)) or not content:
            # Custom/mock client without raw bytes: pass through untouched.
            return result

        page_result = {
            "index": result.get("index", index),
            "pageUrl": result.get("pageUrl", ""),
            "size": len(content),
        }
        if self._store_atomic(cache_file, bytes(content)):
            self._note_reader_write()
            page_result["file"] = name
            return page_result

        # Disk unavailable: fall back to inline data URL transport.
        mime = str(result.get("mime") or "image/jpeg")
        encoded = base64.b64encode(bytes(content)).decode("ascii")
        page_result["dataUrl"] = f"data:{mime};base64,{encoded}"
        return page_result

    def thumbnail(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Download a thumbnail into the on-disk cache and return its file name.

        The desktop shell serves these files through its ``thumb://`` URI scheme,
        so image bytes never travel through the JSON-lines protocol.
        """
        url = str(payload.get("url") or "").strip()
        name = f"{hashlib.sha1(url.encode('utf-8')).hexdigest()}.img"
        cache_file = self._thumb_cache_dir / name
        try:
            if cache_file.is_file() and cache_file.stat().st_size > 0:
                return {"url": url, "file": name}
        except OSError:
            pass
        result = self._client(payload).thumbnail(url)
        content = result.get("content") if isinstance(result, dict) else None
        if not isinstance(content, (bytes, bytearray)) or not content:
            raise EhError("缩略图下载失败。")
        if not self._store_thumbnail(cache_file, bytes(content)):
            # Disk unavailable: fall back to the inline data URL transport.
            encoded = base64.b64encode(bytes(content)).decode("ascii")
            return {"url": url, "dataUrl": f"data:image/webp;base64,{encoded}"}
        return {"url": url, "file": name}

    def _store_atomic(self, cache_file: Path, content: bytes) -> bool:
        try:
            self._thumb_cache_dir.mkdir(parents=True, exist_ok=True)
            # Unique temp name per thread so concurrent writes never clobber
            # the same staging file.
            temp_file = cache_file.with_name(
                f"{cache_file.name}.{os.getpid()}.{threading.get_ident()}.tmp"
            )
            temp_file.write_bytes(content)
            os.replace(temp_file, cache_file)
        except OSError:
            return False
        return True

    def _store_thumbnail(self, cache_file: Path, content: bytes) -> bool:
        if not self._store_atomic(cache_file, content):
            return False
        with self._thumb_lock:
            self._thumb_writes += 1
            prune = self._thumb_writes % THUMB_PRUNE_EVERY == 0
        if prune:
            self._prune_thumb_cache()
        return True

    def _note_reader_write(self) -> None:
        with self._thumb_lock:
            self._reader_writes += 1
            prune = self._reader_writes % READER_PRUNE_EVERY == 0
        if prune:
            self._prune_reader_cache()

    def _prune_thumb_cache(self) -> None:
        try:
            files = [
                entry for entry in self._thumb_cache_dir.iterdir()
                if entry.suffix == ".img" and not entry.name.startswith("reader_")
            ]
            if len(files) <= THUMB_CACHE_MAX_FILES:
                return
            files.sort(key=lambda entry: entry.stat().st_mtime)
            for entry in files[: len(files) - THUMB_CACHE_MAX_FILES]:
                try:
                    entry.unlink()
                except OSError:
                    continue
        except OSError:
            return

    def _prune_reader_cache(self) -> None:
        """Keep reader pages bounded by both file count and total disk bytes (LRU)."""
        try:
            files = [entry for entry in self._thumb_cache_dir.iterdir() if entry.name.startswith("reader_") and entry.suffix == ".img"]
            entries = []
            total_bytes = 0
            for entry in files:
                try:
                    st = entry.stat()
                except OSError:
                    continue
                entries.append((st.st_mtime, st.st_size, entry))
                total_bytes += st.st_size
            if len(entries) <= READER_CACHE_MAX_FILES and total_bytes <= READER_CACHE_MAX_BYTES:
                return
            entries.sort(key=lambda item: item[0])
            remove_count = max(0, len(entries) - READER_CACHE_MAX_FILES)
            idx = 0
            while idx < len(entries) and (idx < remove_count or total_bytes > READER_CACHE_MAX_BYTES):
                entry = entries[idx][2]
                size = entries[idx][1]
                try:
                    entry.unlink()
                    total_bytes -= size
                except OSError:
                    pass
                idx += 1
        except OSError:
            return

    def handle(self, action: str, payload: dict[str, Any]) -> dict[str, Any]:
        if action not in QUERY_ACTIONS:
            raise EhError("未知请求类型。")
        return getattr(self, action)(payload)
