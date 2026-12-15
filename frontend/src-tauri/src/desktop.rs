use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::hash_map::RandomState;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, LogicalPosition, Manager, Position, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const APP_IDENTIFIER: &str = "dev.piyushmehta.cadence";
const DEFAULT_RECORD_SHORTCUT: &str = "CommandOrControl+Shift+R";
const DEFAULT_LAUNCHER_SHORTCUT: &str = "CommandOrControl+Shift+Space";
const DEFAULT_CONTROL_PORT: u16 = 17321;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct DesktopSettings {
    pub close_to_tray: bool,
    pub record_shortcut: String,
    pub launcher_shortcut: String,
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            close_to_tray: true,
            record_shortcut: DEFAULT_RECORD_SHORTCUT.to_string(),
            launcher_shortcut: DEFAULT_LAUNCHER_SHORTCUT.to_string(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct DesktopStatus {
    pub settings: DesktopSettings,
    pub record_shortcut_ok: bool,
    pub record_shortcut_error: Option<String>,
    pub launcher_shortcut_ok: bool,
    pub launcher_shortcut_error: Option<String>,
    pub control_port: Option<u16>,
    pub cli_examples: Vec<String>,
}

#[derive(Default)]
pub struct DesktopInner {
    pub settings: DesktopSettings,
    pub record_shortcut: Option<Shortcut>,
    pub launcher_shortcut: Option<Shortcut>,
    pub record_shortcut_ok: bool,
    pub record_shortcut_error: Option<String>,
    pub launcher_shortcut_ok: bool,
    pub launcher_shortcut_error: Option<String>,
    pub control_port: Option<u16>,
    pub control_token: String,
    pub pending_pill_action: Option<String>,
    pub pending_launcher_mode: Option<String>,
}

pub struct DesktopState {
    pub inner: Mutex<DesktopInner>,
    pub explicit_quit: AtomicBool,
}

impl DesktopState {
    pub fn new() -> Self {
        let loaded = load_settings();
        Self {
            inner: Mutex::new(DesktopInner {
                settings: loaded,
                ..DesktopInner::default()
            }),
            explicit_quit: AtomicBool::new(false),
        }
    }
}

#[derive(Serialize, Deserialize)]
struct ControlFile {
    port: u16,
    token: String,
}

pub fn desktop_data_dir() -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join(APP_IDENTIFIER);
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            return PathBuf::from(appdata).join(APP_IDENTIFIER);
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(local).join(APP_IDENTIFIER);
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            if !xdg.trim().is_empty() {
                return PathBuf::from(xdg).join(APP_IDENTIFIER);
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join(".local")
                .join("share")
                .join(APP_IDENTIFIER);
        }
    }
    std::env::temp_dir().join("cadence")
}

fn settings_file_path() -> PathBuf {
    desktop_data_dir().join("desktop-settings.json")
}

fn control_file_path() -> PathBuf {
    desktop_data_dir().join("control.json")
}

fn load_settings() -> DesktopSettings {
    let path = settings_file_path();
    let Ok(raw) = fs::read_to_string(path) else {
        return DesktopSettings::default();
    };
    serde_json::from_str::<DesktopSettings>(&raw).unwrap_or_default()
}

fn save_settings(settings: &DesktopSettings) -> Result<(), String> {
    let dir = desktop_data_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create settings directory: {e}"))?;
    let serialized =
        serde_json::to_string_pretty(settings).map_err(|e| format!("Serialize error: {e}"))?;
    fs::write(settings_file_path(), serialized)
        .map_err(|e| format!("Failed to write settings file: {e}"))
}

fn generate_token() -> String {
    let now_nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    let mut h1 = RandomState::new().build_hasher();
    h1.write_u128(now_nanos);
    h1.write_u32(pid);
    let mut h2 = RandomState::new().build_hasher();
    h2.write_u64(h1.finish());
    h2.write_u32(pid.wrapping_mul(2654435761));
    format!("{:016x}{:016x}", h1.finish(), h2.finish())
}

pub fn parse_cli_action<I, S>(args: I) -> Option<&'static str>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    for arg in args {
        match arg.as_ref().trim() {
            "--toggle-record" => return Some("toggle-record"),
            "--quick-dictate" => return Some("quick-dictate"),
            "--quick-ask" => return Some("quick-ask"),
            "--open" => return Some("open"),
            _ => {}
        }
    }
    None
}

