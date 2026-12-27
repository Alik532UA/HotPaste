//! ВІКНО: форма, кути й режими.
//!
//! Тут усе, що стосується самого вікна, — заокруглення через DWM, мінімальний
//! режим, показ і сховування. Win32 зібраний в одному місці навмисно: це
//! єдина частина застосунку, яка не переживе переїзду на іншу систему, і межа
//! має бути видимою.

use crate::state::{MinimalKeyboardSpec, IS_MINIMAL, MINIMAL_KEYBOARD_SPEC, WINDOW_SHOWN_ONCE};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Manager};
#[cfg(target_os = "windows")]
use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;

/// Equal logical margin (CSS px) on all four sides of the keyboard in minimal mode.
const MINIMAL_KEYBOARD_MARGIN_LOGICAL: f64 = 12.0;

/// Computes exact outer physical window dimensions for a minimal-mode keyboard
/// layout so all four margins match and keycap sizes stay consistent across
/// configurations (with or without NumPad / F-rows / Navigation Pane).
pub(crate) fn compute_minimal_keyboard_physical_size(
    work_area_w: u32,
    work_area_h: u32,
    scale_factor: f64,
    spec: MinimalKeyboardSpec,
) -> (u32, u32) {
    let sf = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let work_w = work_area_w as f64 / sf;
    let work_h = work_area_h as f64 / sf;

    let margin = MINIMAL_KEYBOARD_MARGIN_LOGICAL;
    let scale = if spec.scale.is_finite() {
        spec.scale.clamp(0.5, 2.0)
    } else {
        1.0
    };
    let aspect = if spec.aspect.is_finite() {
        spec.aspect.clamp(0.5, 6.0)
    } else {
        2.34
    };
    let width_in_u = if spec.width_in_u.is_finite() {
        spec.width_in_u.clamp(10.0, 40.0)
    } else {
        19.18
    };

    let max_win_w = (work_w * 0.92).max(360.0);
    let max_win_h = (work_h * 0.88).max(200.0);
    let avail_w = (max_win_w - 2.0 * margin).max(100.0);
    let avail_h = (max_win_h - 2.0 * margin).max(100.0);

    // Reference key size scaled gently with monitor size so removing NumPad
    // shrinks the window width rather than inflating the keys.
    let ref_span = work_w.min(work_h * 1.85);
    let base_key_px = (ref_span * 0.033).clamp(40.0, 72.0);

    let mut kb_w = base_key_px * width_in_u * scale;
    let mut kb_h = kb_w / aspect;

    if kb_w > avail_w {
        kb_w = avail_w;
        kb_h = kb_w / aspect;
    }
    if kb_h > avail_h {
        kb_h = avail_h;
        kb_w = kb_h * aspect;
    }

    let phys_margin = (margin * sf).round() as u32;
    let phys_kb_w = (kb_w * sf).round() as u32;
    let phys_kb_h = (kb_h * sf).round() as u32;

    (phys_kb_w + 2 * phys_margin, phys_kb_h + 2 * phys_margin)
}

