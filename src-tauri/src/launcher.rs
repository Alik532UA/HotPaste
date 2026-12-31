//! МЕНЕДЖЕР ЛОКАЛЬНИХ СЕРВЕРІВ І СКРИПТІВ (`launcher`).
//!
//! Безпека:
//! - Для `kind = "service"` команда запускається НАПРЯМУ (`executable` + масив `args`),
//!   без оболонки `cmd /C`. `npm` на Windows розвʼязується в `node.exe` + `npm-cli.js`
//!   (або повний шлях до `npm.cmd`).
//! - Для `kind = "script"` приймається лише наявний файл `.cmd` / `.bat`. Якщо скрипт
//!   простий (наприклад, `Дашборд.cmd` / `Цитатник.cmd` з одним викликом `python`/`node`),
//!   він розбирається і запускається напряму без `cmd.exe`.
//! - `open_url` приймає виключно схеми `http:` та `https:`.
//! - У GUI-режимі (Tauri) кожен процес привʼязується до Windows Job Object із
//!   `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, щоб `Stop` і вихід із HotPaste чисто
//!   завершували все дерево (`npm` → `node` → `vite` або `python`) без зомбі-портів.
//! - У CLI/MCP-режимі процеси стартують у фоні (detached) і реєструються у
//!   `launchers.pids.json` разом із журналом у `logs/launcher-<id>.log`.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
use crate::state::CREATE_NO_WINDOW;

const MAX_LOG_LINES: usize = 200;

// ============================================================================
// Public data model (matches TS types & _hotpaste.json schema)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LauncherAltMode {
    pub label: String,
    #[serde(default = "default_preview_mode")]
    pub mode: String,
    pub executable: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub url: Option<String>,
}

fn default_preview_mode() -> String {
    "preview".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LauncherEntry {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub group: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default = "default_kind")]
    pub kind: String, // "service" | "script"
    #[serde(default)]
    pub mode: Option<String>, // "dev" | "preview" | "tool"
    #[serde(default)]
    pub executable: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub script_path: Option<String>,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub alt_mode: Option<LauncherAltMode>,
}

fn default_kind() -> String {
    "service".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LauncherRuntimeStatus {
    pub id: String,
    /// "stopped" | "starting" | "running" | "external" | "error"
    pub status: String,
    pub pid: Option<u32>,
    pub port: Option<u16>,
    pub url: Option<String>,
    pub using_alt: bool,
    pub managed: bool,
    pub last_error: Option<String>,
    pub started_at: Option<u64>,
    pub exit_code: Option<i32>,
    pub log_count: usize,
    pub has_build: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub editor_running: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub editor_pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub game_running: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub game_pid: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PidRegistryRecord {
    id: String,
    pid: u32,
    port: Option<u16>,
    url: Option<String>,
    using_alt: bool,
    started_at: u64,
    log_path: Option<String>,
}

// ============================================================================
// Windows Job Object wrapper (auto-kills entire process tree on close)
// ============================================================================

#[cfg(target_os = "windows")]
struct JobHandle(windows_sys::Win32::Foundation::HANDLE);

#[cfg(target_os = "windows")]
unsafe impl Send for JobHandle {}
#[cfg(target_os = "windows")]
unsafe impl Sync for JobHandle {}

#[cfg(target_os = "windows")]
impl Drop for JobHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                windows_sys::Win32::System::JobObjects::TerminateJobObject(self.0, 1);
                windows_sys::Win32::Foundation::CloseHandle(self.0);
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn create_kill_on_close_job() -> Option<JobHandle> {
    use windows_sys::Win32::System::JobObjects::{
        CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    unsafe {
        let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if handle.is_null() {
            return None;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = SetInformationJobObject(
            handle,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok == 0 {
            windows_sys::Win32::Foundation::CloseHandle(handle);
            return None;
        }
        Some(JobHandle(handle))
    }
}

#[cfg(target_os = "windows")]
fn assign_child_to_job(job: &JobHandle, child: &Child) -> bool {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;

    unsafe { AssignProcessToJobObject(job.0, child.as_raw_handle() as _) != 0 }
}

// ============================================================================
// In-memory managed runtime registry (GUI & long-lived MCP sessions)
// ============================================================================

struct ManagedProcess {
    child: Child,
    #[cfg(target_os = "windows")]
    job: Option<JobHandle>,
    pid: u32,
    port: Option<u16>,
    url: Option<String>,
    using_alt: bool,
    started_at: u64,
    last_error: Option<String>,
    exit_code: Option<i32>,
    logs: Arc<Mutex<VecDeque<String>>>,
}

fn managed_map() -> &'static Mutex<HashMap<String, ManagedProcess>> {
    static MAP: OnceLock<Mutex<HashMap<String, ManagedProcess>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn last_errors_map() -> &'static Mutex<HashMap<String, String>> {
    static MAP: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn push_log(logs: &Arc<Mutex<VecDeque<String>>>, line: String) {
    if let Ok(mut buf) = logs.lock() {
        if buf.len() >= MAX_LOG_LINES {
            buf.pop_front();
        }
        buf.push_back(line);
    }
}

fn state_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        return PathBuf::from(local).join("com.hotpaste.app");
    }
    std::env::temp_dir().join("hotpaste-launcher")
}

fn pid_registry_path() -> PathBuf {
    state_dir().join("launchers.pids.json")
}

fn safe_id_filename(id: &str) -> String {
    id.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn cli_log_path(id: &str) -> PathBuf {
    state_dir()
        .join("logs")
        .join(format!("launcher-{}.log", safe_id_filename(id)))
}

fn read_pid_registry() -> HashMap<String, PidRegistryRecord> {
    let path = pid_registry_path();
    let Ok(text) = fs::read_to_string(&path) else {
        return HashMap::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn write_pid_registry(map: &HashMap<String, PidRegistryRecord>) {
    let path = pid_registry_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(map) {
        let tmp = path.with_extension("json.tmp");
        if fs::write(&tmp, text.as_bytes()).is_ok() {
            let _ = fs::remove_file(&path);
            let _ = fs::rename(&tmp, &path);
        }
    }
}

// ============================================================================
// Validation & URL/Port helpers
// ============================================================================

pub fn validate_http_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("URL не може бути порожнім".into());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err(format!(
            "Дозволені лише http:// та https:// посилання (отримано: '{trimmed}')"
        ));
    }
    Ok(trimmed.to_string())
}

pub fn effective_port(entry: &LauncherEntry, use_alt: bool) -> Option<u16> {
    if use_alt {
        entry.alt_mode.as_ref().and_then(|a| a.port)
    } else {
        entry.port
    }
}

pub fn effective_url(entry: &LauncherEntry, use_alt: bool) -> Option<String> {
    let explicit = if use_alt {
        entry.alt_mode.as_ref().and_then(|a| a.url.clone())
    } else {
        entry.url.clone()
    };
    explicit.or_else(|| effective_port(entry, use_alt).map(|p| format!("http://localhost:{p}")))
}

pub fn is_port_listening(port: u16) -> bool {
    let timeout = Duration::from_millis(120);
    let addrs = [
        SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port),
        SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), port),
    ];
    addrs
        .iter()
        .any(|addr| TcpStream::connect_timeout(addr, timeout).is_ok())
}

#[cfg(target_os = "windows")]
fn is_pid_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut exit_code: u32 = 0;
        let ok = GetExitCodeProcess(handle, &mut exit_code);
        CloseHandle(handle);
        ok != 0 && exit_code == STILL_ACTIVE as u32
    }
}

#[cfg(not(target_os = "windows"))]
fn is_pid_alive(_pid: u32) -> bool {
    false
}

