# Changelog

Going forward, `alder-windows` ships batched, changelogged releases instead of micro-releases.

## v1.0.47 — Built-In TMDB Fallback & Metadata Language Prominence
- Added built-in `DEFAULT_TMDB_KEY` fallback so **Metadata Language** localizes TMDB titles, overviews, and cast metadata out of the box even without a personal TMDB API key (personal key still overrides when entered).
- Moved **Metadata Language** above API key fields in Appearance settings for immediate discoverability.

## v1.0.46 — Stremio-Kai Volume HUD, 4-State Speaker Icon & Percentage Readout
- **Exact volume percentage readout** in the bottom player bar alongside a custom white Stremio-Kai volume slider (with unity `100%` tick and amber boost tint above `100%`).
- **4-state dynamic speaker icon** (muted slash / 1-wave low / 2-wave medium / 3-wave high) across both bottom bar and centered HUD.
- **Centered frosted Volume HUD** appears when adjusting volume (`Up`/`Down`/mouse wheel) or muting (`M`) even while player controls are hidden — without waking the top/bottom controls — and auto-hides after `1.1s`.

## v1.0.45 — Skip Intro / Outro / Next Episode Auto-Hide & Dismissal
- **Auto-hide skip prompts after 6s** (pause-aware) in both `notify_skip.lua` and React `PlayerOverlay`, eliminating persistent pills that stayed on screen for the entire intro/outro.
- **Auto-hide Next Episode pill after 8s** without blocking end-of-episode autoplay, with mutual exclusion so skip and next-episode pills never overlap.
- **Instant dismissal & Tab preserved:** Added `×` dismiss button and `Escape` dismissal (without exiting fullscreen); pressing `Tab` inside the segment still skips even after the pill hides.
- **Seek resets dismissal:** Seeking back into an intro/outro re-offers the prompt cleanly.

## v1.0.44 — High-Precision Auto-Subtitle Sync Upgrade
- **Fixed 5.1 surround Audio-VAD math** (replaced negative-dB subtraction with dominance penalty so quiet dialogue isn't inverted to max speech) and added `audio-out-delay` compensation.
- **50ms Audio-VAD resolution** with speech-onset flux emphasis, onset-weighted subtitle templates, parabolic sub-bin interpolation, and 2-stage progressive refinement.
- **Removed destructive cue subsampling** in reference subtitle sync (`smi.rs`), widened search range to `±360s`, added speech-onset-weighted F1 + weighted-median onset residual polish (`±10ms`), and lowered dead-zone threshold to `80ms`.
- **Silent cache v2 & live verification:** Invalidated stale cached offsets (`sub_autosync_cache_v2.json`) and allowed live embedded cues to refine cached locks silently.

## v1.0.43 — Security, CI & Localization Polish
- Replaced `"csp": null` in `src-tauri/tauri.conf.json` with an explicit Tauri v2 Content Security Policy.
- Added searchable **Metadata Language** dropdown (`MetadataLanguageDropdown.tsx`) with ~45 BCP-47 locales.
- Added GitHub Actions CI (`tsc --noEmit`, `vitest`, `vite build`, and `cargo test`).
- Added `.gitattributes` to mark vendored GLSL shaders cleanly as `linguist-vendored`.

## v1.0.42 — Hero Stability
- Locked hero brand and description slot heights to eliminate vertical layout jump while hovering catalog cards.

## v1.0.41 — Universal RPDB Poster Ratings
- Enabled universal RPDB poster rating bars across catalog rows with live settings refresh and strict HTTP fallback.

## v1.0.40 — Continue Watching Deduplication & Removal
- Collapsed duplicate Continue Watching entries across `tmdb:` and IMDb `tt` aliases and added a Remove action.

## Earlier Milestones (v1.0.0 – v1.0.39)
- Tauri v2 + Rust + React 19 + embedded `libmpv` (`vo=gpu-next`, `d3d11va`) desktop shell.
- RTX Video Super Resolution (VSR) toggle with automatic standby/unsupported resolution detection.
- Anime4K GLSL shaders, optional SVP support, Dialogue Boost, and silent audio/subtitle auto-sync.
- IntroDB intro/outro skip markers with binge auto-skip and always auto-skip modes.
- Subtitle vertical positioning, Korean `.smi` / `EUC-KR` / `CP949` support, and multi-language priority selection.
- Multi-profile support with PIN lock, profile renaming, MDBList/TMDB/RPDB key verification, Discord RPC, PiP, and system tray.
