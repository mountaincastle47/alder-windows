> [!IMPORTANT]
> **This repository has been archived and superseded by [Vesper (`mountaincastle47/Vesper`)](https://github.com/mountaincastle47/Vesper).**
>
> All five platforms (Windows, LG webOS Standard & Direct Zero-P2P, Android TV, and Android Mobile) are now unified in a single monorepo with shared core logic and unified releases.
> Download the latest installers, IPKs, and APKs at **[Vesper Releases](https://github.com/mountaincastle47/Vesper/releases/latest)**.

<div align="center">
  <h1>Alder for Windows</h1>
  <p><b>Stremio for the living room &amp; desktop — built with native embedded libmpv, NVIDIA RTX VSR, Anime4K, and Stremio-Kai automation.</b></p>

  <p>
    <a href="https://github.com/mountaincastle47/alder-windows/releases/latest">
      <img src="https://img.shields.io/github/v/release/mountaincastle47/alder-windows?label=Download%20Installer&style=for-the-badge&color=44cc11" alt="Download Latest Release" />
    </a>
    <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0078d4?style=for-the-badge&logo=windows" alt="Windows x64" />
    <img src="https://img.shields.io/badge/License-GPL--3.0-blue?style=for-the-badge" alt="GPL-3.0 License" />
  </p>

  <p>
    <a href="https://buymeacoffee.com/fdjs3tizpw">
      <img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-Support-FFDD00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black" alt="Buy Me a Coffee" />
    </a>
  </p>
</div>

---

## Features

Alder for Windows unifies the calm living-room UX of **Alder**, the native Windows desktop shell of **Stremio Community v5**, and the playback automation + **RTX VSR** pipeline of **Stremio-Kai**:

- **Press Play, It Plays (Auto-Resolver & Failover):** Ranks streams in plain words (*Best picture*, *Balanced*, *Fast start*), prioritizes direct/debrid sources over P2P, and automatically fails over at the exact timestamp if a stream errors or stalls for 12s.
- **Up to 5 Profiles with PIN Lock:** Each profile has its own Stremio account (QR/code sign-in, email/password, or Guest mode), optional PIN protection, rename support, and optional addon sharing.
- **Optional P2P Toggle:** Completely disable P2P/torrent sources in **Settings → Playback & Streams** if you only want direct HTTP/Debrid streams.
- **Native Embedded `libmpv` + NVIDIA RTX VSR:** Hardware-accelerated D3D11 (`vo=gpu-next`, `hwdec=d3d11va`, `rgb10_a2`) with **NVIDIA RTX Video Super Resolution** (`Shift+R` or Settings checkbox), live status pill (`ON`, `N/A (≥ Display)` standby when source resolution meets or exceeds display, and `OFF`), Dolby Vision compatibility guards, and self-healing video recovery.
- **Anime4K & SVP Interpolation:** Built-in Anime4K GLSL shaders (Off / Fast / HQ), optional VapourSynth SVP 48/60fps motion interpolation, and **Kai / Vivid / Original** visual profiles.
- **Intelligent Automation:**
  - **Skip Intro / Recap / Credits** via IntroDB + `notify_skip` timeline markers.
  - **Smart Track Selector** for preferred audio/subtitle languages and keyword rejection.
  - **Dialogue Boost** (`+4.5 dB` center speech lift, `-6 dB` LFE tame, stereo mid-side lift) and **Cinema / Night Mode** audio presets.
- **Rich Discovery & Metadata:**
  - Auto-rotating **Hero Banner** (Featured Catalogs, Anime Schedule, or **Off**).
  - **Discover** page with Films/Series, catalog, genre filters, and pagination.
  - **Persistent Search & Library Filtering:** Global search preserves query/results with **All / Films / Series** filters, in-series episode search with active season/episode progress indicators, and **My Alder** library search.
  - **Anime Daily Schedule** powered by AniList GraphQL.
  - Optional **TMDB** (cast photos, studios, networks, localized titles) & **MDBList** (Letterboxd, IMDb, Trakt, Rotten Tomatoes) integration with live API key verification—or hide all ratings completely.
- **Native Windows Desktop Integration:**
  - **OLED Pure Black** theme (`#000000`), Auto-Hide Navigation Rail, and **Global Fullscreen (`F11`)** across menus and player.
  - **Discord Rich Presence**, **Picture-in-Picture** (`Alt+P`), **System Tray** (Close on Exit toggle), **Pause on Minimize / Lost Focus**, and **Drag & Drop** local videos/subtitles.

---

## Download & Install (Windows)

1. Go to the **[Latest Release](https://github.com/mountaincastle47/alder-windows/releases/latest)**.
2. Download **`Alder_<version>_x64-setup.exe`** (e.g., `Alder_1.0.13_x64-setup.exe`).
3. Run the installer and launch **Alder** from your Start Menu or Desktop shortcut.
4. Create your profile and sign in with your Stremio account (QR/code or email).

*(Everything—including `libmpv-2.dll`, `portable_config/`, Lua scripts, and Anime4K shaders—is bundled inside the installer.)*

---

## Player Keyboard Shortcuts

| Key | Action |
|---|---|
| `Space` / `K` | Play / Pause |
| `Left` / `Right` / `J` / `L` | Seek -10s / +10s (`Shift` for ±30s) |
| `Up` / `Down` | Volume ±5% (`Shift+Up` / `Shift+Down` for Subtitle Position) |
| `M` | Mute / Unmute |
| `F` or Double-click | Toggle Fullscreen |
| `F11` | Toggle App Fullscreen (works in menus & player) |
| `Alt+P` | Toggle Picture-in-Picture |
| `Shift+R` | Toggle NVIDIA RTX VSR |
| `A` / `V` / `S` | Toggle Audio & Subs / Video / Sources drawer |
| `I` | Toggle mpv Stats overlay |
| `Tab` | Skip Intro / Recap / Outro (registered or unregistered via Stremio-Kai Hybrid engine) |
| `Enter` | Skip Intro / Recap (when visible) |

---

## Building from Source

Requirements: **Node.js 20+**, **Rust (MSVC)**, **Visual Studio Build Tools**, and **7-Zip** (for `fetch-runtime.ps1`).

```powershell
git clone https://github.com/mountaincastle47/alder-windows.git
cd alder-windows
npm install
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\fetch-runtime.ps1
npx tauri build --bundles nsis
```

Or simply run `run.bat` for a one-click local build & launch.

---

## Credits & Acknowledgements

Alder for Windows is built by combining the ideas, code, and configurations of these four awesome open-source projects:

- **[aradhyas8/Alder](https://github.com/aradhyas8/Alder)** — Original Alder UX, multi-profile PIN architecture, `StreamsResolver` auto-failover, `TimelineMarkers` (IntroDB), `DialogueAudioProcessor`, and `filmGlow` ambient art design.
- **[Zaarrg/stremio-community-v5](https://github.com/Zaarrg/stremio-community-v5)** — Native Windows `libmpv` + transparent WebView2 shell architecture, Discord Rich Presence, system tray, PiP, and desktop lifecycle features.
- **[allecsc/Stremio-Kai](https://github.com/allecsc/Stremio-Kai)** — `notify_skip`, `smart-track-selector`, `profile-manager.lua`, `thumbfast`, Anime4K/SVP automation, OLED theme, and metadata/UI enhancements.
- **[mountaincastle47/Stremio-Kai-RTX-VSR](https://github.com/mountaincastle47/Stremio-Kai-RTX-VSR)** — `rtx_vsr.lua` native D3D11 NVIDIA RTX Video Super Resolution controller, Dolby Vision guards, self-healing recovery, and high-performance `mpv.conf` tuning.

Additional thanks to [bloc97/Anime4K](https://github.com/bloc97/Anime4K) and [shinchiro/mpv-winbuild-cmake](https://github.com/shinchiro/mpv-winbuild-cmake).

---

## Support

If you enjoy Alder for Windows, you can support development here:

👉 **[https://buymeacoffee.com/fdjs3tizpw](https://buymeacoffee.com/fdjs3tizpw)**
