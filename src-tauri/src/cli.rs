//! Автономний CLI та MCP-сервер (stdio) для керування HotPaste із ШІ-агентів.
//!
//! Дозволяє будь-якому агенту (через shell або Model Context Protocol):
//! - дізнатися структуру команд (`commands`, `describe`);
//! - подивитися встановлені програми (меню «Пуск», Store, запущені, локальні);
//! - створювати/налаштовувати вкладки (зокрема `keyboard` та модулі розкладки);
//! - призначати програми/посилання на гарячі клавіші без ручного клікання;
//! - читати та створювати сніпети без перезапису наявних файлів.
//!
//! Безпека даних (правила HotPaste):
//! - пошкоджений `_hotpaste.json` НІКОЛИ не перезаписується;
//! - запис конфігу робиться атомарно через тимчасовий файл і резервну копію `.bak`;
//! - службові назви та вихід за межі теки проєкту (`..`, `/`, `\`) відхиляються;
//! - посилання перевіряються за білим переліком `ALLOWED_URI_SCHEMES` із `launch.rs`;
//! - зарезервовані клавіші (`Digit1..0`, `Minus`, `Equal`, `Escape`, `Enter`, `Space`) захищені.

use crate::launch;
use crate::launcher::{self, LauncherEntry};
use crate::shortcuts;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};

const CONFIG_FILENAME: &str = "_hotpaste.json";

const HELP_TEXT: &str = r#"hotpaste-cli: configure HotPaste tabs, keyboard hotkeys, and snippets from shell or AI agents

USAGE
  hotpaste-cli [OPTIONS] <SUBCOMMAND> [ARGS]

GLOBAL OPTIONS
  --root <dir>              HotPaste project folder (env: HOTPASTE_ROOT;
                            default: Documents/HotPaste/default-project if exists, else Documents/HotPaste)
  --compact                 one-line JSON output

SUBCOMMANDS
  help                      show this help text
  --version                 print version
  commands [filter]         list all commands and parameter schemas as JSON
  describe [id]             describe one command (or full API overview) as JSON
  inspect                   show resolved root folder, tabs, counts, and config health as JSON
  programs [source] [query] list installed programs (source: start|running|apps|local|all; default: all)
  keys                      list assignable key codes and reserved keys as JSON
  tab-list                  list tabs with metadata as JSON
  tab-create <name> [--type snippets|keyboard|launcher]
                            create a new tab folder safely
  tab-layout <tab> [--f1-f12 bool] [--f13-f24 bool] [--numpad bool] [--nav bool]
                            configure keyboard tab layout modules
  tab-settings <tab> [--display-name S] [--icon S] [--color S] [--type snippets|keyboard|launcher]
               [--default-display-mode icon|text|both|none]
               [--nav-default-display-mode inherit|icon|text|both|none]
                            update tab metadata without wiping other fields
  key-list <tab>            list hotkey assignments of a keyboard tab
  key-set <tab> <keyCode> --name <name> --path <path>
          [--type start|running|system|local|url|commands]
          [--label <customLabel>] [--icon <icon>]
          [--display-mode default|icon|text|both|none] [--confirm-count 1..10]
                            assign a program or allowed URI to a keyboard key
  key-remove <tab> <keyCode>
                            remove a key assignment
  key-reset-display-modes <tab>
                            remove per-key displayMode overrides so all keys inherit tab default
  key-clear <tab> --confirm clear all assignments on a keyboard tab
  card-list <tab>           list snippet cards in a tab
  card-create <tab> <fileName> --content <text> [--display-name S] [--hotkey KEY]
                            create a new .txt/.md card (never overwrites existing files)
  launcher-list <tab> [--with-status]
                            list launchers in a launcher tab
  launcher-add <tab> --id <id> --name <name> [--kind service|script]
               [--mode dev|preview|tool] [--group G] [--exec EXE]
               [--args-json '[...]'] [--cwd DIR] [--script-path FILE]
               [--port N] [--url URL]
                            add or update a launcher entry in a tab
  launcher-import-cmd <tab> <file.cmd> [--id ID] [--name NAME] [--group G]
                      [--port N] [--url URL]
                            parse a .cmd/.bat script (supports REM @meta) and add it
  launcher-import-json <tab> <launch.json>
                            import configurations from .claude/launch.json (merges dev/preview)
  launcher-remove <tab> <id>
                            remove a launcher entry from a tab
  launcher-status <tab> [id]
                            check live running/starting/external/stopped status
  launcher-start <tab> <id> [--alt]
                            start a launcher in background (detached)
  launcher-stop <tab> <id> [--kill-external]
                            stop a running launcher (and its process tree)
  launcher-open <tab> <id> [--alt]
                            open launcher HTTP/HTTPS URL in default browser
  launcher-logs <id> [--tail N]
                            print recent stdout/stderr log lines for a launcher
  mcp                       run Model Context Protocol (MCP) server over stdio

EXIT STATUS
  0 success · 1 command error · 2 usage error
"#;

pub fn run_cli() -> i32 {
    let raw_args: Vec<String> = std::env::args().skip(1).collect();
    let (global, args) = match parse_global_args(&raw_args) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("error: {e}");
            return 2;
        }
    };

    if args.is_empty() {
        print!("{HELP_TEXT}");
        return 0;
    }

    let cmd = args[0].as_str();
    match cmd {
        "help" | "--help" | "-h" => {
            print!("{HELP_TEXT}");
            return 0;
        }
        "--version" | "-V" | "version" => {
            println!("hotpaste-cli {}", env!("CARGO_PKG_VERSION"));
            return 0;
        }
        "mcp" => return run_mcp_server(&global.root),
        _ => {}
    }

    let result = dispatch_cli(&global.root, cmd, &args[1..]);
    match result {
        Ok(val) => {
            print_json(&val, global.compact);
            0
        }
        Err(CliError::Usage(msg)) => {
            eprintln!("usage error: {msg}");
            2
        }
        Err(CliError::Run(msg)) => {
            eprintln!("{}", json!({ "error": msg }));
            1
        }
    }
}

#[derive(Debug)]
enum CliError {
    Usage(String),
    Run(String),
}

struct GlobalOpts {
    root: PathBuf,
    compact: bool,
}

fn parse_global_args(raw: &[String]) -> Result<(GlobalOpts, Vec<String>), String> {
    let mut root_override: Option<PathBuf> = std::env::var_os("HOTPASTE_ROOT").map(PathBuf::from);
    let mut compact = false;
    let mut rest = Vec::new();
    let mut i = 0;

    while i < raw.len() {
        let arg = &raw[i];
        if arg == "--compact" {
            compact = true;
            i += 1;
        } else if arg == "--root" {
            let val = raw
                .get(i + 1)
                .ok_or_else(|| "--root requires a directory path".to_string())?;
            root_override = Some(PathBuf::from(val));
            i += 2;
        } else if let Some(val) = arg.strip_prefix("--root=") {
            root_override = Some(PathBuf::from(val));
            i += 1;
        } else {
            rest.push(arg.clone());
            i += 1;
        }
    }

    let root = root_override.unwrap_or_else(default_root_dir);
    Ok((GlobalOpts { root, compact }, rest))
}

fn default_root_dir() -> PathBuf {
    let docs = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Documents")
        .join("HotPaste");
    let default_proj = docs.join("default-project");
    if default_proj.is_dir() {
        default_proj
    } else {
        docs
    }
}

fn local_shortcuts_dir() -> PathBuf {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Documents")
        .join("HotPaste")
        .join("start")
}

fn print_json(value: &Value, compact: bool) {
    let text = if compact {
        serde_json::to_string(value)
    } else {
        serde_json::to_string_pretty(value)
    }
    .unwrap_or_else(|_| "{}".to_string());
    println!("{text}");
}

// ============================================================================
// Validation helpers (single source of truth matching HotPaste rules)
// ============================================================================

fn is_service_folder(name: &str) -> bool {
    let lower = name.to_lowercase();
    name.starts_with('.')
        || matches!(
            lower.as_str(),
            "node_modules" | "__pycache__" | "$recycle.bin" | "system volume information"
        )
}

fn validate_tab_name(name: &str) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("tab name cannot be empty".into());
    }
    if trimmed == "__root__" {
        return Ok(());
    }
    if trimmed == "." || trimmed == ".." {
        return Err(format!("invalid tab name: '{name}'"));
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains(':') {
        return Err(format!("tab name cannot contain path separators: '{name}'"));
    }
    if trimmed
        .chars()
        .any(|c| matches!(c, '*' | '?' | '"' | '<' | '>' | '|'))
    {
        return Err(format!("tab name contains invalid characters: '{name}'"));
    }
    if is_service_folder(trimmed) {
        return Err(format!("'{name}' is a reserved service folder name"));
    }
    Ok(())
}

fn validate_card_filename(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("fileName cannot be empty".into());
    }
    if trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
        || trimmed.contains("..")
    {
        return Err(format!("invalid card file name: '{name}'"));
    }
    if trimmed
        .chars()
        .any(|c| matches!(c, '*' | '?' | '"' | '<' | '>' | '|'))
    {
        return Err(format!(
            "card file name contains invalid characters: '{name}'"
        ));
    }
    let with_ext = if trimmed.ends_with(".txt") || trimmed.ends_with(".md") {
        trimmed.to_string()
    } else {
        format!("{trimmed}.txt")
    };
    Ok(with_ext)
}

fn is_assignable_key(code: &str) -> bool {
    if code.starts_with("Key") && code.len() == 4 {
        return code.as_bytes()[3].is_ascii_uppercase();
    }
    if let Some(rest) = code.strip_prefix('F') {
        if let Ok(n) = rest.parse::<u32>() {
            return (1..=24).contains(&n);
        }
        return false;
    }
    if matches!(
        code,
        "Numpad0"
            | "Numpad1"
            | "Numpad2"
            | "Numpad3"
            | "Numpad4"
            | "Numpad5"
            | "Numpad6"
            | "Numpad7"
            | "Numpad8"
            | "Numpad9"
            | "NumpadDivide"
            | "NumpadMultiply"
            | "NumpadSubtract"
            | "NumpadAdd"
            | "NumpadEnter"
            | "NumpadDecimal"
            | "NumLock"
    ) {
        return true;
    }
    if let Some(rest) = code.strip_prefix("Nav") {
        if rest.len() == 2 {
            if let Ok(n) = rest.parse::<u32>() {
                return (1..=30).contains(&n);
            }
        }
        return false;
    }
    matches!(
        code,
        "BracketLeft"
            | "BracketRight"
            | "Backslash"
            | "Semicolon"
            | "Quote"
            | "Comma"
            | "Period"
            | "Slash"
            | "Backquote"
    )
}

