use serde::Serialize;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Manager, WindowEvent};

mod desktop;

const MAX_TRANSCRIPT_BYTES: u64 = 5 * 1024 * 1024;
const ALLOWED_EXTENSIONS: &[&str] = &["txt", "vtt", "srt", "md"];
const DEFAULT_PORT: u16 = 8000;

struct SidecarInner {
    child: Option<Child>,
    port: u16,
    external: bool,
    binary_path: Option<PathBuf>,
    log_path: Option<PathBuf>,
    last_error: Option<String>,
}

impl Default for SidecarInner {
    fn default() -> Self {
        Self {
            child: None,
            port: DEFAULT_PORT,
            external: false,
            binary_path: None,
            log_path: None,
            last_error: None,
        }
    }
}

struct SidecarState(Mutex<SidecarInner>);

#[derive(Serialize)]
pub struct RuntimeInfo {
    pub platform: String,
    pub os: String,
    pub arch: String,
    pub version: String,
}

#[derive(Serialize)]
pub struct BackendStatus {
    pub reachable: bool,
    pub host_port: String,
}

#[derive(Serialize)]
pub struct SidecarStatus {
    pub state: String,
    pub base_url: String,
    pub port: u16,
    pub binary_path: Option<String>,
    pub log_path: Option<String>,
    pub last_error: Option<String>,
    pub recent_logs: Vec<String>,
}

#[derive(Serialize)]
pub struct LocalTranscriptFile {
    pub filename: String,
    pub content: String,
}

fn is_port_open(host_port: &str) -> bool {
    let resolved: Option<SocketAddr> = host_port
        .to_socket_addrs()
        .ok()
        .and_then(|mut iter| iter.next());
    resolved
        .map(|addr| TcpStream::connect_timeout(&addr, Duration::from_millis(350)).is_ok())
        .unwrap_or(false)
}

fn is_cadence_healthy(host_port: &str) -> bool {
    let Some(addr) = host_port
        .to_socket_addrs()
        .ok()
        .and_then(|mut iter| iter.next())
    else {
        return false;
    };

    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(400)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(600)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));

    let req = format!("GET /api/health HTTP/1.1\r\nHost: {host_port}\r\nConnection: close\r\n\r\n");
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }

    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 1024];
    while buf.len() < 4096 {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&buf);
                if text.contains("200 OK") && text.contains("db_status") {
                    return true;
                }
            }
            Err(err)
                if err.kind() == std::io::ErrorKind::WouldBlock
                    || err.kind() == std::io::ErrorKind::TimedOut =>
            {
                break;
            }
            Err(_) => return false,
        }
    }
    let text = String::from_utf8_lossy(&buf);
    text.contains("200 OK") && text.contains("db_status")
}

fn pick_available_port() -> u16 {
    for port in DEFAULT_PORT..=8020 {
        if !is_port_open(&format!("127.0.0.1:{port}")) {
            if let Ok(listener) = TcpListener::bind(("127.0.0.1", port)) {
                drop(listener);
                return port;
            }
        }
    }
    if let Ok(listener) = TcpListener::bind(("127.0.0.1", 0)) {
        if let Ok(addr) = listener.local_addr() {
            return addr.port();
        }
    }
    DEFAULT_PORT
}

fn find_sidecar_binary() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let exe_dir = exe.parent()?;
    let suffix = if cfg!(target_os = "windows") {
        ".exe"
    } else {
        ""
    };
    let direct = exe_dir.join(format!("cadence-backend{suffix}"));
    if direct.is_file() {
        return Some(direct);
    }

    // macOS .app bundles place externalBin inside Contents/MacOS/
    let entries = fs::read_dir(exe_dir).ok()?;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let s = name.to_string_lossy();
        if s.starts_with("cadence-backend") && entry.path().is_file() {
            return Some(entry.path());
        }
    }
    None
}

fn read_log_tail(path: &Path, max_lines: usize) -> Vec<String> {
    let Ok(bytes) = fs::read(path) else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<String> = text.lines().map(str::to_string).collect();
    if lines.len() <= max_lines {
        lines
    } else {
        lines[lines.len() - max_lines..].to_vec()
    }
}

