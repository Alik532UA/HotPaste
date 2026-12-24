//! ПЕРЕХОПЛЕННЯ ГАРЯЧОЇ КЛАВІШИ — окремим ПРОЦЕСОМ, а не потоком.
//!
//! Низькорівневий гак клавіатури (`WH_KEYBOARD_LL`) Windows знімає мовчки,
//! якщо обробник не встиг відповісти за відведений час. У процесі, який ще й
//! малює вікно, це трапляється від будь-якого затину — і гаряча клавіша
//! перестає працювати без жодного повідомлення. Тому гак живе у власному
//! процесі (`--hook-worker`), а спілкується він через `stdout`: перше слово —
//! `READY` або `FAILED`, далі `TOGGLE` на кожне натискання.

use crate::state::{APP_HANDLE, CREATE_NO_WINDOW, HOOK_CHILD};
// Перезапуск гака показує вікно тим самим шляхом, що й трей і клавіша.
use crate::window::toggle_window;
use std::io::{BufRead, BufReader, Write};
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;
use windows_sys::Win32::Foundation::LPARAM;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::*;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

#[cfg(target_os = "windows")]
pub(crate) fn kill_hook_worker() {
    if let Ok(mut lock) = HOOK_CHILD.lock() {
        if let Some(mut child) = lock.take() {
            let _ = child.kill();
        }
    }
}

pub(crate) static WIN_PRESSED: AtomicBool = AtomicBool::new(false);

pub(crate) static OTHER_KEY_PRESSED: AtomicBool = AtomicBool::new(false);

/// Перше слово гака, який стоїть.
const HOOK_READY: &str = "READY";

/// Клавіша виклику разом із модифікаторами, які мусять бути затиснуті.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HotkeyTarget {
    vk: u32,
    ctrl: bool,
    alt: bool,
    shift: bool,
}

impl HotkeyTarget {
    /// `None` — це звичайний запуск застосунку, а не гак.
    pub fn from_args(args: &[String]) -> Option<Self> {
        let position = args.iter().position(|arg| arg == "--hook-worker")?;
        let has = |flag: &str| args.iter().any(|arg| arg == flag);
        Some(Self {
            vk: args
                .get(position + 1)
                .and_then(|code| code.parse().ok())
                .unwrap_or(VK_LWIN as u32),
            ctrl: has("--use-ctrl"),
            alt: has("--use-alt"),
            shift: has("--use-shift"),
        })
    }

    fn to_args(self) -> Vec<String> {
        let mut args = vec!["--hook-worker".to_string(), self.vk.to_string()];
        for (used, flag) in [
            (self.ctrl, "--use-ctrl"),
            (self.alt, "--use-alt"),
            (self.shift, "--use-shift"),
        ] {
            if used {
                args.push(flag.to_string());
            }
        }
        args
    }

    /// Збіг точний: «F4» не сміє забрати в людини Alt+F4.
    fn matches(self, vk: u32, ctrl: bool, alt: bool, shift: bool, win: bool) -> bool {
        vk == self.vk && ctrl == self.ctrl && alt == self.alt && shift == self.shift && !win
    }
}

static TARGET: OnceLock<HotkeyTarget> = OnceLock::new();

/// Чи клавіша затиснута просто зараз.
unsafe fn is_down(vk: VIRTUAL_KEY) -> bool {
    GetAsyncKeyState(vk as i32) < 0
}

pub fn run_hook_worker(target: HotkeyTarget) {
    let _ = TARGET.set(target);

    unsafe {
        let hook = SetWindowsHookExW(
            WH_KEYBOARD_LL,
            Some(low_level_keyboard_proc_worker),
            std::ptr::null_mut(),
            0,
        );
        println!("{}", if hook.is_null() { "FAILED" } else { HOOK_READY });
        let _ = std::io::stdout().flush();
        if hook.is_null() {
            return;
        }
        let mut msg = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) != 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        UnhookWindowsHookEx(hook);
    }
}

/*
 * `collapsible_match` вимкнено на всю функцію: clippy пропонує перетворити
 * зовнішній `if` на СТОРОЖ гілки match (`WM_KEYUP | WM_SYSKEYUP if …`).
 * Це змішало б дві різні речі — «яка це подія» й «чи вона наша», — і
 * зробило б непомітним те, що всередині ще й МІНЯЄТЬСЯ стан (`swap`).
 * Обробник гака читають тоді, коли гаряча клавіша перестала працювати;
 * розкладка «подія → умова → дія» тут коштує дорожче за стислість.
 */
