use serde::Serialize;
use std::fs;
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;

const MAX_TRANSCRIPT_BYTES: u64 = 5 * 1024 * 1024;
const ALLOWED_EXTENSIONS: &[&str] = &["txt", "vtt", "srt", "md"];

struct SidecarState(Mutex<Option<Child>>);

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
        .map(|addr| TcpStream::connect_timeout(&addr, Duration::from_millis(400)).is_ok())
        .unwrap_or(false)
}

fn find_sidecar_binary() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let exe_dir = exe.parent()?;
    let suffix = if cfg!(target_os = "windows") { ".exe" } else { "" };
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

fn start_sidecar_if_needed(app: &tauri::AppHandle) -> Option<Child> {
    if is_port_open("127.0.0.1:8000") {
        return None;
    }

    let bin_path = find_sidecar_binary()?;
    let data_dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("cadence"));
    let _ = fs::create_dir_all(&data_dir);
    let db_path = data_dir.join("cadence.db");

    let mut cmd = Command::new(&bin_path);
    cmd.env("CADENCE_HOST", "127.0.0.1")
        .env("CADENCE_PORT", "8000")
        .env("CADENCE_DB_PATH", db_path.to_string_lossy().as_ref())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    if std::env::var("CADENCE_PROVIDER").is_err() {
        cmd.env("CADENCE_PROVIDER", "auto");
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd.spawn().ok()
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
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(SidecarState(Mutex::new(None)))
        .setup(|app| {
            let child = start_sidecar_if_needed(app.handle());
            if let Ok(mut guard) = app.state::<SidecarState>().0.lock() {
                *guard = child;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_runtime_info,
            check_backend_health,
            read_transcript_file
        ])
        .build(tauri::generate_context!())
        .expect("error while building Cadence desktop application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Ok(mut guard) = app_handle.state::<SidecarState>().0.lock() {
                if let Some(mut child) = guard.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }
    });
}
