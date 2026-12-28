//! What only makes sense with a desktop around the window: one running copy,
//! the tray icon, closing to it, and starting with the computer.
//!
//! The page decides, this carries it out. The settings live in the page's own
//! database, so it reports them here (`configure_shell`) as soon as they are
//! read, and until then closing the window simply closes the app.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Emitter, Manager, Window, WindowEvent, Wry};
#[cfg(not(target_os = "linux"))]
use tauri_plugin_autostart::ManagerExt;

/// Passed by the login item, so the app opens in the tray and not in your face.
pub const AUTOSTARTED: &str = "--autostarted";

/// How long the page gets to save before the app quits regardless.
const QUIT_PATIENCE: Duration = Duration::from_secs(3);

/// The tray menu, kept to translate it once the page knows the language.
struct Tray {
    open: MenuItem<Wry>,
    quit: MenuItem<Wry>,
}

#[derive(Default)]
struct Shell {
    /// Closing the window leaves the app in the tray.
    keep_in_tray: AtomicBool,
    /// That has not been explained yet: the page does so before the window goes.
    explain_first: AtomicBool,
    quitting: AtomicBool,
}

pub fn setup(app: &mut App) -> tauri::Result<()> {
    app.manage(Shell::default());
    let tray = tray_supported() && add_tray(app.handle()).is_ok();
    let updated =
        show_marker(app.handle()).is_some_and(|marker| std::fs::remove_file(marker).is_ok());
    // The window starts hidden (tauri.conf.json), so that a start with the
    // computer never flashes it. Without a tray there would be no way back to it.
    if updated || !tray || !started_with_computer() {
        reveal(app.handle());
    }
    Ok(())
}

/// Left behind by `show_next_start`.
fn show_marker(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join("show-window"))
}

/// An update restarts the app with the arguments it had. If those were the
/// login item's, the new version would come back in the tray, seemingly gone.
#[tauri::command]
pub fn show_next_start(app: AppHandle) {
    if let Some(marker) = show_marker(&app) {
        let _ = std::fs::write(marker, "");
    }
}

fn started_with_computer() -> bool {
    #[cfg(windows)]
    if crate::install_kind() == "store" {
        return store::started_with_computer();
    }
    std::env::args().any(|arg| arg == AUTOSTARTED)
}

/// The tray library is loaded at run time and a missing one aborts the app, so
/// it is looked for first. Minimal Linux desktops do not all have it.
fn tray_supported() -> bool {
    #[cfg(target_os = "linux")]
    {
        // The names libappindicator-sys tries; the bare ones are for AppImages.
        [
            "libayatana-appindicator3.so.1",
            "libappindicator3.so.1",
            "libayatana-appindicator3.so",
            "libappindicator3.so",
        ]
        .iter()
        // Safe: these are plain GTK libraries, which run no code of ours on loading.
        .any(|name| unsafe { libloading::Library::new(name) }.is_ok())
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

fn add_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Noter", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Noter")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => reveal(app),
            "quit" => request_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                reveal(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    app.manage(Tray { open, quit });
    Ok(())
}

/// Brings the window back from wherever it is: the tray, minimised, behind others.
pub fn reveal(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Another copy was started - from its shortcut, or by clicking a notification.
/// This one takes over, unless that was the login item.
pub fn on_second_instance(app: &AppHandle, args: &[String]) {
    if !args.iter().any(|arg| arg == AUTOSTARTED) {
        reveal(app);
    }
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    let WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    let app = window.app_handle();
    let shell = app.state::<Shell>();
    if shell.quitting.load(Ordering::SeqCst) {
        return;
    }
    api.prevent_close();
    if !shell.keep_in_tray.load(Ordering::SeqCst) {
        request_quit(app);
    } else if shell.explain_first.swap(false, Ordering::SeqCst) {
        // Once: whatever the page does with it, closing again closes.
        let _ = app.emit("noter://explain-tray", ());
    } else {
        hide(app);
    }
}

/// Out of sight, still running. The page saves, locks the vault and stops
/// whatever is ringing: nobody is left with a noise and no window to stop it.
fn hide(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    let _ = app.emit("noter://hidden", ());
}

/// Asks the page to save and quit (`quit_now`), and quits anyway if it does not answer.
fn request_quit(app: &AppHandle) {
    if app.state::<Shell>().quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    let _ = app.emit("noter://quit", ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_PATIENCE);
        app.exit(0);
    });
}