#[cfg(target_os = "windows")]
pub(crate) fn find_pid_on_port(port: u16) -> Option<u32> {
    let mut cmd = Command::new("netstat");
    cmd.args(["-ano", "-p", "TCP"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    parse_netstat_pid_for_port(&text, port)
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn find_pid_on_port(_port: u16) -> Option<u32> {
    None
}

pub(crate) fn parse_netstat_pid_for_port(output: &str, port: u16) -> Option<u32> {
    let needle = format!(":{port}");
    for line in output.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 5 {
            continue;
        }
        if !parts[0].eq_ignore_ascii_case("TCP") {
            continue;
        }
        if !parts[1].ends_with(&needle) {
            continue;
        }
        if !parts[3].eq_ignore_ascii_case("LISTENING") {
            continue;
        }
        if let Ok(pid) = parts[4].parse::<u32>() {
            if pid > 0 {
                return Some(pid);
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn kill_pid_tree(pid: u32) -> Result<(), String> {
    let mut cmd = Command::new("taskkill");
    cmd.args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().map_err(|e| format!("taskkill failed: {e}"))?;
    if out.status.success() || !is_pid_alive(pid) {
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() {
            format!("Не вдалося зупинити PID {pid}")
        } else {
            err
        })
    }
}

#[cfg(not(target_os = "windows"))]
fn kill_pid_tree(pid: u32) -> Result<(), String> {
    Err(format!("Зупинка PID {pid} не підтримується на цій ОС"))
}

// ============================================================================
// Executable resolution (no cmd /C for npm/node/python)
// ============================================================================

fn find_in_path(name: &str) -> Option<PathBuf> {
    let p = Path::new(name);
    if p.is_absolute() && p.is_file() {
        return Some(p.to_path_buf());
    }
    let path_var = std::env::var_os("PATH")?;
    #[cfg(target_os = "windows")]
    let exts = [".exe", ".cmd", ".bat", ""];
    #[cfg(not(target_os = "windows"))]
    let exts = [""];

    for dir in std::env::split_paths(&path_var) {
        for ext in exts {
            let candidate = if name.contains('.') && ext.is_empty() {
                dir.join(name)
            } else if !name.contains('.') {
                dir.join(format!("{name}{ext}"))
            } else {
                continue;
            };
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Розвʼязує `npm` → `(node.exe, [npm-cli.js, ...args])` на Windows,
/// щоб запускати Node напряму без проміжного `cmd.exe`.
fn resolve_command(executable: &str, args: &[String]) -> Result<(PathBuf, Vec<String>), String> {
    let exe = executable.trim();
    if exe.is_empty() {
        return Err("Порожнє імʼя виконуваного файлу".into());
    }

    #[cfg(target_os = "windows")]
    if exe.eq_ignore_ascii_case("npm") || exe.eq_ignore_ascii_case("npm.cmd") {
        if let Some(node) = find_in_path("node") {
            if let Some(dir) = node.parent() {
                let npm_cli = dir
                    .join("node_modules")
                    .join("npm")
                    .join("bin")
                    .join("npm-cli.js");
                if npm_cli.is_file() {
                    let mut final_args = Vec::with_capacity(args.len() + 1);
                    final_args.push(npm_cli.to_string_lossy().to_string());
                    final_args.extend(args.iter().cloned());
                    return Ok((node, final_args));
                }
            }
        }
    }

    if let Some(found) = find_in_path(exe) {
        return Ok((found, args.to_vec()));
    }
    let direct = PathBuf::from(exe);
    if direct.is_file() {
        return Ok((direct, args.to_vec()));
    }
    Err(format!("Не знайдено виконуваний файл '{exe}' у PATH"))
}

// ============================================================================
// Status inspection & lifecycle
// ============================================================================

fn has_built_output(entry: &LauncherEntry) -> Option<bool> {
    if entry.kind != "service" || entry.alt_mode.is_none() {
        return None;
    }
    let cwd = entry.cwd.as_deref()?;
    let p = Path::new(cwd);
    Some(
        p.join("build").join("index.html").is_file() || p.join("dist").join("index.html").is_file(),
    )
}

fn godot_runtime_id(id: &str, is_game: bool) -> String {
    format!("{id}::{}", if is_game { "game" } else { "editor" })
}

fn is_godot_runtime_id(id: &str) -> bool {
    id.ends_with("::editor") || id.ends_with("::game")
}

fn runtime_is_active(
    runtime_id: &str,
) -> (
    bool,
    Option<u32>,
    Option<u64>,
    Option<String>,
    Option<i32>,
    usize,
) {
    if let Ok(mut map) = managed_map().lock() {
        if let Some(proc_info) = map.get_mut(runtime_id) {
            let log_count = proc_info.logs.lock().map(|b| b.len()).unwrap_or(0);
            match proc_info.child.try_wait() {
                Ok(None) => {
                    return (
                        true,
                        Some(proc_info.pid),
                        Some(proc_info.started_at),
                        proc_info.last_error.clone(),
                        None,
                        log_count,
                    );
                }
                Ok(Some(exit)) => {
                    let code = exit.code();
                    proc_info.exit_code = code;
                    if code.is_some_and(|c| c != 0) {
                        let msg = proc_info.last_error.clone().unwrap_or_else(|| {
                            format!("Процес завершився з кодом {}", code.unwrap())
                        });
                        return (
                            false,
                            None,
                            Some(proc_info.started_at),
                            Some(msg),
                            code,
                            log_count,
                        );
                    }
                    map.remove(runtime_id);
                }
                Err(_) => {}
            }
        }
    }

    let mut reg = read_pid_registry();
    if let Some(rec) = reg.get(runtime_id).cloned() {
        if is_pid_alive(rec.pid) {
            let log_count = rec
                .log_path
                .as_ref()
                .and_then(|p| fs::read_to_string(p).ok())
                .map(|t| t.lines().count().min(MAX_LOG_LINES))
                .unwrap_or(0);
            return (
                true,
                Some(rec.pid),
                Some(rec.started_at),
                None,
                None,
                log_count,
            );
        }
        reg.remove(runtime_id);
        write_pid_registry(&reg);
    }

    let log_count = get_logs_exact(runtime_id).len();
    let last_error = last_errors_map()
        .lock()
        .ok()
        .and_then(|m| m.get(runtime_id).cloned());
    (false, None, None, last_error, None, log_count)
}

fn get_godot_status(entry: &LauncherEntry) -> LauncherRuntimeStatus {
    let id = &entry.id;
    let ed_id = godot_runtime_id(id, false);
    let gm_id = godot_runtime_id(id, true);

    let (ed_running, ed_pid, ed_started, ed_err, ed_code, ed_logs) = runtime_is_active(&ed_id);
    let (gm_running, gm_pid, gm_started, gm_err, gm_code, gm_logs) = runtime_is_active(&gm_id);

    let base_err = last_errors_map()
        .lock()
        .ok()
        .and_then(|m| m.get(id).cloned());
    let last_error = gm_err.or(ed_err).or(base_err);
    let status = if ed_running || gm_running {
        "running"
    } else if last_error.is_some() {
        "error"
    } else {
        "stopped"
    };

    LauncherRuntimeStatus {
        id: id.clone(),
        status: status.to_string(),
        pid: gm_pid.or(ed_pid),
        port: None,
        url: None,
        using_alt: gm_running && !ed_running,
        managed: ed_running || gm_running,
        last_error,
        started_at: match (ed_started, gm_started) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        },
        exit_code: gm_code.or(ed_code),
        log_count: ed_logs + gm_logs,
        has_build: None,
        editor_running: Some(ed_running),
        editor_pid: ed_pid,
        game_running: Some(gm_running),
        game_pid: gm_pid,
    }
}

pub fn get_status(entry: &LauncherEntry) -> LauncherRuntimeStatus {
    if entry.kind == "godot" {
        return get_godot_status(entry);
    }

    let id = &entry.id;
    let has_build = has_built_output(entry);

    // 1. Check in-memory managed process (GUI or active MCP server)
    if let Ok(mut map) = managed_map().lock() {
        if let Some(proc_info) = map.get_mut(id) {
            let log_count = proc_info.logs.lock().map(|b| b.len()).unwrap_or(0);
            match proc_info.child.try_wait() {
                Ok(None) => {
                    let port_open = proc_info.port.map(is_port_listening);
                    let status = match port_open {
                        Some(true) | None => "running",
                        Some(false) => "starting",
                    };
                    return LauncherRuntimeStatus {
                        id: id.clone(),
                        status: status.to_string(),
                        pid: Some(proc_info.pid),
                        port: proc_info.port,
                        url: proc_info.url.clone(),
                        using_alt: proc_info.using_alt,
                        managed: true,
                        last_error: proc_info.last_error.clone(),
                        started_at: Some(proc_info.started_at),
                        exit_code: None,
                        log_count,
                        has_build,
                        editor_running: None,
                        editor_pid: None,
                        game_running: None,
                        game_pid: None,
                    };
                }
                Ok(Some(exit)) => {
                    let code = exit.code();
                    proc_info.exit_code = code;
                    // Still keep error status if non-zero exit
                    if code.is_some_and(|c| c != 0) {
                        let msg = proc_info.last_error.clone().unwrap_or_else(|| {
                            format!("Процес завершився з кодом {}", code.unwrap())
                        });
                        return LauncherRuntimeStatus {
                            id: id.clone(),
                            status: "error".to_string(),
                            pid: None,
                            port: proc_info.port,
                            url: proc_info.url.clone(),
                            using_alt: proc_info.using_alt,
                            managed: true,
                            last_error: Some(msg),
                            started_at: Some(proc_info.started_at),
                            exit_code: code,
                            log_count,
                            has_build,
                            editor_running: None,
                            editor_pid: None,
                            game_running: None,
                            game_pid: None,
                        };
                    }
                    // Clean exit: fall through to port/stopped check
                    map.remove(id);
                }
                Err(_) => {}
            }
        }
    }

    // 2. Check detached CLI PID registry
    let mut reg = read_pid_registry();
    let mut reg_changed = false;
    if let Some(rec) = reg.get(id).cloned() {
        if is_pid_alive(rec.pid) {
            let port_open = rec.port.map(is_port_listening);
            let status = match port_open {
                Some(true) | None => "running",
                Some(false) => "starting",
            };
            let log_count = rec
                .log_path
                .as_ref()
                .and_then(|p| fs::read_to_string(p).ok())
                .map(|t| t.lines().count().min(MAX_LOG_LINES))
                .unwrap_or(0);
            return LauncherRuntimeStatus {
                id: id.clone(),
                status: status.to_string(),
                pid: Some(rec.pid),
                port: rec.port,
                url: rec.url,
                using_alt: rec.using_alt,
                managed: true,
                last_error: None,
                started_at: Some(rec.started_at),
                exit_code: None,
                log_count,
                has_build,
                editor_running: None,
                editor_pid: None,
                game_running: None,
                game_pid: None,
            };
        } else {
            reg.remove(id);
            reg_changed = true;
        }
    }
    if reg_changed {
        write_pid_registry(&reg);
    }

    // 3. Check external listener on primary or alt port
    if let Some(port) = entry.port {
        if is_port_listening(port) {
            return LauncherRuntimeStatus {
                id: id.clone(),
                status: "external".to_string(),
                pid: find_pid_on_port(port),
                port: Some(port),
                url: effective_url(entry, false),
                using_alt: false,
                managed: false,
                last_error: None,
                started_at: None,
                exit_code: None,
                log_count: get_logs(id).len(),
                has_build,
                editor_running: None,
                editor_pid: None,
                game_running: None,
                game_pid: None,
            };
        }
    }
    if let Some(alt) = &entry.alt_mode {
        if let Some(port) = alt.port {
            if is_port_listening(port) {
                return LauncherRuntimeStatus {
                    id: id.clone(),
                    status: "external".to_string(),
                    pid: find_pid_on_port(port),
                    port: Some(port),
                    url: effective_url(entry, true),
                    using_alt: true,
                    managed: false,
                    last_error: None,
                    started_at: None,
                    exit_code: None,
                    log_count: get_logs(id).len(),
                    has_build,
                    editor_running: None,
                    editor_pid: None,
                    game_running: None,
                    game_pid: None,
                };
            }
        }
    }

    let last_error = last_errors_map()
        .lock()
        .ok()
        .and_then(|m| m.get(id).cloned());
    LauncherRuntimeStatus {
        id: id.clone(),
        status: if last_error.is_some() {
            "error"
        } else {
            "stopped"
        }
        .to_string(),
        pid: None,
        port: entry.port,
        url: effective_url(entry, false),
        using_alt: false,
        managed: false,
        last_error,
        started_at: None,
        exit_code: None,
        log_count: get_logs(id).len(),
        has_build,
        editor_running: None,
        editor_pid: None,
        game_running: None,
        game_pid: None,
    }
}

pub fn get_statuses(entries: &[LauncherEntry]) -> Vec<LauncherRuntimeStatus> {
    entries.iter().map(get_status).collect()
}

#[allow(clippy::type_complexity)]
pub fn build_command_spec(
    entry: &LauncherEntry,
    use_alt: bool,
) -> Result<
    (
        PathBuf,
        Vec<String>,
        Option<PathBuf>,
        Option<u16>,
        Option<String>,
    ),
    String,
> {
    if entry.kind == "godot" {
        let project_dir = godot_project_dir(entry)?;
        let exe = find_godot_executable(entry.executable.as_deref())?;
        let dir_str = project_dir.to_string_lossy().to_string();
        let mut args = Vec::new();
        if !use_alt {
            args.push("-e".to_string());
        }
        args.push("--path".to_string());
        args.push(dir_str);
        if use_alt {
            args.extend(entry.args.iter().cloned());
        }
        return Ok((exe, args, Some(project_dir), None, None));
    }

    if use_alt {
        let alt = entry
            .alt_mode
            .as_ref()
            .ok_or_else(|| format!("Запис '{}' не має альтернативного режиму", entry.name))?;
        let cwd = alt.cwd.as_deref().or(entry.cwd.as_deref());
        let cwd_path = validate_optional_cwd(cwd)?;
        let (exe, args) = resolve_command(&alt.executable, &alt.args)?;
        let url = effective_url(entry, true);
        if let Some(ref u) = url {
            validate_http_url(u)?;
        }
        return Ok((exe, args, cwd_path, alt.port, url));
    }

    let port = entry.port;
    let url = effective_url(entry, false);
    if let Some(ref u) = url {
        validate_http_url(u)?;
    }

    if entry.kind == "script" {
        let script_path = entry
            .script_path
            .as_deref()
            .ok_or_else(|| "Для script не вказано scriptPath".to_string())?;
        let path = Path::new(script_path);
        if !path.is_file() {
            return Err(format!("Файл скрипта не знайдено: '{script_path}'"));
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if ext != "cmd" && ext != "bat" {
            return Err("Для kind='script' дозволені лише файли .cmd або .bat".into());
        }

        // Якщо скрипт простий (наприклад Дашборд.cmd / Цитатник.cmd) — запускаємо напряму без cmd.exe!
        if let Some(exe_name) = entry.executable.as_deref().filter(|s| !s.trim().is_empty()) {
            let cwd_path = validate_optional_cwd(entry.cwd.as_deref())?;
            let (exe, args) = resolve_command(exe_name, &entry.args)?;
            return Ok((exe, args, cwd_path, port, url));
        }

        let parsed = parse_cmd_script(path)?;
        if let Some(exe_name) = parsed.executable {
            let cwd_path = validate_optional_cwd(entry.cwd.as_deref().or(parsed.cwd.as_deref()))?;
            let (exe, args) = resolve_command(&exe_name, &parsed.args)?;
            return Ok((
                exe,
                args,
                cwd_path,
                port.or(parsed.port),
                url.or(parsed.url),
            ));
        }

        // Фолбек лише для складного .cmd/.bat, який реально існує на диску
        let canonical = fs::canonicalize(path).map_err(|e| format!("canonicalize failed: {e}"))?;
        let cwd_path = canonical.parent().map(Path::to_path_buf);
        #[cfg(target_os = "windows")]
        {
            let clean = canonical
                .to_string_lossy()
                .trim_start_matches(r"\\?\")
                .to_string();
            return Ok((
                PathBuf::from("cmd.exe"),
                vec!["/D".into(), "/Q".into(), "/C".into(), clean],
                cwd_path,
                port,
                url,
            ));
        }
        #[cfg(not(target_os = "windows"))]
        {
            return Err("Запуск .cmd/.bat доступний лише на Windows".into());
        }
    }

    let exe_name = entry
        .executable
        .as_deref()
        .ok_or_else(|| "Для service не вказано executable".to_string())?;
    let cwd_path = validate_optional_cwd(entry.cwd.as_deref())?;
    let (exe, args) = resolve_command(exe_name, &entry.args)?;
    Ok((exe, args, cwd_path, port, url))
}

fn validate_optional_cwd(cwd: Option<&str>) -> Result<Option<PathBuf>, String> {
    let Some(dir) = cwd.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let p = PathBuf::from(dir);
    if !p.is_dir() {
        return Err(format!("Робочу папку не знайдено: '{dir}'"));
    }
    Ok(Some(p))
}

pub fn start_entry(
    entry: &LauncherEntry,
    use_alt: bool,
    detached: bool,
) -> Result<LauncherRuntimeStatus, String> {
    let is_godot = entry.kind == "godot";
    let runtime_id = if is_godot {
        godot_runtime_id(&entry.id, use_alt)
    } else {
        entry.id.clone()
    };

    if is_godot {
        let (active, _, _, _, _, _) = runtime_is_active(&runtime_id);
        if active {
            return Ok(get_godot_status(entry));
        }
    } else {
        let current = get_status(entry);
        if matches!(current.status.as_str(), "running" | "starting" | "external") {
            return Ok(current);
        }
        if use_alt && has_built_output(entry) == Some(false) {
            return Err("Немає зібраної версії (build/dist). Спочатку натисніть Build.".into());
        }
    }

    let (exe, args, cwd, port, url) = build_command_spec(entry, use_alt)?;
    if let Some(p) = port {
        if is_port_listening(p) {
            return Err(format!("Порт {p} уже зайнятий іншим процесом"));
        }
    }

    if let Ok(mut errs) = last_errors_map().lock() {
        errs.remove(&runtime_id);
        errs.remove(&entry.id);
    }

    let mut cmd = Command::new(&exe);
    cmd.args(&args).stdin(Stdio::null());
    if let Some(ref dir) = cwd {
        cmd.current_dir(dir);
    }
    // Python scripts print UTF-8 Cyrillic cleanly when PYTHONIOENCODING is set
    cmd.env("PYTHONIOENCODING", "utf-8");
    cmd.env("PYTHONDONTWRITEBYTECODE", "1");

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    if detached {
        let log_path = cli_log_path(&runtime_id);
        if let Some(parent) = log_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let log_file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&log_path)
            .map_err(|e| format!("Не вдалося відкрити файл журналу: {e}"))?;
        let err_file = log_file
            .try_clone()
            .map_err(|e| format!("Не вдалося клонувати файл журналу: {e}"))?;
        cmd.stdout(Stdio::from(log_file))
            .stderr(Stdio::from(err_file));

        let child = cmd
            .spawn()
            .map_err(|e| format!("Не вдалося запустити '{}': {e}", exe.display()))?;
        let pid = child.id();
        let started_at = now_unix_secs();

        let mut reg = read_pid_registry();
        reg.insert(
            runtime_id.clone(),
            PidRegistryRecord {
                id: runtime_id,
                pid,
                port,
                url: url.clone(),
                using_alt: use_alt,
                started_at,
                log_path: Some(log_path.to_string_lossy().to_string()),
            },
        );
        write_pid_registry(&reg);

        if is_godot {
            return Ok(get_godot_status(entry));
        }

        let status = if port.is_some() && !port.is_some_and(is_port_listening) {
            "starting"
        } else {
            "running"
        };
        return Ok(LauncherRuntimeStatus {
            id: entry.id.clone(),
            status: status.to_string(),
            pid: Some(pid),
            port,
            url,
            using_alt: use_alt,
            managed: true,
            last_error: None,
            started_at: Some(started_at),
            exit_code: None,
            log_count: 0,
            has_build: has_built_output(entry),
            editor_running: None,
            editor_pid: None,
            game_running: None,
            game_pid: None,
        });
    }

    // Managed in-memory mode (Tauri GUI / active MCP session)
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Не вдалося запустити '{}': {e}", exe.display()))?;
    let pid = child.id();

    #[cfg(target_os = "windows")]
    let job = {
        let j = create_kill_on_close_job();
        if let Some(ref job_handle) = j {
            let _ = assign_child_to_job(job_handle, &child);
        }
        j
    };

    let logs = Arc::new(Mutex::new(VecDeque::with_capacity(MAX_LOG_LINES)));
    push_log(
        &logs,
        format!("[start] {} {}", exe.display(), args.join(" ")),
    );

    if let Some(stdout) = child.stdout.take() {
        let l = Arc::clone(&logs);
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                push_log(&l, line);
            }
        });
    }
    if let Some(stderr) = child.stderr.take() {
        let l = Arc::clone(&logs);
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                push_log(&l, format!("[err] {line}"));
            }
        });
    }

    let started_at = now_unix_secs();
    if let Ok(mut map) = managed_map().lock() {
        map.insert(
            runtime_id,
            ManagedProcess {
                child,
                #[cfg(target_os = "windows")]
                job,
                pid,
                port,
                url: url.clone(),
                using_alt: use_alt,
                started_at,
                last_error: None,
                exit_code: None,
                logs,
            },
        );
    }

    if is_godot {
        return Ok(get_godot_status(entry));
    }

    let status = if port.is_some() && !port.is_some_and(is_port_listening) {
        "starting"
    } else {
        "running"
    };
    Ok(LauncherRuntimeStatus {
        id: entry.id.clone(),
        status: status.to_string(),
        pid: Some(pid),
        port,
        url,
        using_alt: use_alt,
        managed: true,
        last_error: None,
        started_at: Some(started_at),
        exit_code: None,
        log_count: 1,
        has_build: has_built_output(entry),
        editor_running: None,
        editor_pid: None,
        game_running: None,
        game_pid: None,
    })
}

fn stop_single_runtime(runtime_id: &str) -> Result<(bool, Option<u16>), String> {
    let mut stopped_managed = false;
    let mut known_port = None;

    let removed = managed_map()
        .lock()
        .ok()
        .and_then(|mut map| map.remove(runtime_id));
    if let Some(mut proc_info) = removed {
        stopped_managed = true;
        known_port = proc_info.port;
        #[cfg(target_os = "windows")]
        drop(proc_info.job);
        let _ = proc_info.child.kill();
        let _ = proc_info.child.wait();
    }

    let mut reg = read_pid_registry();
    if let Some(rec) = reg.remove(runtime_id) {
        stopped_managed = true;
        if known_port.is_none() {
            known_port = rec.port;
        }
        if is_pid_alive(rec.pid) {
            kill_pid_tree(rec.pid)?;
        }
        write_pid_registry(&reg);
    }

    if let Ok(mut errs) = last_errors_map().lock() {
        errs.remove(runtime_id);
    }

    Ok((stopped_managed, known_port))
}

pub fn stop_entry(
    id: &str,
    port: Option<u16>,
    kill_external: bool,
) -> Result<LauncherRuntimeStatus, String> {
    let (mut stopped_managed, mut known_port) = stop_single_runtime(id)?;
    if known_port.is_none() {
        known_port = port;
    }

    // Also stop Godot sub-runtimes when called with base id
    if !is_godot_runtime_id(id) {
        let (stopped_ed, _) = stop_single_runtime(&godot_runtime_id(id, false))?;
        let (stopped_gm, _) = stop_single_runtime(&godot_runtime_id(id, true))?;
        stopped_managed = stopped_managed || stopped_ed || stopped_gm;
    }

    // 3. Optionally kill external process listening on the port
    if !stopped_managed && kill_external {
        if let Some(p) = known_port {
            if let Some(pid) = find_pid_on_port(p) {
                kill_pid_tree(pid)?;
            } else {
                return Err(format!("Не знайдено PID процесу на порту {p}"));
            }
        }
    }

    if let Ok(mut errs) = last_errors_map().lock() {
        errs.remove(id);
    }

    // Brief check whether port still listens
    let still_listening = known_port.is_some_and(is_port_listening);
    Ok(LauncherRuntimeStatus {
        id: id.to_string(),
        status: if still_listening {
            "external"
        } else {
            "stopped"
        }
        .to_string(),
        pid: if still_listening {
            known_port.and_then(find_pid_on_port)
        } else {
            None
        },
        port: known_port,
        url: known_port.map(|p| format!("http://localhost:{p}")),
        using_alt: false,
        managed: false,
        last_error: None,
        started_at: None,
        exit_code: None,
        log_count: get_logs(id).len(),
        has_build: None,
        editor_running: None,
        editor_pid: None,
        game_running: None,
        game_pid: None,
    })
}

fn get_logs_exact(id: &str) -> Vec<String> {
    if let Ok(map) = managed_map().lock() {
        if let Some(p) = map.get(id) {
            if let Ok(buf) = p.logs.lock() {
                return buf.iter().cloned().collect();
            }
        }
    }
    let path = cli_log_path(id);
    if let Ok(text) = fs::read_to_string(path) {
        let lines: Vec<String> = text.lines().map(String::from).collect();
        let start = lines.len().saturating_sub(MAX_LOG_LINES);
        return lines[start..].to_vec();
    }
    Vec::new()
}

pub fn get_logs(id: &str) -> Vec<String> {
    let direct = get_logs_exact(id);
    if !direct.is_empty() || is_godot_runtime_id(id) {
        return direct;
    }

    let ed = get_logs_exact(&godot_runtime_id(id, false));
    let gm = get_logs_exact(&godot_runtime_id(id, true));
    if ed.is_empty() && gm.is_empty() {
        return Vec::new();
    }
    let mut combined = Vec::new();
    if !ed.is_empty() {
        combined.push("=== Godot Редактор ===".to_string());
        combined.extend(ed);
    }
    if !gm.is_empty() {
        if !combined.is_empty() {
            combined.push(String::new());
        }
        combined.push("=== Godot Гра ===".to_string());
        combined.extend(gm);
    }
    combined
}

fn clear_logs_exact(id: &str) {
    if let Ok(map) = managed_map().lock() {
        if let Some(p) = map.get(id) {
            if let Ok(mut buf) = p.logs.lock() {
                buf.clear();
            }
        }
    }
    let path = cli_log_path(id);
    if path.exists() {
        let _ = fs::write(path, b"");
    }
}

pub fn clear_logs(id: &str) {
    clear_logs_exact(id);
    if !is_godot_runtime_id(id) {
        clear_logs_exact(&godot_runtime_id(id, false));
        clear_logs_exact(&godot_runtime_id(id, true));
    }
}

/// Чисто завершує всі дочірні процеси під час виходу з HotPaste.
pub fn shutdown_all() {
    if let Ok(mut map) = managed_map().lock() {
        for (_id, mut proc_info) in map.drain() {
            #[cfg(target_os = "windows")]
            drop(proc_info.job);
            let _ = proc_info.child.kill();
            let _ = proc_info.child.wait();
        }
    }
}

// ============================================================================
// .cmd / .bat parser (supports REM @meta + title + cd /d "%~dp0..." + python/node)
// ============================================================================

pub fn slug_id(text: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in text.chars().flat_map(char::to_lowercase) {
        if ch.is_alphanumeric() {
            out.push(ch);
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() {
        "launcher".to_string()
    } else {
        out
    }
}

fn split_simple_args(line: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    for ch in line.chars() {
        match ch {
            '"' => in_quotes = !in_quotes,
            ' ' | '\t' if !in_quotes => {
                if !cur.is_empty() {
                    args.push(std::mem::take(&mut cur));
                }
            }
            _ => cur.push(ch),
        }
    }
    if !cur.is_empty() {
        args.push(cur);
    }
    args
}

pub fn parse_cmd_script(path: &Path) -> Result<LauncherEntry, String> {
    let content = fs::read_to_string(path)
        .map_err(|e| format!("Не вдалося прочитати '{}': {e}", path.display()))?;
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("script")
        .to_string();
    let base_dir = path.parent().unwrap_or_else(|| Path::new("."));

    Ok(parse_cmd_script_str(&content, &stem, path, base_dir))
}

pub(crate) fn parse_cmd_script_str(
    content: &str,
    fallback_name: &str,
    script_path: &Path,
    base_dir: &Path,
) -> LauncherEntry {
    let mut meta_name: Option<String> = None;
    let mut title_name: Option<String> = None;
    let mut group: Option<String> = None;
    let mut mode: Option<String> = None;
    let mut port: Option<u16> = None;
    let mut url: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut executable: Option<String> = None;
    let mut args: Vec<String> = Vec::new();
    let mut command_count = 0usize;

    for raw in content.lines() {
        let line = raw.trim().trim_start_matches('\u{feff}');
        if line.is_empty() {
            continue;
        }
        let lower = line.to_ascii_lowercase();

        // Meta comments: REM @key value  OR  :: @key value
        let comment_body = if let Some(rest) = lower.strip_prefix("rem ").map(|_| line[4..].trim())
        {
            Some(rest)
        } else {
            line.strip_prefix("::").map(str::trim)
        };
        if let Some(body) = comment_body {
            if let Some(tag) = body.strip_prefix('@') {
                if let Some((k, v)) = tag.split_once(char::is_whitespace) {
                    let val = v.trim();
                    match k.to_ascii_lowercase().as_str() {
                        "name" if !val.is_empty() => meta_name = Some(val.to_string()),
                        "group" if !val.is_empty() => group = Some(val.to_string()),
                        "mode" if matches!(val, "dev" | "preview" | "tool") => {
                            mode = Some(val.to_string())
                        }
                        "port" => port = val.parse::<u16>().ok(),
                        "url" if validate_http_url(val).is_ok() => url = Some(val.to_string()),
                        "cwd" if !val.is_empty() => cwd = Some(val.to_string()),
                        _ => {}
                    }
                }
            }
            continue;
        }

        if lower.starts_with("@echo")
            || lower.starts_with("chcp ")
            || lower.starts_with("set ")
            || lower == "pause"
            || lower.starts_with("pause ")
        {
            continue;
        }

        if lower.starts_with("title ") {
            let t = line[6..].trim();
            if !t.is_empty() {
                title_name = Some(t.to_string());
            }
            continue;
        }

        if lower.starts_with("cd ") {
            let rest = line[3..].trim();
            let rest = rest
                .strip_prefix("/d ")
                .or_else(|| rest.strip_prefix("/D "))
                .unwrap_or(rest)
                .trim()
                .trim_matches('"');
            let resolved = if let Some(rel) = rest
                .strip_prefix("%~dp0")
                .or_else(|| rest.strip_prefix("%~DP0"))
            {
                let rel_clean = rel.trim_start_matches(['\\', '/']);
                base_dir.join(rel_clean).to_string_lossy().to_string()
            } else {
                rest.to_string()
            };
            cwd = Some(resolved);
            continue;
        }

        // Track meaningful executable lines
        command_count += 1;
        if command_count == 1 {
            let parts = split_simple_args(line);
            if let Some(first) = parts.first() {
                let exe_lower = first.to_ascii_lowercase();
                if matches!(
                    exe_lower.as_str(),
                    "python" | "python3" | "py" | "node" | "npm" | "npm.cmd" | "pnpm" | "yarn"
                ) {
                    executable = Some(first.clone());
                    args = parts[1..].to_vec();
                }
            }
        }
    }

    // Only keep direct executable bypass when the script has a single simple command
    if command_count != 1 {
        executable = None;
        args.clear();
    }

    // Extract port from --port N if present and no @port tag
    if port.is_none() {
        for pair in args.windows(2) {
            if pair[0] == "--port" || pair[0] == "-p" {
                if let Ok(p) = pair[1].parse::<u16>() {
                    port = Some(p);
                    break;
                }
            }
        }
    }

    let name = meta_name
        .or(title_name)
        .unwrap_or_else(|| fallback_name.to_string());
    let final_url = url.or_else(|| port.map(|p| format!("http://localhost:{p}")));

    LauncherEntry {
        id: slug_id(&name),
        name,
        group: group.or_else(|| {
            base_dir
                .file_name()
                .and_then(|n| n.to_str())
                .map(String::from)
        }),
        icon: None,
        kind: "script".to_string(),
        mode: mode.or_else(|| Some("tool".to_string())),
        executable,
        args,
        cwd,
        script_path: Some(script_path.to_string_lossy().to_string()),
        port,
        url: final_url,
        alt_mode: None,
    }
}

// ============================================================================
// .claude/launch.json importer (automatically merges foo-dev + foo-preview!)
// ============================================================================

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawLaunchJson {
    #[serde(default)]
    configurations: Vec<RawLaunchConfig>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawLaunchConfig {
    name: String,
    runtime_executable: String,
    #[serde(default)]
    runtime_args: Vec<String>,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    port: Option<u16>,
}

pub fn import_launch_json(path: &Path) -> Result<Vec<LauncherEntry>, String> {
    let text = fs::read_to_string(path)
        .map_err(|e| format!("Не вдалося прочитати '{}': {e}", path.display()))?;
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    // `.claude/launch.json` → workspace root is parent of `.claude`
    let workspace_root = if parent
        .file_name()
        .is_some_and(|n| n.eq_ignore_ascii_case(".claude"))
    {
        parent.parent().unwrap_or(parent)
    } else {
        parent
    };

    import_launch_json_str(&text, workspace_root)
}

pub(crate) fn import_launch_json_str(
    text: &str,
    workspace_root: &Path,
) -> Result<Vec<LauncherEntry>, String> {
    let raw: RawLaunchJson =
        serde_json::from_str(text).map_err(|e| format!("Невалідний launch.json: {e}"))?;

    let mut order: Vec<String> = Vec::new();
    let mut merged: HashMap<String, LauncherEntry> = HashMap::new();

    for cfg in raw.configurations {
        let (base_name, is_preview) = if let Some(b) = cfg.name.strip_suffix("-preview") {
            (b.to_string(), true)
        } else if let Some(b) = cfg.name.strip_suffix("-dev") {
            (b.to_string(), false)
        } else {
            (cfg.name.clone(), false)
        };

        // Resolve cwd from `cfg.cwd` or `--prefix <rel>` in runtime_args
        let mut resolved_cwd: Option<String> = cfg.cwd.as_deref().map(|c| {
            let p = Path::new(c);
            if p.is_absolute() {
                c.to_string()
            } else {
                workspace_root.join(p).to_string_lossy().to_string()
            }
        });
        let mut clean_args = Vec::new();
        let mut i = 0;
        while i < cfg.runtime_args.len() {
            if cfg.runtime_args[i] == "--prefix" && i + 1 < cfg.runtime_args.len() {
                let pref = &cfg.runtime_args[i + 1];
                if resolved_cwd.is_none() {
                    let p = Path::new(pref);
                    let full = if p.is_absolute() {
                        p.to_path_buf()
                    } else {
                        workspace_root.join(p)
                    };
                    resolved_cwd = Some(full.to_string_lossy().to_string());
                }
                i += 2;
                continue;
            }
            clean_args.push(cfg.runtime_args[i].clone());
            i += 1;
        }

        // Infer group from relative folder inside workspace_root
        let group = resolved_cwd.as_deref().and_then(|c| {
            let p = Path::new(c);
            let rel = p.strip_prefix(workspace_root).ok()?;
            let mut comps = rel.components();
            let first = comps.next()?.as_os_str().to_str()?;
            // Only treat as group when there's a nested folder (e.g. VetCrew/adoptananimal)
            if comps.next().is_some() {
                Some(first.to_string())
            } else {
                None
            }
        });

        let nice_name = resolved_cwd
            .as_deref()
            .and_then(|c| Path::new(c).file_name())
            .and_then(|n| n.to_str())
            .map(String::from)
            .unwrap_or_else(|| base_name.clone());

        let url = cfg.port.map(|p| format!("http://localhost:{p}"));
        let id = slug_id(&base_name);

        if let Some(existing) = merged.get_mut(&id) {
            if is_preview && existing.alt_mode.is_none() {
                existing.alt_mode = Some(LauncherAltMode {
                    label: "preview".to_string(),
                    mode: "preview".to_string(),
                    executable: cfg.runtime_executable,
                    args: clean_args,
                    cwd: resolved_cwd,
                    port: cfg.port,
                    url,
                });
            } else if !is_preview && existing.mode.as_deref() == Some("preview") {
                // Swap so dev is primary and preview is altMode
                let prev = LauncherAltMode {
                    label: "preview".to_string(),
                    mode: "preview".to_string(),
                    executable: existing.executable.take().unwrap_or_default(),
                    args: std::mem::take(&mut existing.args),
                    cwd: existing.cwd.clone(),
                    port: existing.port,
                    url: existing.url.clone(),
                };
                existing.mode = Some("dev".to_string());
                existing.executable = Some(cfg.runtime_executable);
                existing.args = clean_args;
                existing.cwd = resolved_cwd;
                existing.port = cfg.port;
                existing.url = url;
                existing.alt_mode = Some(prev);
            }
        } else {
            order.push(id.clone());
            merged.insert(
                id.clone(),
                LauncherEntry {
                    id,
                    name: nice_name,
                    group,
                    icon: None,
                    kind: "service".to_string(),
                    mode: Some(if is_preview { "preview" } else { "dev" }.to_string()),
                    executable: Some(cfg.runtime_executable),
                    args: clean_args,
                    cwd: resolved_cwd,
                    script_path: None,
                    port: cfg.port,
                    url,
                    alt_mode: None,
                },
            );
        }
    }

    Ok(order
        .into_iter()
        .filter_map(|id| merged.remove(&id))
        .collect())
}

// ============================================================================
// Project favicon / logo discovery (auto-reads SVG/PNG/ICO/WebP as data URL)
// ============================================================================

const MAX_ICON_BYTES: u64 = 1024 * 1024;

fn mime_for_icon(path: &Path) -> Option<&'static str> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())?;
    match ext.as_str() {
        "svg" => Some("image/svg+xml"),
        "png" => Some("image/png"),
        "ico" => Some("image/x-icon"),
        "webp" => Some("image/webp"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        _ => None,
    }
}

fn read_image_as_data_url(path: &Path) -> Option<String> {
    use base64::Engine as _;
    let mime = mime_for_icon(path)?;
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_ICON_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:{mime};base64,{b64}"))
}

fn scan_dir_for_icon(dir: &Path, depth: usize) -> Option<PathBuf> {
    if !dir.is_dir() {
        return None;
    }
    let entries = fs::read_dir(dir).ok()?;
    let mut subdirs = Vec::new();
    let mut best: Option<(u8, PathBuf)> = None;

    for entry in entries.filter_map(Result::ok) {
        let path = entry.path();
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_dir() {
            if depth > 0 {
                subdirs.push(path);
            }
            continue;
        }
        if !ft.is_file() || mime_for_icon(&path).is_none() {
            continue;
        }
        let fname = entry.file_name().to_string_lossy().to_ascii_lowercase();
        let score = if fname == "favicon.svg" {
            1
        } else if fname == "logo.svg" {
            2
        } else if fname == "favicon.png" {
            3
        } else if fname == "icon.svg" {
            4
        } else if fname == "icon.png" {
            5
        } else if fname == "logo.png" {
            6
        } else if fname == "icon-192.png"
            || fname == "icon-180.png"
            || fname == "apple-touch-icon.png"
        {
            7
        } else if fname.starts_with("favicon") && fname.ends_with(".ico") {
            8
        } else if fname == "icon.ico" || fname == "favicon.ico" {
            9
        } else if fname.starts_with("favicon")
            || fname.starts_with("logo")
            || fname.starts_with("icon")
        {
            10
        } else {
            continue;
        };
        if best.as_ref().map_or(true, |(s, _)| score < *s) {
            best = Some((score, path));
        }
    }

    if let Some((_, found)) = best {
        return Some(found);
    }
    for sub in subdirs {
        if let Some(found) = scan_dir_for_icon(&sub, depth - 1) {
            return Some(found);
        }
    }
    None
}

pub fn find_project_favicon(cwd: &Path) -> Option<PathBuf> {
    if !cwd.is_dir() {
        return None;
    }
    const PRIORITY_FILES: &[&str] = &[
        "static/favicon.svg",
        "public/favicon.svg",
        "static/logo.svg",
        "public/logo.svg",
        "static/favicon.png",
        "public/favicon.png",
        "static/icon.svg",
        "public/icon.svg",
        "static/icon.png",
        "public/icon.png",
        "static/icon-192.png",
        "static/icon-180.png",
        "static/apple-touch-icon.png",
        "src-tauri/icons/icon.png",
        "static/favicon-64px.ico",
        "static/favicon-48px.ico",
        "static/favicon.ico",
        "public/favicon.ico",
        "favicon.svg",
        "favicon.png",
        "favicon.ico",
    ];
    for rel in PRIORITY_FILES {
        let candidate = cwd.join(rel);
        if candidate.is_file() {
            if let Ok(m) = fs::metadata(&candidate) {
                if m.len() > 0 && m.len() <= MAX_ICON_BYTES {
                    return Some(candidate);
                }
            }
        }
    }
    for sub in ["static", "public", "icons"] {
        if let Some(found) = scan_dir_for_icon(&cwd.join(sub), 2) {
            return Some(found);
        }
    }
    None
}

pub fn resolve_icons(entries: &[LauncherEntry]) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for entry in entries {
        // Explicit path to image file on disk
        if let Some(ref ic) = entry.icon {
            let trimmed = ic.trim();
            if trimmed.starts_with("data:")
                || trimmed.starts_with("http://")
                || trimmed.starts_with("https://")
            {
                out.insert(entry.id.clone(), trimmed.to_string());
                continue;
            }
            let p = Path::new(trimmed);
            if p.is_file() {
                if let Some(data_url) = read_image_as_data_url(p) {
                    out.insert(entry.id.clone(), data_url);
                    continue;
                }
            }
        }
        // Auto-discover from cwd (or script directory)
        let dir = entry.cwd.as_deref().map(PathBuf::from).or_else(|| {
            entry
                .script_path
                .as_deref()
                .and_then(|s| Path::new(s).parent().map(Path::to_path_buf))
        });
        if let Some(ref d) = dir {
            if entry.kind == "godot" || d.join("project.godot").is_file() {
                if let Some(found) = find_godot_icon(d) {
                    if let Some(data_url) = read_image_as_data_url(&found) {
                        out.insert(entry.id.clone(), data_url);
                        continue;
                    }
                }
            }
            if let Some(found) = find_project_favicon(d) {
                if let Some(data_url) = read_image_as_data_url(&found) {
                    out.insert(entry.id.clone(), data_url);
                }
            }
        }
    }
    out
}

// ============================================================================
// Godot project parser & binary discovery
// ============================================================================

fn godot_project_dir(entry: &LauncherEntry) -> Result<PathBuf, String> {
    if let Some(dir) = entry
        .cwd
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let p = PathBuf::from(dir);
        if p.join("project.godot").is_file() {
            return Ok(p);
        }
        return Err(format!("У папці '{dir}' не знайдено project.godot"));
    }
    if let Some(sp) = entry
        .script_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let p = Path::new(sp);
        if p.is_file() {
            if let Some(parent) = p.parent() {
                return Ok(parent.to_path_buf());
            }
        }
    }
    Err("Для Godot-проєкту не вказано шлях до project.godot або робочу папку".into())
}

fn parse_godot_config_value(text: &str, target_section: &str, target_key: &str) -> Option<String> {
    let mut in_section = false;
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            in_section = &line[1..line.len() - 1] == target_section;
            continue;
        }
        if !in_section {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            if k.trim() == target_key {
                let val = v.trim();
                if val.starts_with('"') && val.ends_with('"') && val.len() >= 2 {
                    return Some(val[1..val.len() - 1].to_string());
                }
                return Some(val.to_string());
            }
        }
    }
    None
}

