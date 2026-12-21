# Manga Desk

[![CI](https://github.com/flyingrtx2333/ehentaiDownloader/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/flyingrtx2333/ehentaiDownloader/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/flyingrtx2333/ehentaiDownloader)](https://github.com/flyingrtx2333/ehentaiDownloader/releases)
[![Stars](https://img.shields.io/github/stars/flyingrtx2333/ehentaiDownloader?style=flat)](https://github.com/flyingrtx2333/ehentaiDownloader/stargazers)
[![License](https://img.shields.io/github/license/flyingrtx2333/ehentaiDownloader)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-blue)](#安装)
[![Tauri](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white)](https://tauri.app)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)](https://www.python.org)

漫画浏览、阅读与下载桌面工具。`v0.3.0` 提供 Windows 安装包和 macOS 磁盘映像（Apple 芯片 / Intel）。桌面端采用 **Tauri v2 + React + TypeScript**，macOS 界面适配 **Liquid Glass（液态玻璃）** 视觉规范，底层复用同一套 Python 下载与浏览引擎。

## 界面预览

macOS Liquid Glass 界面（首页推荐加载中的骨架屏视图；为避免展示敏感内容，预览图不包含封面）：

![Manga Desk macOS 界面](docs/images/manga-desk-macos.png)

> Windows 端共用同一套界面逻辑与样式，暂未单独提供截图。

## 安装

从 [Releases](https://github.com/flyingrtx2333/ehentaiDownloader/releases) 选择系统对应的文件：

- Windows：`*_windows_x64-setup.exe`
- Apple 芯片 Mac：`*_macos_arm64.dmg`
- Intel Mac：`*_macos_x86_64.dmg`

安装包均内置 Python 下载引擎，使用时无需单独安装 Python。macOS 包已做 ad-hoc 临时签名但未进行 Apple 公证，首次打开若被系统拦截，可在 **系统设置 → 隐私与安全性** 中允许打开。

## 功能

- **macOS Liquid Glass 界面**：悬浮可折叠玻璃边栏、悬浮胶囊工具栏、叠加式原生标题栏与红绿灯、浅色 / 深色 / 跟随系统外观，支持系统“降低透明度”和“减弱动态效果”无障碍设置；在 macOS 26+ 使用原生 `NSGlassEffectView`，macOS 15 及更早版本自动回退到 `Sidebar` vibrancy。
- **首页推荐、筛选与搜索**：打开应用自动加载 **热门推荐**（`/popular`），顶栏一键切换 `推荐 / 最新 / 收藏夹`；常驻单行分类与收藏夹 `0–9` 快捷筛选条，搜索框独立负责关键词/标签搜索，支持最低评分筛选与游标翻页。
- **封面代理与骨架屏加载**：开启应用内代理后，封面缩略图自动经由 Python 引擎代拉（复用连接池与 Session、并发受控、域名白名单校验），下载结果写入本地缓存并通过 `thumb://` 协议直接提供给界面；首屏优先加载、离屏封面接近视口才请求，热门推荐列表带 5 分钟内存缓存。列表、封面、详情弹层与阅读器均配备 GPU 加速骨架屏扫光动画与淡入动效，网络异常时提供明确占位提示与重试入口。
- **画廊详情与阅读器**：封面氛围背景详情弹层，展示页数、评分、语言、文件大小、标签与页面预览；全屏阅读器配备自动隐藏悬浮玻璃 HUD、适应宽度/完整适应切换、键盘 `← / →` 与两侧点击翻页、`Esc` 退出。
- **下载队列与 PDF 工具**：支持粘贴画廊或单页链接创建下载任务、自定义目录名、完成后自动生成 PDF、任务状态筛选与右侧按需展开的检查器（SVG 圆环进度、统计与活动日志）；支持将本地图片文件夹按自然顺序合并为 PDF。
- **会话持久化**：点击已完成任务可在系统文件管理器中打开输出目录（PDF 会定位到具体文件）；任务状态与最近 200 条活动日志保存在应用数据目录的 `session.json`，重启自动恢复。

## 从源码运行

需要 Node.js 20+、Rust（stable）和 Python 3.10+。macOS 可使用 `brew install node python@3.12` 与 [rustup](https://rustup.rs/) 安装工具链。

在仓库根目录准备 Python 依赖：

```bash
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
```

Windows 使用 `py -3.12 -m venv .venv`，再用 `.venv\Scripts\python.exe -m pip install -r requirements.txt`。

启动桌面开发环境：

```bash
cd desktop
npm install
npm run tauri dev
```

桌面前端按运行系统自动加载 `desktop/src/mac/` 或 `desktop/src/windows/`，共用 `desktop/src/DesktopApp.tsx` 与 `desktop/src/styles/base.css`。搜索、推荐、缩略图代理、详情、阅读器与收藏夹由 `eh_client.py` 与 `library_service.py` 提供，通过 `desktop_api.py` 的常驻 worker JSON-lines 协议通信。开发时可通过 `MANGA_DESK_PYTHON` 指定 Python 解释器（默认优先根目录 `.venv`）。

旧版 Tk 界面仍保留作备用（已标记为遗留）：

```bash
python ui.py
```

## 测试

```bash
python -m unittest discover -s tests        # Python 引擎、解析与协议测试
cd desktop && npm run build                 # 前端 TypeScript 检查与构建
cd desktop/src-tauri && cargo test          # Rust 壳单元测试
```

推送或提交 PR 时 `.github/workflows/ci.yml` 会自动运行以上三项检查。

## 发布构建

在目标系统安装 PyInstaller 后，先构建内置 Python 引擎：

```bash
python -m pip install -r requirements.txt "pyinstaller>=6,<7"
python desktop/scripts/build_engine.py
```

- **Windows**：在 `desktop/` 运行 `npx tauri build --config src-tauri/tauri.windows.conf.json`。
- **macOS**：在 `desktop/` 运行 `npx tauri build --config src-tauri/tauri.macos.conf.json`，然后从仓库根目录运行 `bash desktop/scripts/package_macos.sh`。

推送 `v*` 标签会触发 GitHub Actions 自动构建 Windows x64、Apple 芯片与 Intel Mac 三种产物并创建 Release。

## 代理配置

在 **偏好设置 → 网络与代理** 中可通过 **启用代理** 开关一键开启或关闭代理（默认主机 `127.0.0.1`、端口 `7890`）。关闭开关会切换为直连模式，同时保留已填写的代理地址，方便随时重新启用。

> 提示：在部分网络环境中，站点列表页 `e-hentai.org` 可直连，但封面 CDN `ehgt.org` 可能会重置直连连接；此时请启动本地代理并在偏好设置中开启 **启用代理**，封面、详情与阅读器均会经由该代理加载。

## 站点与账号

在 **偏好设置 → 站点与账号** 中可切换 `e-hentai` 或 `ex-hentai`。访问 `ex-hentai` 或浏览收藏夹需要登录：点击 **登录账号** 会打开应用内登录窗口，在其中使用 E-Hentai 账号正常登录即可（如遇人机验证，请按页面提示完成），登录成功后窗口会自动关闭并同步登录凭证。应用不会保存账号密码，仅在本机保存登录凭证，不会上传到任何第三方位置。

## Star 趋势

[![Star History Chart](https://api.star-history.com/svg?repos=flyingrtx2333/ehentaiDownloader&type=Date)](https://star-history.com/#flyingrtx2333/ehentaiDownloader&Date)

## 开源许可证

本项目基于 [MIT License](LICENSE) 开源。