pub fn parse_trigger_request(raw_http: &str, expected_token: &str) -> Result<&'static str, u16> {
    let mut lines = raw_http.lines();
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let path = parts.next().unwrap_or_default();

    if method != "POST" {
        return Err(405);
    }

    let mut token_header = None;
    for line in lines {
        if line.trim().is_empty() {
            break;
        }
        if let Some((name, val)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("x-cadence-token") {
                token_header = Some(val.trim());
                break;
            }
        }
    }

    if token_header != Some(expected_token) {
        return Err(401);
    }

    match path {
        "/trigger/toggle-record" => Ok("toggle-record"),
        "/trigger/quick-dictate" => Ok("quick-dictate"),
        "/trigger/quick-ask" => Ok("quick-ask"),
        "/trigger/open" => Ok("open"),
        _ => Err(404),
    }
}

pub fn try_handle_cli_trigger() -> bool {
    let Some(action) = parse_cli_action(std::env::args().skip(1)) else {
        return false;
    };

    let Ok(raw) = fs::read_to_string(control_file_path()) else {
        eprintln!("Cadence background instance is not running.");
        return true;
    };
    let Ok(ctrl) = serde_json::from_str::<ControlFile>(&raw) else {
        eprintln!("Invalid Cadence control file.");
        return true;
    };

    let addr = format!("127.0.0.1:{}", ctrl.port);
    let Ok(mut stream) = TcpStream::connect(&addr) else {
        eprintln!("Unable to connect to running Cadence instance on {addr}.");
        return true;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));

    let req = format!(
        "POST /trigger/{action} HTTP/1.1\r\nHost: {addr}\r\nX-Cadence-Token: {}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ctrl.token
    );
    if stream.write_all(req.as_bytes()).is_err() {
        eprintln!("Failed sending trigger '{action}' to Cadence.");
        return true;
    }

    let mut buf = [0u8; 512];
    let n = stream.read(&mut buf).unwrap_or(0);
    let resp = String::from_utf8_lossy(&buf[..n]);
    if !resp.contains("200 OK") {
        eprintln!("Cadence rejected trigger '{action}': {}", resp.lines().next().unwrap_or("error"));
    }
    true
}

pub fn cleanup_control_file() {
    let _ = fs::remove_file(control_file_path());
}

pub fn start_control_server(app: &AppHandle) {
    let listener = TcpListener::bind(("127.0.0.1", DEFAULT_CONTROL_PORT))
        .or_else(|_| TcpListener::bind(("127.0.0.1", 0)));
    let Ok(listener) = listener else {
        return;
    };
    let Ok(addr) = listener.local_addr() else {
        return;
    };
    let port = addr.port();
    let token = generate_token();

    if let Ok(mut guard) = app.state::<DesktopState>().inner.lock() {
        guard.control_port = Some(port);
        guard.control_token = token.clone();
    }

    let dir = desktop_data_dir();
    let _ = fs::create_dir_all(&dir);
    let ctrl_path = control_file_path();
    if let Ok(json_str) = serde_json::to_string(&ControlFile { port, token: token.clone() }) {
        if fs::write(&ctrl_path, json_str).is_ok() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(&ctrl_path, fs::Permissions::from_mode(0o600));
            }
        }
    }

    let app_handle = app.clone();
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            handle_control_connection(stream, &app_handle, &token);
        }
    });
}

fn handle_control_connection(mut stream: TcpStream, app: &AppHandle, expected_token: &str) {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let mut buf = [0u8; 2048];
    let Ok(n) = stream.read(&mut buf) else {
        return;
    };
    let raw = String::from_utf8_lossy(&buf[..n]);
    let status_line = match parse_trigger_request(&raw, expected_token) {
        Ok(action) => {
            dispatch_action(app, action);
            "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"
        }
        Err(401) => "HTTP/1.1 401 Unauthorized\r\nContent-Length: 12\r\nConnection: close\r\n\r\nunauthorized",
        Err(404) => "HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\nConnection: close\r\n\r\nnot found",
        Err(_) => "HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 18\r\nConnection: close\r\n\r\nmethod not allowed",
    };
    let _ = stream.write_all(status_line.as_bytes());
}

