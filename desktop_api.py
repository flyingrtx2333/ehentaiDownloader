"""JSON-lines adapter for the Tauri desktop shell.

Usage:
  python desktop_api.py worker
  python desktop_api.py <download|pdf> '<JSON request>'

``worker`` keeps a single Python process alive for the desktop session and
reads JSON requests from stdin, so tasks avoid a cold engine start.  The
one-shot form stays available for CLI use and packaging smoke tests.  Only
JSON events are written to stdout.
"""

from __future__ import annotations

import json
import sys
import threading

from eh_client import EhError
from library_service import QUERY_ACTIONS, LibraryService
from task_service import DownloadRequest, PdfRequest, TaskService

# The Tauri bridge reads and writes UTF-8 JSON on every platform.  Reconfigure
# Windows console pipes as well, so direct CLI use produces the same protocol.
for _stream in (sys.stdin, sys.stdout):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")


def emit(event: dict) -> None:
    print(json.dumps(event, ensure_ascii=False), flush=True)


class Worker:
    """Runs requested tasks on background threads and serialises stdout events."""

    def __init__(self) -> None:
        self._write_lock = threading.Lock()
        self._lock = threading.Lock()
        self._cancel_events: dict[str, threading.Event] = {}
        self._threads: list[threading.Thread] = []
        self._library = LibraryService()

    def emit(self, event: dict) -> None:
        with self._write_lock:
            print(json.dumps(event, ensure_ascii=False), flush=True)

    def _run_task(self, action: str, task_id: str, payload: dict,
                  cancel: threading.Event) -> None:
        service = TaskService(self.emit)
        try:
            if action == "download":
                service.run_download(DownloadRequest(**payload), task_id, cancel)
            else:
                service.run_pdf(PdfRequest(**payload), task_id, cancel)
        except TypeError as exc:
            self.emit({"type": "completed", "taskId": task_id, "status": "failed",
                       "error": f"无效请求：{exc}"})
        except Exception as exc:  # Boundary for a worker thread failure.
            self.emit({"type": "completed", "taskId": task_id, "status": "failed",
                       "error": str(exc)})
        finally:
            with self._lock:
                self._cancel_events.pop(task_id, None)

    def _run_query(self, action: str, request_id: str, payload: dict) -> None:
        try:
            data = self._library.handle(action, payload)
            self.emit({"type": "response", "requestId": request_id, "ok": True, "data": data})
        except EhError as exc:
            self.emit({"type": "response", "requestId": request_id, "ok": False, "error": str(exc)})
        except Exception as exc:  # Boundary for a query thread failure.
            self.emit({"type": "response", "requestId": request_id, "ok": False,
                       "error": f"请求失败：{exc}"})

    def _handle_query(self, action: str, request_id: object, payload: object) -> None:
        if not isinstance(request_id, str) or not request_id:
            self.emit({"type": "error", "error": "无效请求：缺少 request_id。"})
            return
        if not isinstance(payload, dict):
            self.emit({"type": "response", "requestId": request_id, "ok": False,
                       "error": "无效请求：payload 必须是对象。"})
            return
        thread = threading.Thread(
            target=self._run_query, args=(action, request_id, payload), daemon=True,
        )
        with self._lock:
            self._threads = [item for item in self._threads if item.is_alive()] + [thread]
        thread.start()

    def handle(self, line: str) -> None:
        try:
            request = json.loads(line)
            action = request.get("action")
            task_id = request.get("task_id")
        except (json.JSONDecodeError, AttributeError) as exc:
            self.emit({"type": "error", "error": f"无效请求：{exc}"})
            return
        if action in QUERY_ACTIONS:
            self._handle_query(action, request.get("request_id"), request.get("payload"))
            return
        if not isinstance(task_id, str) or not task_id:
            self.emit({"type": "error", "error": "无效请求：缺少 task_id。"})
            return

        if action == "cancel":
            with self._lock:
                cancel = self._cancel_events.get(task_id)
            if cancel is None:
                self.emit({"type": "log", "taskId": task_id, "message": "任务不存在或已经结束。"})
            else:
                cancel.set()
                self.emit({"type": "log", "taskId": task_id, "message": "正在停止任务…"})
            return

        if action not in {"download", "pdf"}:
            self.emit({"type": "error", "error": "未知任务类型。"})
            return
        payload = request.get("payload")
        if not isinstance(payload, dict):
            self.emit({"type": "error", "error": "无效请求：payload 必须是对象。"})
            return
        payload = dict(payload)
        payload.pop("task_id", None)

        cancel = threading.Event()
        thread = threading.Thread(
            target=self._run_task, args=(action, task_id, payload, cancel), daemon=True,
        )
        with self._lock:
            self._cancel_events[task_id] = cancel
            self._threads = [item for item in self._threads if item.is_alive()] + [thread]
        thread.start()

    def shutdown(self) -> None:
        with self._lock:
            for cancel in self._cancel_events.values():
                cancel.set()
            threads = list(self._threads)
        for thread in threads:
            thread.join(timeout=5)


def run_worker() -> int:
    worker = Worker()
    worker.emit({"type": "ready"})
    try:
        for line in sys.stdin:
            line = line.strip()
            if line:
                worker.handle(line)
    finally:
        worker.shutdown()
    return 0


def main() -> int:
    if len(sys.argv) == 2 and sys.argv[1] == "worker":
        return run_worker()
    if len(sys.argv) != 3 or sys.argv[1] not in {"download", "pdf"}:
        emit({"type": "error", "error": "用法: desktop_api.py worker | <download|pdf> '<JSON request>'"})
        return 2

    try:
        payload = json.loads(sys.argv[2])
        task_id = payload.pop("task_id", None)
        service = TaskService(emit)
        if sys.argv[1] == "download":
            return 0 if service.run_download(DownloadRequest(**payload), task_id) else 1
        return 0 if service.run_pdf(PdfRequest(**payload), task_id) else 1
    except (json.JSONDecodeError, TypeError) as exc:
        emit({"type": "error", "error": f"无效请求：{exc}"})
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