fn allowed_uri_schemes() -> &'static [&'static str] {
    #[cfg(target_os = "windows")]
    {
        launch::ALLOWED_URI_SCHEMES
    }
    #[cfg(not(target_os = "windows"))]
    {
        &[
            "http",
            "https",
            "mailto",
            "tel",
            "ms-settings",
            "ms-windows-store",
        ]
    }
}

fn validate_shortcut_path(path: &str, shortcut_type: Option<&str>) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("shortcut path cannot be empty".into());
    }
    if shortcut_type == Some("url") {
        let scheme = launch::uri_scheme(trimmed)
            .ok_or_else(|| format!("URL '{trimmed}' is missing a valid scheme"))?;
        if !allowed_uri_schemes().contains(&scheme.as_str()) {
            return Err(format!(
                "URI scheme '{scheme}:' is not allowed (allowed: {})",
                allowed_uri_schemes().join(", ")
            ));
        }
    } else if let Some(scheme) = launch::uri_scheme(trimmed) {
        if !allowed_uri_schemes().contains(&scheme.as_str()) {
            return Err(format!(
                "URI scheme '{scheme}:' is not allowed (allowed: {})",
                allowed_uri_schemes().join(", ")
            ));
        }
    }
    Ok(())
}

// ============================================================================
// Safe _hotpaste.json I/O (never overwrites unreadable config)
// ============================================================================

fn tab_dir(root: &Path, tab_path: &str) -> PathBuf {
    if tab_path == "__root__" {
        root.to_path_buf()
    } else {
        root.join(tab_path)
    }
}

fn read_config(root: &Path, tab_path: &str) -> Result<Value, String> {
    let file = tab_dir(root, tab_path).join(CONFIG_FILENAME);
    if !file.exists() {
        return Ok(json!({ "tab": {}, "cards": {} }));
    }
    let text =
        fs::read_to_string(&file).map_err(|e| format!("cannot read '{}': {e}", file.display()))?;
    let parsed: Value = serde_json::from_str(&text)
        .map_err(|e| format!("refusing to overwrite broken '{}': {e}", file.display()))?;
    if !parsed.is_object() {
        return Err(format!(
            "refusing to overwrite non-object '{}'",
            file.display()
        ));
    }
    Ok(parsed)
}

fn write_config_atomic(root: &Path, tab_path: &str, config: &Value) -> Result<(), String> {
    let dir = tab_dir(root, tab_path);
    fs::create_dir_all(&dir).map_err(|e| format!("cannot create '{}': {e}", dir.display()))?;
    let file = dir.join(CONFIG_FILENAME);
    let tmp = dir.join(format!("{CONFIG_FILENAME}.tmp"));
    let bak = dir.join(format!("{CONFIG_FILENAME}.bak"));

    let serialized = serde_json::to_string_pretty(config)
        .map_err(|e| format!("failed to serialize config: {e}"))?;

    let had_existing = file.exists();
    if had_existing {
        let _ = fs::copy(&file, &bak);
    }

    fs::write(&tmp, serialized.as_bytes())
        .map_err(|e| format!("failed to write temp config '{}': {e}", tmp.display()))?;

    if had_existing {
        let _ = fs::remove_file(&file);
    }
    if let Err(e) = fs::rename(&tmp, &file) {
        if had_existing && bak.exists() {
            let _ = fs::copy(&bak, &file);
        }
        let _ = fs::remove_file(&tmp);
        return Err(format!(
            "failed to finalize config '{}': {e}",
            file.display()
        ));
    }
    Ok(())
}

// ============================================================================
// Core operations (shared by CLI and MCP)
// ============================================================================

fn api_commands_json() -> Value {
    json!([
        {
            "id": "inspect",
            "mcpTool": "hotpaste_inspect",
            "description": "Show resolved HotPaste project folder, all tabs, counts, and config health.",
            "params": {}
        },
        {
            "id": "commands",
            "mcpTool": "hotpaste_commands",
            "description": "List all available CLI commands and MCP tools with schemas.",
            "params": { "filter": "optional string" }
        },
        {
            "id": "programs",
            "mcpTool": "hotpaste_list_programs",
            "description": "List installed/available programs (Start Menu shortcuts, Store apps, running windows, local shortcuts).",
            "params": {
                "source": "start | running | apps | local | all (default: all)",
                "query": "optional case-insensitive filter string"
            }
        },
        {
            "id": "keys",
            "mcpTool": "hotpaste_list_keys",
            "description": "List all assignable keyboard key codes and reserved keys.",
            "params": {}
        },
        {
            "id": "tab-list",
            "mcpTool": "hotpaste_list_tabs",
            "description": "List all tabs with their type, display name, card/assignment counts, and layout.",
            "params": {}
        },
        {
            "id": "tab-create",
            "mcpTool": "hotpaste_create_tab",
            "description": "Create a new tab folder (snippets or keyboard).",
            "params": {
                "name": "required folder name (no slashes, not reserved)",
                "type": "snippets | keyboard (default: snippets)"
            }
        },
        {
            "id": "tab-layout",
            "mcpTool": "hotpaste_set_tab_layout",
            "description": "Configure modules shown on a keyboard tab.",
            "params": {
                "tab": "required tab folder name",
                "f1_f12": "optional bool",
                "f13_f24": "optional bool",
                "num_lock": "optional bool",
                "navigation_pane": "optional bool"
            }
        },
        {
            "id": "tab-settings",
            "mcpTool": "hotpaste_set_tab_settings",
            "description": "Update tab displayName, icon, color, type, or defaultDisplayMode without clearing other fields.",
            "params": {
                "tab": "required tab folder name",
                "displayName": "optional string or null",
                "icon": "optional string or null",
                "color": "optional string or null",
                "type": "optional snippets | keyboard",
                "defaultDisplayMode": "optional icon | text | both | none"
            }
        },
        {
            "id": "key-list",
            "mcpTool": "hotpaste_list_key_assignments",
            "description": "List all key assignments configured on a keyboard tab.",
            "params": { "tab": "required tab folder name" }
        },
        {
            "id": "key-set",
            "mcpTool": "hotpaste_set_key_assignment",
            "description": "Assign a program, Start Menu shortcut, Store AppID, or allowed URL to a keyboard key.",
            "params": {
                "tab": "required keyboard tab folder name",
                "keyCode": "required physical key code (e.g. KeyQ, KeyC, F1, Numpad1)",
                "name": "required display name",
                "path": "required exe/lnk path, Store AppID, or allowed URI",
                "type": "optional start | running | system | local | url | commands (default: start)",
                "customLabel": "optional short label on the key",
                "icon": "optional icon string or null",
                "displayMode": "optional default | icon | text | both | none (omit/default to inherit tab defaultDisplayMode)",
                "confirmCount": "optional integer 1..10 (default: 1)"
            }
        },
        {
            "id": "key-remove",
            "mcpTool": "hotpaste_remove_key_assignment",
            "description": "Remove a single key assignment from a keyboard tab.",
            "params": {
                "tab": "required tab folder name",
                "keyCode": "required physical key code"
            }
        },
        {
            "id": "key-reset-display-modes",
            "mcpTool": "hotpaste_reset_key_display_modes",
            "description": "Remove explicit per-key displayMode overrides so every key inherits the tab's defaultDisplayMode.",
            "params": {
                "tab": "required keyboard tab folder name"
            }
        },
        {
            "id": "key-clear",
            "mcpTool": "hotpaste_clear_key_assignments",
            "description": "Clear all key assignments from a keyboard tab (requires confirm=true).",
            "params": {
                "tab": "required tab folder name",
                "confirm": "required boolean true"
            }
        },
        {
            "id": "card-list",
            "mcpTool": "hotpaste_list_cards",
            "description": "List snippet cards (.txt/.md) in a tab.",
            "params": { "tab": "required tab folder name (or __root__)" }
        },
        {
            "id": "card-create",
            "mcpTool": "hotpaste_create_card",
            "description": "Create a new .txt/.md snippet card without overwriting existing files.",
            "params": {
                "tab": "required tab folder name (or __root__)",
                "fileName": "required filename (auto-appends .txt if missing)",
                "content": "required snippet text",
                "displayName": "optional display name",
                "hotkey": "optional physical key code (e.g. KeyQ)"
            }
        },
        {
            "id": "launcher-list",
            "mcpTool": "hotpaste_list_launchers",
            "description": "List launcher entries in a launcher tab (optionally with live port/PID status).",
            "params": {
                "tab": "required tab folder name",
                "withStatus": "optional boolean"
            }
        },
        {
            "id": "launcher-add",
            "mcpTool": "hotpaste_add_launcher",
            "description": "Add or update a structured service or script launcher in a launcher tab.",
            "params": {
                "tab": "required tab folder name",
                "id": "required unique slug id",
                "name": "required display name",
                "kind": "service | script (default: service)",
                "mode": "dev | preview | tool",
                "group": "optional group label",
                "executable": "executable for service (no shell)",
                "args": "array of arguments",
                "cwd": "working directory",
                "scriptPath": "path to .cmd/.bat for kind=script",
                "port": "optional TCP port",
                "url": "optional http/https URL"
            }
        },
        {
            "id": "launcher-import-cmd",
            "mcpTool": "hotpaste_import_cmd_launcher",
            "description": "Parse a .cmd/.bat script (REM @name/@port/@url/@group/@cwd, title, cd /d, python/node) and add it.",
            "params": {
                "tab": "required tab folder name",
                "path": "required path to .cmd/.bat file",
                "id": "optional override id",
                "name": "optional override name",
                "group": "optional override group",
                "port": "optional override port",
                "url": "optional override http/https URL"
            }
        },
        {
            "id": "launcher-import-json",
            "mcpTool": "hotpaste_import_launch_json",
            "description": "Import launch configurations from .claude/launch.json (merges -dev/-preview pairs into one card).",
            "params": {
                "tab": "required tab folder name",
                "path": "required path to launch.json"
            }
        },
        {
            "id": "launcher-remove",
            "mcpTool": "hotpaste_remove_launcher",
            "description": "Remove a launcher entry from a tab.",
            "params": { "tab": "required tab folder name", "id": "required launcher id" }
        },
        {
            "id": "launcher-status",
            "mcpTool": "hotpaste_launcher_status",
            "description": "Check live runtime status (stopped/starting/running/external/error) for launchers in a tab.",
            "params": { "tab": "required tab folder name", "id": "optional launcher id" }
        },
        {
            "id": "launcher-start",
            "mcpTool": "hotpaste_start_launcher",
            "description": "Start a launcher in the background (detached, tracked via PID registry and log file).",
            "params": {
                "tab": "required tab folder name",
                "id": "required launcher id",
                "alt": "optional boolean to start altMode (e.g. preview)"
            }
        },
        {
            "id": "launcher-stop",
            "mcpTool": "hotpaste_stop_launcher",
            "description": "Stop a running launcher process tree (or external port owner when killExternal=true).",
            "params": {
                "tab": "required tab folder name",
                "id": "required launcher id",
                "killExternal": "optional boolean"
            }
        },
        {
            "id": "launcher-open",
            "mcpTool": "hotpaste_open_launcher",
            "description": "Open a launcher's http/https URL in the default browser.",
            "params": {
                "tab": "required tab folder name",
                "id": "required launcher id",
                "alt": "optional boolean"
            }
        },
        {
            "id": "launcher-logs",
            "mcpTool": "hotpaste_launcher_logs",
            "description": "Read recent stdout/stderr log lines for a launcher.",
            "params": { "id": "required launcher id", "tail": "optional max lines (default 80)" }
        }
    ])
}

