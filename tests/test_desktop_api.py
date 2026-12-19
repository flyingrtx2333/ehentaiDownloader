import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "desktop_api.py"


def run_oneshot(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        capture_output=True, text=True, encoding="utf-8", cwd=ROOT, timeout=30,
    )


def parse_events(stdout: str) -> list[dict]:
    return [json.loads(line) for line in stdout.splitlines() if line.strip()]


class OneShotProtocolTests(unittest.TestCase):
    def test_usage_error_returns_two_and_error_event(self):
        result = run_oneshot()
        self.assertEqual(result.returncode, 2)
        self.assertEqual(parse_events(result.stdout)[0]["type"], "error")

    def test_invalid_payload_returns_two_and_error_event(self):
        result = run_oneshot("download", "{}")
        self.assertEqual(result.returncode, 2)
        self.assertEqual(parse_events(result.stdout)[0]["type"], "error")

    def test_download_validation_failure_returns_one_and_completed_event(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            payload = json.dumps({"task_id": "t1", "url": "", "save_path": temp_dir})
            result = run_oneshot("download", payload)
        events = parse_events(result.stdout)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(events[-1]["type"], "completed")
        self.assertEqual(events[-1]["taskId"], "t1")
        self.assertEqual(events[-1]["status"], "failed")
        self.assertEqual(events[-1]["error"], "请先填写下载地址。")


class WorkerProtocolTests(unittest.TestCase):
    def setUp(self):
        self.process = subprocess.Popen(
            [sys.executable, str(SCRIPT), "worker"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", cwd=ROOT,
        )
        self.addCleanup(self.close_worker)

    def close_worker(self):
        if self.process.stdin and not self.process.stdin.closed:
            self.process.stdin.close()
        try:
            self.process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait(timeout=10)
        if self.process.stdout:
            self.process.stdout.close()
        if self.process.stderr:
            self.process.stderr.close()

    def send(self, request: dict) -> None:
        assert self.process.stdin is not None
        self.process.stdin.write(json.dumps(request) + "\n")
        self.process.stdin.flush()

    def read_event(self) -> dict:
        assert self.process.stdout is not None
        return json.loads(self.process.stdout.readline())

    def test_worker_starts_ready_and_runs_validation_task(self):
        self.assertEqual(self.read_event()["type"], "ready")

        with tempfile.TemporaryDirectory() as temp_dir:
            self.send({"action": "download", "task_id": "t1",
                       "payload": {"task_id": "t1", "url": "", "save_path": temp_dir}})
            completed = self.read_event()

        self.assertEqual(completed["type"], "completed")
        self.assertEqual(completed["taskId"], "t1")
        self.assertEqual(completed["error"], "请先填写下载地址。")

    def test_worker_reports_unknown_task_cancel_and_invalid_requests(self):
        self.assertEqual(self.read_event()["type"], "ready")

        self.send({"action": "cancel", "task_id": "missing"})
        self.assertEqual(self.read_event()["message"], "任务不存在或已经结束。")

        self.send({"action": "bogus", "task_id": "t2"})
        self.assertEqual(self.read_event()["error"], "未知任务类型。")

        self.send({"action": "download"})
        self.assertEqual(self.read_event()["error"], "无效请求：缺少 task_id。")

    def test_worker_answers_query_requests_with_request_id(self):
        self.assertEqual(self.read_event()["type"], "ready")

        self.send({"action": "search", "request_id": "r1",
                   "payload": {"proxy_port": "not-a-port"}})
        response = self.read_event()
        self.assertEqual(response, {"type": "response", "requestId": "r1",
                                    "ok": False, "error": "代理端口必须是数字。"})

        self.send({"action": "favorites", "request_id": "r2", "payload": {}})
        response = self.read_event()
        self.assertEqual(response["requestId"], "r2")
        self.assertFalse(response["ok"])
        self.assertIn("登录", response["error"])

        self.send({"action": "login", "request_id": "r5",
                   "payload": {"cookie": "igneous=abc"}})
        response = self.read_event()
        self.assertEqual(response["requestId"], "r5")
        self.assertFalse(response["ok"])
        self.assertIn("登录", response["error"])

        self.send({"action": "gallery", "request_id": "r3",
                   "payload": {"url": "https://example.com/nope"}})
        response = self.read_event()
        self.assertEqual(response["requestId"], "r3")
        self.assertFalse(response["ok"])
        self.assertEqual(response["error"], "画廊地址格式无效。")

    def test_worker_rejects_queries_without_request_id_or_object_payload(self):
        self.assertEqual(self.read_event()["type"], "ready")

        self.send({"action": "search", "payload": {}})
        self.assertEqual(self.read_event()["error"], "无效请求：缺少 request_id。")

        self.send({"action": "search", "request_id": "r4", "payload": []})
        response = self.read_event()
        self.assertEqual(response["requestId"], "r4")
        self.assertFalse(response["ok"])
        self.assertEqual(response["error"], "无效请求：payload 必须是对象。")

    def test_worker_exits_cleanly_when_stdin_closes(self):
        self.assertEqual(self.read_event()["type"], "ready")
        self.process.stdin.close()
        self.assertEqual(self.process.wait(timeout=10), 0)


if __name__ == "__main__":
    unittest.main()
