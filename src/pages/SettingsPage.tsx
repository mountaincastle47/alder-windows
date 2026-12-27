import React, { useEffect, useState } from "react";
import { FolderOpen, Trash2 } from "lucide-react";
import { LanguageDropdown } from "../components/LanguageDropdown";
import { MetadataLanguageDropdown } from "../components/MetadataLanguageDropdown";
import { verifyMdblistApiKey, verifyRpdbApiKey, verifyTmdbApiKey } from "../services/metadata";
import { desktopApi, mpvApi, type DesktopBehaviorSettings, type MpvStatus } from "../services/mpv";
import { deleteProfile, normalizeUiScale, UI_SCALE_OPTIONS } from "../services/profiles";
import { checkForUpdate, CURRENT_VERSION, type UpdateCheckResult } from "../services/updater";
import type {
  Anime4KPreset,
  AudioPreset,
  AutoSkipMode,
  Profile,
  ProfileSettings,
  RatingsDisplay,
  StreamPreference,
  StreamSortOrder,
  VisualProfile,
} from "../services/types";

interface Props {
  profile: Profile;
  rtxVsrActive: boolean;
  onUpdateSettings: (patch: Partial<ProfileSettings>) => void;
  onUpdateProfile: (next: Profile) => void;
  onProfileDeleted: () => void;
}