fn keys_info_json() -> Value {
    json!({
        "qwerty": [
            "KeyQ","KeyW","KeyE","KeyR","KeyT","KeyY","KeyU","KeyI","KeyO","KeyP",
            "KeyA","KeyS","KeyD","KeyF","KeyG","KeyH","KeyJ","KeyK","KeyL",
            "KeyZ","KeyX","KeyC","KeyV","KeyB","KeyN","KeyM"
        ],
        "f1_f12": (1..=12).map(|n| format!("F{n}")).collect::<Vec<_>>(),
        "f13_f24": (13..=24).map(|n| format!("F{n}")).collect::<Vec<_>>(),
        "symbols": [
            "Backquote","BracketLeft","BracketRight","Backslash",
            "Semicolon","Quote","Comma","Period","Slash"
        ],
        "numpad": [
            "NumLock","NumpadDivide","NumpadMultiply","NumpadSubtract","NumpadAdd",
            "NumpadEnter","NumpadDecimal",
            "Numpad0","Numpad1","Numpad2","Numpad3","Numpad4",
            "Numpad5","Numpad6","Numpad7","Numpad8","Numpad9"
        ],
        "navigation": (1..=30).map(|n| format!("Nav{n:02}")).collect::<Vec<_>>(),
        "reservedForTabs": ["Digit1","Digit2","Digit3","Digit4","Digit5","Digit6","Digit7","Digit8","Digit9","Digit0","Minus","Equal"],
        "reservedForWindow": ["Escape","Enter","Space"],
        "allowedUriSchemes": allowed_uri_schemes()
    })
}

fn list_tabs(root: &Path) -> Result<Value, String> {
    let mut tabs = Vec::new();
    let mut warnings = Vec::new();

    if !root.exists() {
        return Ok(json!({
            "root": root.to_string_lossy(),
            "exists": false,
            "tabs": [],
            "warnings": []
        }));
    }

    // Root tab if it has cards or config
    let root_cards = count_cards_in_dir(root);
    if root_cards > 0 || root.join(CONFIG_FILENAME).exists() {
        match read_config(root, "__root__") {
            Ok(cfg) => tabs.push(summarize_tab("__root__", root_cards, &cfg)),
            Err(e) => warnings.push(e),
        }
    }

    let entries =
        fs::read_dir(root).map_err(|e| format!("cannot read root '{}': {e}", root.display()))?;
    let mut dirs: Vec<String> = entries
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| !is_service_folder(name))
        .collect();
    dirs.sort();

    for name in dirs {
        let dir = root.join(&name);
        let cards = count_cards_in_dir(&dir);
        match read_config(root, &name) {
            Ok(cfg) => tabs.push(summarize_tab(&name, cards, &cfg)),
            Err(e) => {
                warnings.push(e.clone());
                tabs.push(json!({
                    "path": name,
                    "name": name,
                    "configError": e,
                    "cardCount": cards
                }));
            }
        }
    }

    Ok(json!({
        "root": root.to_string_lossy(),
        "exists": true,
        "tabs": tabs,
        "warnings": warnings
    }))
}

fn count_cards_in_dir(dir: &Path) -> usize {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    entries
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter(|e| {
            let name = e.file_name().to_string_lossy().to_lowercase();
            name.ends_with(".txt") || name.ends_with(".md")
        })
        .count()
}

fn summarize_tab(path: &str, card_count: usize, cfg: &Value) -> Value {
    let tab = cfg.get("tab").and_then(Value::as_object);
    let display_name = tab
        .and_then(|t| t.get("displayName"))
        .and_then(Value::as_str);
    let tab_type = tab
        .and_then(|t| t.get("type"))
        .and_then(Value::as_str)
        .unwrap_or("snippets");
    let assignments = tab
        .and_then(|t| t.get("assignments"))
        .and_then(Value::as_object);
    let launchers = tab
        .and_then(|t| t.get("launchers"))
        .and_then(Value::as_array);
    let layout = tab.and_then(|t| t.get("keyboardLayout")).cloned();
    let default_display_mode = tab.and_then(|t| t.get("defaultDisplayMode")).cloned();
    let nav_default_display_mode = tab.and_then(|t| t.get("navDefaultDisplayMode")).cloned();

    json!({
        "path": path,
        "name": display_name.unwrap_or(if path == "__root__" { "Файли" } else { path }),
        "displayName": display_name,
        "type": tab_type,
        "icon": tab.and_then(|t| t.get("icon")).cloned().unwrap_or(Value::Null),
        "color": tab.and_then(|t| t.get("color")).cloned().unwrap_or(Value::Null),
        "cardCount": card_count,
        "assignmentCount": assignments.map_or(0, |a| a.len()),
        "launcherCount": launchers.map_or(0, |l| l.len()),
        "keyboardLayout": layout.unwrap_or(Value::Null),
        "defaultDisplayMode": default_display_mode.unwrap_or(Value::Null),
        "navDefaultDisplayMode": nav_default_display_mode.unwrap_or(Value::Null)
    })
}

fn list_programs(source: &str, query: Option<&str>) -> Result<Value, String> {
    let q = query.map(|s| s.to_lowercase());
    let matches = |name: &str, path: &str| -> bool {
        match &q {
            None => true,
            Some(q) if q.is_empty() => true,
            Some(q) => name.to_lowercase().contains(q) || path.to_lowercase().contains(q),
        }
    };

    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    let push_list = |label: &str,
                     items: Vec<shortcuts::ShortcutInfo>,
                     out: &mut Vec<Value>,
                     seen: &mut HashSet<String>| {
        for item in items {
            if !matches(&item.name, &item.path) {
                continue;
            }
            let dedup = format!("{label}|{}", item.path.to_lowercase());
            if seen.insert(dedup) {
                out.push(json!({
                    "source": label,
                    "name": item.name,
                    "path": item.path
                }));
            }
        }
    };

    let want = |s: &str| source == "all" || source == s;

    if want("start") {
        let items = shortcuts::get_system_shortcuts_sync()?;
        push_list("start", items, &mut out, &mut seen);
    }
    if want("running") {
        let items = shortcuts::get_running_processes_sync()?;
        push_list("running", items, &mut out, &mut seen);
    }
    if want("apps") {
        let items = shortcuts::get_system_apps_sync()?;
        push_list("system", items, &mut out, &mut seen);
    }
    if want("local") {
        let items = shortcuts::get_local_shortcuts_in(&local_shortcuts_dir())?;
        push_list("local", items, &mut out, &mut seen);
    }

    if !matches!(source, "all" | "start" | "running" | "apps" | "local") {
        return Err(format!(
            "invalid source '{source}' (expected: start, running, apps, local, all)"
        ));
    }

    Ok(json!({
        "source": source,
        "query": query,
        "count": out.len(),
        "programs": out
    }))
}

fn create_tab(root: &Path, name: &str, tab_type: &str) -> Result<Value, String> {
    validate_tab_name(name)?;
    if name == "__root__" {
        return Err("cannot create __root__ tab".into());
    }
    if !matches!(tab_type, "snippets" | "keyboard" | "launcher") {
        return Err(format!(
            "invalid tab type '{tab_type}' (expected snippets, keyboard, or launcher)"
        ));
    }
    let dir = tab_dir(root, name);
    if dir.exists() {
        return Err(format!("tab '{name}' already exists"));
    }
    fs::create_dir_all(&dir).map_err(|e| format!("cannot create '{}': {e}", dir.display()))?;

    let mut cfg = read_config(root, name)?;
    ensure_tab_obj(&mut cfg).insert("type".into(), json!(tab_type));
    if tab_type == "keyboard" {
        ensure_tab_obj(&mut cfg)
            .entry("keyboardLayout".to_string())
            .or_insert_with(|| {
                json!({
                    "f1_f12": true,
                    "f13_f24": false,
                    "num_lock": false,
                    "navigation_pane": false
                })
            });
    } else if tab_type == "launcher" {
        ensure_tab_obj(&mut cfg)
            .entry("launchers".to_string())
            .or_insert_with(|| json!([]));
    }
    write_config_atomic(root, name, &cfg)?;
    sync_root_tab_entry(root, name, &cfg)?;

    Ok(json!({ "ok": true, "tab": name, "type": tab_type, "path": dir.to_string_lossy() }))
}

fn ensure_tab_obj(cfg: &mut Value) -> &mut serde_json::Map<String, Value> {
    if !cfg.get("tab").is_some_and(Value::is_object) {
        cfg["tab"] = json!({});
    }
    cfg["tab"].as_object_mut().expect("tab is object")
}

fn sync_root_tab_entry(root: &Path, tab_name: &str, tab_cfg: &Value) -> Result<(), String> {
    if tab_name == "__root__" {
        return Ok(());
    }
    let mut root_cfg = read_config(root, "__root__")?;
    if !root_cfg.get("tabs").is_some_and(Value::is_object) {
        root_cfg["tabs"] = json!({});
    }
    let own = tab_cfg.get("tab").cloned().unwrap_or_else(|| json!({}));
    let tabs_map = root_cfg["tabs"].as_object_mut().expect("tabs is object");
    let entry = tabs_map
        .entry(tab_name.to_string())
        .or_insert_with(|| json!({}));
    if let (Some(dst), Some(src)) = (entry.as_object_mut(), own.as_object()) {
        for (k, v) in src {
            if k != "order" && k != "tabOrder" {
                dst.insert(k.clone(), v.clone());
            }
        }
    }
    write_config_atomic(root, "__root__", &root_cfg)
}

