use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalPosition, Manager, Position, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;

const APP_IDENTIFIER: &str = "dev.piyushmehta.cadence";
const DEFAULT_RECORD_SHORTCUT: &str = "CommandOrControl+Shift+R";
const DEFAULT_LAUNCHER_SHORTCUT: &str = "CommandOrControl+Shift+Space";
const DEFAULT_CONTROL_PORT: u16 = 17321;
const PILL_LABEL: &str = "pill";
const LAUNCHER_LABEL: &str = "launcher";
const PILL_WIDTH: f64 = 396.0;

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
    /// Set once the overlay webview has registered its event listener (it
    /// calls the consume_pending_* command right after). Until then triggers
    /// are queued as pending; afterwards they are emitted. Each trigger goes
    /// through exactly one of the two channels.
    pub pill_ready: bool,
    pub launcher_ready: bool,
}

pub struct DesktopState {
    pub inner: Mutex<DesktopInner>,
    pub explicit_quit: AtomicBool,
    /// Hiding to tray is only safe when a tray icon was actually created.
    pub tray_available: AtomicBool,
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
            tray_available: AtomicBool::new(false),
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

fn generate_token() -> Option<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).ok()?;
    Some(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Write a file that is never readable by other users, even briefly.
fn write_private_file(path: &std::path::Path, contents: &str) -> std::io::Result<()> {
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(path)?;
    #[cfg(unix)]
    {
        // `mode` only applies on creation; tighten a pre-existing file too.
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    file.write_all(contents.as_bytes())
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

    let authorized = !expected_token.is_empty()
        && token_header
            .is_some_and(|tok| constant_time_eq(tok.as_bytes(), expected_token.as_bytes()));
    if !authorized {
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

pub enum CliTrigger {
    /// No trigger flag was passed; launch normally.
    None,
    /// The running instance handled the trigger; this process should exit.
    Delivered,
    /// No reachable instance; launch and run this action once ready.
    LaunchWith(&'static str),
}

pub fn try_handle_cli_trigger() -> CliTrigger {
    let Some(action) = parse_cli_action(std::env::args().skip(1)) else {
        return CliTrigger::None;
    };

    let ctrl = fs::read_to_string(control_file_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<ControlFile>(&raw).ok());
    let Some(ctrl) = ctrl else {
        return CliTrigger::LaunchWith(action);
    };

    let addr = format!("127.0.0.1:{}", ctrl.port);
    let Ok(mut stream) = TcpStream::connect(&addr) else {
        // Stale control file from a crashed instance.
        return CliTrigger::LaunchWith(action);
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));

    let req = format!(
        "POST /trigger/{action} HTTP/1.1\r\nHost: {addr}\r\nX-Cadence-Token: {}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ctrl.token
    );
    if stream.write_all(req.as_bytes()).is_err() {
        eprintln!("Failed sending trigger '{action}' to Cadence.");
        return CliTrigger::Delivered;
    }

    let mut buf = [0u8; 512];
    let n = stream.read(&mut buf).unwrap_or(0);
    let resp = String::from_utf8_lossy(&buf[..n]);
    if !resp.contains("200 OK") {
        eprintln!(
            "Cadence rejected trigger '{action}': {}",
            resp.lines().next().unwrap_or("error")
        );
    }
    CliTrigger::Delivered
}

/// Remove the control file only if it still belongs to this instance.
pub fn cleanup_control_file(app: &AppHandle) {
    let own_token = app
        .state::<DesktopState>()
        .inner
        .lock()
        .map(|g| g.control_token.clone())
        .unwrap_or_default();
    if own_token.is_empty() {
        return;
    }
    let path = control_file_path();
    let owned = fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<ControlFile>(&raw).ok())
        .is_some_and(|ctrl| ctrl.token == own_token);
    if owned {
        let _ = fs::remove_file(path);
    }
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
    let Some(token) = generate_token() else {
        return;
    };

    if let Ok(mut guard) = app.state::<DesktopState>().inner.lock() {
        guard.control_port = Some(port);
        guard.control_token = token.clone();
    }

    let dir = desktop_data_dir();
    let _ = fs::create_dir_all(&dir);
    let ctrl_path = control_file_path();
    if let Ok(json_str) = serde_json::to_string(&ControlFile {
        port,
        token: token.clone(),
    }) {
        let _ = write_private_file(&ctrl_path, &json_str);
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
    // Read until the end of the headers; a single read() may return a partial
    // request. One overall deadline stops a slow client from stalling the
    // single-threaded control server.
    let deadline = std::time::Instant::now() + Duration::from_secs(1);
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    while std::time::Instant::now() < deadline {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() > 8192 {
                    break;
                }
            }
        }
    }
    let raw = String::from_utf8_lossy(&buf);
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
    if state.explicit_quit.load(Ordering::SeqCst) || !state.tray_available.load(Ordering::SeqCst) {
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

fn build_pill_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let win = WebviewWindowBuilder::new(
        app,
        PILL_LABEL,
        WebviewUrl::App("index.html?window=pill".into()),
    )
    .title("Cadence Recorder")
    .inner_size(PILL_WIDTH, 76.0)
    .resizable(false)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false)
    .focused(false)
    // Never take keyboard focus from the meeting app when shown.
    .focusable(false)
    .build()?;
    if let Ok(Some(monitor)) = win.primary_monitor() {
        let scale = monitor.scale_factor();
        let width_px = monitor.size().width as f64 / scale;
        let x = ((width_px - PILL_WIDTH) / 2.0).max(16.0);
        let _ = win.set_position(Position::Logical(LogicalPosition::new(x, 28.0)));
    }
    Ok(win)
}

fn build_launcher_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    WebviewWindowBuilder::new(
        app,
        LAUNCHER_LABEL,
        WebviewUrl::App("index.html?window=launcher".into()),
    )
    .title("Cadence Quick Launcher")
    .inner_size(560.0, 440.0)
    .resizable(false)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .center()
    .visible(false)
    .build()
}

/// Pre-create both overlays hidden so shortcuts only show/hide them.
/// Must run from `setup`: building a webview from a sync command or an event
/// handler (shortcut, tray, single-instance) deadlocks on Windows.
pub fn create_overlay_windows(app: &AppHandle) {
    if app.get_webview_window(PILL_LABEL).is_none() {
        let _ = build_pill_window(app);
    }
    if app.get_webview_window(LAUNCHER_LABEL).is_none() {
        let _ = build_launcher_window(app);
    }
}

/// Recreate a missing overlay off the main thread, then show it.
fn spawn_overlay_creation(app: &AppHandle, label: &'static str) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let built = if label == PILL_LABEL {
            build_pill_window(&app)
        } else {
            build_launcher_window(&app)
        };
        if let Ok(win) = built {
            let _ = win.show();
            if label == LAUNCHER_LABEL {
                let _ = win.set_focus();
            }
        }
    });
}

