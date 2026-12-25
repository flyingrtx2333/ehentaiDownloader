"""Build and smoke-test the Python engine bundled with the desktop app.

Uses PyInstaller's ``--onedir`` mode instead of ``--onefile``: a onedir bundle
skips extracting ~30 MB of shared libraries into a fresh ``/tmp/_MEI*``
directory on every process launch, which previously cost ~6 seconds before
Python could even handle the first request.
"""

import json
import shutil
import subprocess
import sys
from pathlib import Path


repository = Path(__file__).resolve().parents[2]
tauri = repository / "desktop" / "src-tauri"
dist_dir = tauri / "python-engine"
engine_name = "manga-engine.exe" if sys.platform == "win32" else "manga-engine"
bundle_dir = dist_dir / "manga-engine"
engine = bundle_dir / engine_name
build_dir = tauri / "target" / "pyinstaller"

# Remove stale onefile binaries or previous onedir folders with the same name.
shutil.rmtree(dist_dir, ignore_errors=True)
dist_dir.mkdir(parents=True, exist_ok=True)

subprocess.run(
    [
        sys.executable,
        "-m",
        "PyInstaller",
        "--onedir",
        "--noconfirm",
        "--clean",
        "--name",
        "manga-engine",
        "--distpath",
        str(dist_dir),
        "--workpath",
        str(build_dir),
        "--specpath",
        str(build_dir),
        str(repository / "desktop_api.py"),
    ],
    cwd=repository,
    check=True,
)

probe = subprocess.run(
    [str(engine), "download", "{}"], capture_output=True, text=True, check=False
)
if probe.returncode != 2 or json.loads(probe.stdout).get("type") != "error":
    raise SystemExit(f"Packaged engine smoke test failed: {probe.stderr or probe.stdout}")

print(f"Packaged engine ready: {engine}")
