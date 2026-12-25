use std::{
    borrow::Cow,
    collections::{BTreeMap, HashSet},
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::Duration,
};

use serde_json::{json, Value};
use tauri::http::{Request, Response, StatusCode};
use tauri::{
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

/// One long-lived engine process handles every task in the session.
struct Worker {
    child: Child,
    stdin: ChildStdin,
}

#[derive(Default)]
struct AppState {
    worker: Option<Worker>,
    active: HashSet<String>,
    pending_requests: HashSet<String>,
    generation: u64,
}

struct SharedState(Arc<Mutex<AppState>>);

const SESSION_FILE: &str = "session.json";
const LOGIN_WINDOW_LABEL: &str = "login";
const LOGIN_START_URL: &str = "https://forums.e-hentai.org/index.php?act=Login&CODE=00";
const AUTH_COOKIE_NAMES: [&str; 3] = ["ipb_member_id", "ipb_pass_hash", "igneous"];

fn format_cookie_header(cookies: &BTreeMap<String, String>) -> String {
    AUTH_COOKIE_NAMES
        .iter()
        .filter_map(|name| cookies.get(*name).map(|value| format!("{name}={value}")))
        .collect::<Vec<_>>()
        .join("; ")
}

/// Reads the login cookies from the shared webview cookie store, preferring
/// values scoped to the site domains over other or domain-less entries.
fn auth_cookies_from(window: &WebviewWindow) -> BTreeMap<String, String> {
    let mut picked: BTreeMap<String, String> = BTreeMap::new();
    let mut ranks: BTreeMap<String, u8> = BTreeMap::new();
    let Ok(cookies) = window.cookies() else {
        return picked;
    };
    for cookie in cookies {
        let name = cookie.name();
        if !AUTH_COOKIE_NAMES.contains(&name) || cookie.value().is_empty() {
            continue;
        }
        let domain = cookie
            .domain()
            .unwrap_or("")
            .trim_start_matches('.')
            .to_ascii_lowercase();
        let rank = if domain == "e-hentai.org"
            || domain.ends_with(".e-hentai.org")
            || domain == "exhentai.org"
            || domain.ends_with(".exhentai.org")
        {
            2
        } else if domain.is_empty() {
            1
        } else {
            0
        };
        let replace = ranks.get(name).map_or(true, |existing| rank >= *existing);
        if replace {
            picked.insert(name.to_string(), cookie.value().to_string());
            ranks.insert(name.to_string(), rank);
        }
    }
    picked
}

enum Engine {
    Frozen(PathBuf),
    Python { executable: String, script: PathBuf },
}

fn locate_engine(app: &AppHandle) -> Result<Engine, String> {
    // Release builds ship an isolated PyInstaller engine next to the app;
    // end users do not need Python or a virtual environment installed.
    // Debug builds always run the source engine so stale packaged binaries
    // left in target/debug cannot shadow the working tree.
    if !cfg!(debug_assertions) {
        if let Ok(resource_dir) = app.path().resource_dir() {
            let engine_name = if cfg!(target_os = "windows") { "manga-engine.exe" } else { "manga-engine" };
            // PyInstaller --onedir unpacks to <resources>/manga-engine/<exe>
            // alongside its _internal folder; tolerate a nested bundle dir too.
            for packaged in [
                resource_dir.join("manga-engine").join(engine_name),
                resource_dir.join("manga-engine").join("manga-engine").join(engine_name),
            ] {
                if packaged.is_file() {
                    return Ok(Engine::Frozen(packaged));
                }
            }
        }
    }

    // Development intentionally remains source-based for fast iteration.
    let cwd = std::env::current_dir().map_err(|error| error.to_string())?;
    let local = cwd.join("..").join("..").join("desktop_api.py");
    if !local.exists() {
        return Err("找不到本地 Python 引擎。请从 desktop/src-tauri 启动 Tauri。".into());
    }
    let executable = std::env::var("MANGA_DESK_PYTHON").unwrap_or_else(|_| {
        let venv_python = if cfg!(target_os = "windows") {
            PathBuf::from(".venv").join("Scripts").join("python.exe")
        } else {
            PathBuf::from(".venv").join("bin").join("python3")
        };
        local.parent()
            .map(|root| root.join(venv_python))
            .filter(|candidate| candidate.exists())
            .map(|candidate| candidate.to_string_lossy().into_owned())
            .unwrap_or_else(|| if cfg!(target_os = "windows") { "python" } else { "python3" }.into())
    });
    Ok(Engine::Python { executable, script: local })
}

fn session_path(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app.path().app_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&directory).map_err(|error| format!("无法创建会话目录：{error}"))?;
    Ok(directory.join(SESSION_FILE))
}