fn set_tab_layout(
    root: &Path,
    tab_name: &str,
    f1_f12: Option<bool>,
    f13_f24: Option<bool>,
    num_lock: Option<bool>,
    navigation_pane: Option<bool>,
) -> Result<Value, String> {
    validate_tab_name(tab_name)?;
    let dir = tab_dir(root, tab_name);
    if !dir.is_dir() {
        return Err(format!("tab '{tab_name}' does not exist"));
    }
    let mut cfg = read_config(root, tab_name)?;
    let tab_obj = ensure_tab_obj(&mut cfg);
    if !tab_obj.get("keyboardLayout").is_some_and(Value::is_object) {
        tab_obj.insert(
            "keyboardLayout".into(),
            json!({
                "f1_f12": true,
                "f13_f24": false,
                "num_lock": false,
                "navigation_pane": false
            }),
        );
    }
    let layout = tab_obj
        .get_mut("keyboardLayout")
        .and_then(Value::as_object_mut)
        .expect("keyboardLayout is object");

    if let Some(v) = f1_f12 {
        layout.insert("f1_f12".into(), json!(v));
    }
    if let Some(v) = f13_f24 {
        layout.insert("f13_f24".into(), json!(v));
    }
    if let Some(v) = num_lock {
        layout.insert("num_lock".into(), json!(v));
    }
    if let Some(v) = navigation_pane {
        layout.insert("navigation_pane".into(), json!(v));
    }
    let saved_layout = Value::Object(layout.clone());
    write_config_atomic(root, tab_name, &cfg)?;
    sync_root_tab_entry(root, tab_name, &cfg)?;

    Ok(json!({ "ok": true, "tab": tab_name, "keyboardLayout": saved_layout }))
}

#[allow(clippy::too_many_arguments)]
fn set_tab_settings(
    root: &Path,
    tab_name: &str,
    display_name: Option<Value>,
    icon: Option<Value>,
    color: Option<Value>,
    tab_type: Option<&str>,
    default_display_mode: Option<&str>,
    nav_default_display_mode: Option<&str>,
) -> Result<Value, String> {
    validate_tab_name(tab_name)?;
    let dir = tab_dir(root, tab_name);
    if !dir.is_dir() {
        return Err(format!("tab '{tab_name}' does not exist"));
    }
    if let Some(t) = tab_type {
        if !matches!(t, "snippets" | "keyboard" | "launcher") {
            return Err(format!("invalid tab type '{t}'"));
        }
    }
    if let Some(m) = default_display_mode {
        if !matches!(m, "icon" | "text" | "both" | "none") {
            return Err(format!(
                "invalid defaultDisplayMode '{m}' (expected icon, text, both, none)"
            ));
        }
    }
    if let Some(m) = nav_default_display_mode {
        if !matches!(m, "inherit" | "icon" | "text" | "both" | "none") {
            return Err(format!(
                "invalid navDefaultDisplayMode '{m}' (expected inherit, icon, text, both, none)"
            ));
        }
    }
    let mut cfg = read_config(root, tab_name)?;
    let tab_obj = ensure_tab_obj(&mut cfg);
    if let Some(v) = display_name {
        tab_obj.insert("displayName".into(), v);
    }
    if let Some(v) = icon {
        tab_obj.insert("icon".into(), v);
    }
    if let Some(v) = color {
        tab_obj.insert("color".into(), v);
    }
    if let Some(t) = tab_type {
        tab_obj.insert("type".into(), json!(t));
    }
    if let Some(m) = default_display_mode {
        tab_obj.insert("defaultDisplayMode".into(), json!(m));
    }
    if let Some(m) = nav_default_display_mode {
        if m == "inherit" {
            tab_obj.insert("navDefaultDisplayMode".into(), Value::Null);
        } else {
            tab_obj.insert("navDefaultDisplayMode".into(), json!(m));
        }
    }
    write_config_atomic(root, tab_name, &cfg)?;
    sync_root_tab_entry(root, tab_name, &cfg)?;
    Ok(json!({ "ok": true, "tab": tab_name, "settings": cfg["tab"] }))
}

fn list_key_assignments(root: &Path, tab_name: &str) -> Result<Value, String> {
    validate_tab_name(tab_name)?;
    let cfg = read_config(root, tab_name)?;
    let assignments = cfg
        .get("tab")
        .and_then(|t| t.get("assignments"))
        .cloned()
        .unwrap_or_else(|| json!({}));
    Ok(json!({ "tab": tab_name, "assignments": assignments }))
}

#[allow(clippy::too_many_arguments)]
fn set_key_assignment(
    root: &Path,
    tab_name: &str,
    key_code: &str,
    name: &str,
    path: &str,
    shortcut_type: Option<&str>,
    custom_label: Option<&str>,
    icon: Option<&str>,
    display_mode: Option<&str>,
    confirm_count: Option<u32>,
) -> Result<Value, String> {
    validate_tab_name(tab_name)?;
    if !is_assignable_key(key_code) {
        return Err(format!(
            "key '{key_code}' is not assignable (reserved for tabs/window or unknown code). Run `hotpaste-cli keys`."
        ));
    }
    if name.trim().is_empty() {
        return Err("name cannot be empty".into());
    }
    let stype = shortcut_type.unwrap_or("start");
    if !matches!(
        stype,
        "local" | "running" | "system" | "start" | "url" | "commands"
    ) {
        return Err(format!("invalid shortcut type '{stype}'"));
    }
    validate_shortcut_path(path, Some(stype))?;

    if let Some(mode) = display_mode {
        if !matches!(mode, "default" | "icon" | "text" | "both" | "none") {
            return Err(format!("invalid displayMode '{mode}'"));
        }
    }
    let count = confirm_count.unwrap_or(1);
    if !(1..=10).contains(&count) {
        return Err("confirmCount must be between 1 and 10".into());
    }

    let dir = tab_dir(root, tab_name);
    if !dir.is_dir() {
        return Err(format!("tab '{tab_name}' does not exist"));
    }

    let mut cfg = read_config(root, tab_name)?;
    let tab_obj = ensure_tab_obj(&mut cfg);
    tab_obj
        .entry("type".to_string())
        .or_insert_with(|| json!("keyboard"));
    if !tab_obj.get("assignments").is_some_and(Value::is_object) {
        tab_obj.insert("assignments".into(), json!({}));
    }

    let mut entry = json!({
        "name": name.trim(),
        "path": path.trim(),
        "type": stype,
        "confirmCount": count
    });
    if let Some(mode) = display_mode {
        if mode != "default" {
            entry["displayMode"] = json!(mode);
        }
    }
    if let Some(label) = custom_label {
        entry["customLabel"] = json!(label);
    }
    if let Some(ic) = icon {
        entry["icon"] = json!(ic);
    }

    tab_obj["assignments"]
        .as_object_mut()
        .expect("assignments is object")
        .insert(key_code.to_string(), entry.clone());

    write_config_atomic(root, tab_name, &cfg)?;
    sync_root_tab_entry(root, tab_name, &cfg)?;

    Ok(json!({ "ok": true, "tab": tab_name, "keyCode": key_code, "assignment": entry }))
}

fn remove_key_assignment(root: &Path, tab_name: &str, key_code: &str) -> Result<Value, String> {
    validate_tab_name(tab_name)?;
    let mut cfg = read_config(root, tab_name)?;
    let removed = cfg
        .get_mut("tab")
        .and_then(|t| t.get_mut("assignments"))
        .and_then(Value::as_object_mut)
        .and_then(|map| map.remove(key_code))
        .is_some();
    if removed {
        write_config_atomic(root, tab_name, &cfg)?;
        sync_root_tab_entry(root, tab_name, &cfg)?;
    }
    Ok(json!({ "ok": true, "tab": tab_name, "keyCode": key_code, "removed": removed }))
}

fn reset_key_display_modes(root: &Path, tab_name: &str) -> Result<Value, String> {
    validate_tab_name(tab_name)?;
    let dir = tab_dir(root, tab_name);
    if !dir.is_dir() {
        return Err(format!("tab '{tab_name}' does not exist"));
    }
    let mut cfg = read_config(root, tab_name)?;
    let mut reset_count = 0usize;

    if let Some(assignments) = cfg
        .get_mut("tab")
        .and_then(|t| t.get_mut("assignments"))
        .and_then(Value::as_object_mut)
    {
        for (_key, item) in assignments.iter_mut() {
            if let Some(obj) = item.as_object_mut() {
                if obj.remove("displayMode").is_some() {
                    reset_count += 1;
                }
            }
        }
    }

    if reset_count > 0 {
        write_config_atomic(root, tab_name, &cfg)?;
        sync_root_tab_entry(root, tab_name, &cfg)?;
    }

    Ok(json!({
        "ok": true,
        "tab": tab_name,
        "resetCount": reset_count
    }))
}

fn clear_key_assignments(root: &Path, tab_name: &str, confirmed: bool) -> Result<Value, String> {
    if !confirmed {
        return Err("clearing all key assignments requires confirm=true / --confirm".into());
    }
    validate_tab_name(tab_name)?;
    let mut cfg = read_config(root, tab_name)?;
    let tab_obj = ensure_tab_obj(&mut cfg);
    tab_obj.insert("assignments".into(), json!({}));
    write_config_atomic(root, tab_name, &cfg)?;
    sync_root_tab_entry(root, tab_name, &cfg)?;
    Ok(json!({ "ok": true, "tab": tab_name, "cleared": true }))
}

fn list_cards(root: &Path, tab_name: &str) -> Result<Value, String> {
    validate_tab_name(tab_name)?;
    let dir = tab_dir(root, tab_name);
    if !dir.is_dir() {
        return Err(format!("tab '{tab_name}' does not exist"));
    }
    let cfg = read_config(root, tab_name)?;
    let cards_meta = cfg.get("cards").and_then(Value::as_object);

    let mut cards = Vec::new();
    let entries =
        fs::read_dir(&dir).map_err(|e| format!("cannot read '{}': {e}", dir.display()))?;
    for entry in entries.filter_map(Result::ok) {
        if !entry.file_type().is_ok_and(|t| t.is_file()) {
            continue;
        }
        let file_name = entry.file_name().to_string_lossy().to_string();
        let lower = file_name.to_lowercase();
        if !lower.ends_with(".txt") && !lower.ends_with(".md") {
            continue;
        }
        let meta = cards_meta.and_then(|m| m.get(&file_name));
        cards.push(json!({
            "fileName": file_name,
            "displayName": meta.and_then(|m| m.get("displayName")).cloned().unwrap_or(Value::Null),
            "hotkey": meta.and_then(|m| m.get("hotkey")).cloned().unwrap_or(Value::Null)
        }));
    }
    cards.sort_by(|a, b| a["fileName"].as_str().cmp(&b["fileName"].as_str()));

    Ok(json!({ "tab": tab_name, "count": cards.len(), "cards": cards }))
}

