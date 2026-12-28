import React, { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { NavRail, type NavTab } from "./components/NavRail";
import { PlayerOverlay } from "./components/PlayerOverlay";
import { ProfilePicker } from "./components/ProfilePicker";
import { SourcesModal } from "./components/SourcesModal";
import { AddonsPage } from "./pages/AddonsPage";
import { DetailsPage } from "./pages/DetailsPage";
import { DiscoverPage } from "./pages/DiscoverPage";
import { HomePage, type CatalogRail } from "./pages/HomePage";
import { LibraryPage } from "./pages/LibraryPage";
import { SearchPage, type SearchState } from "./pages/SearchPage";
import { SettingsPage } from "./pages/SettingsPage";
import { isTauri } from "./services/http";
import { findWorldLang, inferOriginalLanguage } from "./services/languages";
import { fetchAnimeAiringSeason, fetchAnimeScheduleToday } from "./services/metadata";
import { checkForUpdate } from "./services/updater";
import { desktopApi, mpvApi } from "./services/mpv";
import {
  canonicalTitleKey,
  getActiveProfileId,
  getTitleSpeed,
  getTitleSubLang,
  getWatchedVideoIds,
  loadProfiles,
  normalizeUiScale,
  setActiveProfileId,
  setTitleSpeed,
  setTitleSubLang,
  setWatchedVideoIds,
  updateProfile,
} from "./services/profiles";
import {
  buildStremioLibraryPutItem,
  computeSafeResumeSecs,
  dedupeContinueWatching,
  DEFAULT_CINEMETA_ADDON,
  extractImdbId,
  fetchAddonManifest,
  fetchCatalog,
  fetchMeta,
  fetchStreams,
  fetchSubtitles,
  findMatchingRawLibraryItems,
  findNextEpisode,
  getAddons,
  getLibrary,
  isNextEpisodePendingRaw,
  isSameLibraryTitle,
  normalizeLibraryTimeSec,
  parseVideoId,
  resolveLibraryTargetId,
  saveLibraryItem,
  saveLibraryItems,
} from "./services/stremio";
import {
  FAILOVER_MAX_TRIES,
  FAILOVER_STALL_MS,
  findLowerQualityFallback,
  rankStreams,
} from "./services/streamsResolver";
import {
  autoOutroWindowMs,
  fetchIntroDbSegments,
  mergeTimelineMarkers,
  shouldAutoSkipIntro,
  shouldAutoSkipOutro,
  type IntroSegment,
  type MkvChapter,
} from "./services/timelineMarkers";
import type {
  AddonSubtitle,
  MetaPreview,
  MpvTrack,
  Profile,
  ProfileSettings,
  RankedStream,
  StremioAddon,
  TimelineMarker,
} from "./services/types";

interface PlaybackSession {
  item: MetaPreview;
  videoId: string;
  title: string;
  subtitle?: string;
  streams: RankedStream[];
  currentIdx: number;
  attempts: number;
  startSecs: number;
  isBinge?: boolean;
}

export const App: React.FC = () => {
  const [profiles, setProfiles] = useState<Profile[]>(() => loadProfiles());
  const [activeProfile, setActiveProfile] = useState<Profile | null>(() => {
    const list = loadProfiles();
    const savedId = getActiveProfileId();
    return list.find((p) => p.id === savedId) ?? (list.length === 1 && !list[0].pinHash ? list[0] : null);
  });

  const [tab, setTab] = useState<NavTab>("home");
  const [selectedItem, setSelectedItem] = useState<MetaPreview | null>(null);
  const [addons, setAddons] = useState<StremioAddon[]>([DEFAULT_CINEMETA_ADDON]);
  const [rails, setRails] = useState<CatalogRail[]>([]);
  const [animeRails, setAnimeRails] = useState<CatalogRail[]>([]);
  const [libraryItems, setLibraryItems] = useState<MetaPreview[]>([]);
  const [continueWatching, setContinueWatching] = useState<MetaPreview[]>([]);
  const [loadingCatalogs, setLoadingCatalogs] = useState(false);
  const [searchState, setSearchState] = useState<SearchState>({
    query: "",
    results: [],
    typeFilter: "all",
  });

  // Sources Modal
  const [sourcesModal, setSourcesModal] = useState<{
    item: MetaPreview;
    videoId: string;
    label?: string;
    streams: RankedStream[];
    loading: boolean;
  } | null>(null);

  // Active Player state
  const [session, setSession] = useState<PlaybackSession | null>(null);
  const [timePos, setTimePos] = useState(0);
  const [duration, setDuration] = useState(0);
  const [paused, setPaused] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [cacheDuration, setCacheDuration] = useState(0);
  const [watchedTick, setWatchedTick] = useState(0);
  const [volume, setVolume] = useState(100);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [activeSid, setActiveSid] = useState<string>("no");
  const [originalLang, setOriginalLang] = useState<string | null>(null);
  const [tracks, setTracks] = useState<MpvTrack[]>([]);
  const [addonSubtitles, setAddonSubtitles] = useState<AddonSubtitle[]>([]);
  const [addonSubsLoading, setAddonSubsLoading] = useState(false);
  const [mkvChapters, setMkvChapters] = useState<MkvChapter[]>([]);
  const [markers, setMarkers] = useState<TimelineMarker[]>([]);
  const [rtxVsrActive, setRtxVsrActive] = useState(false);
  const [rtxVsrPersisted, setRtxVsrPersisted] = useState(false);
  const [rtxVsrReason, setRtxVsrReason] = useState("");
  const [notifySkipText, setNotifySkipText] = useState("");
  const [notifySkipHint, setNotifySkipHint] = useState("");
  const [mpvSubDelay, setMpvSubDelay] = useState(0);
  const [subAutoSyncStatus, setSubAutoSyncStatus] = useState("");
  const [failoverBanner, setFailoverBanner] = useState<string | null>(null);
  const [lowerQualityOffer, setLowerQualityOffer] = useState<number | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);

  const toggleFullscreen = useCallback(async () => {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      const next = !(await win.isFullscreen());
      await win.setFullscreen(next);
      setIsFullscreen(next);
    } catch {
      // ignore in browser mode
    }
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().isFullscreen())
      .then(setIsFullscreen)
      .catch(() => {});
  }, []);

  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.code === "F11") {
        e.preventDefault();
        toggleFullscreen();
      }
    };
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, [toggleFullscreen]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const sessionRef = useRef<PlaybackSession | null>(null);
  const timePosRef = useRef(0);
  const durationRef = useRef(0);
  const eofHandledRef = useRef(false);
  const introDbResolvedRef = useRef(false);
  const introDbDataRef = useRef<{ segments: IntroSegment[]; outroAtMs: number }>({ segments: [], outroAtMs: 0 });
  const introAutoSkippedStartsRef = useRef<Set<number>>(new Set());
  const introAutoFallbackDoneRef = useRef(false);
  const outroAutoSkippedRef = useRef(false);
  const hasNextEpisodeRef = useRef<boolean | null>(null);
  const stallTimerRef = useRef<number | undefined>(undefined);
  const bufferCountRef = useRef(0);
  const bufferTimestampsRef = useRef<number[]>([]);
  const rawLibraryMapRef = useRef<Map<string, any>>(new Map());

  useEffect(() => {
    sessionRef.current = session;
    const isPlaying = Boolean(session);
    document.documentElement.classList.toggle("playing-video", isPlaying);
    document.body.classList.toggle("playing-video", isPlaying);
  }, [session]);

  useEffect(() => {
    document.body.classList.toggle("oled-mode", Boolean(activeProfile?.settings.oledMode));
  }, [activeProfile?.settings.oledMode]);

  useEffect(() => {
    const pct = normalizeUiScale(activeProfile?.settings.uiScale);
    desktopApi.setUiScale(pct).catch(() => {});
  }, [activeProfile?.settings.uiScale]);

  useEffect(() => {
    setSearchState({ query: "", results: [], typeFilter: "all" });
  }, [activeProfile?.id]);

  // Non-blocking startup update check
  useEffect(() => {
    checkForUpdate()
      .then((res) => {
        if (res.hasUpdate) {
          showToast(`Update available: v${res.latestVersion} — open Settings → Desktop to download`);
        }
      })
      .catch(() => {});
  }, [showToast]);

  // Load addons, catalogs, library, and anime schedule in parallel when profile activates
  useEffect(() => {
    if (!activeProfile) return;
    let cancelled = false;
    setLoadingCatalogs(true);
    desktopApi.setDiscordActivity("Browsing Alder", activeProfile.name);

    // 1. Library & Continue Watching (starts immediately so Continue Watching renders first)
    const loadLibraryTask = (async () => {
      try {
        if (activeProfile.authKey) {
          const libRaw = await getLibrary(activeProfile.authKey);
          if (cancelled) return;

          const rawMap = new Map<string, any>();
          for (const x of libRaw) {
            if (x?._id) rawMap.set(x._id, x);
          }
          rawLibraryMapRef.current = rawMap;

          const toPreview = (x: any): MetaPreview => {
            const parsed = parseVideoId(x.state?.video_id);
            const rawOffset = Number(x.state?.timeOffset || 0);
            const rawDur = Number(x.state?.duration || 0);
            const { timeOffsetSec, durationSec } = normalizeLibraryTimeSec(rawOffset, rawDur);
            const pendingNext = isNextEpisodePendingRaw(x);
            return {
              id: x._id,
              imdb_id: extractImdbId(x._id, x.imdb_id, x.state?.video_id),
              type: x.type || "movie",
              name: x.name,
              poster: x.poster,
              background: x.background,
              releaseInfo: x.year ? String(x.year) : undefined,
              _progress: pendingNext
                ? {
                    timeOffset: 0,
                    duration: durationSec,
                    videoId: x.state?.video_id,
                    season: parsed.season,
                    episode: parsed.episode,
                    nextEpisodePending: true,
                  }
                : timeOffsetSec >= 5 && durationSec > 0
                ? {
                    timeOffset: timeOffsetSec,
                    duration: durationSec,
                    videoId: x.state?.video_id,
                    season: parsed.season,
                    episode: parsed.episode,
                  }
                : undefined,
            };
          };

          const myLibrary = libRaw
            .filter((x) => !x.removed && x._id && x.name)
            .map(toPreview);

          const cwList = dedupeContinueWatching(
            libRaw
              .filter((x) => x.type !== "other" && (!x.removed || x.temp) && x._id && x.name)
              .sort((a, b) => {
                const cmp = String(b.state?.lastWatched || "").localeCompare(
                  String(a.state?.lastWatched || "")
                );
                if (cmp !== 0) return cmp;
                const aImdb = /^tt\d+$/i.test(String(a._id || "")) ? 1 : 0;
                const bImdb = /^tt\d+$/i.test(String(b._id || "")) ? 1 : 0;
                return bImdb - aImdb;
              })
              .map(toPreview)
              .filter(
                (m) =>
                  m._progress &&
                  (m._progress.nextEpisodePending ||
                    (m._progress.duration > 0 &&
                      m._progress.timeOffset / m._progress.duration < 0.9))
              )
          );

          if (!cancelled) {
            setLibraryItems(myLibrary);
            setContinueWatching(cwList);
          }
        } else {
          // Guest profile local persistence
          const rawGuest = localStorage.getItem(`alder_guest_lib_${activeProfile.id}`);
          const guestItems: MetaPreview[] = rawGuest ? JSON.parse(rawGuest) : [];
          if (!cancelled) {
            setLibraryItems(guestItems);
            setContinueWatching(
              dedupeContinueWatching(
                guestItems.filter(
                  (m) =>
                    m._progress &&
                    m._progress.duration > 0 &&
                    m._progress.timeOffset / m._progress.duration < 0.92
                )
              )
            );
          }
        }
      } catch {
        // ignore library load errors on startup
      }
    })();

    // 2. Addons + Shared Addons (parallel) + Catalog Rails
    const loadCatalogsTask = (async () => {
      try {
        const otherSharers = profiles.filter(
          (p) => p.id !== activeProfile.id && p.shareStreams && p.authKey
        );
        const [primaryAddons, sharedResults] = await Promise.all([
          getAddons(activeProfile.authKey),
          Promise.allSettled(otherSharers.map((sharer) => getAddons(sharer.authKey))),
        ]);

        let userAddons = primaryAddons.length > 0 ? [...primaryAddons] : [DEFAULT_CINEMETA_ADDON];
        for (const res of sharedResults) {
          if (res.status !== "fulfilled") continue;
          for (const a of res.value) {
            if (!a.flags?.official && !userAddons.some((u) => u.transportUrl === a.transportUrl)) {
              userAddons.push(a);
            }
          }
        }

        if (cancelled) return;
        setAddons(userAddons);

        const catTargets = userAddons
          .flatMap((addon) =>
            (addon.manifest.catalogs || [])
              .filter((c) => !c.extra?.some((e) => e.isRequired))
              .map((c) => ({ addon, c }))
          )
          .slice(0, 6);

        const loadedRails = await Promise.all(
          catTargets.map(async ({ addon, c }) => {
            try {
              const items = await fetchCatalog(addon, c.type, c.id);
              return {
                title: c.name || `${addon.manifest.name} · ${c.type}`,
                items: items.slice(0, 24),
              };
            } catch {
              return { title: c.name || addon.manifest.name, items: [] };
            }
          })
        );
        if (!cancelled) {
          setRails(loadedRails.filter((r) => r.items.length > 0));
        }
      } catch {
        // ignore catalog errors
      } finally {
        if (!cancelled) setLoadingCatalogs(false);
      }
    })();

    // 3. Anime Schedule (AniList GraphQL primary + Season airing rail)
    const loadAnimeTask = (async () => {
      try {
        const [sched, season] = await Promise.all([
          fetchAnimeScheduleToday(),
          fetchAnimeAiringSeason(),
        ]);
        if (!cancelled) {
          const nextAnimeRails: CatalogRail[] = [];
          if (sched.length > 0) nextAnimeRails.push({ title: "Airing Today", items: sched });
          if (season.length > 0) nextAnimeRails.push({ title: "Popular Airing This Season", items: season });
          setAnimeRails(nextAnimeRails);
        }
      } catch {
        // ignore
      }
    })();

    void Promise.allSettled([loadLibraryTask, loadCatalogsTask, loadAnimeTask]);

    return () => {
      cancelled = true;
    };
  }, [activeProfile?.id]);

  // Apply profile settings to mpv
  const applySettingsToMpv = useCallback((s: ProfileSettings, isBinge = false, rememberedSubLang?: string | null) => {
    mpvApi.setProperty("alang", s.audioLangs);
    if (rememberedSubLang === "off") {
      mpvApi.setProperty("sid", "no");
    } else if (rememberedSubLang) {
      const found = findWorldLang(rememberedSubLang);
      const slangPrefix = found ? `${found.iso3},${found.code}` : rememberedSubLang;
      mpvApi.setProperty("slang", `${slangPrefix},${s.subLangs}`);
    } else {
      mpvApi.setProperty("slang", s.subLangs);
    }
    mpvApi.setProperty("sub-pos", String(s.subPos ?? 92));
    mpvApi.setProperty("sub-scale", String(s.subScale ?? 1.0));
    mpvApi.setProperty("sub-color", s.subColor || "#FFFFFF");
    desktopApi.writeSmartTrackPrefs(
      s.audioLangs,
      rememberedSubLang && rememberedSubLang !== "off" ? `${rememberedSubLang},${s.subLangs}` : s.subLangs,
      s.rejectSubWords,
      (s.audioDubPreference ?? "original") === "original"
    );
    const effectiveAutoSkip = Boolean(s.autoSkipIntro) || (s.autoSkipBinge !== false && isBinge);
    mpvApi.command([
      "script-message",
      "notify-skip-config",
      JSON.stringify({
        auto_skip: effectiveAutoSkip,
        auto_skip_mode: s.autoSkipMode ?? "verified_only",
        show_notification: s.showSkipNotifications !== false,
      }),
    ]);
    mpvApi.setAnime4K(s.anime4kPreset);
    mpvApi.setVisualProfile(s.visualProfile);
    mpvApi.setAudioPreset(s.audioPreset);
    mpvApi.setDialogueBoost(s.dialogueBoost, 2);
    mpvApi.setSvp(s.svpEnabled);
  }, []);

  const handleUpdateSettings = useCallback(
    (patch: Partial<ProfileSettings>) => {
      if (!activeProfile) return;
      const next: Profile = {
        ...activeProfile,
        settings: { ...activeProfile.settings, ...patch },
      };
      setActiveProfile(next);
      updateProfile(next);
      setProfiles(loadProfiles());
    },
    [activeProfile]
  );

  // Start playing a RankedStream at index
  const startStreamAt = useCallback(
    async (sess: PlaybackSession, idx: number, resumeSecs: number, banner?: string) => {
      const target = sess.streams[idx];
      if (!target || !target.url) return;

      if (stallTimerRef.current) window.clearTimeout(stallTimerRef.current);
      setFailoverBanner(banner || null);
      setLowerQualityOffer(null);
      setNotifySkipText("");
      setNotifySkipHint("");
      bufferCountRef.current = 0;
      bufferTimestampsRef.current = [];

      const updated: PlaybackSession = {
        ...sess,
        currentIdx: idx,
        startSecs: resumeSecs,
      };
      timePosRef.current = resumeSecs;
      durationRef.current = 0;
      eofHandledRef.current = false;
      introDbResolvedRef.current = false;
      introDbDataRef.current = { segments: [], outroAtMs: 0 };
      introAutoSkippedStartsRef.current = new Set();
      introAutoFallbackDoneRef.current = false;
      outroAutoSkippedRef.current = false;
      hasNextEpisodeRef.current = updated.item.type === "movie" ? false : null;
      setMarkers([]);
      setPaused(false);
      setSession(updated);
      setTimePos(resumeSecs);
      setDuration(0);

      // 12-second stall / no-picture failover timer (Alder rule)
      stallTimerRef.current = window.setTimeout(() => {
        const cur = sessionRef.current;
        if (!cur) return;
        if (cur.attempts + 1 < FAILOVER_MAX_TRIES && cur.currentIdx + 1 < cur.streams.length) {
          const nextIdx = cur.currentIdx + 1;
          const nextSess = { ...cur, attempts: cur.attempts + 1 };
          startStreamAt(
            nextSess,
            nextIdx,
            Math.max(timePosRef.current, cur.startSecs),
            `Stream timed out — switching to source ${nextIdx + 1}…`
          );
        } else {
          setFailoverBanner("Stream failed to start — click Sources to pick another.");
        }
      }, FAILOVER_STALL_MS);

      const remSub = activeProfile ? getTitleSubLang(activeProfile.id, canonicalTitleKey(updated.item.id, updated.videoId)) : null;
      const remSpeed = activeProfile ? getTitleSpeed(activeProfile.id, canonicalTitleKey(updated.item.id, updated.videoId)) : 1.0;
      setSpeed(remSpeed);
      setOriginalLang(null);
      if (activeProfile) {
        // Apply remembered subtitle language BEFORE loadfile so libmpv never flashes English on next episode
        if (remSub === "off") {
          await mpvApi.setProperty("sid", "no");
        } else if (remSub) {
          const found = findWorldLang(remSub);
          const slangPrefix = found ? `${found.iso3},${found.code}` : remSub;
          await mpvApi.setProperty("slang", `${slangPrefix},${activeProfile.settings.subLangs}`);
        } else {
          await mpvApi.setProperty("slang", activeProfile.settings.subLangs);
        }
      }
      await mpvApi.load(target.url, resumeSecs, updated.title, target.headers);
      if (Math.abs(remSpeed - 1.0) >= 0.01) {
        await mpvApi.setProperty("speed", String(remSpeed));
      }
      setAddonSubtitles([]);
      setAddonSubsLoading(true);

      // Fetch IntroDB markers for every started stream (both Play and SourcesModal)
      const parsedMeta = parseVideoId(updated.videoId);
      fetchIntroDbSegments(updated.item.id, parsedMeta.season, parsedMeta.episode)
        .then(({ segments, outroAtMs }) => {
          if (sessionRef.current?.videoId !== updated.videoId) return;
          introDbDataRef.current = { segments, outroAtMs };
          setMarkers(mergeTimelineMarkers(mkvChapters, segments, outroAtMs, durationRef.current * 1000));
          const introSeg = segments.find((s) => /intro|op/i.test(s.label));
          const recapSeg = segments.find((s) => /recap/i.test(s.label));
          const outroSeg = segments.find((s) => /outro|ed|credits/i.test(s.label));
          const payload: Record<string, { start_sec: number; end_sec: number }> = {};
          if (introSeg) payload.intro = { start_sec: introSeg.startMs / 1000, end_sec: introSeg.endMs / 1000 };
          if (recapSeg) payload.recap = { start_sec: recapSeg.startMs / 1000, end_sec: recapSeg.endMs / 1000 };
          if (outroSeg) {
            payload.outro = { start_sec: outroSeg.startMs / 1000, end_sec: outroSeg.endMs / 1000 };
          } else if (outroAtMs && durationRef.current > 0) {
            payload.outro = { start_sec: outroAtMs / 1000, end_sec: Math.max(outroAtMs / 1000 + 5, durationRef.current - 1) };
          }
          if (Object.keys(payload).length > 0) {
            mpvApi.command(["script-message", "introdb-segments", JSON.stringify(payload)]);
          }
        })
        .finally(() => {
          if (sessionRef.current?.videoId === updated.videoId) {
            introDbResolvedRef.current = true;
          }
        });

      const hashTask = Promise.race([
        desktopApi.computeOpenSubtitlesHash(target.url, target.headers).catch(() => null),
        new Promise<null>((res) => window.setTimeout(() => res(null), 1800)),
      ]);
      hashTask
        .then((osHash) =>
          fetchSubtitles(addons, updated.item.type, updated.videoId, {
            filename: target.raw.behaviorHints?.filename,
            videoHash: osHash?.hash,
            videoSize: osHash?.size,
            inlineSubtitles: target.raw.subtitles,
            preferredLangs: activeProfile?.settings.subLangs,
          })
        )
        .then((subs) => {
          if (sessionRef.current?.videoId === updated.videoId) {
            setAddonSubtitles(subs);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (sessionRef.current?.videoId === updated.videoId) {
            setAddonSubsLoading(false);
          }
        });
      if (activeProfile) {
        applySettingsToMpv(activeProfile.settings, Boolean(updated.isBinge), remSub);
      }
      fetchMeta(addons, updated.item.type, updated.item.id)
        .then((meta) => {
          if (sessionRef.current?.videoId !== updated.videoId) return;
          if (updated.item.type !== "movie") {
            hasNextEpisodeRef.current = Boolean(meta?.videos && findNextEpisode(meta.videos, updated.videoId, true));
          }
          const origLang = inferOriginalLanguage(meta);
          if (origLang) setOriginalLang(origLang);
          if (origLang && activeProfile && (activeProfile.settings.audioDubPreference ?? "original") === "original") {
            mpvApi.setProperty("alang", `${origLang},${activeProfile.settings.audioLangs}`);
          }
          mpvApi.command([
            "script-message",
            "content-metadata",
            JSON.stringify({
              content_type: updated.item.type === "series" ? "series" : "movie",
              imdb_id: updated.item.id,
              season: parsedMeta.season,
              episode: parsedMeta.episode,
              original_language: origLang ?? undefined,
            }),
          ]);
        })
        .catch(() => {
          mpvApi.command([
            "script-message",
            "content-metadata",
            JSON.stringify({
              content_type: updated.item.type === "series" ? "series" : "movie",
              imdb_id: updated.item.id,
              season: parsedMeta.season,
              episode: parsedMeta.episode,
            }),
          ]);
        });
      desktopApi.setDiscordActivity(
        updated.title,
        updated.subtitle || `${target.quality} · Alder`
      );
    },
    [activeProfile, addons, applySettingsToMpv]
  );

  // Press Play, It Plays (Alder)
  const playItem = useCallback(
    async (item: MetaPreview, videoId?: string, episodeLabel?: string, isBinge = false) => {
      if (!activeProfile) return;
      const targetId = videoId || item._progress?.videoId || item.id;
      const resumeSecs = computeSafeResumeSecs(item._progress, targetId);
      const parsedEp = parseVideoId(targetId);
      const fallbackSub =
        episodeLabel ||
        (parsedEp.season !== undefined && parsedEp.episode !== undefined
          ? `S${parsedEp.season} · E${parsedEp.episode}`
          : undefined);

      setFailoverBanner("Finding best source…");
      // Open player screen immediately while streams resolve in the background
      if (activeProfile.settings.autoPlayBest) {
        setSession({
          item,
          videoId: targetId,
          title: item.name,
          subtitle: fallbackSub,
          streams: [],
          currentIdx: 0,
          attempts: 0,
          startSecs: resumeSecs,
          isBinge,
        });
      }
      const raw = await fetchStreams(addons, item.type, targetId);
      const ranked = rankStreams(
        raw,
        activeProfile.settings.streamPreference,
        activeProfile.settings.streamingServerUrl,
        {
          disableP2P: activeProfile.settings.disableP2P,
          sortOrder: activeProfile.settings.streamSortOrder ?? "quality_size",
          videoId: targetId,
          titleName: item.name,
        }
      );

      if (ranked.length === 0) {
        setSession(null);
        setFailoverBanner(null);
        setSourcesModal({ item, videoId: targetId, label: episodeLabel, streams: [], loading: false });
        return;
      }

      if (!activeProfile.settings.autoPlayBest) {
        setSession(null);
        setFailoverBanner(null);
        setSourcesModal({ item, videoId: targetId, label: episodeLabel, streams: ranked, loading: false });
        return;
      }

      const newSess: PlaybackSession = {
        item,
        videoId: targetId,
        title: item.name,
        subtitle: fallbackSub,
        streams: ranked,
        currentIdx: 0,
        attempts: 0,
        startSecs: resumeSecs,
        isBinge,
      };
      await startStreamAt(newSess, 0, resumeSecs);

      // Enrich series HUD subtitle with exact episode title
      if (item.type === "series" && parsedEp.season !== undefined && parsedEp.episode !== undefined) {
        fetchMeta(addons, item.type, item.id)
          .then((meta) => {
            const ep = meta?.videos?.find((v) => v.id === targetId);
            const epName = ep?.title || ep?.name;
            if (!epName) return;
            const richSub = `S${parsedEp.season} · E${parsedEp.episode} — ${epName}`;
            setSession((prev) =>
              prev && prev.videoId === targetId ? { ...prev, subtitle: richSub } : prev
            );
            desktopApi.setDiscordActivity(item.name, richSub);
          })
          .catch(() => {});
      }
    },
    [activeProfile, addons, mkvChapters, startStreamAt]
  );

  const openSources = useCallback(
    async (item: MetaPreview, videoId?: string, label?: string) => {
      if (!activeProfile) return;
      const targetId = videoId || item.id;
      setSourcesModal({ item, videoId: targetId, label, streams: [], loading: true });
      const raw = await fetchStreams(addons, item.type, targetId);
      const ranked = rankStreams(
        raw,
        activeProfile.settings.streamPreference,
        activeProfile.settings.streamingServerUrl,
        {
          disableP2P: activeProfile.settings.disableP2P,
          sortOrder: activeProfile.settings.streamSortOrder ?? "quality_size",
          videoId: targetId,
          titleName: item.name,
        }
      );
      setSourcesModal({ item, videoId: targetId, label, streams: ranked, loading: false });
    },
    [activeProfile, addons]
  );

  const persistPlaybackProgress = useCallback(async (ended = false) => {
    const cur = sessionRef.current;
    if (!cur || !activeProfile || durationRef.current <= 30) return;
    const effectiveOffset = ended ? Math.floor(durationRef.current) : Math.floor(timePosRef.current);
    if (!ended && effectiveOffset < 5) return;

    const durSec = Math.floor(durationRef.current);
    const ratio = durSec > 0 ? effectiveOffset / durSec : 0;
    const isFinished = ended || ratio >= 0.9;

    let nextEp: ReturnType<typeof findNextEpisode> = null;
    if (isFinished && cur.item.type !== "movie") {
      try {
        const meta = await fetchMeta(addons, cur.item.type, cur.item.id);
        if (meta?.videos) {
          nextEp = findNextEpisode(meta.videos, cur.videoId, false);
        }
      } catch {
        // ignore meta lookup failure
      }
    }

    const parsed = parseVideoId(nextEp ? nextEp.id : cur.videoId);
    const updatedProgress = nextEp
      ? {
          timeOffset: 0,
          duration: durSec,
          videoId: nextEp.id,
          season: nextEp.season ?? parsed.season,
          episode: nextEp.episode ?? nextEp.number ?? parsed.episode,
          nextEpisodePending: true,
        }
      : {
          timeOffset: isFinished ? 0 : effectiveOffset,
          duration: durSec,
          videoId: cur.videoId,
          season: parsed.season,
          episode: parsed.episode,
        };
    const targetId = resolveLibraryTargetId(rawLibraryMapRef.current, cur.item, cur.videoId);
    const updatedItem: MetaPreview = {
      ...cur.item,
      id: targetId,
      imdb_id: extractImdbId(targetId, cur.item.imdb_id, cur.videoId),
      _progress: isFinished && !nextEp ? undefined : updatedProgress,
    };

    const existingRaw = rawLibraryMapRef.current.get(targetId);
    const putObj = buildStremioLibraryPutItem(existingRaw, {
      id: targetId,
      type: cur.item.type,
      name: cur.item.name,
      poster: cur.item.poster,
      background: cur.item.background,
      timeOffsetSec: isFinished ? 0 : effectiveOffset,
      durationSec: durSec,
      videoId: nextEp ? nextEp.id : cur.videoId,
      nextEpisodePending: Boolean(nextEp),
      finished: isFinished && !nextEp,
    });
    rawLibraryMapRef.current.set(targetId, putObj);

    const staleAliases = findMatchingRawLibraryItems(rawLibraryMapRef.current, updatedItem).filter(
      (raw) => String(raw._id) !== targetId && Number(raw.state?.timeOffset || 0) > 0
    );
    const clearedAliases = staleAliases.map((raw) => {
      const rewound = buildStremioLibraryPutItem(raw, {
        id: String(raw._id),
        type: raw.type || cur.item.type,
        name: raw.name || cur.item.name,
        poster: raw.poster,
        background: raw.background,
        clearProgress: true,
      });
      rawLibraryMapRef.current.set(String(raw._id), rewound);
      return rewound;
    });

    setLibraryItems((prev) => {
      const inLib = !putObj.removed;
      const next = inLib
        ? [updatedItem, ...prev.filter((x) => !isSameLibraryTitle(x, updatedItem))]
        : prev.map((x) => (isSameLibraryTitle(x, updatedItem) ? { ...x, _progress: updatedItem._progress } : x));
      if (!activeProfile.authKey) {
        localStorage.setItem(`alder_guest_lib_${activeProfile.id}`, JSON.stringify(next));
      }
      return next;
    });
    setContinueWatching((prev) => {
      const filtered = prev.filter((x) => !isSameLibraryTitle(x, updatedItem));
      if (nextEp || (!isFinished && ratio < 0.9)) {
        return [updatedItem, ...filtered];
      }
      return filtered;
    });
    setSelectedItem((prev) =>
      prev && isSameLibraryTitle(prev, updatedItem) ? { ...prev, _progress: updatedItem._progress } : prev
    );

    if (activeProfile.authKey) {
      await saveLibraryItems(activeProfile.authKey, [putObj, ...clearedAliases]).catch(() => {});
    }
  }, [activeProfile, addons]);

  const handleRemoveFromContinueWatching = useCallback(
    async (item: MetaPreview) => {
      if (!activeProfile) return;
      const matchingRaw = findMatchingRawLibraryItems(rawLibraryMapRef.current, item);
      const putItems =
        matchingRaw.length > 0
          ? matchingRaw.map((raw) => {
              const rewound = buildStremioLibraryPutItem(raw, {
                id: String(raw._id),
                type: raw.type || item.type,
                name: raw.name || item.name,
                poster: raw.poster || item.poster,
                background: raw.background || item.background,
                clearProgress: true,
              });
              rawLibraryMapRef.current.set(String(raw._id), rewound);
              return rewound;
            })
          : [
              buildStremioLibraryPutItem(undefined, {
                id: item.id,
                type: item.type,
                name: item.name,
                poster: item.poster,
                background: item.background,
                clearProgress: true,
              }),
            ];

      setContinueWatching((prev) => prev.filter((x) => !isSameLibraryTitle(x, item)));
      setLibraryItems((prev) => {
        const next = prev.map((x) =>
          isSameLibraryTitle(x, item) ? { ...x, _progress: undefined } : x
        );
        if (!activeProfile.authKey) {
          localStorage.setItem(`alder_guest_lib_${activeProfile.id}`, JSON.stringify(next));
        }
        return next;
      });
      setSelectedItem((prev) =>
        prev && isSameLibraryTitle(prev, item) ? { ...prev, _progress: undefined } : prev
      );

      if (activeProfile.authKey) {
        try {
          await saveLibraryItems(activeProfile.authKey, putItems);
        } catch {
          showToast("Failed to sync removal with Stremio");
          return;
        }
      }
      showToast(`Removed “${item.name}” from Continue Watching`);
    },
    [activeProfile, showToast]
  );

  // Periodic 20s progress sync so closing the window directly still saves Continue Watching
  useEffect(() => {
    if (!session) return;
    const id = window.setInterval(() => {
      persistPlaybackProgress();
    }, 20_000);
    return () => window.clearInterval(id);
  }, [session?.videoId, persistPlaybackProgress]);

  const stopPlayback = useCallback(async (skipSave = false) => {
    if (stallTimerRef.current) window.clearTimeout(stallTimerRef.current);
    const savePromise = skipSave ? Promise.resolve() : persistPlaybackProgress(false);
    // Clear player UI immediately so returning to menu is instant
    timePosRef.current = 0;
    durationRef.current = 0;
    setSession(null);
    setFailoverBanner(null);
    setLowerQualityOffer(null);
    setNotifySkipText("");
    setNotifySkipHint("");
    if (activeProfile) {
      desktopApi.setDiscordActivity("Browsing Alder", activeProfile.name);
    }
    await Promise.allSettled([savePromise, mpvApi.stop()]);
  }, [activeProfile, persistPlaybackProgress]);

  const handleEndOfFile = useCallback(async () => {
    const cur = sessionRef.current;
    if (!cur || eofHandledRef.current || durationRef.current <= 30) return;
    eofHandledRef.current = true;
    await persistPlaybackProgress(true);
    if (cur.item.type !== "movie") {
      try {
        const meta = await fetchMeta(addons, cur.item.type, cur.item.id);
        const nextEp = meta?.videos ? findNextEpisode(meta.videos, cur.videoId, true) : null;
        if (nextEp) {
          const label = `S${nextEp.season ?? 1} · E${nextEp.episode ?? nextEp.number ?? 1}${
            nextEp.title || nextEp.name ? ` — ${nextEp.title || nextEp.name}` : ""
          }`;
          await playItem({ ...cur.item, _progress: undefined }, nextEp.id, label, true);
          return;
        }
      } catch {
        // fall through to stopPlayback
      }
    }
    await stopPlayback(true);
  }, [addons, persistPlaybackProgress, playItem, stopPlayback]);

  // Re-merge timeline markers when duration or MKV chapters arrive after IntroDB
  useEffect(() => {
    if (!session) return;
    const { segments, outroAtMs } = introDbDataRef.current;
    if (segments.length === 0 && outroAtMs <= 0 && mkvChapters.length === 0) return;
    setMarkers(mergeTimelineMarkers(mkvChapters, segments, outroAtMs, duration * 1000));
  }, [session?.videoId, mkvChapters, duration]);

  // Auto-skip intros/recaps on series (binge or Always, verified or automatic fallback)
  useEffect(() => {
    if (!session || !activeProfile || session.item.type === "movie") return;
    if (duration <= 180) return;

    const introMarkers = markers.filter(
      (m) => (m.type === "intro" || m.type === "recap") && m.endMs && m.endMs > m.timeMs
    );
    const hasVerifiedIntro = introMarkers.length > 0;
    const decision = shouldAutoSkipIntro({
      alwaysSkip: activeProfile.settings.autoSkipIntro,
      bingeSkip: activeProfile.settings.autoSkipBinge !== false,
      isBinge: Boolean(session.isBinge),
      mode: activeProfile.settings.autoSkipMode ?? "verified_only",
      hasVerifiedIntro,
    });

    if (decision === "verified") {
      const nowMs = timePos * 1000;
      const active = introMarkers.find(
        (m) => m.endMs && nowMs >= m.timeMs && nowMs < m.endMs - 1000 && !introAutoSkippedStartsRef.current.has(m.timeMs)
      );
      if (active?.endMs) {
        introAutoSkippedStartsRef.current.add(active.timeMs);
        void mpvApi.command(["seek", String(active.endMs / 1000), "absolute"]);
      }
    } else if (
      decision === "auto" &&
      introDbResolvedRef.current &&
      !introAutoFallbackDoneRef.current &&
      timePos >= 3 &&
      timePos <= 20
    ) {
      introAutoFallbackDoneRef.current = true;
      const targetSec = Math.min(timePos + 85, Math.max(0, duration - 5));
      void mpvApi.command(["seek", String(targetSec), "absolute"]);
    }
  }, [session?.videoId, session?.isBinge, session?.item.type, timePos, duration, markers, activeProfile?.settings]);

  // Auto-skip outros/credits on series (Netflix-style binge or Always, verified or automatic window)
  useEffect(() => {
    if (!session || !activeProfile || session.item.type === "movie") return;
    if (outroAutoSkippedRef.current || eofHandledRef.current || duration <= 180) return;

    const credits = markers.find((m) => m.type === "credits" && m.timeMs > 60_000);
    const decision = shouldAutoSkipOutro({
      alwaysSkip: activeProfile.settings.autoSkipOutro,
      bingeSkip: activeProfile.settings.autoSkipOutroBinge !== false,
      isBinge: Boolean(session.isBinge),
      mode: activeProfile.settings.autoSkipOutroMode ?? "verified_only",
      hasVerifiedOutro: Boolean(credits),
      hasNextEpisode: hasNextEpisodeRef.current !== false,
    });

    if (decision === "verified" && credits && timePos * 1000 >= credits.timeMs) {
      outroAutoSkippedRef.current = true;
      void handleEndOfFile();
    } else if (
      decision === "auto" &&
      introDbResolvedRef.current &&
      (duration - timePos) * 1000 <= autoOutroWindowMs(duration * 1000)
    ) {
      outroAutoSkippedRef.current = true;
      void handleEndOfFile();
    }
  }, [session?.videoId, session?.isBinge, session?.item.type, timePos, duration, markers, activeProfile?.settings, handleEndOfFile]);

  // Subscribe to mpv events & properties
  useEffect(() => {
    let unlistenProp: (() => void) | undefined;
    let unlistenEv: (() => void) | undefined;
    let unlistenDrop: (() => void) | undefined;

    const syncRtxState = async () => {
      try {
        const [persisted, active, reason] = await Promise.all([
          mpvApi.getProperty("user-data/rtx-vsr-persisted-enabled"),
          mpvApi.getProperty("user-data/rtx-vsr-active"),
          mpvApi.getProperty("user-data/rtx-vsr-reason"),
        ]);
        if (persisted !== null) setRtxVsrPersisted(persisted === "yes" || persisted === "true");
        if (active !== null) setRtxVsrActive(active === "yes" || active === "true");
        if (reason !== null) setRtxVsrReason(reason);
      } catch {
        // ignore
      }
    };

    syncRtxState();

    mpvApi
      .onProperty((name, value) => {
        if (name === "time-pos" && typeof value === "number") {
          timePosRef.current = value;
          setTimePos(value);
          if (value > 0.5 && stallTimerRef.current) {
            window.clearTimeout(stallTimerRef.current);
            stallTimerRef.current = undefined;
            setFailoverBanner(null);
          }
        } else if (name === "duration" && typeof value === "number") {
          durationRef.current = value;
          setDuration(value);
          const cur = sessionRef.current;
          if (
            cur &&
            cur.startSecs === 0 &&
            value > 60 &&
            timePosRef.current > 30 &&
            (timePosRef.current / value >= 0.9 || value - timePosRef.current <= 15)
          ) {
            timePosRef.current = 0;
            setTimePos(0);
            mpvApi.command(["seek", "0", "absolute"]);
          }
        } else if (name === "eof-reached" && Boolean(value)) {
          void handleEndOfFile();
        } else if (name === "pause") {
          setPaused(Boolean(value));
        } else if (name === "demuxer-cache-duration" && typeof value === "number") {
          setCacheDuration(value);
        } else if (name === "paused-for-cache") {
          const isBuf = Boolean(value);
          setBuffering(isBuf);
          if (isBuf && sessionRef.current && timePosRef.current > 2) {
            const nowMs = Date.now();
            bufferTimestampsRef.current = bufferTimestampsRef.current
              .filter((t) => nowMs - t <= 45_000)
              .concat(nowMs);
            bufferCountRef.current = bufferTimestampsRef.current.length;
            if (bufferTimestampsRef.current.length >= 3) {
              const cur = sessionRef.current;
              const nextIdx =
                cur.currentIdx + 1 < cur.streams.length
                  ? cur.currentIdx + 1
                  : findLowerQualityFallback(cur.streams, cur.currentIdx);
              if (nextIdx !== null && nextIdx !== cur.currentIdx) {
                const autoSwitch = activeProfile?.settings.autoSwitchOnBuffer !== false;
                if (autoSwitch && cur.attempts < FAILOVER_MAX_TRIES + 2) {
                  bufferTimestampsRef.current = [];
                  startStreamAt(
                    { ...cur, attempts: cur.attempts + 1 },
                    nextIdx,
                    Math.floor(timePosRef.current),
                    "Heavy buffering — switched to next stream…"
                  );
                } else {
                  setLowerQualityOffer(nextIdx);
                }
              }
            }
          }
        } else if (name === "volume" && typeof value === "number") {
          setVolume(value);
        } else if (name === "mute") {
          setMuted(Boolean(value));
        } else if (name === "speed" && typeof value === "number") {
          setSpeed(value);
        } else if (name === "sid") {
          if (value === false || value === null || value === undefined || value === "no") {
            setActiveSid("no");
          } else {
            setActiveSid(String(value));
          }
        } else if (name === "track-list" && Array.isArray(value)) {
          setTracks(value);
        } else if (name === "chapter-list" && Array.isArray(value)) {
          setMkvChapters(
            value.map((c: any) => ({
              title: c.title || "Chapter",
              startMs: Math.round((c.time || 0) * 1000),
            }))
          );
        } else if (name === "user-data/rtx-vsr-active") {
          setRtxVsrActive(Boolean(value));
        } else if (name === "user-data/rtx-vsr-persisted-enabled") {
          setRtxVsrPersisted(Boolean(value));
        } else if (name === "user-data/rtx-vsr-reason" && typeof value === "string") {
          setRtxVsrReason(value);
        } else if (name === "user-data/notify-skip-text") {
          setNotifySkipText(typeof value === "string" ? value : "");
        } else if (name === "user-data/notify-skip-hint") {
          setNotifySkipHint(typeof value === "string" ? value : "");
        } else if (name === "user-data/sub-autosync-status") {
          setSubAutoSyncStatus(typeof value === "string" ? value : "");
        } else if (name === "sub-delay" && typeof value === "number") {
          setMpvSubDelay(Number(value.toFixed(2)));
        }
      })
      .then((fn) => {
        unlistenProp = fn;
      });

    mpvApi
      .onEvent((ev) => {
        if (ev.event === "start-file" || ev.event === "file-loaded") {
          syncRtxState();
          if (ev.event === "file-loaded" && activeProfile && sessionRef.current) {
            const remSpeed = getTitleSpeed(
              activeProfile.id,
              canonicalTitleKey(sessionRef.current.item.id, sessionRef.current.videoId)
            );
            if (Math.abs(remSpeed - 1.0) >= 0.01) {
              mpvApi.setProperty("speed", String(remSpeed));
              setSpeed(remSpeed);
            }
          }
        } else if (ev.event === "playback-restart") {
          if (stallTimerRef.current) {
            window.clearTimeout(stallTimerRef.current);
            stallTimerRef.current = undefined;
          }
          setFailoverBanner(null);
          syncRtxState();
        } else if (ev.event === "end-file" && ev.reason === 0) {
          void handleEndOfFile();
        } else if (ev.event === "end-file" && ev.reason === 4) {
          // reason 4 = MPV_END_FILE_REASON_ERROR -> auto-failover!
          const cur = sessionRef.current;
          if (
            cur &&
            cur.attempts + 1 < FAILOVER_MAX_TRIES &&
            cur.currentIdx + 1 < cur.streams.length
          ) {
            const nextIdx = cur.currentIdx + 1;
            startStreamAt(
              { ...cur, attempts: cur.attempts + 1 },
              nextIdx,
              Math.max(timePosRef.current, cur.startSecs),
              `Source failed (${ev.error || "error"}) — trying next source…`
            );
          } else {
            setFailoverBanner("Playback failed across 3 sources — choose another in Sources.");
          }
        }
      })
      .then((fn) => {
        unlistenEv = fn;
      });

    if (isTauri()) {
      listen<string[]>("app:drop-files", (e) => {
        const files = e.payload || [];
        for (const f of files) {
          const lower = f.toLowerCase();
          if (/\.(srt|ass|ssa|vtt|sub|smi|sami)$/.test(lower)) {
            desktopApi
              .prepareSubtitleFile(f)
              .then((prepared) => mpvApi.command(["sub-add", prepared, "select"]))
              .catch(() => mpvApi.command(["sub-add", f, "select"]));
          } else if (/\.(mp4|mkv|avi|mov|webm|m4v|ts|mp3|flac)$/.test(lower)) {
            const name = f.split(/[\\/]/).pop() || "Local File";
            const isEp = /(?:s\d{1,2}e\d{1,2}|\d{1,2}x\d{2}|episode|ep\.?\s*\d+)/i.test(name);
            setSession({
              item: { id: f, type: isEp ? "series" : "movie", name },
              videoId: f,
              title: name,
              streams: [],
              currentIdx: 0,
              attempts: 0,
              startSecs: 0,
            });
            mpvApi.load(f, 0, name).then(() => {
              mpvApi.command([
                "script-message",
                "content-metadata",
                JSON.stringify({ content_type: isEp ? "series" : "movie" }),
              ]);
            });
          }
        }
      }).then((fn) => {
        unlistenDrop = fn;
      });
    }

    return () => {
      unlistenProp?.();
      unlistenEv?.();
      unlistenDrop?.();
    };
  }, [startStreamAt, handleEndOfFile]);

  const handleOpenLocalFilePrompt = async () => {
    const picked = await desktopApi.pickMediaFile();
    const path = picked || window.prompt("Enter local video path, magnet:, or stream URL:");
    if (!path?.trim()) return;
    const trimmed = path.trim();
    const title = trimmed.split(/[\\/]/).pop() || "Stream";
    const isEp = /(?:s\d{1,2}e\d{1,2}|\d{1,2}x\d{2}|episode|ep\.?\s*\d+)/i.test(title);
    setSession({
      item: { id: trimmed, type: isEp ? "series" : "movie", name: title },
      videoId: trimmed,
      title,
      streams: [],
      currentIdx: 0,
      attempts: 0,
      startSecs: 0,
    });
    await mpvApi.load(trimmed, 0, title);
    mpvApi.command([
      "script-message",
      "content-metadata",
      JSON.stringify({ content_type: isEp ? "series" : "movie" }),
    ]);
  };

  // Handle CLI launch arguments (local video file or stremio:// addon link)
  useEffect(() => {
    if (!activeProfile) return;
    desktopApi.getLaunchArgs().then(async (args) => {
      const arg = args.find((a) => a.trim().length > 0);
      if (!arg) return;
      if (/^stremio:\/\//i.test(arg)) {
        try {
          const addon = await fetchAddonManifest(arg.replace(/^stremio:\/\//i, "https://"));
          setAddons((prev) => [...prev.filter((x) => x.transportUrl !== addon.transportUrl), addon]);
          showToast(`Installed addon: ${addon.manifest.name}`);
        } catch {
          showToast("Could not install addon from stremio:// link");
        }
      } else if (/\.(mp4|mkv|avi|mov|webm|m4v|ts|mp3|flac)$/i.test(arg)) {
        const title = arg.split(/[\\/]/).pop() || "Local File";
        setSession({
          item: { id: arg, type: "movie", name: title },
          videoId: arg,
          title,
          streams: [],
          currentIdx: 0,
          attempts: 0,
          startSecs: 0,
        });
        await mpvApi.load(arg, 0, title);
      }
    });
  }, [activeProfile?.id]);

  if (!activeProfile) {
    return (
      <ProfilePicker
        profiles={profiles}
        onSelect={(p) => {
          setActiveProfileId(p.id);
          setActiveProfile(p);
        }}
        onProfilesChanged={() => setProfiles(loadProfiles())}
      />
    );
  }

  return (
    <>
      {!session && (
        <div className="app-shell">
          <NavRail
            activeTab={tab}
            onSelectTab={(t) => {
              setSelectedItem(null);
              setTab(t);
            }}
            profile={activeProfile}
            onSwitchProfile={() => {
              setActiveProfileId(null);
              setActiveProfile(null);
            }}
            onOpenLocalFile={handleOpenLocalFilePrompt}
            isFullscreen={isFullscreen}
            onToggleFullscreen={toggleFullscreen}
            autoHide={activeProfile.settings.autoHideNav}
          />

          <main className="main-content">
            {selectedItem ? (
              <DetailsPage
                preview={selectedItem}
                addons={addons}
                settings={activeProfile.settings}
                inLibrary={libraryItems.some((l) => l.id === selectedItem.id)}
                watchedVideoIds={
                  watchedTick >= 0
                    ? getWatchedVideoIds(activeProfile.id, selectedItem.id)
                    : undefined
                }
                onMarkWatched={async (item, videoIds, watched) => {
                  setWatchedVideoIds(activeProfile.id, item.id, videoIds, watched);
                  setWatchedTick((t) => t + 1);
                  if (activeProfile.authKey) {
                    const lastId = videoIds[videoIds.length - 1];
                    const putObj = buildStremioLibraryPutItem(
                      rawLibraryMapRef.current.get(item.id),
                      {
                        id: item.id,
                        type: item.type,
                        name: item.name,
                        poster: item.poster,
                        background: item.background,
                        videoId: lastId,
                        finished: watched,
                        timeOffsetSec: watched ? 100 : 0,
                        durationSec: 100,
                      }
                    );
                    rawLibraryMapRef.current.set(item.id, putObj);
                    saveLibraryItem(activeProfile.authKey, putObj).catch(() => {});
                  }
                  if (watched && item.type === "movie") {
                    setContinueWatching((prev) => prev.filter((c) => !isSameLibraryTitle(c, item)));
                    if (activeProfile.authKey) {
                      const dupes = findMatchingRawLibraryItems(rawLibraryMapRef.current, item)
                        .filter((raw) => String(raw._id) !== item.id && Number(raw.state?.timeOffset || 0) > 0)
                        .map((raw) => {
                          const rewound = buildStremioLibraryPutItem(raw, {
                            id: String(raw._id),
                            type: raw.type || item.type,
                            name: raw.name || item.name,
                            clearProgress: true,
                          });
                          rawLibraryMapRef.current.set(String(raw._id), rewound);
                          return rewound;
                        });
                      if (dupes.length > 0) {
                        saveLibraryItems(activeProfile.authKey, dupes).catch(() => {});
                      }
                    }
                  }
                  showToast(
                    watched
                      ? videoIds.length > 1
                        ? `Marked ${videoIds.length} episodes as watched`
                        : "Marked as watched"
                      : "Marked as unwatched"
                  );
                }}
                onToggleLibrary={async (item) => {
                  const exists = libraryItems.some((l) => l.id === item.id);
                  const nextLib = exists
                    ? libraryItems.filter((x) => x.id !== item.id)
                    : [item, ...libraryItems];
                  setLibraryItems(nextLib);
                  if (activeProfile.authKey) {
                    const putObj = buildStremioLibraryPutItem(
                      rawLibraryMapRef.current.get(item.id),
                      {
                        id: item.id,
                        type: item.type,
                        name: item.name,
                        poster: item.poster,
                        background: item.background,
                        inLibrary: !exists,
                      }
                    );
                    rawLibraryMapRef.current.set(item.id, putObj);
                    await saveLibraryItem(activeProfile.authKey, putObj);
                  } else {
                    localStorage.setItem(
                      `alder_guest_lib_${activeProfile.id}`,
                      JSON.stringify(nextLib)
                    );
                  }
                  showToast(exists ? "Removed from My Alder" : "Added to My Alder");
                }}
                onRemoveContinue={handleRemoveFromContinueWatching}
                onPlay={playItem}
                onShowSources={openSources}
                onBack={() => setSelectedItem(null)}
              />
            ) : tab === "home" ? (
              <HomePage
                hero={
                  activeProfile.settings.heroSource === "off"
                    ? null
                    : continueWatching[0] || rails[0]?.items[0] || null
                }
                heroItems={
                  activeProfile.settings.heroSource === "off"
                    ? []
                    : activeProfile.settings.heroSource === "anime_schedule"
                    ? (animeRails[0]?.items || []).slice(0, 6)
                    : (rails[0]?.items || []).slice(0, 6)
                }
                hideHero={activeProfile.settings.heroSource === "off"}
                hideRatings={activeProfile.settings.ratingsDisplay === "off"}
                posterRatings={activeProfile.settings.posterRatings !== false}
                rpdbApiKey={activeProfile.settings.rpdbApiKey}
                continueWatching={continueWatching}
                rails={rails}
                loading={loadingCatalogs}
                onOpenDetails={setSelectedItem}
                onPlayNow={(it) => playItem(it)}
                onShowSources={(it) => openSources(it)}
                onRemoveContinue={handleRemoveFromContinueWatching}
              />
            ) : tab === "discover" ? (
              <DiscoverPage
                addons={addons}
                hideRatings={activeProfile.settings.ratingsDisplay === "off"}
                posterRatings={activeProfile.settings.posterRatings !== false}
                rpdbApiKey={activeProfile.settings.rpdbApiKey}
                onOpenDetails={setSelectedItem}
                onPlayNow={(it) => playItem(it)}
              />
            ) : tab === "anime" ? (
              <HomePage
                heading="Anime Daily Schedule"
                hero={
                  activeProfile.settings.heroSource === "off"
                    ? null
                    : animeRails[0]?.items[0] || null
                }
                heroItems={
                  activeProfile.settings.heroSource === "off"
                    ? []
                    : (animeRails[0]?.items || []).slice(0, 6)
                }
                hideHero={activeProfile.settings.heroSource === "off"}
                hideRatings={activeProfile.settings.ratingsDisplay === "off"}
                posterRatings={activeProfile.settings.posterRatings !== false}
                rpdbApiKey={activeProfile.settings.rpdbApiKey}
                continueWatching={[]}
                rails={animeRails}
                loading={loadingCatalogs}
                onOpenDetails={async (it) => {
                  if (it.id.startsWith("anilist:") || it.id.startsWith("mal:")) {
                    try {
                      const matches = await fetchCatalog(DEFAULT_CINEMETA_ADDON, "series", "top", {
                        search: it.name,
                      });
                      if (matches[0]) {
                        setSelectedItem({
                          ...matches[0],
                          poster: matches[0].poster || it.poster,
                          background: matches[0].background || it.background,
                          description: matches[0].description || it.description,
                        });
                        return;
                      }
                    } catch {
                      // fallback to opening item as-is
                    }
                  }
                  setSelectedItem(it);
                }}
                onPlayNow={(it) => playItem(it)}
                onShowSources={(it) => openSources(it)}
              />
            ) : tab === "library" ? (
              <LibraryPage
                items={libraryItems}
                hideRatings={activeProfile.settings.ratingsDisplay === "off"}
                posterRatings={activeProfile.settings.posterRatings !== false}
                rpdbApiKey={activeProfile.settings.rpdbApiKey}
                onOpenDetails={setSelectedItem}
                onPlayNow={(it) => playItem(it)}
              />
            ) : tab === "search" ? (
              <SearchPage
                profileId={activeProfile.id}
                addons={addons}
                hideRatings={activeProfile.settings.ratingsDisplay === "off"}
                posterRatings={activeProfile.settings.posterRatings !== false}
                rpdbApiKey={activeProfile.settings.rpdbApiKey}
                state={searchState}
                onChangeState={setSearchState}
                onOpenDetails={setSelectedItem}
                onPlayNow={(it) => playItem(it)}
              />
            ) : tab === "addons" ? (
              <AddonsPage
                profile={activeProfile}
                addons={addons}
                onAddonsUpdated={setAddons}
              />
            ) : (
              <SettingsPage
                profile={activeProfile}
                rtxVsrActive={rtxVsrActive}
                onUpdateSettings={handleUpdateSettings}
                onUpdateProfile={(next) => {
                  setActiveProfile(next);
                  updateProfile(next);
                  setProfiles(loadProfiles());
                }}
                onProfileDeleted={() => {
                  setProfiles(loadProfiles());
                  setActiveProfile(null);
                }}
              />
            )}
          </main>
        </div>
      )}

      {sourcesModal && (
        <SourcesModal
          title={sourcesModal.label ? `${sourcesModal.item.name} · ${sourcesModal.label}` : sourcesModal.item.name}
          streams={sourcesModal.streams}
          loading={sourcesModal.loading}
          onPick={(idx) => {
            const modal = sourcesModal;
            setSourcesModal(null);
            const resumeSecs = computeSafeResumeSecs(modal.item._progress, modal.videoId);
            const sess: PlaybackSession = {
              item: modal.item,
              videoId: modal.videoId,
              title: modal.item.name,
              subtitle: modal.label,
              streams: modal.streams,
              currentIdx: idx,
              attempts: 0,
              startSecs: resumeSecs,
            };
            startStreamAt(sess, idx, resumeSecs);
          }}
          onClose={() => setSourcesModal(null)}
        />
      )}

      {session && (
        <PlayerOverlay
          videoId={session.videoId}
          title={session.title}
          subtitle={session.subtitle}
          timePos={timePos}
          duration={duration}
          paused={paused}
          buffering={buffering}
          volume={volume}
          muted={muted}
          speed={speed}
          onSpeedChange={(nextSpeed) => {
            const clamped = Math.min(2.0, Math.max(0.25, Math.round(nextSpeed * 20) / 20));
            setSpeed(clamped);
            mpvApi.setProperty("speed", String(clamped));
            setTitleSpeed(activeProfile.id, canonicalTitleKey(session.item.id, session.videoId), clamped);
          }}
          activeSid={activeSid}
          originalLang={originalLang}
          onShowToast={showToast}
          tracks={tracks}
          addonSubtitles={addonSubtitles}
          addonSubsLoading={addonSubsLoading}
          cacheDuration={cacheDuration}
          rememberedSubLang={getTitleSubLang(activeProfile.id, canonicalTitleKey(session.item.id, session.videoId))}
          onRememberSubLang={(code) => setTitleSubLang(activeProfile.id, canonicalTitleKey(session.item.id, session.videoId), code)}
          markers={markers}
          rtxVsrActive={rtxVsrActive}
          rtxVsrPersisted={rtxVsrPersisted}
          rtxVsrReason={rtxVsrReason}
          notifySkipText={notifySkipText}
          notifySkipHint={notifySkipHint}
          mpvSubDelay={mpvSubDelay}
          subAutoSyncStatus={subAutoSyncStatus}
          settings={activeProfile.settings}
          streams={session.streams}
          currentStreamIdx={session.currentIdx}
          failoverBanner={failoverBanner}
          lowerQualityOffer={lowerQualityOffer}
          onSwitchStream={(idx) => {
            startStreamAt(session, idx, Math.floor(timePosRef.current));
          }}
          onUpdateSettings={handleUpdateSettings}
          onBack={() => stopPlayback(false)}
          isFullscreen={isFullscreen}
          onToggleFullscreen={toggleFullscreen}
          onNextEpisode={
            session.item.type === "series"
              ? async () => {
                  const meta = await fetchMeta(addons, session.item.type, session.item.id);
                  if (!meta?.videos) return;
                  const nextEp = findNextEpisode(meta.videos, session.videoId);
                  if (!nextEp) {
                    showToast("No next episode available");
                    return;
                  }
                  const label = `S${nextEp.season ?? 1}E${nextEp.episode ?? nextEp.number ?? 1} · ${nextEp.title || nextEp.name || ""}`;
                  await playItem({ ...session.item, _progress: undefined }, nextEp.id, label, true);
                }
              : undefined
          }
        />
      )}

      {toast && (
        <div
          style={{
            position: "fixed",
            left: 28,
            bottom: 24,
            zIndex: 200,
            background: "rgba(18, 20, 26, 0.94)",
            border: "1px solid var(--border-strong)",
            padding: "10px 18px",
            borderRadius: 12,
            fontSize: 13.5,
            boxShadow: "0 12px 32px rgba(0,0,0,0.5)",
          }}
        >
          {toast}
        </div>
      )}
    </>
  );
};