fn write_session_file(path: &Path, contents: &str) -> Result<(), String> {
    // Write to a sibling temp file and rename so a crash mid-write cannot
    // truncate the previous session snapshot. Skip fsync to avoid forcing
    // an SSD flush on every background session save during downloads.
    let temp_path = path.with_extension("json.tmp");
    fs::write(&temp_path, contents.as_bytes()).map_err(|error| format!("无法保存会话记录：{error}"))?;
    fs::rename(&temp_path, path).map_err(|error| format!("无法保存会话记录：{error}"))
}

fn read_session_file(path: &Path) -> Result<Value, String> {
    match fs::read_to_string(path) {
        Ok(contents) => match serde_json::from_str(&contents) {
            Ok(value) => Ok(value),
            Err(_) => {
                // Keep the unreadable snapshot for inspection and start clean
                // instead of blocking the app or overwriting it with nothing.
                let backup = path.with_extension("json.bak");
                let _ = fs::rename(path, &backup);
                Ok(json!({}))
            }
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
        Err(error) => Err(format!("无法读取会话记录：{error}")),
    }
}

fn spawn_worker(app: &AppHandle, shared: &Arc<Mutex<AppState>>, state: &mut AppState) -> Result<(), String> {
    let mut command = match locate_engine(app)? {
        Engine::Frozen(path) => {
            let mut command = Command::new(path);
            command.arg("worker");
            command
        }
        Engine::Python { executable, script } => {
            let mut command = Command::new(executable);
            command.arg("-X").arg("utf8").arg(script).arg("worker");
            command
        }
    };
    // Thumbnails are cached on disk so restarts do not re-download covers.
    if let Ok(cache_dir) = app.path().app_cache_dir() {
        let _ = fs::create_dir_all(&cache_dir);
        command.env("MANGA_DESK_CACHE_DIR", cache_dir);
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("无法启动 Python 引擎：{error}"))?;
    let stdin = child.stdin.take().ok_or("无法写入 Python 引擎。")?;
    let stdout = child.stdout.take().ok_or("无法读取 Python 输出。")?;
    let stderr = child.stderr.take().ok_or("无法读取 Python 错误输出。")?;

    state.generation += 1;
    let generation = state.generation;
    state.worker = Some(Worker { child, stdin });

    let output_app = app.clone();
    let output_shared = shared.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let event = match serde_json::from_str::<Value>(&line) {
                Ok(event) => event,
                Err(_) => json!({"type": "log", "message": line}),
            };
            let event_type = event.get("type").and_then(Value::as_str);
            if event_type == Some("response") {
                if let Some(request_id) = event.get("requestId").and_then(Value::as_str) {
                    if let Ok(mut guard) = output_shared.lock() {
                        guard.pending_requests.remove(request_id);
                    }
                }
                let _ = output_app.emit("engine-response", event);
                continue;
            }
            if event_type == Some("completed") {
                if let Some(task_id) = event.get("taskId").and_then(Value::as_str) {
                    if let Ok(mut guard) = output_shared.lock() {
                        guard.active.remove(task_id);
                    }
                }
            }
            let _ = output_app.emit("task-event", event);
        }

        // stdout closed: the worker exited. Reap the process, fail any tasks
        // and queries that were still running so the UI never stays stuck.
        let (pending_tasks, pending_requests): (Vec<String>, Vec<String>) = match output_shared.lock() {
            Ok(mut guard) if guard.generation == generation => {
                if let Some(mut worker) = guard.worker.take() {
                    let _ = worker.child.wait();
                }
                (guard.active.drain().collect(), guard.pending_requests.drain().collect())
            }
            _ => (Vec::new(), Vec::new()),
        };
        for task_id in pending_tasks {
            let _ = output_app.emit("task-event", json!({
                "type": "completed",
                "taskId": task_id,
                "status": "failed",
                "error": "下载引擎意外退出，请重试任务。"
            }));
        }
        for request_id in pending_requests {
            let _ = output_app.emit("engine-response", json!({
                "requestId": request_id,
                "ok": false,
                "error": "下载引擎意外退出，请重试。"
            }));
        }
    });

    let error_app = app.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            let _ = error_app.emit("task-event", json!({"type": "log", "message": format!("引擎：{line}")}));
        }
    });
    Ok(())
}

