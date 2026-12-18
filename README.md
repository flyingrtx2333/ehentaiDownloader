# Manga Desk

漫画下载桌面工具。`v0.2.3` 提供 Windows 安装包和 macOS 磁盘映像。两个界面使用同一套 Python 下载引擎，提供下载队列、PDF 生成、输出目录打开和 JSON 会话记录。

## 界面预览

macOS 开发版（演示任务数据）：

![Manga Desk macOS 下载队列](docs/images/manga-desk-macos.png)

Windows `v0.2.2` 发布版：

![Manga Desk Windows 下载队列](docs/images/manga-desk-0.2.2.png)

## 安装

从 [Releases](https://github.com/flyingrtx2333/ehentaiDownloader/releases) 选择系统对应的文件：Windows 下载 `*_windows_x64-setup.exe`；Apple 芯片 Mac 下载 `*_macos_arm64.dmg`；Intel Mac 下载 `*_macos_x86_64.dmg`。安装包均内置下载引擎，使用时不需要单独安装 Python。macOS 包目前未进行 Apple 公证，首次打开若被系统拦截，可在“系统设置 → 隐私与安全性”中允许打开。

## 功能

- **搜索与浏览**：按关键词搜索画廊，支持分类筛选、最低评分、游标翻页；可切换 `e-hentai` 与 `ex-hentai` 站点。
- **画廊详情与阅读器**：查看封面缩略图、页数、评分、标签与上传者，并在应用内全屏阅读原图，支持键盘方向键翻页和跳页。
- **登录与收藏夹**：在偏好设置中填写站点 Cookie 后，可浏览 0–9 号收藏夹，并访问需要登录的内容。
- **下载与 PDF**：可粘贴作品第一页地址或画廊地址创建下载任务；可指定保存位置、文件夹名称，并在完成后生成 PDF。
- 点击已完成任务可在系统文件管理器打开输出文件夹；PDF 会定位到生成文件。
- 任务状态与最近 200 条活动记录保存在系统应用数据目录的 `session.json`，重启后自动恢复。
- 搜索浏览、下载、PDF 工具、历史记录和偏好设置均在同一桌面界面中完成。

## 从源码运行

需要 Node.js、Rust 和 Python 3.10+。macOS 可用 `brew install node python@3.12` 和 [rustup](https://rustup.rs/) 安装工具链。在项目根目录准备 Python 依赖：

```bash
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
```

Windows 使用 `py -3.12 -m venv .venv`，再用 `.venv\Scripts\python.exe -m pip install -r requirements.txt`。

然后启动桌面开发环境：

```bash
cd desktop
npm install
npm run tauri dev
```

桌面前端按运行系统选择 `desktop/src/windows/` 或 `desktop/src/mac/`，两个入口共用 `desktop/src/DesktopApp.tsx` 与 `desktop/src/styles/base.css`，底层使用同一套 Python 引擎（桌面端以常驻 worker 进程运行）。搜索、详情、阅读器与收藏夹由 `eh_client.py` 与 `library_service.py` 提供，通过同一 worker 的 JSON-lines 协议返回结果。macOS 界面默认保存到系统“下载”目录。开发时可用 `MANGA_DESK_PYTHON` 指定 Python 解释器；默认优先使用根目录 `.venv`。

如需仅使用旧版 Tk 界面（已标记为遗留，仅作备用）：

```bash
python ui.py
```

## 测试

```bash
python -m unittest discover -s tests        # Python 引擎与协议测试
cd desktop && npm run build                 # 前端类型检查与构建
cd desktop/src-tauri && cargo test          # Rust 壳单元测试
```

推送或提交 PR 时 `.github/workflows/ci.yml` 会自动运行以上三项检查。

## 发布构建

在目标系统上安装 PyInstaller，并先生成内置 Python 引擎：

```bash
python -m pip install -r requirements.txt "pyinstaller>=6,<7"
python desktop/scripts/build_engine.py
```

Windows：在 `desktop/` 运行 `npx tauri build --config src-tauri/tauri.windows.conf.json`。macOS：在 `desktop/` 运行 `npx tauri build --config src-tauri/tauri.macos.conf.json`，然后从仓库根目录运行 `bash desktop/scripts/package_macos.sh`。推送 `v*` 标签会自动构建 Windows、Apple 芯片和 Intel Mac 三种产物，并在全部成功后创建 Release。

## 代理配置

在桌面应用的“偏好设置”中填写代理主机和端口。默认值为 `127.0.0.1:7890`；将代理主机留空即可不使用代理直连。

## 站点与 Cookie

偏好设置中可选择 `e-hentai` 或 `ex-hentai`。访问 `ex-hentai` 或浏览收藏夹需要登录：在浏览器登录站点后，从请求头复制整段 `Cookie`（包含 `igneous`、`ipb_member_id`、`ipb_pass_hash` 等字段）粘贴到偏好设置的 Cookie 输入框即可。Cookie 仅保存在本机桌面应用的本地设置中，不会上传到其他位置。