fn find_godot_icon(project_dir: &Path) -> Option<PathBuf> {
    let project_file = project_dir.join("project.godot");
    if let Ok(text) = fs::read_to_string(&project_file) {
        if let Some(icon_val) = parse_godot_config_value(&text, "application", "config/icon") {
            let rel = icon_val
                .strip_prefix("res://")
                .unwrap_or(&icon_val)
                .replace('/', std::path::MAIN_SEPARATOR_STR);
            let candidate = project_dir.join(rel);
            if candidate.is_file() {
                if let Ok(m) = fs::metadata(&candidate) {
                    if m.len() > 0 && m.len() <= MAX_ICON_BYTES {
                        return Some(candidate);
                    }
                }
            }
        }
    }
    for rel in ["icon.png", "icon.svg", "assets/icons/icon.png"] {
        let candidate = project_dir.join(rel);
        if candidate.is_file() {
            if let Ok(m) = fs::metadata(&candidate) {
                if m.len() > 0 && m.len() <= MAX_ICON_BYTES {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

fn scan_dir_for_godot_exe(dir: &Path) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    let mut matches: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.to_ascii_lowercase().starts_with("godot"))
        })
        .collect();
    if matches.is_empty() {
        return None;
    }
    // Prefer newest name, and for the same version prefer *_console.exe so stdout/stderr pipe to logs
    matches.sort_by(|a, b| {
        let na = a
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase();
        let nb = b
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase();
        let ca = na.contains("_console");
        let cb = nb.contains("_console");
        let ba = na.replace("_console", "");
        let bb = nb.replace("_console", "");
        bb.cmp(&ba).then_with(|| cb.cmp(&ca))
    });
    matches.into_iter().next()
}

pub fn find_godot_executable(preferred: Option<&str>) -> Result<PathBuf, String> {
    if let Some(pref) = preferred.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(found) = find_in_path(pref) {
            return Ok(found);
        }
        let direct = PathBuf::from(pref);
        if direct.is_file() {
            return Ok(direct);
        }
        return Err(format!("Не знайдено Godot executable: '{pref}'"));
    }

    if let Ok(env_bin) = std::env::var("GODOT_BIN") {
        let p = PathBuf::from(env_bin.trim());
        if p.is_file() {
            return Ok(p);
        }
    }

    for candidate in ["godot4", "godot"] {
        if let Some(found) = find_in_path(candidate) {
            return Ok(found);
        }
    }

    #[cfg(target_os = "windows")]
    {
        let mut search_dirs: Vec<PathBuf> = Vec::new();
        if let Ok(profile) = std::env::var("USERPROFILE") {
            search_dirs.push(PathBuf::from(profile).join("Documents").join("Godot"));
        }
        if let Ok(username) = std::env::var("USERNAME") {
            let real_profile = PathBuf::from(r"C:\Users")
                .join(username)
                .join("Documents")
                .join("Godot");
            if !search_dirs.contains(&real_profile) {
                search_dirs.push(real_profile);
            }
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            search_dirs.push(PathBuf::from(local).join("Programs").join("Godot"));
        }
        search_dirs.push(PathBuf::from(r"C:\Godot"));
        search_dirs.push(PathBuf::from(r"C:\Program Files\Godot"));

        for dir in search_dirs {
            if let Some(found) = scan_dir_for_godot_exe(&dir) {
                return Ok(found);
            }
        }
    }

    Err("Не знайдено Godot executable. Вкажіть шлях до Godot .exe або змінну GODOT_BIN.".into())
}