fn start_sidecar_if_needed(app: &tauri::AppHandle) -> SidecarInner {
    if is_cadence_healthy("127.0.0.1:8000") {
        return SidecarInner {
            child: None,
            port: DEFAULT_PORT,
            external: true,
            binary_path: find_sidecar_binary(),
            log_path: None,
            last_error: None,
        };
    }

    let Some(bin_path) = find_sidecar_binary() else {
        return SidecarInner {
            port: DEFAULT_PORT,
            last_error: Some(
                "Bundled backend binary not found next to app executable (expected during `tauri dev`).".to_string(),
            ),
            ..SidecarInner::default()
        };
    };

    let port = if !is_port_open("127.0.0.1:8000") {
        DEFAULT_PORT
    } else {
        pick_available_port()
    };

    let data_dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("cadence"));
    let _ = fs::create_dir_all(&data_dir);
    let db_path = data_dir.join("cadence.db");
    let log_path = data_dir.join("sidecar.log");

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = fs::metadata(&bin_path) {
            let mut perms = meta.permissions();
            let mode = perms.mode();
            if mode & 0o111 == 0 {
                perms.set_mode(mode | 0o755);
                let _ = fs::set_permissions(&bin_path, perms);
            }
        }
    }

    let mut cmd = Command::new(&bin_path);
    cmd.env("CADENCE_HOST", "127.0.0.1")
        .env("CADENCE_PORT", port.to_string())
        .env("CADENCE_DB_PATH", db_path.to_string_lossy().as_ref())
        .stdin(Stdio::null());

    if std::env::var("CADENCE_PROVIDER").is_err() {
        cmd.env("CADENCE_PROVIDER", "auto");
    }

    if let Ok(log_file) = File::create(&log_path) {
        if let Ok(err_file) = log_file.try_clone() {
            cmd.stdout(Stdio::from(log_file))
                .stderr(Stdio::from(err_file));
        } else {
            cmd.stdout(Stdio::from(log_file)).stderr(Stdio::null());
        }
    } else {
        cmd.stdout(Stdio::null()).stderr(Stdio::null());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    match cmd.spawn() {
        Ok(child) => SidecarInner {
            child: Some(child),
            port,
            external: false,
            binary_path: Some(bin_path),
            log_path: Some(log_path),
            last_error: None,
        },
        Err(err) => SidecarInner {
            child: None,
            port,
            external: false,
            binary_path: Some(bin_path),
            log_path: Some(log_path),
            last_error: Some(format!("Failed to launch local backend: {err}")),
        },
    }
}

fn build_sidecar_status(inner: &mut SidecarInner) -> SidecarStatus {
    let mut exited_early = false;
    if let Some(child) = inner.child.as_mut() {
        match child.try_wait() {
            Ok(Some(status)) => {
                exited_early = true;
                if inner.last_error.is_none() {
                    inner.last_error = Some(format!(
                        "Local backend exited unexpectedly with status: {status}"
                    ));
                }
                inner.child = None;
            }
            Ok(None) => {}
            Err(err) => {
                if inner.last_error.is_none() {
                    inner.last_error = Some(format!("Failed checking backend process: {err}"));
                }
            }
        }
    }

    let host_port = format!("127.0.0.1:{}", inner.port);
    let state = if is_cadence_healthy(&host_port) {
        if inner.external {
            "external"
        } else {
            "running"
        }
    } else if inner.child.is_some() {
        "starting"
    } else if exited_early {
        "exited"
    } else if inner.binary_path.is_none() {
        "not_bundled"
    } else {
        "error"
    };

    let recent_logs = inner
        .log_path
        .as_deref()
        .map(|p| read_log_tail(p, 40))
        .unwrap_or_default();

    SidecarStatus {
        state: state.to_string(),
        base_url: format!("http://{host_port}"),
        port: inner.port,
        binary_path: inner
            .binary_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
        log_path: inner
            .log_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
        last_error: inner.last_error.clone(),
        recent_logs,
    }
}

