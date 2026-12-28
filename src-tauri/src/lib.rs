//! КОРІНЬ — ЛИШЕ ЗБІРКА ЗАСТОСУНКУ.
//!
//! Доти цей файл був 1195 рядків і тримав усе одразу: низькорівневий гак
//! клавіатури, Win32-регіони для заокруглених кутів, витяг іконок через
//! PowerShell, переліки процесів, запуск ярликів і саму збірку. Читати його
//! доводилося цілком, щоб змінити будь-що, а найгостріше місце застосунку —
//! запуск довільних програм із рядка, що прийшов із вебвʼю, — губилося
//! посеред коду про заокруглення кутів.
//!
//! Тепер кожна відповідальність має свій файл, і межа видима з переліку:
//!
//!   * [`launch`] — запуск ярликів. Найгостріше: рядок приходить іззовні;
//!   * [`paths`] — провідник і `canonicalize` як межа теки проєкту;
//!   * [`shortcuts`] — переліки процесів, меню «Пуск», застосунків;
//!   * [`icons`] — витяг і кеш значків;
//!   * [`window`] — форма вікна, кути, режими;
//!   * [`hook`] — гаряча клавіша окремим процесом;
//!   * [`state`] — спільний стан машини.
//!
//! Поділ зроблено ПЕРЕНОСОМ, байт у байт: жодне тіло функції не переписане,
//! тож поведінка змінитися не могла. Змінилася лише видимість — усе, що
//! тепер кличуть із сусіднього модуля, стало `pub(crate)`.

mod cli;
mod hook;
mod icons;
mod launch;
mod launcher;
mod paths;
mod shortcuts;
mod state;
mod window;

use hook::{kill_hook_worker, restart_hook_worker_tauri};
use icons::{clear_icon_cache, get_shortcut_icon, get_shortcut_icons_batch, save_icon};
use launch::{launch_program_by_path, launch_start_program};
use launcher::{
    launcher_build, launcher_clear_logs, launcher_get_icons, launcher_get_logs,
    launcher_get_statuses, launcher_import_launch_json, launcher_open_folder, launcher_open_url,
    launcher_open_vscode, launcher_parse_cmd, launcher_parse_godot, launcher_start, launcher_stop,
    shutdown_all as shutdown_launchers,
};
use paths::{move_to_trash, open_local_shortcuts_folder, reveal_in_project};
use shortcuts::{
    check_missing_paths, get_local_shortcuts, get_running_processes, get_system_apps,
    get_system_shortcuts,
};
use state::{APP_HANDLE, CREATE_NO_WINDOW, HOOK_CHILD, IS_MINIMAL, WINDOW_SHOWN_ONCE};
use window::{
    hide_window, open_devtools, resize_to_90_percent, resize_to_minimal, set_minimal_mode_tauri,
    set_rounded_corners, show_main_window, toggle_window,
};

use std::fs::{create_dir_all, OpenOptions};
use std::io::{BufRead, BufReader, Write};
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::Ordering;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, WindowEvent};

/// Гак клавіатури як окремий процес — точка входу для `--hook-worker`.
pub use hook::{run_hook_worker, HotkeyTarget};

/// Автономний CLI та MCP-сервер (stdio) для керування налаштуваннями з ШІ-агентів.
pub use cli::run_cli;

/// Шлях до журналу падінь поруч із логами `tauri-plugin-log`.
fn crash_log_path() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            return Some(
                PathBuf::from(local_app_data)
                    .join("com.hotpaste.app")
                    .join("logs")
                    .join("crash.log"),
            );
        }
    }
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|dir| dir.join("crash.log")))
}