pub fn should_close_to_tray(app: &AppHandle) -> bool {
    let state = app.state::<DesktopState>();
    if state.explicit_quit.load(Ordering::SeqCst) {
        return false;
    }
    state
        .inner
        .lock()
        .map(|g| g.settings.close_to_tray)
        .unwrap_or(true)
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn trigger_record_toggle(app: &AppHandle) {
    if let Ok(mut guard) = app.state::<DesktopState>().inner.lock() {
        guard.pending_pill_action = Some("toggle".to_string());
    }

    if let Some(win) = app.get_webview_window("pill") {
        let _ = win.show();
        let _ = app.emit_to("pill", "cadence://toggle-record", "toggle");
        return;
    }

    let builder = WebviewWindowBuilder::new(
        app,
        "pill",
        WebviewUrl::App("index.html?window=pill".into()),
    )
    .title("Cadence Recorder")
    .inner_size(396.0, 76.0)
    .resizable(false)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false);

    if let Ok(win) = builder.build() {
        if let Ok(Some(monitor)) = win.primary_monitor() {
            let scale = monitor.scale_factor();
            let width_px = monitor.size().width as f64 / scale;
            let x = ((width_px - 396.0) / 2.0).max(16.0);
            let _ = win.set_position(Position::Logical(LogicalPosition::new(x, 28.0)));
        }
        let _ = win.show();
    }
    let _ = app.emit_to("pill", "cadence://toggle-record", "toggle");
}

pub fn open_launcher(app: &AppHandle, mode: &str) {
    let mode_clean = if mode == "ask" { "ask" } else { "dictate" };
    if let Ok(mut guard) = app.state::<DesktopState>().inner.lock() {
        guard.pending_launcher_mode = Some(mode_clean.to_string());
    }

    if let Some(win) = app.get_webview_window("launcher") {
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit_to("launcher", "cadence://launcher-mode", mode_clean);
        return;
    }

    let builder = WebviewWindowBuilder::new(
        app,
        "launcher",
        WebviewUrl::App("index.html?window=launcher".into()),
    )
    .title("Cadence Quick Launcher")
    .inner_size(560.0, 440.0)
    .resizable(false)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .center()
    .focused(true);

    if let Ok(win) = builder.build() {
        let _ = win.show();
        let _ = win.set_focus();
    }
    let _ = app.emit_to("launcher", "cadence://launcher-mode", mode_clean);
}

pub fn dispatch_action(app: &AppHandle, action: &str) {
    match action {
        "toggle-record" => trigger_record_toggle(app),
        "quick-dictate" => open_launcher(app, "dictate"),
        "quick-ask" => open_launcher(app, "ask"),
        "open" => show_main_window(app),
        _ => {}
    }
}

pub fn build_shortcut_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, shortcut, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            let (rec_match, launcher_match) = app
                .state::<DesktopState>()
                .inner
                .lock()
                .map(|g| {
                    (
                        g.record_shortcut.as_ref() == Some(shortcut),
                        g.launcher_shortcut.as_ref() == Some(shortcut),
                    )
                })
                .unwrap_or((false, false));

            if rec_match {
                trigger_record_toggle(app);
            } else if launcher_match {
                open_launcher(app, "dictate");
            }
        })
        .build()
}

pub fn apply_shortcuts(app: &AppHandle) {
    let settings = app
        .state::<DesktopState>()
        .inner
        .lock()
        .map(|g| g.settings.clone())
        .unwrap_or_default();

    let gs = app.global_shortcut();
    let _ = gs.unregister_all();

    let rec_str = settings.record_shortcut.trim().to_string();
    let (rec_parsed, rec_ok, rec_err) = if rec_str.is_empty() {
        (None, false, Some("Shortcut disabled".to_string()))
    } else {
        match Shortcut::from_str(&rec_str) {
            Ok(sc) => match gs.register(sc) {
                Ok(()) => (Some(sc), true, None),
                Err(err) => (None, false, Some(format!("Registration failed: {err}"))),
            },
            Err(err) => (None, false, Some(format!("Invalid shortcut: {err}"))),
        }
    };

    let launch_str = settings.launcher_shortcut.trim().to_string();
    let (launch_parsed, launch_ok, launch_err) = if launch_str.is_empty() {
        (None, false, Some("Shortcut disabled".to_string()))
    } else {
        match Shortcut::from_str(&launch_str) {
            Ok(sc) => match gs.register(sc) {
                Ok(()) => (Some(sc), true, None),
                Err(err) => (None, false, Some(format!("Registration failed: {err}"))),
            },
            Err(err) => (None, false, Some(format!("Invalid shortcut: {err}"))),
        }
    };

    if let Ok(mut guard) = app.state::<DesktopState>().inner.lock() {
        guard.record_shortcut = rec_parsed;
        guard.record_shortcut_ok = rec_ok;
        guard.record_shortcut_error = rec_err;
        guard.launcher_shortcut = launch_parsed;
        guard.launcher_shortcut_ok = launch_ok;
        guard.launcher_shortcut_error = launch_err;
    }
}