/// Whether something draws the tray. On Linux that is up to the desktop, and
/// GNOME needs an extension for it: closing to a tray nobody can see would
/// lose the app.
fn tray_visible() -> bool {
    #[cfg(target_os = "linux")]
    {
        let shown = || -> zbus::Result<bool> {
            let bus = zbus::blocking::Connection::session()?;
            let name = "org.kde.StatusNotifierWatcher";
            let bus_name = "org.freedesktop.DBus";
            let path = "/org/freedesktop/DBus";
            bus.call_method(Some(bus_name), path, Some(bus_name), "NameHasOwner", &name)?
                .body()
                .deserialize()
        };
        shown().unwrap_or(false)
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

/// Takes the page's settings and language. Returns whether there is a tray to
/// close to.
#[tauri::command(async)]
pub fn configure_shell(
    app: AppHandle,
    keep_in_tray: bool,
    explain_first: bool,
    open_label: String,
    quit_label: String,
) -> bool {
    let tray = app.try_state::<Tray>();
    if let Some(tray) = &tray {
        let _ = tray.open.set_text(open_label);
        let _ = tray.quit.set_text(quit_label);
    }
    let usable = tray.is_some() && tray_visible();
    let shell = app.state::<Shell>();
    shell.explain_first.store(explain_first, Ordering::SeqCst);
    shell
        .keep_in_tray
        .store(keep_in_tray && usable, Ordering::SeqCst);
    usable
}

#[tauri::command]
pub fn hide_to_tray(app: AppHandle) {
    hide(&app);
}

#[tauri::command]
pub fn quit_now(app: AppHandle) {
    app.exit(0);
}

/// An alarm is ringing: its window has to be within reach to stop it. A hidden
/// one is shown; one that is merely behind others only asks for attention.
#[tauri::command]
pub fn reveal_for_alarm(app: AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if !window.is_visible().unwrap_or(true) {
            let _ = window.show();
        }
        let _ = window.request_user_attention(Some(tauri::UserAttentionType::Critical));
    }
}

/// Reads whether the app starts with the computer - `on`, `off`, or `blocked`
/// when Windows or its user turned it off elsewhere, which no app may undo -
/// after changing it if `enable` is given.
#[tauri::command(async)]
pub fn autostart(app: AppHandle, enable: Option<bool>) -> Result<&'static str, String> {
    #[cfg(windows)]
    if crate::install_kind() == "store" {
        return store::autostart(enable).map_err(|error| error.to_string());
    }
    #[cfg(target_os = "linux")]
    let on = linux::autostart(&app, enable).map_err(|error| error.to_string())?;
    #[cfg(not(target_os = "linux"))]
    let on = {
        let login = app.autolaunch();
        match enable {
            Some(true) => login.enable().map_err(|error| error.to_string())?,
            // Turning off what is already off is an error on some systems.
            Some(false) if login.is_enabled().unwrap_or(true) => {
                login.disable().map_err(|error| error.to_string())?
            }
            _ => {}
        }
        login.is_enabled().map_err(|error| error.to_string())?
    };
    Ok(if on { "on" } else { "off" })
}

/// The login item on Linux: a desktop entry in the user's autostart folder. The
/// plugin the other systems use writes the path bare, and a desktop skips an
/// entry it cannot make sense of - an AppImage kept in "My apps" never started.
#[cfg(target_os = "linux")]
mod linux {
    use std::path::{Path, PathBuf};
    use std::{env, fs, io};

    use tauri::{AppHandle, Manager};

