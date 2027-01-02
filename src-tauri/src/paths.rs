//! ШЛЯХИ Й ПРОВІДНИК.
//!
//! `explorer <рядок>` радо ЗАПУСКАЄ передане, якщо це програма, тож віддавати
//! цю дію вебвʼю без обмеження шляху не можна. Назовні йде лише
//! `reveal_in_project`, і межу перевіряє файлова система через `canonicalize`,
//! а не регулярка.

use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use tauri_plugin_fs::FsExt;

/// Складає безпечний аргумент для `explorer.exe`.
///
/// Тека відкривається як тека, файл лише **виділяється** (`/select,"<шлях>"`),
/// щоб дія файлу за замовчуванням (`.bat`, `.exe`, `.lnk`, `.url`) не виконувалася
/// (DESKTOP-TAURI-v11 § 3). Лапки ставляться самі: `explorer` ділить аргумент за комами,
/// а `"` у шляху Windows заборонена.
#[cfg(target_os = "windows")]
fn explorer_argument(path: &str, is_dir: bool) -> String {
    let quoted = format!("\"{}\"", path);
    if is_dir {
        quoted
    } else {
        format!("/select,{quoted}")
    }
}

/// Показати файл або теку у провіднику. Внутрішня, без перевірки межі.
///
/// Тека відкривається як тека, файл лише виділяється (`/select,`).
/// Назовні йде `reveal_in_project`, і межу перевіряє саме вона.
#[cfg(target_os = "windows")]
pub(crate) fn open_path(path: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::path::Path;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let argument = explorer_argument(path, Path::new(path).is_dir());
    let _ = Command::new("explorer")
        .raw_arg(argument)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Справжній шлях, якщо він УСЕРЕДИНІ теки застосунку, інакше — відмова.
///
/// Тек дві: `Документи/HotPaste` і та, яку людина обрала в системному вікні.
/// Другу знає область плагіна `fs`: її поповнює лише діалог, а не сторінка.
fn inside_project(app: &AppHandle, path: &str) -> Result<PathBuf, String> {
    let target = std::fs::canonicalize(path).map_err(|_| format!("немає «{}»", path))?;
    let documents = app.path().document_dir().map_err(|e| e.to_string())?;
    let in_default = std::fs::canonicalize(documents.join("HotPaste"))
        .is_ok_and(|root| target.starts_with(&root));
    let canonical_str = target.to_string_lossy();
    let plain_target = canonical_str
        .strip_prefix(r"\\?\")
        .unwrap_or(&canonical_str);
    let in_scope = app.fs_scope().is_allowed(&target) || app.fs_scope().is_allowed(plain_target);

    if in_default || in_scope {
        Ok(target)
    } else {
        Err(format!("«{}» лежить поза текою HotPaste", path))
    }
}

/// Прибрати файл або теку вкладки В КОШИК.
///
/// Відмова `no-trash` — кошика для цього диска немає (мережевий, флешка).
/// Видаляти натомість назавжди тут не можна: про це питають людину окремо.
#[tauri::command]
pub(crate) async fn move_to_trash(app: AppHandle, path: String) -> Result<(), String> {
    let target = inside_project(&app, &path)?;
    // Саму теку застосунку не видаляють — лише те, що в ній.
    let documents = app.path().document_dir().map_err(|e| e.to_string())?;
    if std::fs::canonicalize(documents.join("HotPaste")).is_ok_and(|root| root == target) {
        return Err("теку HotPaste цілком не видаляємо".into());
    }
    if !has_trash(&target) {
        return Err("no-trash".into());
    }
    // `path`, а не `target`: оболонка Windows не приймає розгорнутої форми `\\?\`.
    tauri::async_runtime::spawn_blocking(move || {
        trash::delete(path.replace('/', std::path::MAIN_SEPARATOR_STR)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Кошик Windows є лише на вбудованих дисках: на решті «видалити в кошик»
/// мовчки видаляє назавжди.
#[cfg(target_os = "windows")]
fn has_trash(target: &std::path::Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Component, Prefix};
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    const DRIVE_FIXED: u32 = 3;

    let Some(Component::Prefix(prefix)) = target.components().next() else {
        return false;
    };
    let (Prefix::Disk(letter) | Prefix::VerbatimDisk(letter)) = prefix.kind() else {
        return false;
    };
    let root = format!("{}:\\", letter as char);
    let wide: Vec<u16> = std::ffi::OsStr::new(&root)
        .encode_wide()
        .chain(Some(0))
        .collect();
    // SAFETY: рядок завершено нулем, і він живий до кінця виклику.
    unsafe { GetDriveTypeW(wide.as_ptr()) == DRIVE_FIXED }
}

#[cfg(not(target_os = "windows"))]
fn has_trash(_target: &std::path::Path) -> bool {
    true
}

/// Показати у провіднику щось УСЕРЕДИНІ теки проєкту.
///
/// Доти те саме робив фронтенд, і двома способами одразу:
/// `Command.create('explorer', [fullPath])` через плагін оболонки, а як
/// запасний — `open('file:///…')`. Обидва вимагали дозволів, ширших за
/// потребу: `shell:allow-execute` з аргументом `.+` — це «запустити explorer
/// із будь-чим», тобто запустити будь-яку програму; схема `file:` в
/// `shell:allow-open` — те саме коротшим шляхом.
///
/// Потреба ж вузька: показати теку вкладки. Тому межа тут, а не в регулярці ACL, і перевіряє її
/// файлова система: `canonicalize` розкриває `..`, без якого
/// `HotPaste\..\..\Windows\System32` пройшов би перевірку префікса.
#[tauri::command]
pub(crate) async fn reveal_in_project(app: AppHandle, path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let target = inside_project(&app, &path)?;
        let raw = target.to_string_lossy();
        let plain = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
        open_path(plain)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, path);
        Ok(())
    }
}

#[tauri::command]
pub(crate) async fn open_local_shortcuts_folder(app: AppHandle) -> Result<(), String> {
    let docs = app.path().document_dir().map_err(|e| e.to_string())?;
    let start_path = docs.join("HotPaste").join("start");
    if !start_path.exists() {
        std::fs::create_dir_all(&start_path).map_err(|e| e.to_string())?;
    }

    #[cfg(target_os = "windows")]
    {
        // Шлях тут складений НАМИ з `document_dir()`, а не прийшов із вебвʼю,
        // тож перевіряти його немає чого.
        open_path(&start_path.to_string_lossy())
    }
    #[cfg(not(target_os = "windows"))]
    Ok(())
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::explorer_argument;

    #[test]
    fn файл_тільки_виділяється_а_не_запускається() {
        assert_eq!(
            explorer_argument(r"C:\Docs\HotPaste\run-me.bat", false),
            r#"/select,"C:\Docs\HotPaste\run-me.bat""#
        );
        assert_eq!(
            explorer_argument(r"C:\Docs\HotPaste\a,b.bat", false),
            r#"/select,"C:\Docs\HotPaste\a,b.bat""#
        );
    }

    #[test]
    fn тека_відкривається_в_лапках_як_тека() {
        assert_eq!(
            explorer_argument(r"C:\Docs\HotPaste\tab,1", true),
            r#""C:\Docs\HotPaste\tab,1""#
        );
    }
}
