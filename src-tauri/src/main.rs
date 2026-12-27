// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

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