    pub fn autostart(app: &AppHandle, enable: Option<bool>) -> io::Result<bool> {
        let name = &app.package_info().name;
        let config = app.path().config_dir().map_err(io::Error::other)?;
        let file = config.join("autostart").join(format!("{name}.desktop"));
        match enable {
            // An AppImage runs from a mount that is gone by the next login: what
            // has to start is the file itself.
            Some(true) => match app.env().appimage {
                Some(image) => write(&file, name, &PathBuf::from(image))?,
                None => write(&file, name, &env::current_exe()?)?,
            },
            Some(false) if file.exists() => fs::remove_file(&file)?,
            _ => {}
        }
        Ok(file.exists())
    }

    fn write(file: &Path, name: &str, program: &Path) -> io::Result<()> {
        if let Some(folder) = file.parent() {
            fs::create_dir_all(folder)?;
        }
        fs::write(file, entry(name, &program.display().to_string()))
    }

    fn entry(name: &str, program: &str) -> String {
        format!(
            "[Desktop Entry]\nType=Application\nVersion=1.0\nName={name}\nExec={} {}\n\
             StartupNotify=false\nTerminal=false\n",
            quote(program),
            super::AUTOSTARTED
        )
    }

    /// Quotes one argument of `Exec`. Three rules of the format stack up: these
    /// characters are escaped inside the quotes, a backslash is doubled once
    /// more because the whole value is a string, and "%" starts a field code.
    fn quote(argument: &str) -> String {
        let mut quoted = String::from("\"");
        for character in argument.chars() {
            match character {
                '\\' => quoted.push_str(r"\\\\"),
                '"' | '`' | '$' => {
                    quoted.push_str(r"\\");
                    quoted.push(character);
                }
                '%' => quoted.push_str("%%"),
                _ => quoted.push(character),
            }
        }
        quoted.push('"');
        quoted
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn quotes_the_program_in_the_login_item() {
            let entry = entry("Noter", "/home/ana/My apps/Noter.AppImage");
            assert!(entry.contains("\nExec=\"/home/ana/My apps/Noter.AppImage\" --autostarted\n"));
        }

        #[test]
        fn escapes_what_the_format_gives_a_meaning_to() {
            assert_eq!(quote("/a$b"), r#""/a\\$b""#);
            assert_eq!(quote("/a`b"), r#""/a\\`b""#);
            assert_eq!(quote("/a\"b"), r#""/a\\"b""#);
            assert_eq!(quote("/a\\b"), r#""/a\\\\b""#);
            assert_eq!(quote("/100%"), r#""/100%%""#);
        }

        #[test]
        fn makes_the_folder_when_there_is_none() {
            let home = env::temp_dir().join(format!("noter-autostart-{}", std::process::id()));
            let file = home.join("config").join("autostart").join("Noter.desktop");
            write(&file, "Noter", Path::new("/opt/noter")).unwrap();
            assert!(file.exists());
            fs::remove_dir_all(home).unwrap();
        }
    }
}

/// The Microsoft Store package. What it writes to the registry stays inside
/// the package where Windows never looks, so starting with the computer goes
/// through the startup task declared in windows/msix/AppxManifest.xml.tmpl.
#[cfg(windows)]
mod store {
    use windows::core::{h, Result};
    use windows::ApplicationModel::Activation::ActivationKind;
    use windows::ApplicationModel::{AppInstance, StartupTask, StartupTaskState};

    pub fn autostart(enable: Option<bool>) -> Result<&'static str> {
        let task = StartupTask::GetAsync(h!("NoterStartup"))?.join()?;
        match enable {
            Some(true) => {
                task.RequestEnableAsync()?.join()?;
            }
            Some(false) => task.Disable()?,
            None => {}
        }
        Ok(match task.State()? {
            StartupTaskState::Enabled | StartupTaskState::EnabledByPolicy => "on",
            StartupTaskState::Disabled => "off",
            _ => "blocked",
        })
    }

    pub fn started_with_computer() -> bool {
        AppInstance::GetActivatedEventArgs()
            .and_then(|args| args.Kind())
            .is_ok_and(|kind| kind == ActivationKind::StartupTask)
    }
}
