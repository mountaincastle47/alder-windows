mod charset;
mod discord_rpc;
mod mpv_engine;
mod settings_ini;
mod smi;
mod stremio_proxy;

use discord_rpc::DiscordState;
use mpv_engine::MpvEngine;
use settings_ini::AppBehaviorState;
use std::sync::{Arc, Mutex};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{DragDropEvent, Emitter, LogicalPosition, LogicalSize, Manager, WindowEvent};
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE};
use windows::Win32::UI::WindowsAndMessaging::{
    SetForegroundWindow, SetWindowPos, ShowWindow, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOMOVE,
    SWP_NOSIZE, SW_SHOW,
};

struct PipState {
    active: Mutex<bool>,
}

fn clamp_ui_scale(scale: f64) -> f64 {
    if !scale.is_finite() {
        1.0
    } else {
        scale.clamp(0.75, 2.25)
    }
}

#[tauri::command]
fn set_ui_scale(window: tauri::WebviewWindow, scale: f64) -> Result<(), String> {
    window.set_zoom(clamp_ui_scale(scale)).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_cursor_visible(window: tauri::WebviewWindow, visible: bool) -> Result<(), String> {
    window.set_cursor_visible(visible).map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_pip(window: tauri::WebviewWindow, pip: tauri::State<'_, PipState>) -> Result<bool, String> {
    let mut active = pip.active.lock().unwrap();
    let next = !*active;
    if next {
        let _ = window.set_fullscreen(false);
        let _ = window.set_decorations(false);
        let _ = window.set_always_on_top(true);
        let _ = window.set_size(LogicalSize::new(480.0, 270.0));
        if let Ok(Some(mon)) = window.current_monitor() {
            let scale = mon.scale_factor();
            let sw = mon.size().width as f64 / scale;
            let sh = mon.size().height as f64 / scale;
            let _ = window.set_position(LogicalPosition::new((sw - 504.0).max(0.0), (sh - 320.0).max(0.0)));
        }
    } else {
        let _ = window.set_always_on_top(false);
        let _ = window.set_decorations(true);
        let _ = window.set_size(LogicalSize::new(1400.0, 840.0));
        let _ = window.center();
    }
    *active = next;
    Ok(next)
}

#[tauri::command]
fn get_launch_args() -> Vec<String> {
    std::env::args().skip(1).collect()
}

#[tauri::command]
fn pick_media_file() -> Option<String> {
    rfd::FileDialog::new()
        .add_filter(
            "Media & Torrents",
            &["mkv", "mp4", "avi", "mov", "webm", "m4v", "ts", "flac", "mp3", "torrent"],
        )
        .pick_file()
        .map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
fn pick_subtitle_file() -> Option<String> {
    rfd::FileDialog::new()
        .add_filter("Subtitles", &["srt", "ass", "ssa", "vtt", "sub", "smi", "sami"])
        .pick_file()
        .map(|p| p.to_string_lossy().into_owned())
}

fn enable_dark_titlebar(hwnd_raw: isize) {
    unsafe {
        let hwnd = HWND(hwnd_raw as *mut std::ffi::c_void);
        let dark: i32 = 1;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            &dark as *const i32 as *const std::ffi::c_void,
            std::mem::size_of::<i32>() as u32,
        );
    }
}

fn bring_window_to_front(hwnd_raw: isize) {
    unsafe {
        let hwnd = HWND(hwnd_raw as *mut std::ffi::c_void);
        let _ = ShowWindow(hwnd, SW_SHOW);
        let _ = SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
        let _ = SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
        let _ = SetForegroundWindow(hwnd);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let behavior = AppBehaviorState::load();
    let initial_discord = behavior.settings.lock().unwrap().discord_rpc;
    let initial_fullscreen = behavior.settings.lock().unwrap().auto_fullscreen;

    let discord_state = DiscordState::new();
    discord_state.set_enabled(initial_discord);

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(Arc::new(MpvEngine::new()))
        .manage(discord_state)
        .manage(behavior)
        .manage(PipState {
            active: Mutex::new(false),
        })
        .invoke_handler(tauri::generate_handler![
            mpv_engine::mpv_status,
            mpv_engine::mpv_load,
            mpv_engine::mpv_stop,
            mpv_engine::mpv_command,
            mpv_engine::mpv_set_property,
            mpv_engine::mpv_get_property,
            mpv_engine::mpv_toggle_rtx_vsr,
            mpv_engine::mpv_set_dialogue_boost,
            mpv_engine::mpv_set_anime4k,
            mpv_engine::mpv_set_visual_profile,
            mpv_engine::mpv_set_audio_preset,
            mpv_engine::mpv_set_svp,
            discord_rpc::discord_set_activity,
            discord_rpc::discord_clear,
            discord_rpc::discord_set_enabled,
            stremio_proxy::http_fetch,
            stremio_proxy::check_streaming_server,
            settings_ini::get_desktop_settings,
            settings_ini::save_desktop_settings,
            settings_ini::open_portable_config,
            settings_ini::write_smart_track_prefs,
            settings_ini::set_rtx_vsr_persisted,
            set_ui_scale,
            set_cursor_visible,
            toggle_pip,
            get_launch_args,
            pick_media_file,
            pick_subtitle_file,
            smi::prepare_subtitle_file,
            smi::fetch_and_verify_subtitle,
            smi::compute_opensubtitles_hash,
        ])
        .setup(move |app| {
            let main_win = app
                .get_webview_window("main")
                .expect("main window must exist");

            let _ = main_win.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));

            if let Ok(hwnd) = main_win.hwnd() {
                let raw = hwnd.0 as isize;
                enable_dark_titlebar(raw);
                let _ = main_win.show();
                let _ = main_win.unminimize();
                let _ = main_win.set_focus();
                bring_window_to_front(raw);
                let mpv = app.state::<Arc<MpvEngine>>();
                if let Err(e) = mpv.init(raw, app.handle().clone()) {
                    eprintln!("[alder] libmpv init warning: {e}");
                } else {
                    println!("[alder] libmpv initialized with portable_config");
                }
            }

            if initial_fullscreen {
                let _ = main_win.set_fullscreen(true);
            }

            // System Tray
            let show_i = MenuItem::with_id(app, "show", "Show Alder", true, None::<&str>)?;
            let pause_i = MenuItem::with_id(app, "pause", "Play / Pause", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit Alder", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &pause_i, &quit_i])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Alder for Windows");
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _tray = tray_builder
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                        }
                    }
                    "pause" => {
                        let mpv = app.state::<Arc<MpvEngine>>().inner().clone();
                        std::thread::spawn(move || {
                            let _ = mpv.command(&["cycle", "pause"]);
                        });
                    }
                    "quit" => {
                        app.state::<Arc<MpvEngine>>().shutdown();
                        app.exit(0);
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
                        let app = tray.app_handle();
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                        }
                    }
                })
                .build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            let app = window.app_handle();
            match event {
                WindowEvent::Resized(_) => {
                    app.state::<Arc<MpvEngine>>().resize_child();
                    if let Ok(true) = window.is_minimized() {
                        let s = app.state::<AppBehaviorState>().settings.lock().unwrap().clone();
                        if s.pause_on_minimize {
                            let mpv = app.state::<Arc<MpvEngine>>().inner().clone();
                            std::thread::spawn(move || {
                                let _ = mpv.set_property("pause", "yes");
                            });
                        }
                    }
                }
                WindowEvent::Focused(focused) => {
                    if !focused {
                        let _ = window.set_cursor_visible(true);
                        let s = app.state::<AppBehaviorState>().settings.lock().unwrap().clone();
                        if s.pause_on_lost_focus {
                            let mpv = app.state::<Arc<MpvEngine>>().inner().clone();
                            std::thread::spawn(move || {
                                let _ = mpv.set_property("pause", "yes");
                            });
                        }
                    }
                }
                WindowEvent::CloseRequested { api, .. } => {
                    let _ = window.set_cursor_visible(true);
                    let s = app.state::<AppBehaviorState>().settings.lock().unwrap().clone();
                    if !s.close_on_exit {
                        api.prevent_close();
                        let _ = window.hide();
                    } else {
                        app.state::<Arc<MpvEngine>>().shutdown();
                    }
                }
                WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
                    let strs: Vec<String> = paths
                        .iter()
                        .map(|p| p.to_string_lossy().into_owned())
                        .collect();
                    let _ = app.emit("app:drop-files", strs);
                }
                _ => {}
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Alder");
}

#[cfg(test)]
mod ui_scale_tests {
    use super::clamp_ui_scale;

    #[test]
    fn clamps_ui_scale_safely() {
        assert!((clamp_ui_scale(f64::NAN) - 1.0).abs() < f64::EPSILON);
        assert!((clamp_ui_scale(0.25) - 0.75).abs() < f64::EPSILON);
        assert!((clamp_ui_scale(1.25) - 1.25).abs() < f64::EPSILON);
        assert!((clamp_ui_scale(4.0) - 2.25).abs() < f64::EPSILON);
    }
}