fn create_card(
    root: &Path,
    tab_name: &str,
    raw_file_name: &str,
    content: &str,
    display_name: Option<&str>,
    hotkey: Option<&str>,
) -> Result<Value, String> {
    validate_tab_name(tab_name)?;
    let file_name = validate_card_filename(raw_file_name)?;
    let dir = tab_dir(root, tab_name);
    if !dir.is_dir() {
        return Err(format!("tab '{tab_name}' does not exist"));
    }
    let file_path = dir.join(&file_name);
    if file_path.exists() {
        return Err(format!("card '{file_name}' already exists in '{tab_name}'"));
    }

    let mut cfg = read_config(root, tab_name)?;
    fs::write(&file_path, content.as_bytes())
        .map_err(|e| format!("cannot write '{}': {e}", file_path.display()))?;

    if display_name.is_some() || hotkey.is_some() {
        if !cfg.get("cards").is_some_and(Value::is_object) {
            cfg["cards"] = json!({});
        }
        let entry = cfg["cards"]
            .as_object_mut()
            .expect("cards is object")
            .entry(file_name.clone())
            .or_insert_with(|| json!({}));
        if let Some(dn) = display_name {
            entry["displayName"] = json!(dn);
        }
        if let Some(hk) = hotkey {
            entry["hotkey"] = json!(hk);
        }
        write_config_atomic(root, tab_name, &cfg)?;
    }

    Ok(json!({
        "ok": true,
        "tab": tab_name,
        "fileName": file_name,
        "path": file_path.to_string_lossy()
    }))
}

// ============================================================================
// Launcher CRUD & runtime operations (shared by CLI and MCP)
// ============================================================================

fn read_tab_launchers(root: &Path, tab_name: &str) -> Result<(Value, Vec<LauncherEntry>), String> {
    validate_tab_name(tab_name)?;
    let dir = tab_dir(root, tab_name);
    if !dir.is_dir() {
        return Err(format!("tab '{tab_name}' does not exist"));
    }
    let cfg = read_config(root, tab_name)?;
    let raw = cfg
        .get("tab")
        .and_then(|t| t.get("launchers"))
        .cloned()
        .unwrap_or_else(|| json!([]));
    let entries: Vec<LauncherEntry> =
        serde_json::from_value(raw).map_err(|e| format!("invalid launchers list: {e}"))?;
    Ok((cfg, entries))
}

fn save_tab_launchers(
    root: &Path,
    tab_name: &str,
    mut cfg: Value,
    entries: &[LauncherEntry],
) -> Result<(), String> {
    let tab_obj = ensure_tab_obj(&mut cfg);
    tab_obj
        .entry("type".to_string())
        .or_insert_with(|| json!("launcher"));
    tab_obj.insert(
        "launchers".into(),
        serde_json::to_value(entries).map_err(|e| e.to_string())?,
    );
    write_config_atomic(root, tab_name, &cfg)?;
    sync_root_tab_entry(root, tab_name, &cfg)
}

fn list_launchers(root: &Path, tab_name: &str, with_status: bool) -> Result<Value, String> {
    let (_cfg, entries) = read_tab_launchers(root, tab_name)?;
    let statuses = if with_status {
        Some(launcher::get_statuses(&entries))
    } else {
        None
    };
    Ok(json!({
        "tab": tab_name,
        "count": entries.len(),
        "launchers": entries,
        "statuses": statuses
    }))
}

fn upsert_launcher(root: &Path, tab_name: &str, entry: LauncherEntry) -> Result<Value, String> {
    if entry.id.trim().is_empty() {
        return Err("launcher id cannot be empty".into());
    }
    if entry.name.trim().is_empty() {
        return Err("launcher name cannot be empty".into());
    }
    if !matches!(entry.kind.as_str(), "service" | "script") {
        return Err(format!(
            "invalid launcher kind '{}' (expected service or script)",
            entry.kind
        ));
    }
    if let Some(ref u) = entry.url {
        launcher::validate_http_url(u)?;
    }

    let (cfg, mut entries) = read_tab_launchers(root, tab_name)?;
    let updated = if let Some(existing) = entries.iter_mut().find(|e| e.id == entry.id) {
        *existing = entry.clone();
        true
    } else {
        entries.push(entry.clone());
        false
    };
    save_tab_launchers(root, tab_name, cfg, &entries)?;
    Ok(json!({
        "ok": true,
        "tab": tab_name,
        "updated": updated,
        "launcher": entry
    }))
}

#[allow(clippy::too_many_arguments)]
fn import_cmd_launcher(
    root: &Path,
    tab_name: &str,
    path: &str,
    id_override: Option<&str>,
    name_override: Option<&str>,
    group_override: Option<&str>,
    port_override: Option<u16>,
    url_override: Option<&str>,
) -> Result<Value, String> {
    let mut entry = launcher::parse_cmd_script(Path::new(path))?;
    if let Some(id) = id_override.filter(|s| !s.trim().is_empty()) {
        entry.id = launcher::slug_id(id);
    }
    if let Some(n) = name_override.filter(|s| !s.trim().is_empty()) {
        entry.name = n.to_string();
    }
    if let Some(g) = group_override.filter(|s| !s.trim().is_empty()) {
        entry.group = Some(g.to_string());
    }
    if let Some(p) = port_override {
        entry.port = Some(p);
        if entry.url.is_none() && url_override.is_none() {
            entry.url = Some(format!("http://localhost:{p}"));
        }
    }
    if let Some(u) = url_override.filter(|s| !s.trim().is_empty()) {
        entry.url = Some(launcher::validate_http_url(u)?);
    }
    upsert_launcher(root, tab_name, entry)
}

fn import_launch_json_to_tab(root: &Path, tab_name: &str, path: &str) -> Result<Value, String> {
    let imported = launcher::import_launch_json(Path::new(path))?;
    let (cfg, mut entries) = read_tab_launchers(root, tab_name)?;
    let mut added = 0usize;
    let mut updated = 0usize;
    for item in &imported {
        if let Some(existing) = entries.iter_mut().find(|e| e.id == item.id) {
            *existing = item.clone();
            updated += 1;
        } else {
            entries.push(item.clone());
            added += 1;
        }
    }
    save_tab_launchers(root, tab_name, cfg, &entries)?;
    Ok(json!({
        "ok": true,
        "tab": tab_name,
        "added": added,
        "updated": updated,
        "total": entries.len()
    }))
}

fn remove_launcher(root: &Path, tab_name: &str, id: &str) -> Result<Value, String> {
    let (cfg, mut entries) = read_tab_launchers(root, tab_name)?;
    let before = entries.len();
    entries.retain(|e| e.id != id);
    let removed = entries.len() < before;
    if removed {
        save_tab_launchers(root, tab_name, cfg, &entries)?;
    }
    Ok(json!({ "ok": true, "tab": tab_name, "id": id, "removed": removed }))
}

fn launcher_status(root: &Path, tab_name: &str, id: Option<&str>) -> Result<Value, String> {
    let (_cfg, entries) = read_tab_launchers(root, tab_name)?;
    if let Some(target_id) = id {
        let entry = entries
            .iter()
            .find(|e| e.id == target_id)
            .ok_or_else(|| format!("launcher '{target_id}' not found in '{tab_name}'"))?;
        return Ok(json!({
            "tab": tab_name,
            "status": launcher::get_status(entry)
        }));
    }
    Ok(json!({
        "tab": tab_name,
        "statuses": launcher::get_statuses(&entries)
    }))
}

fn start_launcher_cli(
    root: &Path,
    tab_name: &str,
    id: &str,
    use_alt: bool,
) -> Result<Value, String> {
    let (_cfg, entries) = read_tab_launchers(root, tab_name)?;
    let entry = entries
        .iter()
        .find(|e| e.id == id)
        .ok_or_else(|| format!("launcher '{id}' not found in '{tab_name}'"))?;
    let status = launcher::start_entry(entry, use_alt, true)?;
    Ok(json!({ "ok": true, "tab": tab_name, "status": status }))
}

fn stop_launcher_cli(
    root: &Path,
    tab_name: &str,
    id: &str,
    kill_external: bool,
) -> Result<Value, String> {
    let (_cfg, entries) = read_tab_launchers(root, tab_name)?;
    let entry = entries.iter().find(|e| e.id == id);
    let port = entry.and_then(|e| {
        e.port
            .filter(|p| launcher::is_port_listening(*p))
            .or_else(|| e.alt_mode.as_ref().and_then(|a| a.port))
            .or(e.port)
    });
    let status = launcher::stop_entry(id, port, kill_external)?;
    Ok(json!({ "ok": true, "tab": tab_name, "status": status }))
}

fn open_launcher_cli(
    root: &Path,
    tab_name: &str,
    id: &str,
    use_alt: bool,
) -> Result<Value, String> {
    let (_cfg, entries) = read_tab_launchers(root, tab_name)?;
    let entry = entries
        .iter()
        .find(|e| e.id == id)
        .ok_or_else(|| format!("launcher '{id}' not found in '{tab_name}'"))?;
    let url = launcher::effective_url(entry, use_alt)
        .ok_or_else(|| format!("launcher '{id}' has no URL or port configured"))?;
    let valid = launcher::validate_http_url(&url)?;
    #[cfg(target_os = "windows")]
    launch::launch_via_shell_execute(&valid, None)?;
    Ok(json!({ "ok": true, "tab": tab_name, "id": id, "url": valid }))
}

fn launcher_logs_cli(id: &str, tail: usize) -> Value {
    let mut lines = launcher::get_logs(id);
    if lines.len() > tail {
        let start = lines.len() - tail;
        lines = lines[start..].to_vec();
    }
    json!({ "id": id, "count": lines.len(), "lines": lines })
}

// ============================================================================
// CLI flag parser & dispatcher
// ============================================================================

fn parse_flags(args: &[String]) -> (Vec<String>, Vec<(String, Option<String>)>) {
    let mut positionals = Vec::new();
    let mut flags = Vec::new();
    let mut i = 0;

    while i < args.len() {
        let a = &args[i];
        if let Some(stripped) = a.strip_prefix("--") {
            if let Some((k, v)) = stripped.split_once('=') {
                flags.push((k.to_string(), Some(v.to_string())));
                i += 1;
            } else if i + 1 < args.len() && !args[i + 1].starts_with("--") {
                flags.push((stripped.to_string(), Some(args[i + 1].clone())));
                i += 2;
            } else {
                flags.push((stripped.to_string(), None));
                i += 1;
            }
        } else {
            positionals.push(a.clone());
            i += 1;
        }
    }
    (positionals, flags)
}

fn flag_str<'a>(flags: &'a [(String, Option<String>)], key: &str) -> Option<&'a str> {
    flags
        .iter()
        .find(|(k, _)| k == key)
        .and_then(|(_, v)| v.as_deref())
}

fn flag_bool(flags: &[(String, Option<String>)], key: &str) -> Option<bool> {
    let entry = flags.iter().find(|(k, _)| k == key)?;
    match entry.1.as_deref() {
        None | Some("true") | Some("1") | Some("yes") => Some(true),
        Some("false") | Some("0") | Some("no") => Some(false),
        _ => None,
    }
}

