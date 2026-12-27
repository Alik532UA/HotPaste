// Prevents console window on Windows (both debug and release builds).
// `hotpaste-cli.exe` is a separate binary and keeps its console subsystem.
#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

use std::env;

fn main() {
    app_lib::install_panic_hook();

    let args: Vec<String> = env::args().collect();

    // Check if we should run as a background hook worker
    if let Some(target) = app_lib::HotkeyTarget::from_args(&args) {
        app_lib::run_hook_worker(target);
    } else {
        app_lib::run();
    }
}