#[tauri::command]
fn default_download_dir(app: AppHandle) -> Result<String, String> {
    app.path().download_dir()
        .map(|path| path.to_string_lossy().into_owned())
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn load_session(app: AppHandle) -> Result<Value, String> {
    read_session_file(&session_path(&app)?)
}

#[tauri::command]
fn save_session(app: AppHandle, session: Value) -> Result<(), String> {
    let path = session_path(&app)?;
    let contents = serde_json::to_string_pretty(&session).map_err(|error| error.to_string())?;
    write_session_file(&path, &contents)
}

#[tauri::command]
fn start_task(app: AppHandle, state: State<'_, SharedState>, action: String, payload: Value) -> Result<(), String> {
    if action != "download" && action != "pdf" { return Err("未知任务类型。".into()); }
    let task_id = payload.get("task_id").and_then(Value::as_str).ok_or("缺少 task_id。")?.to_owned();

    let shared = state.0.clone();
    let mut guard = shared.lock().map_err(|_| "任务管理器不可用。".to_string())?;
    if guard.worker.is_none() {
        spawn_worker(&app, &shared, &mut guard)?;
    }

    let request = json!({"action": action, "task_id": task_id, "payload": payload});
    let write_result = match guard.worker.as_mut() {
        Some(worker) => worker.stdin
            .write_all(format!("{request}\n").as_bytes())
            .and_then(|_| worker.stdin.flush()),
        None => return Err("下载引擎未启动。".into()),
    };
    if let Err(error) = write_result {
        // The pipe is broken; drop the dead worker so the next task respawns it.
        if let Some(mut worker) = guard.worker.take() {
            let _ = worker.child.kill();
            let _ = worker.child.wait();
        }
        return Err(format!("无法向下载引擎发送任务：{error}"));
    }
    guard.active.insert(task_id);
    Ok(())
}

#[tauri::command]
fn engine_request(app: AppHandle, state: State<'_, SharedState>, action: String, request_id: String, payload: Value) -> Result<(), String> {
    if !matches!(action.as_str(), "popular" | "search" | "favorites" | "gallery" | "reader_page" | "thumbnail" | "login") {
        return Err("未知请求类型。".into());
    }

    let shared = state.0.clone();
    let mut guard = shared.lock().map_err(|_| "任务管理器不可用。".to_string())?;
    if guard.worker.is_none() {
        spawn_worker(&app, &shared, &mut guard)?;
    }

    let request = json!({"action": action, "request_id": request_id, "payload": payload});
    let write_result = match guard.worker.as_mut() {
        Some(worker) => worker.stdin
            .write_all(format!("{request}\n").as_bytes())
            .and_then(|_| worker.stdin.flush()),
        None => return Err("下载引擎未启动。".into()),
    };
    if let Err(error) = write_result {
        if let Some(mut worker) = guard.worker.take() {
            let _ = worker.child.kill();
            let _ = worker.child.wait();
        }
        return Err(format!("无法向下载引擎发送请求：{error}"));
    }
    guard.pending_requests.insert(request_id);
    Ok(())
}

#[tauri::command]
fn open_login_window(app: AppHandle) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window(LOGIN_WINDOW_LABEL) {
        let _ = existing.set_focus();
        return Ok(());
    }
    let url = LOGIN_START_URL
        .parse()
        .map_err(|error| format!("登录地址无效：{error}"))?;
    let window = WebviewWindowBuilder::new(&app, LOGIN_WINDOW_LABEL, WebviewUrl::External(url))
        .title("登录 E-Hentai 账号")
        .inner_size(560.0, 780.0)
        .min_inner_size(420.0, 560.0)
        .center()
        .build()
        .map_err(|error| format!("无法打开登录窗口：{error}"))?;

    let closed = Arc::new(AtomicBool::new(false));
    let closed_flag = closed.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            closed_flag.store(true, Ordering::SeqCst);
        }
    });

    let monitor_app = app.clone();
    thread::spawn(move || {
        let mut announced = false;
        loop {
            if closed.load(Ordering::SeqCst) {
                break;
            }
            let Some(current) = monitor_app.get_webview_window(LOGIN_WINDOW_LABEL) else {
                break;
            };
            let cookies = auth_cookies_from(&current);
            if cookies.contains_key("ipb_member_id") && cookies.contains_key("ipb_pass_hash") {
                let header = format_cookie_header(&cookies);
                announced = true;
                let _ = current.close();
                let _ = monitor_app.emit(
                    "login-event",
                    json!({"status": "success", "cookie": header}),
                );
                break;
            }
            thread::sleep(Duration::from_millis(400));
        }
        if !announced {
            let _ = monitor_app.emit("login-event", json!({"status": "cancelled"}));
        }
    });
    Ok(())
}