export const SettingsPage: React.FC<Props> = ({
  profile,
  rtxVsrActive,
  onUpdateSettings,
  onUpdateProfile,
  onProfileDeleted,
}) => {
  const [tab, setTab] = useState<"playback" | "video" | "appearance" | "desktop">("playback");
  const [desktop, setDesktop] = useState<DesktopBehaviorSettings>({
    closeOnExit: true,
    useDarkTheme: true,
    pauseOnMinimize: false,
    pauseOnLostFocus: false,
    autoFullscreen: false,
    discordRpc: true,
  });
  const [mpvStat, setMpvStat] = useState<MpvStatus | null>(null);
  const [serverOk, setServerOk] = useState<boolean | null>(null);

  const [tmdbDraft, setTmdbDraft] = useState(profile.settings.tmdbApiKey);
  const [mdblistDraft, setMdblistDraft] = useState(profile.settings.mdblistApiKey);
  const [rpdbDraft, setRpdbDraft] = useState(profile.settings.rpdbApiKey || "");
  const [tmdbMsg, setTmdbMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [mdblistMsg, setMdblistMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [rpdbMsg, setRpdbMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [verifyingTmdb, setVerifyingTmdb] = useState(false);
  const [verifyingMdblist, setVerifyingMdblist] = useState(false);
  const [verifyingRpdb, setVerifyingRpdb] = useState(false);

  const [nameDraft, setNameDraft] = useState(profile.name);
  const [nameSaved, setNameSaved] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateErr, setUpdateErr] = useState<string | null>(null);

  useEffect(() => {
    setTmdbDraft(profile.settings.tmdbApiKey);
    setMdblistDraft(profile.settings.mdblistApiKey);
    setRpdbDraft(profile.settings.rpdbApiKey || "");
    setNameDraft(profile.name);
  }, [profile.id, profile.name, profile.settings.tmdbApiKey, profile.settings.mdblistApiKey, profile.settings.rpdbApiKey]);

  useEffect(() => {
    desktopApi.getDesktopSettings().then(setDesktop);
    mpvApi.status().then(setMpvStat);
    desktopApi
      .checkStreamingServer(profile.settings.streamingServerUrl)
      .then((r) => setServerOk(r.running));
  }, [profile.settings.streamingServerUrl]);

  const updateDesktop = (patch: Partial<DesktopBehaviorSettings>) => {
    const next = { ...desktop, ...patch };
    setDesktop(next);
    desktopApi.saveDesktopSettings(next);
    if ("discordRpc" in patch) {
      desktopApi.setDiscordEnabled(next.discordRpc);
    }
  };

  const s = profile.settings;

  return (
    <div className="page-pad">
      <h1 className="page-heading">Settings</h1>

      <div
        className="settings-tabs"
        role="tablist"
        onKeyDown={(e) => {
          const order: Array<"playback" | "video" | "appearance" | "desktop"> = [
            "playback",
            "video",
            "appearance",
            "desktop",
          ];
          const curIdx = order.indexOf(tab);
          let nextIdx = -1;
          if (e.key === "ArrowRight") nextIdx = (curIdx + 1) % order.length;
          else if (e.key === "ArrowLeft") nextIdx = (curIdx - 1 + order.length) % order.length;
          else if (e.key === "Home") nextIdx = 0;
          else if (e.key === "End") nextIdx = order.length - 1;
          if (nextIdx >= 0) {
            e.preventDefault();
            setTab(order[nextIdx]);
            const btns = e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
            btns[nextIdx]?.focus();
          }
        }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "playback"}
          className={`tab-btn ${tab === "playback" ? "active" : ""}`}
          onClick={() => setTab("playback")}
        >
          Playback &amp; Streams
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "video"}
          className={`tab-btn ${tab === "video" ? "active" : ""}`}
          onClick={() => setTab("video")}
        >
          Video &amp; RTX VSR
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "appearance"}
          className={`tab-btn ${tab === "appearance" ? "active" : ""}`}
          onClick={() => setTab("appearance")}
        >
          Appearance &amp; Metadata
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "desktop"}
          className={`tab-btn ${tab === "desktop" ? "active" : ""}`}
          onClick={() => setTab("desktop")}
        >
          Desktop &amp; System
        </button>
      </div>

      {tab === "playback" && (
        <div className="settings-section">
          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Stream Preference</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Alder ranks sources using plain words (no release jargon needed)
              </div>
            </div>
            <select
              className="select-field"
              value={s.streamPreference}
              onChange={(e) => onUpdateSettings({ streamPreference: e.target.value as StreamPreference })}
            >
              <option value="best_picture">Best picture</option>
              <option value="balanced">Balanced</option>
              <option value="fast_start">Fast start</option>
            </select>
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Stream Picking Order</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Always prioritizes accurate title/episode &amp; cached debrid first, then sorts by your chosen order
              </div>
            </div>
            <select
              className="select-field"
              value={s.streamSortOrder ?? "quality_size"}
              onChange={(e) => onUpdateSettings({ streamSortOrder: e.target.value as StreamSortOrder })}
            >
              <option value="quality_size">Cached → Highest Quality → Largest Size</option>
              <option value="size_quality">Cached → Largest Size → Highest Quality</option>
              <option value="quality_smallest">Cached → Highest Quality → Smallest Size</option>
              <option value="addon_order">Cached → Add-on Order</option>
            </select>
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Press Play, It Plays (Auto-Play &amp; Failover)</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Starts best match immediately and fails over to the next stream at the same second if one stalls
              </div>
            </div>
            <input
              type="checkbox"
              checked={s.autoPlayBest}
              onChange={(e) => onUpdateSettings({ autoPlayBest: e.target.checked })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Auto-Switch Stream on Heavy Buffering</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Automatically switch to the next stream after 3 rebuffers within 45 seconds
              </div>
            </div>
            <input
              type="checkbox"
              checked={s.autoSwitchOnBuffer !== false}
              onChange={(e) => onUpdateSettings({ autoSwitchOnBuffer: e.target.checked })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Disable P2P / Torrent Streaming</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Only show and play direct HTTP / Debrid streams (never connects to torrent peers)
              </div>
            </div>
            <input
              type="checkbox"
              checked={s.disableP2P}
              onChange={(e) => onUpdateSettings({ disableP2P: e.target.checked })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Dialogue Boost</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Lifts center speech (+4.5 dB) and tames explosions (-6 dB LFE)
              </div>
            </div>
            <input
              type="checkbox"
              checked={s.dialogueBoost}
              onChange={(e) => {
                onUpdateSettings({ dialogueBoost: e.target.checked });
                mpvApi.setDialogueBoost(e.target.checked, 2);
              }}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Hi-Fi Audio Preset</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Context-aware audio tuning from Stremio-Kai
              </div>
            </div>
            <select
              className="select-field"
              value={s.audioPreset}
              onChange={(e) => {
                const v = e.target.value as AudioPreset;
                onUpdateSettings({ audioPreset: v });
                mpvApi.setAudioPreset(v);
              }}
            >
              <option value="default">Standard</option>
              <option value="cinema">Cinema</option>
              <option value="night">Night Mode</option>
            </select>
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Preferred Audio Languages</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Select one or more audio languages in priority order
              </div>
            </div>
            <LanguageDropdown
              value={s.audioLangs}
              onChange={(csv) => {
                onUpdateSettings({ audioLangs: csv });
                mpvApi.setProperty("alang", csv);
                desktopApi.writeSmartTrackPrefs(
                  csv,
                  s.subLangs,
                  s.rejectSubWords,
                  (s.audioDubPreference ?? "original") === "original"
                );
              }}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Audio Dubbing Preference</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Automatically pick original language (Korean, French, Spanish, Japanese, etc.) or your preferred dub
              </div>
            </div>
            <select
              className="select-field"
              value={s.audioDubPreference ?? "original"}
              onChange={(e) => {
                const pref = e.target.value as "original" | "dub" | "none";
                onUpdateSettings({ audioDubPreference: pref });
                desktopApi.writeSmartTrackPrefs(
                  s.audioLangs,
                  s.subLangs,
                  s.rejectSubWords,
                  pref === "original"
                );
              }}
            >
              <option value="original">Original audio first (automatic)</option>
              <option value="dub">Preferred / dubbed language first</option>
              <option value="none">No preference (file default)</option>
            </select>
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Preferred Subtitle Languages</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Select one or more subtitle languages in priority order
              </div>
            </div>
            <LanguageDropdown
              value={s.subLangs}
              onChange={(csv) => {
                onUpdateSettings({ subLangs: csv });
                mpvApi.setProperty("slang", csv);
                desktopApi.writeSmartTrackPrefs(
                  s.audioLangs,
                  csv,
                  s.rejectSubWords,
                  (s.audioDubPreference ?? "original") === "original"
                );
              }}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Rejected Subtitle Keywords</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Skip unwanted subtitle tracks matching these words
              </div>
            </div>
            <input
              className="input-field"
              value={s.rejectSubWords}
              onChange={(e) => {
                onUpdateSettings({ rejectSubWords: e.target.value });
                desktopApi.writeSmartTrackPrefs(s.audioLangs, s.subLangs, e.target.value);
              }}
            />
          </div>

          <div className="setting-row" style={{ gap: 16, flexWrap: "wrap" }}>
            <div style={{ minWidth: 240 }}>
              <div style={{ fontWeight: 600 }}>Subtitle Vertical Position</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                0% = Top of screen, 100% = Bottom edge · Shift+Up/Down while watching
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={s.subPos ?? 92}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  onUpdateSettings({ subPos: v });
                  mpvApi.setProperty("sub-pos", String(v));
                }}
                style={{ width: 140, accentColor: "#f3f4f7", cursor: "pointer" }}
              />
              <span style={{ fontSize: 13, minWidth: 40, textAlign: "right" }}>{s.subPos ?? 92}%</span>
              {[
                { label: "Top", val: 8 },
                { label: "Raised", val: 85 },
                { label: "Default", val: 92 },
                { label: "Bottom", val: 100 },
              ].map((p) => (
                <button
                  key={p.label}
                  className={`tab-btn ${(s.subPos ?? 92) === p.val ? "active" : ""}`}
                  style={{ padding: "4px 10px", fontSize: 12 }}
                  onClick={() => {
                    onUpdateSettings({ subPos: p.val });
                    mpvApi.setProperty("sub-pos", String(p.val));
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Auto-Skip Intros When Binge-Watching</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Netflix-style: automatically skip intros when advancing to the next episode
              </div>
            </div>
            <input
              type="checkbox"
              checked={s.autoSkipBinge !== false}
              onChange={(e) => onUpdateSettings({ autoSkipBinge: e.target.checked })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Always Auto-Skip Intros</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Automatically skip intros even on the first episode you start
              </div>
            </div>
            <input
              type="checkbox"
              checked={Boolean(s.autoSkipIntro)}
              onChange={(e) => {
                const next = e.target.checked;
                onUpdateSettings({ autoSkipIntro: next });
                mpvApi.command([
                  "script-message",
                  "notify-skip-config",
                  JSON.stringify({
                    auto_skip: next,
                    auto_skip_mode: s.autoSkipMode ?? "verified_only",
                    show_notification: s.showSkipNotifications !== false,
                  }),
                ]);
              }}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Auto-Skip Source</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Choose verified IntroDB/chapters only, or also use automatic intro detection
              </div>
            </div>
            <select
              className="select-field"
              value={s.autoSkipMode ?? "verified_only"}
              onChange={(e) => {
                const mode = e.target.value as AutoSkipMode;
                onUpdateSettings({ autoSkipMode: mode });
                mpvApi.command([
                  "script-message",
                  "notify-skip-config",
                  JSON.stringify({
                    auto_skip: Boolean(s.autoSkipIntro),
                    auto_skip_mode: mode,
                    show_notification: s.showSkipNotifications !== false,
                  }),
                ]);
              }}
            >
              <option value="verified_only">Verified Intros Only (IntroDB &amp; Chapters)</option>
              <option value="verified_and_auto">Verified + Automatic Detection</option>
            </select>
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Auto-Skip Outros When Binge-Watching</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Netflix-style: automatically jump to the next episode when credits start during a binge
              </div>
            </div>
            <input
              type="checkbox"
              checked={s.autoSkipOutroBinge !== false}
              onChange={(e) => onUpdateSettings({ autoSkipOutroBinge: e.target.checked })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Always Auto-Skip Outros</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Automatically advance to the next episode on credits even on the first episode
              </div>
            </div>
            <input
              type="checkbox"
              checked={Boolean(s.autoSkipOutro)}
              onChange={(e) => onUpdateSettings({ autoSkipOutro: e.target.checked })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Auto-Skip Outro Source</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Choose verified IntroDB/chapters only, or also use automatic end-credits detection
              </div>
            </div>
            <select
              className="select-field"
              value={s.autoSkipOutroMode ?? "verified_only"}
              onChange={(e) => onUpdateSettings({ autoSkipOutroMode: e.target.value as AutoSkipMode })}
            >
              <option value="verified_only">Verified Outros Only (IntroDB &amp; Chapters)</option>
              <option value="verified_and_auto">Verified + Automatic Detection</option>
            </select>
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Show Skip Intro / Outro Notifications</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Display Stremio-Kai skip prompts during playback (Tab still works manually)
              </div>
            </div>
            <input
              type="checkbox"
              checked={s.showSkipNotifications !== false}
              onChange={(e) => {
                const next = e.target.checked;
                onUpdateSettings({ showSkipNotifications: next });
                mpvApi.command([
                  "script-message",
                  "notify-skip-config",
                  JSON.stringify({
                    auto_skip: Boolean(s.autoSkipIntro),
                    auto_skip_mode: s.autoSkipMode ?? "verified_only",
                    show_notification: next,
                  }),
                ]);
              }}
            />
          </div>
        </div>
      )}

      {tab === "video" && (
        <div className="settings-section">
          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>NVIDIA RTX Video Super Resolution (VSR)</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Native D3D11 scaling-mode=nvidia with Dolby Vision guard &amp; self-healing recovery (Shift+R)
              </div>
            </div>
            <input
              type="checkbox"
              checked={s.rtxVsrEnabled}
              onChange={(e) => {
                const next = e.target.checked;
                onUpdateSettings({ rtxVsrEnabled: next });
                desktopApi.setRtxVsrPersisted(next);
                if (next !== rtxVsrActive) {
                  mpvApi.toggleRtxVsr();
                }
              }}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Anime4K Real-Time Upscaling</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                GLSL CNN upscaling shaders for animated content
              </div>
            </div>
            <select
              className="select-field"
              value={s.anime4kPreset}
              onChange={(e) => {
                const v = e.target.value as Anime4KPreset;
                onUpdateSettings({ anime4kPreset: v });
                mpvApi.setAnime4K(v);
              }}
            >
              <option value="off">Off</option>
              <option value="fast">Fast</option>
              <option value="hq">High Quality (HQ)</option>
            </select>
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>SVP Motion Interpolation (48/60fps)</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Requires VapourSynth + SVPflow installed on Windows
              </div>
            </div>
            <input
              type="checkbox"
              checked={s.svpEnabled}
              onChange={(e) => {
                onUpdateSettings({ svpEnabled: e.target.checked });
                mpvApi.setSvp(e.target.checked);
              }}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Visual Color Profile</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Kai (cinematic), Vivid (high contrast), or Original (neutral)
              </div>
            </div>
            <select
              className="select-field"
              value={s.visualProfile}
              onChange={(e) => {
                const v = e.target.value as VisualProfile;
                onUpdateSettings({ visualProfile: v });
                mpvApi.setVisualProfile(v);
              }}
            >
              <option value="kai">Kai</option>
              <option value="vivid">Vivid</option>
              <option value="original">Original</option>
            </select>
          </div>
        </div>
      )}

      {tab === "appearance" && (
        <div className="settings-section">
          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>UI Scale</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Change the size of text, apps, and other items
              </div>
            </div>
            <select
              className="select-field"
              aria-label="UI Scale"
              value={String(normalizeUiScale(s.uiScale))}
              onChange={(e) => {
                const next = normalizeUiScale(Number(e.target.value));
                onUpdateSettings({ uiScale: next });
                desktopApi.setUiScale(next).catch(() => {});
              }}
            >
              {UI_SCALE_OPTIONS.map((pct) => (
                <option key={pct} value={String(pct)}>
                  {pct === 100 ? "100% (Recommended)" : `${pct}%`}
                </option>
              ))}
            </select>
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>OLED Pure Black Mode</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                True #000000 background for OLED displays
              </div>
            </div>
            <input
              type="checkbox"
              checked={s.oledMode}
              onChange={(e) => onUpdateSettings({ oledMode: e.target.checked })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Auto-Hide Navigation Rail</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Distraction-free browsing; slides out when hovering the left edge
              </div>
            </div>
            <input
              type="checkbox"
              checked={s.autoHideNav}
              onChange={(e) => onUpdateSettings({ autoHideNav: e.target.checked })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Ratings Display</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Choose IMDb, Letterboxd, or all multi-source scores
              </div>
            </div>
            <select
              className="select-field"
              value={s.ratingsDisplay}
              onChange={(e) => onUpdateSettings({ ratingsDisplay: e.target.value as RatingsDisplay })}
            >
              <option value="both">IMDb + Letterboxd</option>
              <option value="imdb">IMDb only</option>
              <option value="letterboxd">Letterboxd only</option>
              <option value="all">All (IMDb, Letterboxd, RT, Trakt, MAL)</option>
              <option value="off">Off (Hide all ratings)</option>
            </select>
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Metadata Language</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Language used for TMDB titles, overviews, and cast metadata
              </div>
            </div>
            <MetadataLanguageDropdown
              value={s.metadataLanguage}
              onChange={(tag) => onUpdateSettings({ metadataLanguage: tag })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Poster Ratings Bar (RPDB)</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Show IMDb, Metacritic, and Rotten Tomatoes badges on every poster
              </div>
            </div>
            <input
              type="checkbox"
              checked={s.posterRatings !== false && s.ratingsDisplay !== "off"}
              disabled={s.ratingsDisplay === "off"}
              onChange={(e) => onUpdateSettings({ posterRatings: e.target.checked })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>RPDB API Key (Optional)</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Leave blank for free built-in rating posters, or enter your own RPDB key
              </div>
              {rpdbMsg && (
                <div style={{ fontSize: 12, color: rpdbMsg.ok ? "#4ade80" : "#f87171", marginTop: 4 }}>
                  {rpdbMsg.text}
                </div>
              )}
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                className="input-field"
                value={rpdbDraft}
                onChange={(e) => {
                  setRpdbDraft(e.target.value);
                  setRpdbMsg(null);
                }}
                placeholder="Optional RPDB key (free tier built-in)"
              />
              <button
                className="btn-secondary"
                disabled={verifyingRpdb}
                onClick={async () => {
                  const trimmed = rpdbDraft.trim();
                  if (!trimmed) {
                    onUpdateSettings({ rpdbApiKey: "" });
                    setRpdbMsg({ ok: true, text: "Using free built-in RPDB ratings" });
                    return;
                  }
                  setVerifyingRpdb(true);
                  const res = await verifyRpdbApiKey(trimmed);
                  setVerifyingRpdb(false);
                  if (res.ok) {
                    onUpdateSettings({ rpdbApiKey: trimmed });
                    setRpdbMsg({ ok: true, text: "✓ Verified & Saved" });
                  } else {
                    setRpdbMsg({ ok: false, text: res.error || "Invalid RPDB API key" });
                  }
                }}
              >
                {verifyingRpdb ? "Verifying…" : "Verify & Save"}
              </button>
            </div>
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>Hero Banner Source</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Choose what headlines the Home screen carousel
              </div>
            </div>
            <select
              className="select-field"
              value={s.heroSource}
              onChange={(e) =>
                onUpdateSettings({
                  heroSource: e.target.value as ProfileSettings["heroSource"],
                })
              }
            >
              <option value="cinemeta">Featured Catalogs</option>
              <option value="anime_schedule">Anime Daily Schedule</option>
              <option value="off">Off (Disable Hero Banner)</option>
            </select>
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>TMDB API Key</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                For cast photos, studios, networks, and localized metadata
              </div>
              {tmdbMsg && (
                <div style={{ fontSize: 12, color: tmdbMsg.ok ? "#4ade80" : "#f87171", marginTop: 4 }}>
                  {tmdbMsg.text}
                </div>
              )}
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                className="input-field"
                value={tmdbDraft}
                onChange={(e) => {
                  setTmdbDraft(e.target.value);
                  setTmdbMsg(null);
                }}
                placeholder="TMDB v3 key"
              />
              <button
                className="btn-secondary"
                disabled={verifyingTmdb}
                onClick={async () => {
                  const trimmed = tmdbDraft.trim();
                  if (!trimmed) {
                    onUpdateSettings({ tmdbApiKey: "" });
                    setTmdbMsg({ ok: true, text: "Cleared" });
                    return;
                  }
                  setVerifyingTmdb(true);
                  const res = await verifyTmdbApiKey(trimmed);
                  setVerifyingTmdb(false);
                  if (res.ok) {
                    onUpdateSettings({ tmdbApiKey: trimmed });
                    setTmdbMsg({ ok: true, text: "✓ Verified & Saved" });
                  } else {
                    setTmdbMsg({ ok: false, text: res.error || "Invalid TMDB API key" });
                  }
                }}
              >
                {verifyingTmdb ? "Verifying…" : "Verify & Save"}
              </button>
            </div>
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 600 }}>MDBList API Key</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                For Letterboxd, Trakt, and Rotten Tomatoes scores
              </div>
              {mdblistMsg && (
                <div style={{ fontSize: 12, color: mdblistMsg.ok ? "#4ade80" : "#f87171", marginTop: 4 }}>
                  {mdblistMsg.text}
                </div>
              )}
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                className="input-field"
                value={mdblistDraft}
                onChange={(e) => {
                  setMdblistDraft(e.target.value);
                  setMdblistMsg(null);
                }}
                placeholder="MDBList key"
              />
              <button
                className="btn-secondary"
                disabled={verifyingMdblist}
                onClick={async () => {
                  const trimmed = mdblistDraft.trim();
                  if (!trimmed) {
                    onUpdateSettings({ mdblistApiKey: "" });
                    setMdblistMsg({ ok: true, text: "Cleared" });
                    return;
                  }
                  setVerifyingMdblist(true);
                  const res = await verifyMdblistApiKey(trimmed);
                  setVerifyingMdblist(false);
                  if (res.ok) {
                    onUpdateSettings({ mdblistApiKey: trimmed });
                    setMdblistMsg({ ok: true, text: "✓ Verified & Saved" });
                  } else {
                    setMdblistMsg({ ok: false, text: res.error || "Invalid MDBList API key" });
                  }
                }}
              >
                {verifyingMdblist ? "Verifying…" : "Verify & Save"}
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === "desktop" && (
        <>
          <div className="settings-section">
            <div className="setting-row">
              <div>
                <div style={{ fontWeight: 600 }}>Discord Rich Presence</div>
                <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                  Show what you&apos;re watching in real-time on Discord
                </div>
              </div>
              <input
                type="checkbox"
                checked={desktop.discordRpc}
                onChange={(e) => updateDesktop({ discordRpc: e.target.checked })}
              />
            </div>

            <div className="setting-row">
              <div>
                <div style={{ fontWeight: 600 }}>Close on Exit</div>
                <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                  When off, closing the window minimizes Alder to the system tray
                </div>
              </div>
              <input
                type="checkbox"
                checked={desktop.closeOnExit}
                onChange={(e) => updateDesktop({ closeOnExit: e.target.checked })}
              />
            </div>

            <div className="setting-row">
              <div>
                <div style={{ fontWeight: 600 }}>Pause on Minimize</div>
                <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                  Automatically pause playback when minimized
                </div>
              </div>
              <input
                type="checkbox"
                checked={desktop.pauseOnMinimize}
                onChange={(e) => updateDesktop({ pauseOnMinimize: e.target.checked })}
              />
            </div>

            <div className="setting-row">
              <div>
                <div style={{ fontWeight: 600 }}>Pause on Lost Focus</div>
                <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                  Automatically pause playback when another window is focused
                </div>
              </div>
              <input
                type="checkbox"
                checked={desktop.pauseOnLostFocus}
                onChange={(e) => updateDesktop({ pauseOnLostFocus: e.target.checked })}
              />
            </div>

            <div className="setting-row">
              <div>
                <div style={{ fontWeight: 600 }}>Start in Fullscreen</div>
                <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                  Launch Alder directly in fullscreen mode
                </div>
              </div>
              <input
                type="checkbox"
                checked={desktop.autoFullscreen}
                onChange={(e) => updateDesktop({ autoFullscreen: e.target.checked })}
              />
            </div>

            <div className="setting-row">
              <div>
                <div style={{ fontWeight: 600 }}>Local Streaming Server (for P2P Torrents)</div>
                <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                  Status:{" "}
                  {s.disableP2P
                    ? "Disabled (P2P streaming turned off)"
                    : serverOk === null
                    ? "Checking…"
                    : serverOk
                    ? "Connected"
                    : "Not detected on port 11470"}
                </div>
              </div>
              <input
                className="input-field"
                disabled={s.disableP2P}
                value={s.streamingServerUrl}
                onChange={(e) => onUpdateSettings({ streamingServerUrl: e.target.value })}
              />
            </div>

            <div className="setting-row">
              <div>
                <div style={{ fontWeight: 600 }}>libmpv &amp; portable_config Diagnostics</div>
                <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                  {mpvStat?.loaded
                    ? `${mpvStat.version || "libmpv loaded"} · ${mpvStat.portable_config}`
                    : mpvStat?.error || "libmpv not loaded"}
                </div>
              </div>
              <button className="btn-secondary" onClick={() => desktopApi.openPortableConfig()}>
                <FolderOpen size={15} /> Open portable_config
              </button>
            </div>

            <div className="setting-row">
              <div>
                <div style={{ fontWeight: 600 }}>Alder Updates</div>
                <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                  Current: v{CURRENT_VERSION}
                  {updateResult
                    ? updateResult.hasUpdate
                      ? ` · Update available: v${updateResult.latestVersion}`
                      : " · Up to date"
                    : updateErr
                    ? ` · ${updateErr}`
                    : ""}
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                {updateResult?.hasUpdate && (
                  <button
                    className="btn-primary"
                    onClick={async () => {
                      const targetUrl = updateResult.downloadUrl || updateResult.releaseUrl;
                      try {
                        const { open } = await import("@tauri-apps/plugin-shell");
                        await open(targetUrl);
                      } catch {
                        window.open(targetUrl, "_blank");
                      }
                    }}
                  >
                    Download Installer
                  </button>
                )}
                <button
                  className="btn-secondary"
                  disabled={checkingUpdate}
                  onClick={async () => {
                    setCheckingUpdate(true);
                    setUpdateErr(null);
                    try {
                      const res = await checkForUpdate();
                      setUpdateResult(res);
                    } catch (err: any) {
                      setUpdateErr(err?.message || "Could not check GitHub releases");
                    } finally {
                      setCheckingUpdate(false);
                    }
                  }}
                >
                  {checkingUpdate ? "Checking…" : "Check for Updates"}
                </button>
              </div>
            </div>
          </div>

          <div className="settings-section" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 16 }}>
            <div>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>Profile Name</div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input
                  className="input-field"
                  value={nameDraft}
                  onChange={(e) => {
                    setNameDraft(e.target.value);
                    setNameSaved(false);
                  }}
                  placeholder="Profile name"
                />
                <button
                  className="btn-secondary"
                  onClick={() => {
                    const trimmed = nameDraft.trim();
                    if (!trimmed) return;
                    onUpdateProfile({ ...profile, name: trimmed });
                    setNameSaved(true);
                  }}
                >
                  {nameSaved ? "✓ Saved" : "Rename"}
                </button>
              </div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)", marginTop: 6 }}>
                {profile.email || (profile.authKey ? "Signed in via Stremio" : "Guest profile")}
              </div>
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={profile.shareStreams}
                  onChange={(e) => onUpdateProfile({ ...profile, shareStreams: e.target.checked })}
                />
                Share addons with other profiles
              </label>
              <button
                className="btn-secondary"
                style={{ color: "#f87171", borderColor: "rgba(248,113,113,0.35)" }}
                onClick={() => {
                  deleteProfile(profile.id);
                  onProfileDeleted();
                }}
              >
                <Trash2 size={15} /> Remove Profile
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
