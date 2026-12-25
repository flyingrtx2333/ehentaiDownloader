# Manga Desk

[![CI](https://github.com/flyingrtx2333/ehentaiDownloader/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/flyingrtx2333/ehentaiDownloader/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/flyingrtx2333/ehentaiDownloader)](https://github.com/flyingrtx2333/ehentaiDownloader/releases)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-blue)](#安装)
[![License](https://img.shields.io/github/license/flyingrtx2333/ehentaiDownloader)](LICENSE)

漫画浏览、在线阅读与下载桌面工具，支持 E-Hentai 与 ExHentai。采用 **Tauri v2 + React + Python** 构建，安装包已内置 Python 引擎，无需额外配置环境。

## 界面预览

macOS Liquid Glass 界面（图示为浅色外观，支持深色与跟随系统）：

![探索画廊与搜索历史标签](docs/images/browse.png)

![下载队列与 PDF 工具](docs/images/downloads.png)

## 安装

从 [Releases](https://github.com/flyingrtx2333/ehentaiDownloader/releases) 下载对应系统的安装包：

- **Windows x64**：`Manga.Desk_*_windows_x64-setup.exe`
- **macOS（Apple 芯片）**：`Manga.Desk_*_macos_arm64.dmg`
- **macOS（Intel）**：`Manga.Desk_*_macos_x86_64.dmg`

macOS 安装包使用 ad-hoc 签名、未经过 Apple 公证。首次打开若被系统拦截，请在 **系统设置 → 隐私与安全性** 中点击「仍要打开」，或在终端执行 `xattr -cr "/Applications/Manga Desk.app"`。

## 功能

- **探索、筛选与搜索历史**：默认展示热门推荐，支持推荐 / 最新 / 收藏夹切换、分类与最低评分筛选，以及关键词和标签语法搜索；卡片右上角直接显示平均评分（按 0.5 星步进，未评分的显示「未评分」），无需逐个点开详情。搜索历史自动保留最近 **20 条**，点击标签即可填入搜索框（方便继续追加或组合标签），支持单条删除与一键清空，重启应用后仍然保留。
- **快速稳定的加载体验**：应用启动即后台预热引擎，热门列表缓存秒开并在后台静默刷新；封面优先由 WebView 直连加载，失败时自动回退到 Python 代理下载并写入本地缓存；请求带总超时、自动重试和代理不可用自动回退直连机制，异常时可直接重试，不会无限卡在加载中。
- **账号登录与收藏夹**：内置应用内登录窗口，登录成功后自动同步凭证，无需手动复制 Cookie；支持 `e-hentai` / `ex-hentai` 站点切换和 `0–9` 号收藏夹浏览。凭证仅保存在本机，不会上传到第三方。
- **详情弹层与阅读器**：展示评分、语言、页数、标签和页面预览，支持一键下载或在线阅读；阅读器配备悬浮控制栏、键盘 `← / →` 与两侧点击翻页、适应宽度 / 完整适应切换。
- **下载队列与 PDF 工具**：粘贴画廊或页面链接即可下载，支持自定义文件夹名称与完成后自动生成 PDF；可将本地图片文件夹按自然顺序合并为 PDF。任务进度、历史和活动日志自动保存，重启恢复。

## 网络与代理

默认直连即可使用。如果你的网络访问站点或封面 CDN 较慢，可在 **偏好设置 → 网络与代理** 中开启「启用代理」（默认 `127.0.0.1:7890`，端口按本地代理软件实际填写）；关闭开关即切回直连并保留已填地址。开启代理后若本地代理端口未连通，引擎会自动回退直连。

## 从源码运行

环境要求：Python 3.10+、Node.js 20+、Rust stable。

在仓库根目录准备 Python 环境（Windows 用 `py -3.12 -m venv .venv` 并将解释器路径换为 `.venv\Scripts\python.exe`）：

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
```

启动桌面开发环境（macOS / Windows 共用 `desktop/src/DesktopApp.tsx`，平台入口分别在 `desktop/src/mac/` 与 `desktop/src/windows/`）：

```bash
cd desktop
npm install
npm run tauri dev
```

开发时如需指定 Python 解释器，可设置环境变量 `MANGA_DESK_PYTHON`。旧版 Tk 界面仍可用 `python ui.py` 启动（仅作遗留备用）。

## 测试与发布构建

运行测试：

```bash
.venv/bin/python -m unittest discover -s tests   # Python 测试（Windows: .venv\Scripts\python.exe -m unittest discover -s tests）
cd desktop && npm run build                      # TypeScript 检查与前端构建
cd desktop/src-tauri && cargo test               # Rust 壳测试
```

推送到 `main` 或提交 PR 会触发 CI 自动运行上述测试。

打包发布版前先用 PyInstaller 构建内置引擎（`--onedir` 模式，产物位于 `desktop/src-tauri/python-engine/manga-engine/`）：

```bash
.venv/bin/python -m pip install "pyinstaller>=6,<7"
.venv/bin/python desktop/scripts/build_engine.py
```

然后在 `desktop/` 目录执行平台构建：

- **Windows**：`npx tauri build --config src-tauri/tauri.windows.conf.json`
- **macOS**：`npx tauri build --config src-tauri/tauri.macos.conf.json`，再回仓库根目录执行 `bash desktop/scripts/package_macos.sh` 生成 DMG

推送 `v*` 标签会触发 GitHub Actions 自动构建三平台安装包并创建 Release（要求标签版本号与 `desktop/package.json` 一致）。

## 开源许可证

基于 [MIT License](LICENSE) 开源。