pub fn parse_godot_project_str(
    text: &str,
    project_file: &Path,
    project_dir: &Path,
    godot_exe: Option<PathBuf>,
) -> LauncherEntry {
    let folder_name = project_dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("godot-project");
    let config_name = parse_godot_config_value(text, "application", "config/name")
        .filter(|s| !s.trim().is_empty());
    let name = config_name.unwrap_or_else(|| folder_name.to_string());
    let id = slug_id(folder_name);
    let icon = find_godot_icon(project_dir).map(|p| p.to_string_lossy().to_string());

    LauncherEntry {
        id,
        name,
        group: Some("games".to_string()),
        icon,
        kind: "godot".to_string(),
        mode: Some("tool".to_string()),
        executable: godot_exe.map(|p| p.to_string_lossy().to_string()),
        args: Vec::new(),
        cwd: Some(project_dir.to_string_lossy().to_string()),
        script_path: Some(project_file.to_string_lossy().to_string()),
        port: None,
        url: None,
        alt_mode: None,
    }
}

pub fn parse_godot_project(path: &Path) -> Result<LauncherEntry, String> {
    let (project_file, project_dir) = if path.is_dir() {
        (path.join("project.godot"), path.to_path_buf())
    } else {
        let dir = path
            .parent()
            .ok_or_else(|| "Не вдалося визначити папку Godot-проєкту".to_string())?
            .to_path_buf();
        (path.to_path_buf(), dir)
    };
    if !project_file.is_file() {
        return Err(format!(
            "Файл project.godot не знайдено: '{}'",
            project_file.display()
        ));
    }
    let text = fs::read_to_string(&project_file)
        .map_err(|e| format!("Не вдалося прочитати project.godot: {e}"))?;
    let godot_exe = find_godot_executable(None).ok();
    Ok(parse_godot_project_str(
        &text,
        &project_file,
        &project_dir,
        godot_exe,
    ))
}