/// Записує паніки у файл `crash.log`, бо у release-збірці Windows
/// (`windows_subsystem = "windows"`) `stderr` губиться безслідно —
/// зокрема якщо падіння сталося ще до ініціалізації `tauri-plugin-log`.
pub fn install_panic_hook() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(path) = crash_log_path() {
            if let Some(parent) = path.parent() {
                let _ = create_dir_all(parent);
            }
            if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
                let ts = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let role = if std::env::args().any(|a| a == "--hook-worker") {
                    "hook-worker"
                } else {
                    "main"
                };
                let _ = writeln!(file, "[unix={ts}][{role}][PANIC] {info}");
            }
        }
        default_hook(info);
    }));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    /*
     * `tauri-plugin-updater` падає панікою ще під час ініціалізації, якщо в
     * конфігу немає секції `plugins.updater` (вона додається накладкою
     * `tauri.conf.release.json`). Тож у локальних збірках без цієї накладки
     * плагін пропускаємо, а фронтенд (`desktopUpdate.ts`) штатно ловить
     * помилку виклику `check()` і переходить на запасний шлях.
     */
    let has_updater_config = context
        .config()
        .plugins
        .0
        .get("updater")
        .is_some_and(|v| v.is_object());

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_process::init());

    if has_updater_config {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }

    builder
        .plugin(tauri_plugin_log::Builder::new().build())
        .plugin(tauri_plugin_fs::init())
        // Дозвіл на обрану теку переживає перезапуск. Після `fs`: зберігає її область.
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .invoke_handler(tauri::generate_handler![
            launch_program_by_path,
            launch_start_program,
            get_running_processes,
            get_system_shortcuts,
            get_local_shortcuts,
            get_system_apps,
            get_shortcut_icon,
            get_shortcut_icons_batch,
            check_missing_paths,
            clear_icon_cache,
            set_minimal_mode_tauri,
            show_main_window,
            hide_window,
            restart_hook_worker_tauri,
            reveal_in_project,
            move_to_trash,
            save_icon,
            open_local_shortcuts_folder,
            open_devtools,
            launcher_get_statuses,
            launcher_get_icons,
            launcher_build,
            launcher_start,
            launcher_stop,
            launcher_open_url,
            launcher_get_logs,
            launcher_clear_logs,
            launcher_parse_cmd,
            launcher_parse_godot,
            launcher_import_launch_json,
            launcher_open_folder,
            launcher_open_vscode
        ])
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
                let _ = window.center();
            }
        }))
        .setup(|app| {
            let handle = app.handle().clone();
            let _ = APP_HANDLE.set(handle);
            let product_name = app
                .config()
                .product_name
                .clone()
                .unwrap_or_else(|| "HotPaste".to_string());

            let show_text = format!("Show {}", product_name);
            let show_item = MenuItemBuilder::with_id("show", &show_text)
                .build(app)
                .expect("f");
            let quit_item = MenuItemBuilder::with_id("quit", "Quit")
                .build(app)
                .expect("f");
            let menu = MenuBuilder::new(app)
                .items(&[&show_item, &quit_item])
                .build()
                .expect("f");
            let tray_menu = menu.clone();
            let _tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip(&product_name)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        toggle_window(app);
                    }
                    "quit" => {
                        kill_hook_worker();
                        shutdown_launchers();
                        app.cleanup_before_exit();
                        #[cfg(target_os = "windows")]
                        std::process::exit(0);
                        #[cfg(not(target_os = "windows"))]
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(move |tray, event| {
                    if let TrayIconEvent::Click {
                        button,
                        button_state: tauri::tray::MouseButtonState::Up,
                        ..
                    } = event
                    {
                        match button {
                            tauri::tray::MouseButton::Left => {
                                toggle_window(tray.app_handle());
                            }
                            tauri::tray::MouseButton::Right => {
                                if let Some(window) = tray.app_handle().get_webview_window("main") {
                                    let _ = window.popup_menu(&tray_menu);
                                }
                            }
                            _ => {}
                        }
                    }
                })
                .build(app)
                .expect("f");

            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_title(&product_name);

                if IS_MINIMAL.load(Ordering::SeqCst) {
                    resize_to_minimal(&window);
                } else {
                    resize_to_90_percent(&window);
                }
                let _ = window.center();
                #[cfg(target_os = "windows")]
                {
                    let _ = window.set_shadow(false);
                    set_rounded_corners(&window);
                }
                // Wait for the webview to finish rendering before showing, so users
                // never see the temporary `http://tauri.localhost/` ERR_FAILED splash.
                // Failsafe timer guarantees the window appears even if JS stalls.
                let fallback_window = window.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(4));
                    if !WINDOW_SHOWN_ONCE.swap(true, Ordering::SeqCst) {
                        let _ = fallback_window.center();
                        #[cfg(target_os = "windows")]
                        set_rounded_corners(&fallback_window);
                        let _ = fallback_window.show();
                        let _ = fallback_window.set_focus();
                    }
                });
                let window_events = window.clone();
                window.on_window_event(move |event| match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let _ = window_events.hide();
                    }
                    WindowEvent::Destroyed => {
                        kill_hook_worker();
                        shutdown_launchers();
                    }
                    WindowEvent::Resized(_) => {
                        #[cfg(target_os = "windows")]
                        set_rounded_corners(&window_events);
                    }
                    _ => {}
                });
            }

            let current_exe = std::env::current_exe().unwrap();
            std::thread::spawn(move || {
                let mut cmd = Command::new(current_exe);
                cmd.arg("--hook-worker")
                    .stdout(Stdio::piped())
                    .creation_flags(CREATE_NO_WINDOW);
                /*
                 * `wait()` тут немає навмисно, і clippy про це попереджає
                 * справедливо — але вихід із цього процесу не є подією, на
                 * яку варто чекати. Гак живе рівно стільки, скільки живе
                 * застосунок; його дескриптор кладеться в `HOOK_CHILD`, і
                 * вбиває процес `kill_hook_worker()` — на закритті вікна й на
                 * виході з трея. Чекати на нього в цьому потоці означало б
                 * тримати ще один живий потік до кінця роботи заради коду
                 * виходу, який нікого не цікавить.
                 */
                #[allow(clippy::zombie_processes)]
                let mut child = cmd.spawn().expect("f");
                let stdout = child.stdout.take().expect("f");
                if let Ok(mut lock) = HOOK_CHILD.lock() {
                    *lock = Some(child);
                }
                let reader = BufReader::new(stdout);
                for content in reader.lines().map_while(Result::ok) {
                    if content.trim() == "TOGGLE" {
                        if let Some(handle) = APP_HANDLE.get() {
                            toggle_window(handle);
                        }
                    }
                }
            });
            Ok(())
        })
        .run(context)
        .expect("e");
}
