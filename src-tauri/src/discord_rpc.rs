use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};
use std::sync::Mutex;

const DEFAULT_DISCORD_APP_ID: &str = "1211386097723936788";

pub struct DiscordState {
    client: Mutex<Option<DiscordIpcClient>>,
    enabled: Mutex<bool>,
}

impl DiscordState {
    pub fn new() -> Self {
        Self {
            client: Mutex::new(None),
            enabled: Mutex::new(true),
        }
    }

    fn ensure_connected(&self) -> bool {
        if !*self.enabled.lock().unwrap() {
            return false;
        }
        let mut guard = self.client.lock().unwrap();
        if guard.is_some() {
            return true;
        }
        if let Ok(mut c) = DiscordIpcClient::new(DEFAULT_DISCORD_APP_ID) {
            if c.connect().is_ok() {
                *guard = Some(c);
                return true;
            }
        }
        false
    }

    pub fn set_activity(
        &self,
        details: &str,
        state: &str,
        start_ts: Option<i64>,
        end_ts: Option<i64>,
    ) {
        if !self.ensure_connected() {
            return;
        }
        let mut guard = self.client.lock().unwrap();
        if let Some(c) = guard.as_mut() {
            let mut act = activity::Activity::new()
                .details(details)
                .state(state)
                .assets(
                    activity::Assets::new()
                        .large_image("alder")
                        .large_text("Alder for Windows"),
                );
            if let (Some(s), Some(e)) = (start_ts, end_ts) {
                act = act.timestamps(activity::Timestamps::new().start(s).end(e));
            } else if let Some(s) = start_ts {
                act = act.timestamps(activity::Timestamps::new().start(s));
            }
            if c.set_activity(act).is_err() {
                *guard = None;
            }
        }
    }

    pub fn clear(&self) {
        let mut guard = self.client.lock().unwrap();
        if let Some(c) = guard.as_mut() {
            let _ = c.clear_activity();
        }
    }

    pub fn set_enabled(&self, enabled: bool) {
        *self.enabled.lock().unwrap() = enabled;
        if !enabled {
            let mut guard = self.client.lock().unwrap();
            if let Some(mut c) = guard.take() {
                let _ = c.close();
            }
        }
    }
}

#[tauri::command]
pub fn discord_set_activity(
    discord: tauri::State<'_, DiscordState>,
    details: String,
    state: String,
    start_ts: Option<i64>,
    end_ts: Option<i64>,
) {
    discord.set_activity(&details, &state, start_ts, end_ts);
}

#[tauri::command]
pub fn discord_clear(discord: tauri::State<'_, DiscordState>) {
    discord.clear();
}

#[tauri::command]
pub fn discord_set_enabled(discord: tauri::State<'_, DiscordState>, enabled: bool) {
    discord.set_enabled(enabled);
}