#[tauri::command]
fn get_runtime_info() -> RuntimeInfo {
    RuntimeInfo {
        platform: "tauri-rust".to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

#[tauri::command]
fn check_backend_health(base_url: String) -> BackendStatus {
    let trimmed = base_url
        .trim()
        .trim_start_matches("http://")
        .trim_start_matches("https://");
    let host_port = trimmed
        .split('/')
        .next()
        .unwrap_or("127.0.0.1:8000")
        .to_string();

    BackendStatus {
        reachable: is_port_open(&host_port),
        host_port,
    }
}

#[tauri::command]
fn get_sidecar_status(state: tauri::State<'_, SidecarState>) -> SidecarStatus {
    match state.0.lock() {
        Ok(mut guard) => build_sidecar_status(&mut guard),
        Err(_) => SidecarStatus {
            state: "error".to_string(),
            base_url: "http://127.0.0.1:8000".to_string(),
            port: DEFAULT_PORT,
            binary_path: None,
            log_path: None,
            last_error: Some("Internal sidecar lock poisoned".to_string()),
            recent_logs: Vec::new(),
        },
    }
}

#[tauri::command]
fn restart_sidecar(app: tauri::AppHandle, state: tauri::State<'_, SidecarState>) -> SidecarStatus {
    if let Ok(mut guard) = state.0.lock() {
        if let Some(mut child) = guard.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        *guard = start_sidecar_if_needed(&app);
        return build_sidecar_status(&mut guard);
    }
    SidecarStatus {
        state: "error".to_string(),
        base_url: "http://127.0.0.1:8000".to_string(),
        port: DEFAULT_PORT,
        binary_path: None,
        log_path: None,
        last_error: Some("Internal sidecar lock poisoned".to_string()),
        recent_logs: Vec::new(),
    }
}

#[tauri::command]
fn read_transcript_file(path: String) -> Result<LocalTranscriptFile, String> {
    let file_path = Path::new(&path);
    let ext = file_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();

    if !ALLOWED_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!(
            "Unsupported extension '.{ext}'. Allowed: .txt, .vtt, .srt, .md"
        ));
    }

    let meta = fs::metadata(file_path).map_err(|e| format!("Failed to stat file: {e}"))?;
    if meta.len() > MAX_TRANSCRIPT_BYTES {
        return Err("Transcript file exceeds 5 MB limit".to_string());
    }

    let content =
        fs::read_to_string(file_path).map_err(|e| format!("Failed to read UTF-8 file: {e}"))?;
    let filename = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("transcript.txt")
        .to_string();

    Ok(LocalTranscriptFile { filename, content })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let startup_action = match desktop::try_handle_cli_trigger() {
        desktop::CliTrigger::Delivered => return,
        desktop::CliTrigger::LaunchWith(action) => Some(action),
        desktop::CliTrigger::None => None,
    };

    let app = tauri::Builder::default()
        // Must be registered first: a second launch forwards its flags here
        // and exits instead of starting another sidecar and tray icon.
        .plugin(tauri_plugin_single_instance::init(
            |app, argv, _cwd| match desktop::parse_cli_action(argv.iter().skip(1)) {
                Some(action) => desktop::dispatch_action(app, action),
                None => desktop::show_main_window(app),
            },
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(desktop::build_shortcut_plugin())
        .manage(SidecarState(Mutex::new(SidecarInner::default())))
        .manage(desktop::DesktopState::new())
        .setup(move |app| {
            let inner = start_sidecar_if_needed(app.handle());
            if let Ok(mut guard) = app.state::<SidecarState>().0.lock() {
                *guard = inner;
            }
            desktop::setup_tray(app.handle());
            desktop::create_overlay_windows(app.handle());
            desktop::apply_shortcuts(app.handle());
            desktop::start_control_server(app.handle());
            if let Some(action) = startup_action {
                desktop::dispatch_action(app.handle(), action);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let label = window.label();
                if label == "pill"
                    || label == "launcher"
                    || desktop::should_close_to_tray(window.app_handle())
                {
                    api.prevent_close();
                    let _ = window.hide();
                } else if label == "main" {
                    // The hidden overlay windows keep Tauri's window map non-empty,
                    // so closing main would otherwise leave an invisible process.
                    window.app_handle().exit(0);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_runtime_info,
            check_backend_health,
            get_sidecar_status,
            restart_sidecar,
            read_transcript_file,
            desktop::get_desktop_status,
            desktop::update_desktop_settings,
            desktop::trigger_record_toggle_cmd,
            desktop::open_launcher_cmd,
            desktop::consume_pending_pill_action,
            desktop::consume_pending_launcher_mode,
            desktop::hide_named_window,
            desktop::show_main_window_cmd,
            desktop::copy_to_clipboard,
            desktop::emit_meeting_indexed,
            desktop::emit_open_citation,
            desktop::quit_app
        ])
        .build(tauri::generate_context!())
        .expect("error while building Cadence desktop application");

    app.run(|app_handle, event| match event {
        // `code` is None only when the last window closed; explicit exits
        // (tray Quit, OS logout, app-menu quit) carry a code and must proceed.
        tauri::RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() && desktop::should_close_to_tray(app_handle) {
                api.prevent_exit();
            }
        }
        tauri::RunEvent::Exit => {
            desktop::cleanup_control_file(app_handle);
            if let Ok(mut guard) = app_handle.state::<SidecarState>().0.lock() {
                if let Some(mut child) = guard.child.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }
        _ => {}
    });
}