#[allow(clippy::collapsible_match)]
pub(crate) unsafe extern "system" fn low_level_keyboard_proc_worker(
    n_code: i32,
    w_param: usize,
    l_param: LPARAM,
) -> isize {
    if n_code == HC_ACTION as i32 {
        let kb_data = *(l_param as *const KBDLLHOOKSTRUCT);
        let vk_code = kb_data.vkCode;

        if (kb_data.flags & 0x10) != 0 {
            return CallNextHookEx(std::ptr::null_mut(), n_code, w_param, l_param);
        }

        let Some(target) = TARGET.get() else {
            return CallNextHookEx(std::ptr::null_mut(), n_code, w_param, l_param);
        };
        let wants_win = target.vk == VK_LWIN as u32;
        let is_win = vk_code == VK_LWIN as u32 || vk_code == VK_RWIN as u32;

        match w_param as u32 {
            WM_KEYDOWN | WM_SYSKEYDOWN => {
                if is_win && wants_win {
                    WIN_PRESSED.store(true, Ordering::SeqCst);
                    OTHER_KEY_PRESSED.store(false, Ordering::SeqCst);
                } else if target.matches(
                    vk_code,
                    is_down(VK_CONTROL),
                    (kb_data.flags & LLKHF_ALTDOWN) != 0,
                    is_down(VK_SHIFT),
                    is_down(VK_LWIN) || is_down(VK_RWIN),
                ) {
                    println!("TOGGLE");
                    let _ = std::io::stdout().flush();
                    return 1;
                } else if WIN_PRESSED.load(Ordering::SeqCst) {
                    OTHER_KEY_PRESSED.store(true, Ordering::SeqCst);
                }
            }
            WM_KEYUP | WM_SYSKEYUP => {
                /*
                 * Два УМОВИ, а не одна, і згортати їх не варто попри пораду
                 * clippy. Зовнішня відповідає на «чи це взагалі наш випадок»
                 * (клавіша Win), внутрішня — на «чи це було
                 * коротке натискання без інших клавіш». Злите в одне, це стає
                 * рядком із п'яти умов, у якому не видно, що перша половина
                 * лише відсіює чужі події, а друга ще й МІНЯЄ стан
                 * (`swap` вище виконується тільки після першої перевірки).
                 */
                if is_win && wants_win {
                    let was_pressed = WIN_PRESSED.swap(false, Ordering::SeqCst);
                    let other_pressed = OTHER_KEY_PRESSED.load(Ordering::SeqCst);

                    if was_pressed && !other_pressed {
                        keybd_event(0xFF, 0, 0, 0);
                        keybd_event(0xFF, 0, KEYEVENTF_KEYUP, 0);
                        println!("TOGGLE");
                        let _ = std::io::stdout().flush();
                        keybd_event(vk_code as u8, 0, KEYEVENTF_KEYUP, 0);
                        return 1;
                    }
                }
            }
            _ => {}
        }
    }
    CallNextHookEx(std::ptr::null_mut(), n_code, w_param, l_param)
}

/// Скільки чекати від нового гака слова, що він стоїть.
const HOOK_READY_TIMEOUT: Duration = Duration::from_secs(5);

/// Запускає гак із новою клавішею й лише ТОДІ прибирає старий.
///
/// Порядок саме такий, бо новий може й не стати. Якби старий гинув першим,
/// невдача лишала б людину без жодної клавіші виклику.
fn replace_hook_worker(target: HotkeyTarget) -> Result<(), String> {
    if target.vk == 0 {
        return Err("невідома клавіша".into());
    }
    let current_exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut child = Command::new(current_exe)
        .args(target.to_args())
        .stdout(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| e.to_string())?;
    let stdout = child.stdout.take().ok_or("гак без stdout")?;

    let (sender, first_line) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut lines = BufReader::new(stdout).lines().map_while(Result::ok);
        let _ = sender.send(lines.next().unwrap_or_default());
        for content in lines {
            if content.trim() == "TOGGLE" {
                if let Some(handle) = APP_HANDLE.get() {
                    toggle_window(handle);
                }
            }
        }
    });

    let answer = first_line.recv_timeout(HOOK_READY_TIMEOUT);
    if answer.as_deref().map(str::trim) != Ok(HOOK_READY) {
        let _ = child.kill();
        let _ = child.wait();
        return Err("Windows не дала поставити гак клавіатури".into());
    }

    let mut lock = HOOK_CHILD.lock().map_err(|e| e.to_string())?;
    if let Some(mut old) = lock.replace(child) {
        let _ = old.kill();
        let _ = old.wait();
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn restart_hook_worker_tauri(
    vk_code: u32,
    use_ctrl: bool,
    use_alt: bool,
    use_shift: bool,
) -> Result<(), String> {
    let target = HotkeyTarget {
        vk: vk_code,
        ctrl: use_ctrl,
        alt: use_alt,
        shift: use_shift,
    };
    // Чекання на відповідь гака — не для потоку, що обслуговує інші команди.
    tauri::async_runtime::spawn_blocking(move || replace_hook_worker(target))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|arg| arg.to_string()).collect()
    }

    #[test]
    fn клавіша_переживає_дорогу_до_процесу() {
        for bits in 0..8 {
            let target = HotkeyTarget {
                vk: 0x51,
                ctrl: bits & 1 != 0,
                alt: bits & 2 != 0,
                shift: bits & 4 != 0,
            };
            assert_eq!(HotkeyTarget::from_args(&target.to_args()), Some(target));
        }
    }

    #[test]
    fn без_клавіші_це_win() {
        let target = HotkeyTarget::from_args(&args(&["HotPaste.exe", "--hook-worker"]));
        assert_eq!(target.map(|t| t.vk), Some(VK_LWIN as u32));
        assert_eq!(HotkeyTarget::from_args(&args(&["HotPaste.exe"])), None);
    }

    #[test]
    fn модифікатори_мусять_збігтися_точно() {
        let target = HotkeyTarget {
            vk: 0x51,
            ctrl: true,
            alt: true,
            shift: false,
        };
        assert!(target.matches(0x51, true, true, false, false));
        assert!(!target.matches(0x51, true, false, false, false));
        assert!(!target.matches(0x51, true, true, true, false));
        assert!(!target.matches(0x51, true, true, false, true));
        assert!(!target.matches(0x52, true, true, false, false));
    }

    #[test]
    fn сама_клавіша_не_забирає_комбінацій_з_нею() {
        let f4 = HotkeyTarget {
            vk: 0x73,
            ctrl: false,
            alt: false,
            shift: false,
        };
        assert!(f4.matches(0x73, false, false, false, false));
        assert!(!f4.matches(0x73, false, true, false, false));
    }

    #[test]
    fn невідома_клавіша_не_чіпає_старої() {
        let nothing = HotkeyTarget {
            vk: 0,
            ctrl: false,
            alt: false,
            shift: false,
        };
        assert!(replace_hook_worker(nothing).is_err());
    }
}
