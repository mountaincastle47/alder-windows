use crate::mpv_engine::resolve_portable_config;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopBehaviorSettings {
    pub close_on_exit: bool,
    pub use_dark_theme: bool,
    pub pause_on_minimize: bool,
    pub pause_on_lost_focus: bool,
    pub auto_fullscreen: bool,
    pub discord_rpc: bool,
}

impl Default for DesktopBehaviorSettings {
    fn default() -> Self {
        Self {
            close_on_exit: true,
            use_dark_theme: true,
            pause_on_minimize: false,
            pause_on_lost_focus: false,
            auto_fullscreen: false,
            discord_rpc: true,
        }
    }
}

pub struct AppBehaviorState {
    pub settings: Mutex<DesktopBehaviorSettings>,
}

impl AppBehaviorState {
    pub fn load() -> Self {
        let path = ini_path();
        let mut s = DesktopBehaviorSettings::default();
        if let Ok(content) = fs::read_to_string(&path) {
            for line in content.lines() {
                let line = line.trim();
                if line.is_empty() || line.starts_with('[') || line.starts_with('#') || line.starts_with(';') {
                    continue;
                }
                if let Some((k, v)) = line.split_once('=') {
                    let key = k.trim();
                    let val = v.trim().eq_ignore_ascii_case("true") || v.trim() == "1";
                    match key {
                        "CloseOnExit" => s.close_on_exit = val,
                        "UseDarkTheme" => s.use_dark_theme = val,
                        "PauseOnMinimize" => s.pause_on_minimize = val,
                        "PauseOnLostFocus" => s.pause_on_lost_focus = val,
                        "AutoFullscreen" => s.auto_fullscreen = val,
                        "DiscordRPC" => s.discord_rpc = val,
                        _ => {}
                    }
                }
            }
        }
        Self {
            settings: Mutex::new(s),
        }
    }

    pub fn save(&self, s: DesktopBehaviorSettings) -> Result<(), String> {
        let path = ini_path();
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let existing = fs::read_to_string(&path).unwrap_or_default();
        let mut lines: Vec<String> = if existing.is_empty() {
            vec!["[Settings]".to_string()]
        } else {
            existing.lines().map(|l| l.to_string()).collect()
        };

        let pairs = [
            ("CloseOnExit", s.close_on_exit),
            ("UseDarkTheme", s.use_dark_theme),
            ("PauseOnMinimize", s.pause_on_minimize),
            ("PauseOnLostFocus", s.pause_on_lost_focus),
            ("AutoFullscreen", s.auto_fullscreen),
            ("DiscordRPC", s.discord_rpc),
        ];

        for (k, v) in pairs {
            let entry = format!("{k}={}", if v { "true" } else { "false" });
            if let Some(pos) = lines.iter().position(|l| l.trim_start().starts_with(&format!("{k}="))) {
                lines[pos] = entry;
            } else {
                lines.push(entry);
            }
        }

        fs::write(&path, lines.join("\r\n") + "\r\n").map_err(|e| e.to_string())?;
        *self.settings.lock().unwrap() = s;
        Ok(())
    }
}

fn ini_path() -> PathBuf {
    resolve_portable_config().join("stremio-settings.ini")
}

#[tauri::command]
pub fn get_desktop_settings(state: tauri::State<'_, AppBehaviorState>) -> DesktopBehaviorSettings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
pub fn save_desktop_settings(
    state: tauri::State<'_, AppBehaviorState>,
    settings: DesktopBehaviorSettings,
) -> Result<(), String> {
    state.save(settings)
}

#[tauri::command]
pub fn open_portable_config() -> Result<(), String> {
    let dir = resolve_portable_config();
    let _ = fs::create_dir_all(&dir);
    std::process::Command::new("explorer")
        .arg(dir)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn write_smart_track_prefs(
    audio_langs: String,
    sub_langs: String,
    reject_sub_words: String,
    prefer_original_audio: Option<bool>,
) -> Result<(), String> {
    let path = resolve_portable_config()
        .join("script-opts")
        .join("smart_track_selector.conf");
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let existing = fs::read_to_string(&path).unwrap_or_default();
    let mut lines: Vec<String> = existing.lines().map(|l| l.to_string()).collect();

    let mut updates = vec![
        ("audio_preferred_langs", audio_langs),
        ("sub_preferred_langs", sub_langs),
        ("sub_reject_keywords", reject_sub_words),
    ];
    if let Some(orig) = prefer_original_audio {
        updates.push(("match_audio_to_video", if orig { "yes".into() } else { "no".into() }));
    }
    for (k, v) in updates {
        let line = format!("{k}={v}");
        if let Some(pos) = lines.iter().position(|l| l.trim_start().starts_with(&format!("{k}="))) {
            lines[pos] = line;
        } else {
            lines.push(line);
        }
    }
    fs::write(&path, lines.join("\n") + "\n").map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_rtx_vsr_persisted(enabled: bool) -> Result<(), String> {
    let dir = resolve_portable_config();
    let _ = fs::create_dir_all(&dir);
    let path = dir.join("rtx_vsr_state.txt");
    fs::write(&path, if enabled { "1" } else { "0" }).map_err(|e| e.to_string())
}