fn dispatch_cli(root: &Path, cmd: &str, rest: &[String]) -> Result<Value, CliError> {
    let (pos, flags) = parse_flags(rest);
    match cmd {
        "commands" => {
            let filter = pos.first().map(|s| s.to_lowercase());
            let all = api_commands_json();
            let filtered: Vec<Value> = all
                .as_array()
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .filter(|c| match &filter {
                    None => true,
                    Some(f) => {
                        c["id"].as_str().unwrap_or("").to_lowercase().contains(f)
                            || c["description"]
                                .as_str()
                                .unwrap_or("")
                                .to_lowercase()
                                .contains(f)
                    }
                })
                .collect();
            Ok(json!({ "commands": filtered }))
        }
        "describe" => {
            let all = api_commands_json();
            if let Some(id) = pos.first() {
                let found = all
                    .as_array()
                    .and_then(|arr| arr.iter().find(|c| c["id"].as_str() == Some(id.as_str())))
                    .cloned()
                    .ok_or_else(|| CliError::Run(format!("unknown command '{id}'")))?;
                Ok(found)
            } else {
                Ok(json!({
                    "name": "hotpaste-cli",
                    "version": env!("CARGO_PKG_VERSION"),
                    "mcpCommand": "hotpaste-cli mcp",
                    "root": root.to_string_lossy(),
                    "commands": all,
                    "allowedUriSchemes": allowed_uri_schemes()
                }))
            }
        }
        "inspect" | "status" | "tab-list" => list_tabs(root).map_err(CliError::Run),
        "keys" => Ok(keys_info_json()),
        "programs" => {
            let source = pos.first().map(String::as_str).unwrap_or("all");
            let query = pos.get(1).map(String::as_str);
            list_programs(source, query).map_err(CliError::Run)
        }
        "tab-create" => {
            let name = pos
                .first()
                .ok_or_else(|| CliError::Usage("tab-create requires <name>".into()))?;
            let tab_type = flag_str(&flags, "type").unwrap_or("snippets");
            create_tab(root, name, tab_type).map_err(CliError::Run)
        }
        "tab-layout" => {
            let tab = pos
                .first()
                .ok_or_else(|| CliError::Usage("tab-layout requires <tab>".into()))?;
            set_tab_layout(
                root,
                tab,
                flag_bool(&flags, "f1-f12").or_else(|| flag_bool(&flags, "f1_f12")),
                flag_bool(&flags, "f13-f24").or_else(|| flag_bool(&flags, "f13_f24")),
                flag_bool(&flags, "numpad").or_else(|| flag_bool(&flags, "num_lock")),
                flag_bool(&flags, "nav").or_else(|| flag_bool(&flags, "navigation_pane")),
            )
            .map_err(CliError::Run)
        }
        "tab-settings" => {
            let tab = pos
                .first()
                .ok_or_else(|| CliError::Usage("tab-settings requires <tab>".into()))?;
            set_tab_settings(
                root,
                tab,
                flag_str(&flags, "display-name").map(|s| json!(s)),
                flag_str(&flags, "icon").map(|s| json!(s)),
                flag_str(&flags, "color").map(|s| json!(s)),
                flag_str(&flags, "type"),
                flag_str(&flags, "default-display-mode"),
                flag_str(&flags, "nav-default-display-mode"),
            )
            .map_err(CliError::Run)
        }
        "key-list" => {
            let tab = pos
                .first()
                .ok_or_else(|| CliError::Usage("key-list requires <tab>".into()))?;
            list_key_assignments(root, tab).map_err(CliError::Run)
        }
        "key-set" => {
            let tab = pos
                .first()
                .ok_or_else(|| CliError::Usage("key-set requires <tab> <keyCode>".into()))?;
            let key_code = pos
                .get(1)
                .ok_or_else(|| CliError::Usage("key-set requires <keyCode>".into()))?;
            let name = flag_str(&flags, "name")
                .ok_or_else(|| CliError::Usage("key-set requires --name <name>".into()))?;
            let path = flag_str(&flags, "path")
                .ok_or_else(|| CliError::Usage("key-set requires --path <path>".into()))?;
            let confirm_count = flag_str(&flags, "confirm-count").and_then(|s| s.parse().ok());
            set_key_assignment(
                root,
                tab,
                key_code,
                name,
                path,
                flag_str(&flags, "type"),
                flag_str(&flags, "label"),
                flag_str(&flags, "icon"),
                flag_str(&flags, "display-mode"),
                confirm_count,
            )
            .map_err(CliError::Run)
        }
        "key-remove" => {
            let tab = pos
                .first()
                .ok_or_else(|| CliError::Usage("key-remove requires <tab> <keyCode>".into()))?;
            let key_code = pos
                .get(1)
                .ok_or_else(|| CliError::Usage("key-remove requires <keyCode>".into()))?;
            remove_key_assignment(root, tab, key_code).map_err(CliError::Run)
        }
        "key-reset-display-modes" => {
            let tab = pos
                .first()
                .ok_or_else(|| CliError::Usage("key-reset-display-modes requires <tab>".into()))?;
            reset_key_display_modes(root, tab).map_err(CliError::Run)
        }
        "key-clear" => {
            let tab = pos
                .first()
                .ok_or_else(|| CliError::Usage("key-clear requires <tab> --confirm".into()))?;
            let confirmed = flag_bool(&flags, "confirm").unwrap_or(false);
            clear_key_assignments(root, tab, confirmed).map_err(CliError::Run)
        }
        "card-list" => {
            let tab = pos
                .first()
                .ok_or_else(|| CliError::Usage("card-list requires <tab>".into()))?;
            list_cards(root, tab).map_err(CliError::Run)
        }
        "card-create" => {
            let tab = pos
                .first()
                .ok_or_else(|| CliError::Usage("card-create requires <tab> <fileName>".into()))?;
            let file_name = pos
                .get(1)
                .ok_or_else(|| CliError::Usage("card-create requires <fileName>".into()))?;
            let content = flag_str(&flags, "content")
                .ok_or_else(|| CliError::Usage("card-create requires --content <text>".into()))?;
            create_card(
                root,
                tab,
                file_name,
                content,
                flag_str(&flags, "display-name"),
                flag_str(&flags, "hotkey"),
            )
            .map_err(CliError::Run)
        }
        "launcher-list" => {
            let tab = pos
                .first()
                .ok_or_else(|| CliError::Usage("launcher-list requires <tab>".into()))?;
            let with_status = flag_bool(&flags, "with-status").unwrap_or(false);
            list_launchers(root, tab, with_status).map_err(CliError::Run)
        }
        "launcher-add" => {
            let tab = pos
                .first()
                .ok_or_else(|| CliError::Usage("launcher-add requires <tab>".into()))?;
            let id = flag_str(&flags, "id")
                .ok_or_else(|| CliError::Usage("launcher-add requires --id <id>".into()))?;
            let name = flag_str(&flags, "name")
                .ok_or_else(|| CliError::Usage("launcher-add requires --name <name>".into()))?;
            let args: Vec<String> = match flag_str(&flags, "args-json") {
                Some(raw) => serde_json::from_str(raw)
                    .map_err(|e| CliError::Usage(format!("invalid --args-json: {e}")))?,
                None => Vec::new(),
            };
            let port = flag_str(&flags, "port").and_then(|s| s.parse::<u16>().ok());
            let entry = LauncherEntry {
                id: launcher::slug_id(id),
                name: name.to_string(),
                group: flag_str(&flags, "group").map(String::from),
                icon: flag_str(&flags, "icon").map(String::from),
                kind: flag_str(&flags, "kind").unwrap_or("service").to_string(),
                mode: flag_str(&flags, "mode").map(String::from),
                executable: flag_str(&flags, "exec").map(String::from),
                args,
                cwd: flag_str(&flags, "cwd").map(String::from),
                script_path: flag_str(&flags, "script-path").map(String::from),
                port,
                url: flag_str(&flags, "url").map(String::from),
                alt_mode: None,
            };
            upsert_launcher(root, tab, entry).map_err(CliError::Run)
        }
        "launcher-import-cmd" => {
            let tab = pos.first().ok_or_else(|| {
                CliError::Usage("launcher-import-cmd requires <tab> <file.cmd>".into())
            })?;
            let path = pos
                .get(1)
                .ok_or_else(|| CliError::Usage("launcher-import-cmd requires <file.cmd>".into()))?;
            let port = flag_str(&flags, "port").and_then(|s| s.parse::<u16>().ok());
            import_cmd_launcher(
                root,
                tab,
                path,
                flag_str(&flags, "id"),
                flag_str(&flags, "name"),
                flag_str(&flags, "group"),
                port,
                flag_str(&flags, "url"),
            )
            .map_err(CliError::Run)
        }
        "launcher-import-json" => {
            let tab = pos.first().ok_or_else(|| {
                CliError::Usage("launcher-import-json requires <tab> <launch.json>".into())
            })?;
            let path = pos.get(1).ok_or_else(|| {
                CliError::Usage("launcher-import-json requires <launch.json>".into())
            })?;
            import_launch_json_to_tab(root, tab, path).map_err(CliError::Run)
        }
        "launcher-remove" => {
            let tab = pos
                .first()
                .ok_or_else(|| CliError::Usage("launcher-remove requires <tab> <id>".into()))?;
            let id = pos
                .get(1)
                .ok_or_else(|| CliError::Usage("launcher-remove requires <id>".into()))?;
            remove_launcher(root, tab, id).map_err(CliError::Run)
        }
        "launcher-status" => {
            let tab = pos
                .first()
                .ok_or_else(|| CliError::Usage("launcher-status requires <tab>".into()))?;
            launcher_status(root, tab, pos.get(1).map(String::as_str)).map_err(CliError::Run)
        }
        "launcher-start" => {
            let tab = pos
                .first()
                .ok_or_else(|| CliError::Usage("launcher-start requires <tab> <id>".into()))?;
            let id = pos
                .get(1)
                .ok_or_else(|| CliError::Usage("launcher-start requires <id>".into()))?;
            let alt = flag_bool(&flags, "alt").unwrap_or(false);
            start_launcher_cli(root, tab, id, alt).map_err(CliError::Run)
        }
        "launcher-stop" => {
            let tab = pos
                .first()
                .ok_or_else(|| CliError::Usage("launcher-stop requires <tab> <id>".into()))?;
            let id = pos
                .get(1)
                .ok_or_else(|| CliError::Usage("launcher-stop requires <id>".into()))?;
            let kill_ext = flag_bool(&flags, "kill-external").unwrap_or(false);
            stop_launcher_cli(root, tab, id, kill_ext).map_err(CliError::Run)
        }
        "launcher-open" => {
            let tab = pos
                .first()
                .ok_or_else(|| CliError::Usage("launcher-open requires <tab> <id>".into()))?;
            let id = pos
                .get(1)
                .ok_or_else(|| CliError::Usage("launcher-open requires <id>".into()))?;
            let alt = flag_bool(&flags, "alt").unwrap_or(false);
            open_launcher_cli(root, tab, id, alt).map_err(CliError::Run)
        }
        "launcher-logs" => {
            let id = pos
                .first()
                .ok_or_else(|| CliError::Usage("launcher-logs requires <id>".into()))?;
            let tail = flag_str(&flags, "tail")
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(80);
            Ok(launcher_logs_cli(id, tail))
        }
        other => Err(CliError::Usage(format!(
            "unknown subcommand '{other}'. Run `hotpaste-cli help`."
        ))),
    }
}