pub fn trigger_record_toggle(app: &AppHandle) {
    let window = app.get_webview_window(PILL_LABEL);
    let deliver_now = match app.state::<DesktopState>().inner.lock() {
        Ok(mut g) => {
            if window.is_none() {
                g.pill_ready = false;
            }
            if g.pill_ready {
                true
            } else {
                // Two queued toggles cancel out (start then stop).
                g.pending_pill_action = match g.pending_pill_action.take() {
                    Some(_) => None,
                    None => Some("toggle".to_string()),
                };
                false
            }
        }
        Err(_) => false,
    };

    match window {
        Some(win) => {
            let _ = win.show();
        }
        None => spawn_overlay_creation(app, PILL_LABEL),
    }
    if deliver_now {
        let _ = app.emit_to(PILL_LABEL, "cadence://toggle-record", "toggle");
    }
}

pub fn open_launcher(app: &AppHandle, mode: &str) {
    let mode_clean = if mode == "ask" { "ask" } else { "dictate" };
    let window = app.get_webview_window(LAUNCHER_LABEL);
    let deliver_now = match app.state::<DesktopState>().inner.lock() {
        Ok(mut g) => {
            if window.is_none() {
                g.launcher_ready = false;
            }
            if !g.launcher_ready {
                g.pending_launcher_mode = Some(mode_clean.to_string());
            }
            g.launcher_ready
        }
        Err(_) => false,
    };

    match window {
        Some(win) => {
            let _ = win.show();
            let _ = win.set_focus();
        }
        None => spawn_overlay_creation(app, LAUNCHER_LABEL),
    }
    if deliver_now {
        let _ = app.emit_to(LAUNCHER_LABEL, "cadence://launcher-mode", mode_clean);
    }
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
    let built = build_tray(app);
    app.state::<DesktopState>()
        .tray_available
        .store(built, Ordering::SeqCst);
}