/// Force rounded corners and HIDE system border/shadow via DWM API (Windows 11+).
#[cfg(target_os = "windows")]
pub(crate) fn set_rounded_corners(window: &tauri::WebviewWindow) {
    use raw_window_handle::HasWindowHandle;
    if let Ok(handle) = window.window_handle() {
        if let raw_window_handle::RawWindowHandle::Win32(win32_handle) = handle.as_raw() {
            let hwnd = win32_handle.hwnd.get() as windows_sys::Win32::Foundation::HWND;

            let corner_preference: u32 = 2; // DWMWCP_ROUND (Standard rounding)
            let border_color: u32 = 0x00010101; // Near Black
            let caption_color: u32 = 0x00010101; // Near Black
            let dark_mode: u32 = 1; // Immersive Dark Mode
            let nc_policy: u32 = 2; // DWMNCRP_ENABLED

            unsafe {
                DwmSetWindowAttribute(
                    hwnd,
                    33,
                    &corner_preference as *const _ as *const std::ffi::c_void,
                    4,
                );
                DwmSetWindowAttribute(
                    hwnd,
                    34,
                    &border_color as *const _ as *const std::ffi::c_void,
                    4,
                );
                DwmSetWindowAttribute(
                    hwnd,
                    35,
                    &caption_color as *const _ as *const std::ffi::c_void,
                    4,
                );
                DwmSetWindowAttribute(
                    hwnd,
                    20,
                    &dark_mode as *const _ as *const std::ffi::c_void,
                    4,
                );
                DwmSetWindowAttribute(
                    hwnd,
                    2,
                    &nc_policy as *const _ as *const std::ffi::c_void,
                    4,
                );

                if let Ok(size) = window.outer_size() {
                    let scale_factor = window.scale_factor().unwrap_or(1.0);
                    let radius = (4.0 * scale_factor) as i32;
                    let diameter = radius;
                    let rgn = CreateRoundRectRgn(
                        0,
                        0,
                        size.width as i32,
                        size.height as i32,
                        diameter,
                        diameter,
                    );
                    SetWindowRgn(hwnd as _, rgn as _, 1);
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
extern "system" {
    fn SetWindowRgn(hwnd: *mut std::ffi::c_void, hrgn: *mut std::ffi::c_void, bRedraw: i32) -> i32;
    fn CreateRoundRectRgn(
        nLeftRect: i32,
        nTopRect: i32,
        nRightRect: i32,
        nBottomRect: i32,
        nWidthEllipse: i32,
        nHeightEllipse: i32,
    ) -> *mut std::ffi::c_void;
}

#[tauri::command]
pub(crate) async fn set_minimal_mode_tauri(
    window: tauri::WebviewWindow,
    minimal: bool,
    keyboard_aspect: Option<f64>,
    keyboard_width_in_u: Option<f64>,
    keyboard_scale: Option<f64>,
) -> Result<(), String> {
    IS_MINIMAL.store(minimal, Ordering::SeqCst);
    if let Ok(mut slot) = MINIMAL_KEYBOARD_SPEC.lock() {
        *slot = match (keyboard_aspect, keyboard_width_in_u) {
            (Some(aspect), Some(width_in_u))
                if aspect.is_finite() && width_in_u.is_finite() && aspect > 0.0 =>
            {
                Some(MinimalKeyboardSpec {
                    aspect,
                    width_in_u,
                    scale: keyboard_scale.unwrap_or(1.0),
                })
            }
            _ => None,
        };
    }
    #[cfg(target_os = "windows")]
    {
        let _ = window.set_shadow(false);
        if minimal {
            resize_to_minimal(&window);
        } else {
            resize_to_90_percent(&window);
        }
        let _ = window.center();
        set_rounded_corners(&window);
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn show_main_window(window: tauri::WebviewWindow) {
    if WINDOW_SHOWN_ONCE.swap(true, Ordering::SeqCst) {
        return;
    }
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
    let _ = window.show();
    let _ = window.set_focus();
}

#[tauri::command]
pub(crate) async fn hide_window(window: tauri::WebviewWindow) {
    let _ = window.hide();
}

#[tauri::command]
pub(crate) fn open_devtools(window: tauri::WebviewWindow) {
    window.open_devtools();
}

pub(crate) fn toggle_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        } else {
            WINDOW_SHOWN_ONCE.store(true, Ordering::SeqCst);
            if IS_MINIMAL.load(Ordering::SeqCst) {
                resize_to_minimal(&window);
            } else {
                resize_to_90_percent(&window);
            }
            let _ = window.show();
            let _ = window.set_focus();
            let _ = window.center();
            #[cfg(target_os = "windows")]
            set_rounded_corners(&window);
        }
    }
}

pub(crate) fn resize_to_minimal(window: &tauri::WebviewWindow) {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());
    if let Some(monitor) = monitor {
        let kb_spec = MINIMAL_KEYBOARD_SPEC.lock().ok().and_then(|s| *s);
        let (phys_w, phys_h) = if let Some(spec) = kb_spec {
            let work = monitor.work_area();
            compute_minimal_keyboard_physical_size(
                work.size.width,
                work.size.height,
                monitor.scale_factor(),
                spec,
            )
        } else {
            let m_size = monitor.size();
            (
                (m_size.width as f64 * 0.85) as u32,
                (m_size.height as f64 * 0.45) as u32 + 105,
            )
        };
        let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize {
            width: phys_w,
            height: phys_h,
        }));
    }
}

pub(crate) fn resize_to_90_percent(window: &tauri::WebviewWindow) {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());
    if let Some(monitor) = monitor {
        let size = monitor.size();
        let new_width = (size.width as f64 * 0.9) as u32;
        let new_height = (size.height as f64 * 0.9) as u32;
        let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize {
            width: new_width,
            height: new_height,
        }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_numpad_window_is_narrower_than_with_numpad() {
        let no_numpad = compute_minimal_keyboard_physical_size(
            1920,
            1040,
            1.0,
            MinimalKeyboardSpec {
                aspect: 2.3374,
                width_in_u: 19.1816,
                scale: 1.0,
            },
        );
        let with_numpad = compute_minimal_keyboard_physical_size(
            1920,
            1040,
            1.0,
            MinimalKeyboardSpec {
                aspect: 2.8919,
                width_in_u: 25.9918,
                scale: 1.0,
            },
        );
        assert!(no_numpad.0 < with_numpad.0);
        // Both configurations keep exact 12px margins on all four sides
        let m = 24;
        let r_no = (no_numpad.0 - m) as f64 / (no_numpad.1 - m) as f64;
        let r_yes = (with_numpad.0 - m) as f64 / (with_numpad.1 - m) as f64;
        assert!((r_no - 2.3374).abs() < 0.02);
        assert!((r_yes - 2.8919).abs() < 0.02);
    }

    #[test]
    fn respects_dpi_scale_and_monitor_bounds() {
        let (w, h) = compute_minimal_keyboard_physical_size(
            1366,
            728,
            1.25,
            MinimalKeyboardSpec {
                aspect: 2.01,
                width_in_u: 19.18,
                scale: 2.0,
            },
        );
        assert!(w <= (1366.0 * 0.92) as u32 + 2);
        assert!(h <= (728.0 * 0.88) as u32 + 2);
    }
}