#[tauri::command]
fn close_login_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(LOGIN_WINDOW_LABEL) {
        window.close().map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn clear_login_cookies(app: AppHandle) -> Result<(), String> {
    // Reading cookies in a synchronous command deadlocks on Windows WebView2.
    if let Some(window) = app.get_webview_window("main") {
        for cookie in window.cookies().unwrap_or_default() {
            if AUTH_COOKIE_NAMES.contains(&cookie.name()) {
                let _ = window.delete_cookie(cookie);
            }
        }
    }
    Ok(())
}

#[tauri::command]
fn cancel_task(state: State<'_, SharedState>, task_id: String) -> Result<(), String> {
    let shared = state.0.clone();
    let mut guard = shared.lock().map_err(|_| "任务管理器不可用。".to_string())?;
    if !guard.active.contains(&task_id) {
        return Err("任务不存在或已经结束。".into());
    }
    let request = json!({"action": "cancel", "task_id": task_id});
    let worker = guard.worker.as_mut().ok_or("任务不存在或已经结束。")?;
    worker.stdin
        .write_all(format!("{request}\n").as_bytes())
        .and_then(|_| worker.stdin.flush())
        .map_err(|error| format!("无法停止任务：{error}"))
}

#[tauri::command]
fn open_output(path: String) -> Result<(), String> {
    let target = PathBuf::from(path);
    if !target.exists() {
        return Err("任务输出不存在，可能已被移动或删除。".into());
    }

    let mut opener = if cfg!(target_os = "windows") {
        let mut command = Command::new("explorer.exe");
        if target.is_file() { command.arg("/select,"); }
        command
    } else if cfg!(target_os = "macos") {
        let mut command = Command::new("open");
        if target.is_file() { command.arg("-R"); }
        command
    } else {
        Command::new("xdg-open")
    };
    opener.arg(&target)
        .spawn()
        .map_err(|error| format!("无法打开任务输出：{error}"))?;
    Ok(())
}

fn sniff_image_mime(bytes: &[u8]) -> &'static str {
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(&[0xFF, 0xD8]) {
        "image/jpeg"
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else {
        "application/octet-stream"
    }
}

/// Serves cached thumbnails written by the Python engine (`thumbs/<sha1>.img`).
fn thumbnail_response(cache_root: &Path, request: &Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let not_found = || {
        Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Cow::Borrowed(&b""[..]))
            .expect("valid not-found response")
    };
    let name = request.uri().path().trim_start_matches('/');
    let valid = name
        .strip_suffix(".img")
        .map(|stem| stem.strip_prefix("reader_").unwrap_or(stem))
        .map(|hex| hex.len() == 40 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
        .unwrap_or(false);
    if !valid {
        return not_found();
    }
    let file = cache_root.join("thumbs").join(name);
    match fs::read(&file) {
        Ok(content) if !content.is_empty() => Response::builder()
            .status(StatusCode::OK)
            .header("Content-Type", sniff_image_mime(&content))
            .header("Content-Length", content.len().to_string())
            .header("Cache-Control", "max-age=31536000, immutable")
            .body(Cow::Owned(content))
            .expect("valid thumbnail response"),
        _ => not_found(),
    }
}

fn main() {
    tauri::Builder::default()
        .register_uri_scheme_protocol("thumb", |ctx, request| {
            let root = ctx
                .app_handle()
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| std::env::temp_dir());
            thumbnail_response(&root, &request)
        })
        .manage(SharedState(Arc::new(Mutex::new(AppState::default()))))
        .setup(|app| {
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                use window_vibrancy::{
                    apply_liquid_glass, apply_vibrancy, LiquidGlassOptions,
                    NSGlassEffectViewStyle, NSVisualEffectMaterial, NSVisualEffectState,
                };
                // Use native macOS 26+ Liquid Glass behind the webview and fall back
                // cleanly to Sidebar vibrancy on macOS 15 and earlier.
                let glass_options = LiquidGlassOptions::new(NSGlassEffectViewStyle::Regular);
                if apply_liquid_glass(&window, glass_options).is_err() {
                    let _ = apply_vibrancy(
                        &window,
                        NSVisualEffectMaterial::Sidebar,
                        Some(NSVisualEffectState::Active),
                        None,
                    );
                }
            }
            // Prewarm the Python engine at launch so its import/startup cost
            // overlaps with the window and frontend boot instead of stalling
            // the first browse or download request.
            let handle = app.handle().clone();
            let shared = handle.state::<SharedState>().0.clone();
            thread::spawn(move || {
                if let Ok(mut guard) = shared.lock() {
                    if guard.worker.is_none() {
                        if let Err(error) = spawn_worker(&handle, &shared, &mut guard) {
                            let _ = handle.emit("task-event", json!({
                                "type": "log",
                                "message": format!("引擎预启动失败：{error}")
                            }));
                        }
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            start_task,
            cancel_task,
            engine_request,
            open_login_window,
            close_login_window,
            clear_login_cookies,
            open_output,
            default_download_dir,
            load_session,
            save_session,
        ])
        .run(tauri::generate_context!())
        .expect("启动 Manga Desk 时发生错误");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str) -> PathBuf {
        let directory = std::env::temp_dir().join(format!("manga-desk-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).unwrap();
        directory.join(SESSION_FILE)
    }

    #[test]
    fn missing_session_reads_as_empty_object() {
        let path = temp_file("missing");
        assert_eq!(read_session_file(&path).unwrap(), json!({}));
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn session_write_is_atomic_and_replaces_previous_snapshot() {
        let path = temp_file("atomic");
        write_session_file(&path, "{\"version\":1}").unwrap();
        write_session_file(&path, "{\"version\":2}").unwrap();

        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"version\":2}");
        assert!(!path.with_extension("json.tmp").exists());
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn corrupted_session_is_backed_up_and_reset() {
        let path = temp_file("corrupt");
        fs::write(&path, "not json").unwrap();

        assert_eq!(read_session_file(&path).unwrap(), json!({}));
        assert!(!path.exists());
        assert_eq!(fs::read_to_string(path.with_extension("json.bak")).unwrap(), "not json");
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn cookie_header_formats_auth_cookies_in_stable_order() {
        let mut cookies = BTreeMap::new();
        cookies.insert("igneous".to_string(), "token".to_string());
        cookies.insert("ipb_member_id".to_string(), "7".to_string());
        cookies.insert("ipb_pass_hash".to_string(), "hash".to_string());
        assert_eq!(
            format_cookie_header(&cookies),
            "ipb_member_id=7; ipb_pass_hash=hash; igneous=token"
        );
        cookies.remove("ipb_pass_hash");
        assert_eq!(format_cookie_header(&cookies), "ipb_member_id=7; igneous=token");
        assert_eq!(format_cookie_header(&BTreeMap::new()), "");
    }

    #[test]
    fn thumbnail_protocol_serves_cached_image() {
        let dir = std::env::temp_dir().join(format!("manga-desk-thumb-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("thumbs")).unwrap();
        let name = format!("{}.img", "a".repeat(40));
        fs::write(dir.join("thumbs").join(&name), b"RIFF\x00\x00\x00\x00WEBPdata").unwrap();

        let request = Request::builder()
            .uri(format!("thumb://localhost/{name}"))
            .body(Vec::new())
            .unwrap();
        let response = thumbnail_response(&dir, &request);
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["Content-Type"], "image/webp");
        assert_eq!(response.headers()["Content-Length"], "16");
        assert_eq!(response.body().as_ref(), b"RIFF\x00\x00\x00\x00WEBPdata");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn thumbnail_protocol_serves_cached_reader_pages() {
        let dir = std::env::temp_dir().join(format!("manga-desk-page-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("thumbs")).unwrap();
        let name = format!("reader_{}.img", "c".repeat(40));
        fs::write(dir.join("thumbs").join(&name), b"\xFF\xD8readerjpeg").unwrap();

        let request = Request::builder()
            .uri(format!("thumb://localhost/{name}"))
            .body(Vec::new())
            .unwrap();
        let response = thumbnail_response(&dir, &request);
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["Content-Type"], "image/jpeg");
        assert_eq!(response.body().as_ref(), b"\xFF\xD8readerjpeg");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn thumbnail_protocol_rejects_invalid_names_and_missing_files() {
        let dir = std::env::temp_dir().join(format!("manga-desk-thumb-bad-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let missing = format!("{}.img", "b".repeat(40));
        for uri in [
            "thumb://localhost/".to_string(),
            "thumb://localhost/abc.img".to_string(),
            "thumb://localhost/..%2Fsecret".to_string(),
            "thumb://localhost/reader_../secret.img".to_string(),
            "thumb://localhost/reader_short.img".to_string(),
            format!("thumb://localhost/{missing}"),
        ] {
            let request = Request::builder().uri(uri).body(Vec::new()).unwrap();
            let response = thumbnail_response(&dir, &request);
            assert_eq!(response.status(), StatusCode::NOT_FOUND);
        }
    }
}