fn build_tray(app: &AppHandle) -> bool {
    let Ok(toggle_rec) =
        MenuItemBuilder::with_id("toggle_record", "Start / Stop Meeting Recording").build(app)
    else {
        return false;
    };
    let Ok(quick_dictate) = MenuItemBuilder::with_id("quick_dictate", "Quick Dictate").build(app)
    else {
        return false;
    };
    let Ok(quick_ask) = MenuItemBuilder::with_id("quick_ask", "Quick Ask").build(app) else {
        return false;
    };
    let Ok(open_main) = MenuItemBuilder::with_id("open_main", "Open Cadence").build(app) else {
        return false;
    };
    let Ok(quit) = MenuItemBuilder::with_id("quit", "Quit Cadence").build(app) else {
        return false;
    };

    let Ok(menu) = MenuBuilder::new(app)
        .items(&[&toggle_rec, &quick_dictate, &quick_ask, &open_main, &quit])
        .build()
    else {
        return false;
    };

    let mut builder = TrayIconBuilder::with_id("cadence-tray")
        .menu(&menu)
        .tooltip("Cadence — Meeting Intelligence")
        .show_menu_on_left_click(false)
        .on_menu_event(|app_handle, event| match event.id().as_ref() {
            "toggle_record" => dispatch_action(app_handle, "toggle-record"),
            "quick_dictate" => dispatch_action(app_handle, "quick-dictate"),
            "quick_ask" => dispatch_action(app_handle, "quick-ask"),
            "open_main" => dispatch_action(app_handle, "open"),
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

    builder.build(app).is_ok()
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
    // Reject unparseable shortcuts before persisting them (empty = disabled).
    for (name, value) in [
        ("Recording", &cleaned.record_shortcut),
        ("Quick launcher", &cleaned.launcher_shortcut),
    ] {
        if !value.is_empty() {
            Shortcut::from_str(value)
                .map_err(|e| format!("{name} shortcut '{value}' is invalid: {e}"))?;
        }
    }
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
    state.inner.lock().ok().and_then(|mut g| {
        g.pill_ready = true;
        g.pending_pill_action.take()
    })
}

#[tauri::command]
pub fn consume_pending_launcher_mode(state: tauri::State<'_, DesktopState>) -> Option<String> {
    state.inner.lock().ok().and_then(|mut g| {
        g.launcher_ready = true;
        g.pending_launcher_mode.take()
    })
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
    let title = payload
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("Your meeting")
        .to_string();
    let _ = app.emit_to("main", "cadence://meeting-indexed", payload);
    // The pill auto-hides after a few seconds, so tell the user via the OS too.
    let _ = app
        .notification()
        .builder()
        .title("Ready to search in Cadence")
        .body(format!("{title} is transcribed and indexed."))
        .show();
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
        assert_eq!(
            parse_trigger_request(ok_req, "secret123"),
            Ok("toggle-record")
        );

        let bad_tok = "POST /trigger/toggle-record HTTP/1.1\r\nX-Cadence-Token: wrong\r\n\r\n";
        assert_eq!(parse_trigger_request(bad_tok, "secret123"), Err(401));

        let bad_method =
            "GET /trigger/toggle-record HTTP/1.1\r\nX-Cadence-Token: secret123\r\n\r\n";
        assert_eq!(parse_trigger_request(bad_method, "secret123"), Err(405));

        let bad_path = "POST /trigger/nope HTTP/1.1\r\nX-Cadence-Token: secret123\r\n\r\n";
        assert_eq!(parse_trigger_request(bad_path, "secret123"), Err(404));

        let empty_expected = "POST /trigger/open HTTP/1.1\r\nX-Cadence-Token: \r\n\r\n";
        assert_eq!(parse_trigger_request(empty_expected, ""), Err(401));
    }

    #[test]
    fn generated_tokens_are_random_hex() {
        let a = generate_token().unwrap();
        let b = generate_token().unwrap();
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[cfg(unix)]
    #[test]
    fn private_file_is_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let path = std::env::temp_dir().join(format!("cadence-ctrl-test-{}", std::process::id()));
        write_private_file(&path, "{}").unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        let _ = fs::remove_file(&path);
        assert_eq!(mode, 0o600);
    }
}