pub fn setup_tray(app: &AppHandle) {
    let Ok(toggle_rec) =
        MenuItemBuilder::with_id("toggle_record", "Start / Stop Meeting Recording").build(app)
    else {
        return;
    };
    let Ok(quick_dictate) = MenuItemBuilder::with_id("quick_dictate", "Quick Dictate").build(app)
    else {
        return;
    };
    let Ok(quick_ask) = MenuItemBuilder::with_id("quick_ask", "Quick Ask").build(app) else {
        return;
    };
    let Ok(open_main) = MenuItemBuilder::with_id("open_main", "Open Cadence").build(app) else {
        return;
    };
    let Ok(quit) = MenuItemBuilder::with_id("quit", "Quit Cadence").build(app) else {
        return;
    };

    let Ok(menu) = MenuBuilder::new(app)
        .items(&[&toggle_rec, &quick_dictate, &quick_ask, &open_main, &quit])
        .build()
    else {
        return;
    };

    let mut builder = TrayIconBuilder::with_id("cadence-tray")
        .menu(&menu)
        .tooltip("Cadence — Meeting Intelligence")
        .show_menu_on_left_click(false)
        .on_menu_event(|app_handle, event| match event.id().as_ref() {
            "toggle_record" => trigger_record_toggle(app_handle),
            "quick_dictate" => open_launcher(app_handle, "dictate"),
            "quick_ask" => open_launcher(app_handle, "ask"),
            "open_main" => show_main_window(app_handle),
            "quit" => {
                app_handle
                    .state::<DesktopState>()
                    .explicit_quit
                    .store(true, Ordering::SeqCst);
                app_handle.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    let _ = builder.build(app);
}

fn build_desktop_status(state: &DesktopState) -> DesktopStatus {
    let guard = state.inner.lock();
    match guard {
        Ok(g) => DesktopStatus {
            settings: g.settings.clone(),
            record_shortcut_ok: g.record_shortcut_ok,
            record_shortcut_error: g.record_shortcut_error.clone(),
            launcher_shortcut_ok: g.launcher_shortcut_ok,
            launcher_shortcut_error: g.launcher_shortcut_error.clone(),
            control_port: g.control_port,
            cli_examples: vec![
                "cadence-desktop --toggle-record".to_string(),
                "cadence-desktop --quick-dictate".to_string(),
                "cadence-desktop --quick-ask".to_string(),
            ],
        },
        Err(_) => DesktopStatus {
            settings: DesktopSettings::default(),
            record_shortcut_ok: false,
            record_shortcut_error: Some("Internal desktop lock poisoned".to_string()),
            launcher_shortcut_ok: false,
            launcher_shortcut_error: Some("Internal desktop lock poisoned".to_string()),
            control_port: None,
            cli_examples: vec![
                "cadence-desktop --toggle-record".to_string(),
                "cadence-desktop --quick-dictate".to_string(),
                "cadence-desktop --quick-ask".to_string(),
            ],
        },
    }
}

#[tauri::command]
pub fn get_desktop_status(state: tauri::State<'_, DesktopState>) -> DesktopStatus {
    build_desktop_status(&state)
}

#[tauri::command]
pub fn update_desktop_settings(
    app: AppHandle,
    state: tauri::State<'_, DesktopState>,
    settings: DesktopSettings,
) -> Result<DesktopStatus, String> {
    let cleaned = DesktopSettings {
        close_to_tray: settings.close_to_tray,
        record_shortcut: settings.record_shortcut.trim().to_string(),
        launcher_shortcut: settings.launcher_shortcut.trim().to_string(),
    };
    save_settings(&cleaned)?;
    if let Ok(mut guard) = state.inner.lock() {
        guard.settings = cleaned;
    }
    apply_shortcuts(&app);
    Ok(build_desktop_status(&state))
}

#[tauri::command]
pub fn trigger_record_toggle_cmd(app: AppHandle) {
    trigger_record_toggle(&app);
}

#[tauri::command]
pub fn open_launcher_cmd(app: AppHandle, mode: Option<String>) {
    open_launcher(&app, mode.as_deref().unwrap_or("dictate"));
}

#[tauri::command]
pub fn consume_pending_pill_action(state: tauri::State<'_, DesktopState>) -> Option<String> {
    state
        .inner
        .lock()
        .ok()
        .and_then(|mut g| g.pending_pill_action.take())
}

#[tauri::command]
pub fn consume_pending_launcher_mode(state: tauri::State<'_, DesktopState>) -> Option<String> {
    state
        .inner
        .lock()
        .ok()
        .and_then(|mut g| g.pending_launcher_mode.take())
}

#[tauri::command]
pub fn hide_named_window(app: AppHandle, label: String) {
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.hide();
    }
}

#[tauri::command]
pub fn show_main_window_cmd(app: AppHandle) {
    show_main_window(&app);
}

#[tauri::command]
pub fn copy_to_clipboard(app: AppHandle, text: String) -> Result<(), String> {
    app.clipboard()
        .write_text(text)
        .map_err(|e| format!("Failed copying to clipboard: {e}"))
}

#[tauri::command]
pub fn emit_meeting_indexed(app: AppHandle, payload: Value) {
    let _ = app.emit_to("main", "cadence://meeting-indexed", payload);
}

#[tauri::command]
pub fn emit_open_citation(app: AppHandle, citation: Value) {
    show_main_window(&app);
    let _ = app.emit_to("main", "cadence://open-citation", citation);
}

#[tauri::command]
pub fn quit_app(app: AppHandle, state: tauri::State<'_, DesktopState>) {
    state.explicit_quit.store(true, Ordering::SeqCst);
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_settings_defaults_and_roundtrip() {
        let def = DesktopSettings::default();
        assert!(def.close_to_tray);
        assert_eq!(def.record_shortcut, "CommandOrControl+Shift+R");
        assert_eq!(def.launcher_shortcut, "CommandOrControl+Shift+Space");

        let json = serde_json::to_string(&def).unwrap();
        let decoded: DesktopSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded, def);
    }

    #[test]
    fn parse_cli_action_recognizes_flags() {
        assert_eq!(parse_cli_action(["--toggle-record"]), Some("toggle-record"));
        assert_eq!(parse_cli_action(["--quick-dictate"]), Some("quick-dictate"));
        assert_eq!(parse_cli_action(["--quick-ask"]), Some("quick-ask"));
        assert_eq!(parse_cli_action(["--open"]), Some("open"));
        assert_eq!(parse_cli_action(["--unknown"]), None);
        assert_eq!(parse_cli_action(Vec::<String>::new()), None);
    }

    #[test]
    fn parse_trigger_request_validates_token_method_and_path() {
        let ok_req = "POST /trigger/toggle-record HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Cadence-Token: secret123\r\n\r\n";
        assert_eq!(parse_trigger_request(ok_req, "secret123"), Ok("toggle-record"));

        let bad_tok = "POST /trigger/toggle-record HTTP/1.1\r\nX-Cadence-Token: wrong\r\n\r\n";
        assert_eq!(parse_trigger_request(bad_tok, "secret123"), Err(401));

        let bad_method = "GET /trigger/toggle-record HTTP/1.1\r\nX-Cadence-Token: secret123\r\n\r\n";
        assert_eq!(parse_trigger_request(bad_method, "secret123"), Err(405));

        let bad_path = "POST /trigger/nope HTTP/1.1\r\nX-Cadence-Token: secret123\r\n\r\n";
        assert_eq!(parse_trigger_request(bad_path, "secret123"), Err(404));
    }
}