// ============================================================================
// Tauri commands
// ============================================================================

#[tauri::command]
pub(crate) async fn launcher_build(entry: LauncherEntry) -> Result<LauncherRuntimeStatus, String> {
    tokio::task::spawn_blocking(move || build_entry(&entry))
        .await
        .map_err(|e| e.to_string())?
}

fn build_entry(entry: &LauncherEntry) -> Result<LauncherRuntimeStatus, String> {
    let cwd = validate_optional_cwd(entry.cwd.as_deref())?
        .ok_or_else(|| "Не вказано робочу папку (cwd)".to_string())?;
    let (exe, args) = resolve_command("npm", &["run".into(), "build".into()])?;

    let mut cmd = Command::new(&exe);
    cmd.args(&args)
        .current_dir(&cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|e| format!("Не вдалося запустити збірку: {e}"))?;

    let log_path = cli_log_path(&entry.id);
    if let Some(parent) = log_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let mut combined = String::new();
    combined.push_str("[build] npm run build\n");
    combined.push_str(&String::from_utf8_lossy(&output.stdout));
    let stderr_str = String::from_utf8_lossy(&output.stderr);
    if !stderr_str.is_empty() {
        combined.push_str("\n[stderr]\n");
        combined.push_str(&stderr_str);
    }
    let _ = fs::write(&log_path, combined.as_bytes());

    if !output.status.success() {
        return Err(format!(
            "Збірка завершилася з кодом {}",
            output.status.code().unwrap_or(-1)
        ));
    }
    Ok(get_status(entry))
}

