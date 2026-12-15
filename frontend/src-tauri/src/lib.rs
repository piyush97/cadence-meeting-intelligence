use serde::Serialize;
use std::fs;
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::Path;
use std::time::Duration;

const MAX_TRANSCRIPT_BYTES: u64 = 5 * 1024 * 1024;
const ALLOWED_EXTENSIONS: &[&str] = &["txt", "vtt", "srt", "md"];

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

    let resolved: Option<SocketAddr> = host_port
        .to_socket_addrs()
        .ok()
        .and_then(|mut iter| iter.next());

    let reachable = resolved
        .map(|addr| TcpStream::connect_timeout(&addr, Duration::from_millis(800)).is_ok())
        .unwrap_or(false);

    BackendStatus {
        reachable,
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

    let content = fs::read_to_string(file_path).map_err(|e| format!("Failed to read UTF-8 file: {e}"))?;
    let filename = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("transcript.txt")
        .to_string();

    Ok(LocalTranscriptFile { filename, content })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            get_runtime_info,
            check_backend_health,
            read_transcript_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running Cadence desktop application");
}
