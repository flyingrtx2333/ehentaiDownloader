"""Request handlers for browsing, searching, favorites and the reader.

The desktop worker maps JSON query actions to these methods; each method
returns plain dictionaries ready for JSON serialisation.
"""

from __future__ import annotations

from typing import Any, Callable

from eh_client import EhClient, EhError

QUERY_ACTIONS = {"popular", "search", "favorites", "gallery", "reader_page", "thumbnail"}


class LibraryService:
    """Builds a site client from request settings and runs library queries."""

    def __init__(self, client_factory: Callable[..., EhClient] = EhClient):
        self._client_factory = client_factory

    def _client(self, payload: dict[str, Any]) -> EhClient:
        try:
            proxy_port = int(str(payload.get("proxy_port", "7890")).strip() or "7890")
        except ValueError as exc:
            raise EhError("代理端口必须是数字。") from exc
        return self._client_factory(
            proxy_host=str(payload.get("proxy_host") or "").strip(),
            proxy_port=proxy_port,
            site=str(payload.get("site") or "e-hentai").strip(),
            cookie=str(payload.get("cookie") or ""),
        )

    @staticmethod
    def _optional_int(value: Any, label: str) -> int | None:
        if value in (None, ""):
            return None
        try:
            return int(value)
        except (TypeError, ValueError) as exc:
            raise EhError(f"{label}必须是数字。") from exc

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
        index = self._optional_int(payload.get("index"), "页码")
        return self._client(payload).reader_page(
            gallery_url=str(payload.get("gallery_url") or ""),
            index=index if index is not None else 1,
            page_url=str(payload.get("page_url") or "") or None,
        )

    def thumbnail(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._client(payload).thumbnail(str(payload.get("url") or ""))

    def handle(self, action: str, payload: dict[str, Any]) -> dict[str, Any]:
        if action not in QUERY_ACTIONS:
            raise EhError("未知请求类型。")
        return getattr(self, action)(payload)