// ============================================================================
// Model Context Protocol (MCP) stdio server (JSON-RPC 2.0)
// ============================================================================

fn mcp_tools_list() -> Value {
    json!([
        {
            "name": "hotpaste_inspect",
            "description": "Inspect the HotPaste project folder, all tabs, counts, and config errors.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "hotpaste_commands",
            "description": "List all available HotPaste CLI/MCP commands and schemas.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "hotpaste_list_programs",
            "description": "List available programs (Windows Start Menu shortcuts, Store apps, running windows, local shortcuts).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "source": { "type": "string", "enum": ["start", "running", "apps", "local", "all"], "default": "all" },
                    "query": { "type": "string", "description": "Optional case-insensitive search filter" }
                }
            }
        },
        {
            "name": "hotpaste_list_keys",
            "description": "List all assignable physical key codes and reserved keys.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "hotpaste_list_tabs",
            "description": "List all tabs in the HotPaste folder.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "hotpaste_create_tab",
            "description": "Create a new snippets, keyboard, or launcher tab folder.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string" },
                    "type": { "type": "string", "enum": ["snippets", "keyboard", "launcher"], "default": "snippets" }
                },
                "required": ["name"]
            }
        },
        {
            "name": "hotpaste_set_tab_layout",
            "description": "Configure modules shown on a keyboard tab (f1_f12, f13_f24, num_lock, navigation_pane).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string" },
                    "f1_f12": { "type": "boolean" },
                    "f13_f24": { "type": "boolean" },
                    "num_lock": { "type": "boolean" },
                    "navigation_pane": { "type": "boolean" }
                },
                "required": ["tab"]
            }
        },
        {
            "name": "hotpaste_set_tab_settings",
            "description": "Update tab displayName, icon, color, type, or defaultDisplayMode without clearing other fields.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string" },
                    "displayName": { "type": ["string", "null"] },
                    "icon": { "type": ["string", "null"] },
                    "color": { "type": ["string", "null"] },
                    "type": { "type": "string", "enum": ["snippets", "keyboard", "launcher"] },
                    "defaultDisplayMode": { "type": "string", "enum": ["icon", "text", "both", "none"] }
                },
                "required": ["tab"]
            }
        },
        {
            "name": "hotpaste_list_key_assignments",
            "description": "List all key assignments configured on a keyboard tab.",
            "inputSchema": {
                "type": "object",
                "properties": { "tab": { "type": "string" } },
                "required": ["tab"]
            }
        },
        {
            "name": "hotpaste_set_key_assignment",
            "description": "Assign a program, Start Menu shortcut, Store AppID, or allowed URL to a keyboard key.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string" },
                    "keyCode": { "type": "string", "description": "Physical KeyboardEvent.code (e.g. KeyQ, F1, Numpad1)" },
                    "name": { "type": "string" },
                    "path": { "type": "string" },
                    "type": { "type": "string", "enum": ["local", "running", "system", "start", "url", "commands"], "default": "start" },
                    "customLabel": { "type": "string" },
                    "icon": { "type": "string" },
                    "displayMode": { "type": "string", "enum": ["default", "icon", "text", "both", "none"] },
                    "confirmCount": { "type": "integer", "minimum": 1, "maximum": 10, "default": 1 }
                },
                "required": ["tab", "keyCode", "name", "path"]
            }
        },
        {
            "name": "hotpaste_remove_key_assignment",
            "description": "Remove one key assignment from a keyboard tab.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string" },
                    "keyCode": { "type": "string" }
                },
                "required": ["tab", "keyCode"]
            }
        },
        {
            "name": "hotpaste_reset_key_display_modes",
            "description": "Remove per-key displayMode overrides so every key on the keyboard tab inherits defaultDisplayMode.",
            "inputSchema": {
                "type": "object",
                "properties": { "tab": { "type": "string" } },
                "required": ["tab"]
            }
        },
        {
            "name": "hotpaste_clear_key_assignments",
            "description": "Clear all key assignments on a keyboard tab (requires confirm=true).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string" },
                    "confirm": { "type": "boolean" }
                },
                "required": ["tab", "confirm"]
            }
        },
        {
            "name": "hotpaste_list_cards",
            "description": "List snippet cards in a tab.",
            "inputSchema": {
                "type": "object",
                "properties": { "tab": { "type": "string" } },
                "required": ["tab"]
            }
        },
        {
            "name": "hotpaste_create_card",
            "description": "Create a new .txt/.md snippet card without overwriting existing files.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string" },
                    "fileName": { "type": "string" },
                    "content": { "type": "string" },
                    "displayName": { "type": "string" },
                    "hotkey": { "type": "string" }
                },
                "required": ["tab", "fileName", "content"]
            }
        },
        {
            "name": "hotpaste_list_launchers",
            "description": "List site/script launcher entries in a launcher tab (optionally with live status).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string" },
                    "withStatus": { "type": "boolean", "default": false }
                },
                "required": ["tab"]
            }
        },
        {
            "name": "hotpaste_add_launcher",
            "description": "Add or update a structured service or .cmd script launcher in a launcher tab.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string" },
                    "id": { "type": "string" },
                    "name": { "type": "string" },
                    "kind": { "type": "string", "enum": ["service", "script"], "default": "service" },
                    "mode": { "type": "string", "enum": ["dev", "preview", "tool"] },
                    "group": { "type": "string" },
                    "icon": { "type": "string" },
                    "executable": { "type": "string" },
                    "args": { "type": "array", "items": { "type": "string" } },
                    "cwd": { "type": "string" },
                    "scriptPath": { "type": "string" },
                    "port": { "type": "integer", "minimum": 1, "maximum": 65535 },
                    "url": { "type": "string" }
                },
                "required": ["tab", "id", "name"]
            }
        },
        {
            "name": "hotpaste_import_cmd_launcher",
            "description": "Parse a .cmd/.bat file (supports REM @meta, title, cd /d, python/node) and add it to a launcher tab.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string" },
                    "path": { "type": "string" },
                    "id": { "type": "string" },
                    "name": { "type": "string" },
                    "group": { "type": "string" },
                    "port": { "type": "integer", "minimum": 1, "maximum": 65535 },
                    "url": { "type": "string" }
                },
                "required": ["tab", "path"]
            }
        },
        {
            "name": "hotpaste_import_launch_json",
            "description": "Import launch configurations from .claude/launch.json (merges -dev/-preview pairs).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string" },
                    "path": { "type": "string" }
                },
                "required": ["tab", "path"]
            }
        },
        {
            "name": "hotpaste_remove_launcher",
            "description": "Remove a launcher entry by id from a launcher tab.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string" },
                    "id": { "type": "string" }
                },
                "required": ["tab", "id"]
            }
        },
        {
            "name": "hotpaste_launcher_status",
            "description": "Get live status (stopped/starting/running/external/error) for one or all launchers in a tab.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string" },
                    "id": { "type": "string" }
                },
                "required": ["tab"]
            }
        },
        {
            "name": "hotpaste_start_launcher",
            "description": "Start a launcher in the background (detached, tracked via PID registry and log file).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string" },
                    "id": { "type": "string" },
                    "alt": { "type": "boolean", "default": false }
                },
                "required": ["tab", "id"]
            }
        },
        {
            "name": "hotpaste_stop_launcher",
            "description": "Stop a running launcher process tree (or external listener if killExternal=true).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string" },
                    "id": { "type": "string" },
                    "killExternal": { "type": "boolean", "default": false }
                },
                "required": ["tab", "id"]
            }
        },
        {
            "name": "hotpaste_open_launcher",
            "description": "Open a launcher's http/https URL in the default browser.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab": { "type": "string" },
                    "id": { "type": "string" },
                    "alt": { "type": "boolean", "default": false }
                },
                "required": ["tab", "id"]
            }
        },
        {
            "name": "hotpaste_launcher_logs",
            "description": "Read recent stdout/stderr log lines for a launcher.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string" },
                    "tail": { "type": "integer", "minimum": 1, "maximum": 200, "default": 80 }
                },
                "required": ["id"]
            }
        }
    ])
}

fn call_mcp_tool(root: &Path, name: &str, args: &Value) -> Result<Value, String> {
    let s = |k: &str| args.get(k).and_then(Value::as_str);
    let b = |k: &str| args.get(k).and_then(Value::as_bool);
    let req_s = |k: &str| s(k).ok_or_else(|| format!("missing required argument '{k}'"));

    match name {
        "hotpaste_inspect" | "hotpaste_list_tabs" => list_tabs(root),
        "hotpaste_commands" => Ok(json!({ "commands": api_commands_json() })),
        "hotpaste_list_keys" => Ok(keys_info_json()),
        "hotpaste_list_programs" => list_programs(s("source").unwrap_or("all"), s("query")),
        "hotpaste_create_tab" => create_tab(root, req_s("name")?, s("type").unwrap_or("snippets")),
        "hotpaste_set_tab_layout" => set_tab_layout(
            root,
            req_s("tab")?,
            b("f1_f12"),
            b("f13_f24"),
            b("num_lock"),
            b("navigation_pane"),
        ),
        "hotpaste_set_tab_settings" => set_tab_settings(
            root,
            req_s("tab")?,
            args.get("displayName").cloned(),
            args.get("icon").cloned(),
            args.get("color").cloned(),
            s("type"),
            s("defaultDisplayMode"),
            s("navDefaultDisplayMode"),
        ),
        "hotpaste_list_key_assignments" => list_key_assignments(root, req_s("tab")?),
        "hotpaste_set_key_assignment" => set_key_assignment(
            root,
            req_s("tab")?,
            req_s("keyCode")?,
            req_s("name")?,
            req_s("path")?,
            s("type"),
            s("customLabel"),
            s("icon"),
            s("displayMode"),
            args.get("confirmCount")
                .and_then(Value::as_u64)
                .map(|v| v as u32),
        ),
        "hotpaste_remove_key_assignment" => {
            remove_key_assignment(root, req_s("tab")?, req_s("keyCode")?)
        }
        "hotpaste_reset_key_display_modes" => reset_key_display_modes(root, req_s("tab")?),
        "hotpaste_clear_key_assignments" => {
            clear_key_assignments(root, req_s("tab")?, b("confirm").unwrap_or(false))
        }
        "hotpaste_list_cards" => list_cards(root, req_s("tab")?),
        "hotpaste_create_card" => create_card(
            root,
            req_s("tab")?,
            req_s("fileName")?,
            req_s("content")?,
            s("displayName"),
            s("hotkey"),
        ),
        "hotpaste_list_launchers" => {
            list_launchers(root, req_s("tab")?, b("withStatus").unwrap_or(false))
        }
        "hotpaste_add_launcher" => {
            let args_vec: Vec<String> = args
                .get("args")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(String::from)
                        .collect()
                })
                .unwrap_or_default();
            let entry = LauncherEntry {
                id: launcher::slug_id(req_s("id")?),
                name: req_s("name")?.to_string(),
                group: s("group").map(String::from),
                icon: s("icon").map(String::from),
                kind: s("kind").unwrap_or("service").to_string(),
                mode: s("mode").map(String::from),
                executable: s("executable").map(String::from),
                args: args_vec,
                cwd: s("cwd").map(String::from),
                script_path: s("scriptPath").map(String::from),
                port: args.get("port").and_then(Value::as_u64).map(|p| p as u16),
                url: s("url").map(String::from),
                alt_mode: None,
            };
            upsert_launcher(root, req_s("tab")?, entry)
        }
        "hotpaste_import_cmd_launcher" => import_cmd_launcher(
            root,
            req_s("tab")?,
            req_s("path")?,
            s("id"),
            s("name"),
            s("group"),
            args.get("port").and_then(Value::as_u64).map(|p| p as u16),
            s("url"),
        ),
        "hotpaste_import_launch_json" => {
            import_launch_json_to_tab(root, req_s("tab")?, req_s("path")?)
        }
        "hotpaste_remove_launcher" => remove_launcher(root, req_s("tab")?, req_s("id")?),
        "hotpaste_launcher_status" => launcher_status(root, req_s("tab")?, s("id")),
        "hotpaste_start_launcher" => {
            start_launcher_cli(root, req_s("tab")?, req_s("id")?, b("alt").unwrap_or(false))
        }
        "hotpaste_stop_launcher" => stop_launcher_cli(
            root,
            req_s("tab")?,
            req_s("id")?,
            b("killExternal").unwrap_or(false),
        ),
        "hotpaste_open_launcher" => {
            open_launcher_cli(root, req_s("tab")?, req_s("id")?, b("alt").unwrap_or(false))
        }
        "hotpaste_launcher_logs" => Ok(launcher_logs_cli(
            req_s("id")?,
            args.get("tail").and_then(Value::as_u64).unwrap_or(80) as usize,
        )),
        other => Err(format!("unknown MCP tool '{other}'")),
    }
}