#[tauri::command]
pub(crate) async fn launcher_get_icons(
    entries: Vec<LauncherEntry>,
) -> Result<HashMap<String, String>, String> {
    tokio::task::spawn_blocking(move || resolve_icons(&entries))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn launcher_get_statuses(
    entries: Vec<LauncherEntry>,
) -> Result<Vec<LauncherRuntimeStatus>, String> {
    tokio::task::spawn_blocking(move || get_statuses(&entries))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn launcher_start(
    entry: LauncherEntry,
    use_alt: bool,
) -> Result<LauncherRuntimeStatus, String> {
    tokio::task::spawn_blocking(move || start_entry(&entry, use_alt, false))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn launcher_stop(
    id: String,
    port: Option<u16>,
    kill_external: bool,
) -> Result<LauncherRuntimeStatus, String> {
    tokio::task::spawn_blocking(move || stop_entry(&id, port, kill_external))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn launcher_open_url(url: String) -> Result<(), String> {
    let valid = validate_http_url(&url)?;
    #[cfg(target_os = "windows")]
    {
        tokio::task::spawn_blocking(move || crate::launch::launch_via_shell_execute(&valid, None))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = valid;
        Ok(())
    }
}

#[tauri::command]
pub(crate) fn launcher_get_logs(id: String) -> Vec<String> {
    get_logs(&id)
}

#[tauri::command]
pub(crate) fn launcher_clear_logs(id: String) {
    clear_logs(&id);
}

#[tauri::command]
pub(crate) async fn launcher_parse_cmd(path: String) -> Result<LauncherEntry, String> {
    tokio::task::spawn_blocking(move || parse_cmd_script(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn launcher_parse_godot(path: String) -> Result<LauncherEntry, String> {
    tokio::task::spawn_blocking(move || parse_godot_project(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn launcher_import_launch_json(
    path: String,
) -> Result<Vec<LauncherEntry>, String> {
    tokio::task::spawn_blocking(move || import_launch_json(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn launcher_open_folder(path: String) -> Result<(), String> {
    let dir = PathBuf::from(&path);
    if !dir.is_dir() {
        return Err(format!("Папку не знайдено: '{path}'"));
    }
    #[cfg(target_os = "windows")]
    {
        tokio::task::spawn_blocking(move || crate::launch::launch_via_shell_execute(&path, None))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "windows"))]
    Ok(())
}

#[tauri::command]
pub(crate) async fn launcher_open_vscode(path: String) -> Result<(), String> {
    let dir = PathBuf::from(&path);
    if !dir.is_dir() {
        return Err(format!("Папку не знайдено: '{path}'"));
    }
    tokio::task::spawn_blocking(move || {
        let code_exe = find_in_path("code")
            .ok_or_else(|| "VS Code ('code') не знайдено у PATH".to_string())?;
        let mut cmd = Command::new(code_exe);
        cmd.arg(&path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.spawn()
            .map(|_| ())
            .map_err(|e| format!("Не вдалося відкрити VS Code: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

// ============================================================================
// Unit tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_dashboard_cmd_without_shell() {
        let cmd = "@echo off\nchcp 65001 >nul\nset PYTHONDONTWRITEBYTECODE=1\ncd /d \"%~dp0video\\_Субтитри\\_інструменти\"\ntitle Дашборд черги\npython -X utf8 монітор.py --відкрити\npause\n";
        let entry = parse_cmd_script_str(
            cmd,
            "Дашборд",
            Path::new(r"C:\Videos\Imas\Дашборд.cmd"),
            Path::new(r"C:\Videos\Imas"),
        );
        assert_eq!(entry.name, "Дашборд черги");
        assert_eq!(entry.kind, "script");
        assert_eq!(entry.executable.as_deref(), Some("python"));
        assert_eq!(entry.args, vec!["-X", "utf8", "монітор.py", "--відкрити"]);
        assert!(entry
            .cwd
            .as_deref()
            .unwrap()
            .ends_with(r"video\_Субтитри\_інструменти"));
    }

    #[test]
    fn parses_rem_meta_tags_in_cmd() {
        let cmd = "@echo off\nREM @name Цитатник\nREM @group ДТШ\nREM @port 8088\nREM @url http://127.0.0.1:8088\npython -u cit.py\npause\n";
        let entry = parse_cmd_script_str(
            cmd,
            "Цитатник",
            Path::new(r"C:\Videos\Imas\Цитатник.cmd"),
            Path::new(r"C:\Videos\Imas"),
        );
        assert_eq!(entry.name, "Цитатник");
        assert_eq!(entry.group.as_deref(), Some("ДТШ"));
        assert_eq!(entry.port, Some(8088));
        assert_eq!(entry.url.as_deref(), Some("http://127.0.0.1:8088"));
        assert_eq!(entry.executable.as_deref(), Some("python"));
    }

    #[test]
    fn imports_launch_json_and_merges_dev_preview() {
        let json_text = r#"{
          "version": "0.0.1",
          "configurations": [
            {
              "name": "slovko-dev",
              "runtimeExecutable": "npm",
              "runtimeArgs": ["--prefix", "games/Slovko", "run", "dev", "--", "--port", "5197", "--strictPort"],
              "port": 5197
            },
            {
              "name": "slovko-preview",
              "runtimeExecutable": "npm",
              "runtimeArgs": ["--prefix", "games/Slovko", "run", "preview", "--", "--port", "5188", "--strictPort"],
              "port": 5188
            }
          ]
        }"#;
        let items = import_launch_json_str(json_text, Path::new(r"C:\GitHub")).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].name, "Slovko");
        assert_eq!(items[0].group.as_deref(), Some("games"));
        assert_eq!(items[0].port, Some(5197));
        assert_eq!(
            items[0].args,
            vec!["run", "dev", "--", "--port", "5197", "--strictPort"]
        );
        let alt = items[0].alt_mode.as_ref().unwrap();
        assert_eq!(alt.label, "preview");
        assert_eq!(alt.port, Some(5188));
        assert_eq!(alt.url.as_deref(), Some("http://localhost:5188"));
    }

    #[test]
    fn rejects_non_http_urls() {
        assert!(validate_http_url("http://localhost:5199").is_ok());
        assert!(validate_http_url("https://example.com").is_ok());
        assert!(validate_http_url("javascript:alert(1)").is_err());
        assert!(validate_http_url("file:///C:/Windows").is_err());
        assert!(validate_http_url("ms-msdt:/id").is_err());
    }

    #[test]
    fn parses_netstat_pid() {
        let out = "  TCP    127.0.0.1:5199         0.0.0.0:0              LISTENING       12345\n  TCP    [::1]:5197             [::]:0                 LISTENING       6789\n";
        assert_eq!(parse_netstat_pid_for_port(out, 5199), Some(12345));
        assert_eq!(parse_netstat_pid_for_port(out, 5197), Some(6789));
        assert_eq!(parse_netstat_pid_for_port(out, 9999), None);
    }

    #[test]
    fn parses_godot_project_config() {
        let txt = "; Engine config\nconfig_version=5\n\n[application]\nconfig/name=\"SHO\"\nconfig/icon=\"res://assets/icons/icon.png\"\n";
        assert_eq!(
            parse_godot_config_value(txt, "application", "config/name").as_deref(),
            Some("SHO")
        );
        assert_eq!(
            parse_godot_config_value(txt, "application", "config/icon").as_deref(),
            Some("res://assets/icons/icon.png")
        );
        let entry = parse_godot_project_str(
            txt,
            Path::new(r"C:\Games\sho-godot\project.godot"),
            Path::new(r"C:\Games\sho-godot"),
            Some(PathBuf::from(r"C:\Godot\Godot_v4.8_console.exe")),
        );
        assert_eq!(entry.id, "sho-godot");
        assert_eq!(entry.name, "SHO");
        assert_eq!(entry.kind, "godot");
        assert_eq!(entry.group.as_deref(), Some("games"));
        assert_eq!(entry.port, None);
        assert_eq!(entry.url, None);
        assert_eq!(
            entry.executable.as_deref(),
            Some(r"C:\Godot\Godot_v4.8_console.exe")
        );
    }
}