fn handle_mcp_request(root: &Path, req: &Value) -> Option<Value> {
    let id = req.get("id").cloned();
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    // Notifications (no id) require no response
    if id.is_none() || method.starts_with("notifications/") {
        return None;
    }
    let id = id.unwrap();

    match method {
        "initialize" => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "protocolVersion": "2024-11-05",
                "capabilities": { "tools": {} },
                "serverInfo": {
                    "name": "hotpaste-cli",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }
        })),
        "ping" => Some(json!({ "jsonrpc": "2.0", "id": id, "result": {} })),
        "tools/list" => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "tools": mcp_tools_list() }
        })),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let tool_args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let response = match call_mcp_tool(root, name, &tool_args) {
                Ok(val) => json!({
                    "content": [{ "type": "text", "text": serde_json::to_string_pretty(&val).unwrap_or_default() }],
                    "isError": false
                }),
                Err(err) => json!({
                    "content": [{ "type": "text", "text": err }],
                    "isError": true
                }),
            };
            Some(json!({ "jsonrpc": "2.0", "id": id, "result": response }))
        }
        _ => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32601, "message": format!("method not found: {method}") }
        })),
    }
}

fn run_mcp_server(root: &Path) -> i32 {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = stdout.lock();

    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let trimmed = line.trim().trim_start_matches('\u{feff}');
        if trimmed.is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(e) => {
                let err = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("parse error: {e}") }
                });
                let _ = writeln!(out, "{err}");
                let _ = out.flush();
                continue;
            }
        };
        if let Some(resp) = handle_mcp_request(root, &req) {
            let _ = writeln!(out, "{resp}");
            let _ = out.flush();
        }
    }
    0
}

// ============================================================================
// Unit tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_root(label: &str) -> PathBuf {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("hotpaste_cli_test_{label}_{ts}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn validates_tab_names_and_keys() {
        assert!(validate_tab_name("apps").is_ok());
        assert!(validate_tab_name("../evil").is_err());
        assert!(validate_tab_name(".git").is_err());
        assert!(validate_tab_name("node_modules").is_err());

        assert!(is_assignable_key("KeyQ"));
        assert!(is_assignable_key("F1"));
        assert!(is_assignable_key("F24"));
        assert!(is_assignable_key("Numpad7"));
        assert!(is_assignable_key("Nav01"));
        assert!(!is_assignable_key("Space"));
        assert!(!is_assignable_key("Escape"));
        assert!(!is_assignable_key("Digit1"));
        assert!(!is_assignable_key("F25"));
    }

    #[test]
    fn rejects_disallowed_uri_schemes() {
        assert!(validate_shortcut_path("https://example.com", Some("url")).is_ok());
        assert!(validate_shortcut_path("ms-settings:display", Some("url")).is_ok());
        assert!(validate_shortcut_path("ms-msdt:/id", Some("url")).is_err());
        assert!(validate_shortcut_path("javascript:alert(1)", Some("url")).is_err());
    }

    #[test]
    fn creates_keyboard_tab_and_assigns_key_safely() {
        let root = temp_root("assign");
        create_tab(&root, "launch", "keyboard").unwrap();
        set_tab_layout(&root, "launch", Some(true), None, Some(true), None).unwrap();
        set_key_assignment(
            &root,
            "launch",
            "KeyC",
            "Chrome",
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            Some("start"),
            Some("Chrome"),
            None,
            Some("both"),
            Some(1),
        )
        .unwrap();

        let listed = list_key_assignments(&root, "launch").unwrap();
        assert_eq!(listed["assignments"]["KeyC"]["name"], "Chrome");

        // Root config stays synced with the tab's assignments
        let root_cfg = read_config(&root, "__root__").unwrap();
        assert_eq!(
            root_cfg["tabs"]["launch"]["assignments"]["KeyC"]["name"],
            "Chrome"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn refuses_to_overwrite_broken_config() {
        let root = temp_root("broken");
        let tab = root.join("broken_tab");
        fs::create_dir_all(&tab).unwrap();
        fs::write(tab.join(CONFIG_FILENAME), "{broken json").unwrap();

        let err = set_key_assignment(
            &root,
            "broken_tab",
            "KeyQ",
            "App",
            "C:\\app.exe",
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap_err();
        assert!(err.contains("refusing to overwrite broken"));
        assert_eq!(
            fs::read_to_string(tab.join(CONFIG_FILENAME)).unwrap(),
            "{broken json"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn mcp_initialize_and_tool_call() {
        let root = temp_root("mcp");
        let init = handle_mcp_request(
            &root,
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {} }),
        )
        .unwrap();
        assert_eq!(init["result"]["serverInfo"]["name"], "hotpaste-cli");

        let tools = handle_mcp_request(
            &root,
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
        )
        .unwrap();
        assert!(tools["result"]["tools"].as_array().unwrap().len() >= 10);

        let call = handle_mcp_request(
            &root,
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "hotpaste_create_tab",
                    "arguments": { "name": "ai_apps", "type": "keyboard" }
                }
            }),
        )
        .unwrap();
        assert_eq!(call["result"]["isError"], false);
        assert!(root.join("ai_apps").join(CONFIG_FILENAME).exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn default_display_mode_and_inheritance() {
        let root = temp_root("default_mode");
        create_tab(&root, "kb", "keyboard").unwrap();
        set_tab_settings(
            &root,
            "kb",
            None,
            None,
            None,
            None,
            Some("text"),
            Some("icon"),
        )
        .unwrap();

        set_key_assignment(
            &root,
            "kb",
            "KeyA",
            "AppA",
            "C:\\a.exe",
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        set_key_assignment(
            &root,
            "kb",
            "KeyB",
            "AppB",
            "C:\\b.exe",
            None,
            None,
            None,
            Some("icon"),
            None,
        )
        .unwrap();

        let cfg = read_config(&root, "kb").unwrap();
        assert_eq!(cfg["tab"]["defaultDisplayMode"], "text");
        assert_eq!(cfg["tab"]["navDefaultDisplayMode"], "icon");
        assert!(cfg["tab"]["assignments"]["KeyA"]
            .get("displayMode")
            .is_none());
        assert_eq!(cfg["tab"]["assignments"]["KeyB"]["displayMode"], "icon");

        let root_cfg = read_config(&root, "__root__").unwrap();
        assert_eq!(root_cfg["tabs"]["kb"]["defaultDisplayMode"], "text");

        let reset = reset_key_display_modes(&root, "kb").unwrap();
        assert_eq!(reset["resetCount"], 1);
        let after = read_config(&root, "kb").unwrap();
        assert!(after["tab"]["assignments"]["KeyB"]
            .get("displayMode")
            .is_none());
        let after_root = read_config(&root, "__root__").unwrap();
        assert!(after_root["tabs"]["kb"]["assignments"]["KeyB"]
            .get("displayMode")
            .is_none());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn launcher_tab_crud_and_mcp() {
        let root = temp_root("launcher");
        create_tab(&root, "sites", "launcher").unwrap();

        let add = handle_mcp_request(
            &root,
            &json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {
                    "name": "hotpaste_add_launcher",
                    "arguments": {
                        "tab": "sites",
                        "id": "cv-app",
                        "name": "CV",
                        "group": "personal",
                        "kind": "service",
                        "mode": "dev",
                        "executable": "npm",
                        "args": ["run", "dev", "--", "--port", "5199"],
                        "port": 5199,
                        "url": "http://localhost:5199"
                    }
                }
            }),
        )
        .unwrap();
        assert_eq!(add["result"]["isError"], false);

        let listed = list_launchers(&root, "sites", false).unwrap();
        assert_eq!(listed["count"], 1);
        assert_eq!(listed["launchers"][0]["id"], "cv-app");

        // Synced into __root__
        let root_cfg = read_config(&root, "__root__").unwrap();
        assert_eq!(root_cfg["tabs"]["sites"]["launchers"][0]["name"], "CV");

        // Invalid URL scheme rejected
        let bad = handle_mcp_request(
            &root,
            &json!({
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {
                    "name": "hotpaste_add_launcher",
                    "arguments": {
                        "tab": "sites",
                        "id": "evil",
                        "name": "Evil",
                        "url": "javascript:alert(1)"
                    }
                }
            }),
        )
        .unwrap();
        assert_eq!(bad["result"]["isError"], true);

        let rem = remove_launcher(&root, "sites", "cv-app").unwrap();
        assert_eq!(rem["removed"], true);
        let after = list_launchers(&root, "sites", false).unwrap();
        assert_eq!(after["count"], 0);

        let _ = fs::remove_dir_all(&root);
    }
}
