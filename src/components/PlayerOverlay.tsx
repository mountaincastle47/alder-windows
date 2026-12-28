import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  FastForward,
  FilePlus,
  Maximize2,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Sparkles,
  Subtitles,
  X,
} from "lucide-react";
import { VolumeIcon } from "./VolumeIcon";
import {
  clampVolume,
  formatVolumeBarLabel,
  formatVolumeHudLabel,
  getVolumeTier,
  MAX_VOLUME,
  VOLUME_HUD_DURATION_MS,
  VOLUME_STEP,
  volumeFillPercent,
} from "../services/volume";
import { parseLangPrefs } from "../services/languages";
import { desktopApi, mpvApi } from "../services/mpv";
import {
  filterLanguageGroupsToPreferred,
  groupSubtitlesByLanguage,
  normalizeSubtitleLang,
  pickAutoSubtitleGroup,
  pickBestReferenceSubtitle,
  pickConsensusReferenceCandidates,
  rankSubtitleCandidates,
} from "../services/stremio";
import {
  createSkipPromptState,
  dismissSkipPrompt,
  findActiveSkippableMarker,
  NEXT_EP_PROMPT_DURATION_MS,
  resetSkipPromptOnSeek,
  SKIP_PROMPT_DURATION_MS,
  stepSkipPrompt,
} from "../services/timelineMarkers";
import type {
  AddonSubtitle,
  Anime4KPreset,
  AudioPreset,
  MpvTrack,
  ProfileSettings,
  RankedStream,
  TimelineMarker,
  VisualProfile,
} from "../services/types";

interface Props {
  videoId?: string;
  title: string;
  subtitle?: string;
  timePos: number;
  duration: number;
  paused: boolean;
  buffering: boolean;
  volume: number;
  muted: boolean;
  speed: number;
  onSpeedChange?: (nextSpeed: number) => void;
  activeSid?: string;
  originalLang?: string | null;
  onShowToast?: (msg: string) => void;
  tracks: MpvTrack[];
  addonSubtitles?: AddonSubtitle[];
  addonSubsLoading?: boolean;
  cacheDuration?: number;
  rememberedSubLang?: string | null;
  onRememberSubLang?: (langCode: string | null) => void;
  markers: TimelineMarker[];
  rtxVsrActive: boolean;
  rtxVsrPersisted?: boolean;
  rtxVsrReason?: string;
  notifySkipText?: string;
  notifySkipHint?: string;
  mpvSubDelay?: number;
  subAutoSyncStatus?: string;
  settings: ProfileSettings;
  streams: RankedStream[];
  currentStreamIdx: number;
  failoverBanner: string | null;
  lowerQualityOffer: number | null;
  onSwitchStream: (idx: number) => void;
  onUpdateSettings: (patch: Partial<ProfileSettings>) => void;
  onBack: () => void;
  onNextEpisode?: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
}

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

export const PlayerOverlay: React.FC<Props> = ({
  videoId = "",
  title,
  subtitle,
  timePos,
  duration,
  paused,
  buffering,
  volume,
  muted,
  speed,
  onSpeedChange,
  activeSid = "no",
  originalLang = null,
  onShowToast,
  tracks,
  addonSubtitles = [],
  addonSubsLoading = false,
  cacheDuration = 0,
  rememberedSubLang = null,
  onRememberSubLang,
  markers,
  rtxVsrActive,
  rtxVsrPersisted = false,
  rtxVsrReason = "",
  notifySkipText = "",
  notifySkipHint = "",
  mpvSubDelay = 0,
  subAutoSyncStatus = "",
  settings,
  streams,
  currentStreamIdx,
  failoverBanner,
  lowerQualityOffer,
  onSwitchStream,
  onUpdateSettings,
  onBack,
  onNextEpisode,
  isFullscreen,
  onToggleFullscreen,
}) => {
  const [hudVisible, setHudVisible] = useState(true);
  const [drawer, setDrawer] = useState<"none" | "audio" | "video" | "sources">("none");
  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
  const [hoverTime, setHoverTime] = useState<{ x: number; sec: number; marker?: string } | null>(null);
  const [subDelay, setSubDelay] = useState(0);
  const [editingDelay, setEditingDelay] = useState(false);
  const [delayDraft, setDelayDraft] = useState("");
  useEffect(() => {
    if (!editingDelay) {
      setSubDelay(Number(mpvSubDelay.toFixed(2)));
    }
  }, [mpvSubDelay, editingDelay]);
  const applyManualDelay = (valSec: number) => {
    const clamped = Math.max(-360, Math.min(360, Math.round(valSec * 100) / 100));
    setSubDelay(clamped);
    mpvApi.command(["script-message-to", "sub_autosync", "set-manual", String(clamped)]);
  };
  const resetDelay = () => {
    setEditingDelay(false);
    setSubDelay(0);
    mpvApi.command(["script-message-to", "sub_autosync", "reset"]);
  };
  const [activeAddonSubUrl, setActiveAddonSubUrl] = useState<string | null>(null);
  const [activeSubLangCode, setActiveSubLangCode] = useState<string | null>(null);
  const [subPickerStatus, setSubPickerStatus] = useState<string>("");
  const [subPickerBusy, setSubPickerBusy] = useState(false);
  const [subLangQuery, setSubLangQuery] = useState("");
  const [showSubFiles, setShowSubFiles] = useState(false);
  const [triedSubUrls, setTriedSubUrls] = useState<string[]>([]);
  const [addonSubError, setAddonSubError] = useState("");
  const [preloadEnabled, setPreloadEnabled] = useState(false);
  const autoAppliedSubRef = useRef(false);
  const subPos = settings.subPos ?? 92;
  const subScale = settings.subScale ?? 1.0;
  const subColor = settings.subColor ?? "#FFFFFF";
  const setSubtitlePos = (val: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(val)));
    onUpdateSettings({ subPos: clamped });
    mpvApi.setProperty("sub-pos", String(clamped));
  };
  const [now, setNow] = useState(() => new Date());
  const hideTimer = useRef<number | undefined>(undefined);
  const volumeHudTimerRef = useRef<number | undefined>(undefined);
  const [volumeHud, setVolumeHud] = useState<{ volume: number; muted: boolean; visible: boolean }>({
    volume: 100,
    muted: false,
    visible: false,
  });
  const lastThumbRef = useRef(0);

  const showVolumeHud = (nextVol: number, nextMuted: boolean) => {
    setVolumeHud({
      volume: clampVolume(nextVol, MAX_VOLUME),
      muted: nextMuted,
      visible: true,
    });
    if (volumeHudTimerRef.current) window.clearTimeout(volumeHudTimerRef.current);
    volumeHudTimerRef.current = window.setTimeout(() => {
      setVolumeHud((prev) => ({ ...prev, visible: false }));
    }, VOLUME_HUD_DURATION_MS);
  };

  useEffect(() => {
    return () => {
      if (volumeHudTimerRef.current) window.clearTimeout(volumeHudTimerRef.current);
    };
  }, []);

  const changeVolumeBy = (delta: number) => {
    const next = clampVolume(volume + delta, MAX_VOLUME);
    if (muted && delta > 0) {
      mpvApi.setProperty("mute", "no");
      mpvApi.setProperty("volume", String(next));
      showVolumeHud(next, false);
    } else {
      mpvApi.setProperty("volume", String(next));
      showVolumeHud(next, next === 0 ? true : muted);
    }
  };

  const toggleMuteWithHud = () => {
    const nextMuted = !muted;
    mpvApi.command(["cycle", "mute"]);
    showVolumeHud(volume, nextMuted);
  };

  const langGroups = useMemo(
    () => groupSubtitlesByLanguage(addonSubtitles, settings.subLangs),
    [addonSubtitles, settings.subLangs]
  );

  const preferredLangGroups = useMemo(
    () => filterLanguageGroupsToPreferred(langGroups, settings.subLangs, activeSubLangCode),
    [langGroups, settings.subLangs, activeSubLangCode]
  );

  const filteredLangGroups = useMemo(() => {
    const q = subLangQuery.trim().toLowerCase();
    if (!q) return preferredLangGroups;
    return langGroups.filter(
      (g) => g.name.toLowerCase().includes(q) || g.code.toLowerCase().includes(q)
    );
  }, [langGroups, preferredLangGroups, subLangQuery]);

  const activeStream = streams[currentStreamIdx];
  const streamReleaseText = activeStream
    ? `${activeStream.release || ""} ${activeStream.raw?.behaviorHints?.filename || ""}`.trim()
    : title;

  const pickBestForLanguage = async (
    group: ReturnType<typeof groupSubtitlesByLanguage>[number],
    skipUrls: string[] = [],
    persistRemember = true
  ) => {
    setAddonSubError("");
    setSubPickerBusy(true);
    setActiveSubLangCode(group.code);
    setSubPickerStatus(`Verifying best ${group.name} subtitle…`);
    try {
      const fpsStr = await Promise.race([
        mpvApi.getProperty("container-fps").catch(() => null),
        new Promise<null>((res) => window.setTimeout(() => res(null), 250)),
      ]);
      const videoFps = fpsStr ? parseFloat(fpsStr) : undefined;
      const ranked = rankSubtitleCandidates(group.candidates, {
        releaseText: streamReleaseText,
        videoId,
        titleName: title,
        videoFps: Number.isFinite(videoFps) ? videoFps : undefined,
      }).filter((c) => !skipUrls.includes(c.url));

      const pool = ranked.length > 0 ? ranked : rankSubtitleCandidates(group.candidates, {
        releaseText: streamReleaseText,
        videoId,
        titleName: title,
        videoFps: Number.isFinite(videoFps) ? videoFps : undefined,
      });

      const failedUrls: string[] = [];
      for (const candidate of pool.slice(0, 6)) {
        try {
          const refSub =
            pickBestReferenceSubtitle(addonSubtitles, candidate.url, {
              releaseText: streamReleaseText,
              videoId,
              videoFps: Number.isFinite(videoFps) ? videoFps : undefined,
            }) ||
            pickConsensusReferenceCandidates(
              addonSubtitles,
              candidate.url,
              originalLang ?? undefined,
              {
                releaseText: streamReleaseText,
                videoId,
                videoFps: Number.isFinite(videoFps) ? videoFps : undefined,
              },
              1
            )[0];
          const verified = await desktopApi.fetchAndVerifySubtitle(
            candidate.url,
            duration > 0 ? duration : undefined,
            Number.isFinite(videoFps) ? videoFps : undefined,
            candidate.fpsMilli,
            candidate.matchType?.toLowerCase() === "h" ? undefined : refSub?.url,
            group.code
          );
          // Remove previously added external tracks so we never stack duplicates (--sid=9, --sid=10...)
          const prevExternal = tracks.filter((t) => t.type === "sub" && t.external);
          for (const ext of prevExternal) {
            await mpvApi.command(["sub-remove", String(ext.id)]).catch(() => {});
          }
          await mpvApi.setProperty("sub-delay", "0");
          setSubDelay(0);
          await mpvApi.command(["script-message", "user-sub-override", "external"]).catch(() => {});
          await mpvApi.command([
            "sub-add",
            verified.path,
            "select",
            `${group.name} (${candidate.addonName})`,
            group.code,
          ]);
          setActiveAddonSubUrl(candidate.url);
          if (persistRemember) onRememberSubLang?.(group.code);
          const nextTried = [...skipUrls, ...failedUrls, candidate.url];
          setTriedSubUrls(nextTried);
          const syncTag = verified.resync_note ? ` · ${verified.resync_note}` : "";
          setSubPickerStatus(
            `${group.name} · Verified (${candidate.addonName} · ${verified.cue_count} cues)${syncTag}`
          );
          setSubPickerBusy(false);
          return { candidate, idx: pool.indexOf(candidate) + 1, total: pool.length };
        } catch {
          failedUrls.push(candidate.url);
        }
      }
      setAddonSubError(`No working ${group.name} subtitle passed verification`);
      setSubPickerStatus("");
    } catch (err: any) {
      setAddonSubError(err?.message || "Failed to verify subtitle");
      setSubPickerStatus("");
    } finally {
      setSubPickerBusy(false);
    }
  };

  useEffect(() => {
    setActiveAddonSubUrl(null);
    setActiveSubLangCode(null);
    setSubPickerStatus("");
    setAddonSubError("");
    setSubDelay(0);
    setEditingDelay(false);
    setTriedSubUrls([]);
    setShowSubFiles(false);
    setPreloadEnabled(false);
    autoAppliedSubRef.current = false;
  }, [videoId, currentStreamIdx, title]);

  // Auto-apply remembered per-title subtitle language or Settings priority order (embedded-first!)
  useEffect(() => {
    if (autoAppliedSubRef.current || subPickerBusy) return;
    if (rememberedSubLang === "off") {
      autoAppliedSubRef.current = true;
      mpvApi.command(["script-message", "user-sub-override", "no"]).catch(() => {});
      mpvApi.setProperty("sid", "no");
      return;
    }

    const priority: string[] = [];
    if (rememberedSubLang) {
      const remCode = normalizeSubtitleLang(rememberedSubLang).code;
      if (remCode && remCode !== "und") priority.push(remCode);
    }
    for (const code of parseLangPrefs(settings.subLangs || "eng,en")) {
      if (code && code !== "und" && !priority.includes(code)) priority.push(code);
    }

    // Embedded-first: if a non-forced embedded subtitle matches a target priority language,
    // use it immediately and do NOT auto-download external subs or trigger auto-sync!
    const embeddedSubs = tracks.filter(
      (t) => t.type === "sub" && !t.external && !(t.title && /forced|signs|songs/i.test(t.title))
    );
    for (const prefCode of priority) {
      const embMatch = embeddedSubs.find(
        (t) => t.lang && normalizeSubtitleLang(t.lang).code === prefCode
      );
      if (embMatch) {
        autoAppliedSubRef.current = true;
        setActiveAddonSubUrl(null);
        setActiveSubLangCode(null);
        setSubPickerStatus("");
        mpvApi.command(["script-message", "user-sub-override", String(embMatch.id)]).catch(() => {});
        mpvApi.setProperty("sid", String(embMatch.id));
        return;
      }
      // If addon subtitles are loaded and match this higher-priority language, load them
      if (addonSubtitles.length > 0) {
        const grp = langGroups.find((g) => g.code === prefCode);
        if (grp) {
          autoAppliedSubRef.current = true;
          void pickBestForLanguage(grp, [], false);
          return;
        }
      }
    }

    if (addonSubtitles.length === 0) return;
    const selEmb = rememberedSubLang
      ? null
      : tracks.find((t) => t.type === "sub" && !t.external && String(t.id) === activeSid);
    const grp = pickAutoSubtitleGroup({
      langGroups,
      preferredLangs: settings.subLangs,
      rememberedSubLang,
      activeEmbeddedLang: selEmb?.lang ?? null,
    });
    autoAppliedSubRef.current = true;
    if (grp) {
      void pickBestForLanguage(grp, [], false);
    }
  }, [videoId, rememberedSubLang, addonSubtitles.length, langGroups, settings.subLangs, tracks, activeSid, subPickerBusy]);

  useEffect(() => {
    return () => {
      mpvApi.command(["script-message-to", "thumbfast", "clear"]);
    };
  }, []);

  // Exact minute-boundary live system clock
  useEffect(() => {
    let timer: number | undefined;
    const scheduleNext = () => {
      const msToNextMin = 60_000 - (Date.now() % 60_000) + 50;
      timer = window.setTimeout(() => {
        setNow(new Date());
        scheduleNext();
      }, msToNextMin);
    };
    setNow(new Date());
    scheduleNext();
    return () => {
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  const bumpHud = () => {
    setHudVisible(true);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    if (drawer === "none" && !speedMenuOpen) {
      hideTimer.current = window.setTimeout(() => setHudVisible(false), 3200);
    }
  };

  useEffect(() => {
    bumpHud();
    return () => {
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
    };
  }, [drawer, speedMenuOpen]);

  // Auto-hide mouse cursor (both WebView2 and Win32 window cursor) when HUD hides during playback
  const shouldHideCursor = !hudVisible && !paused && drawer === "none" && !speedMenuOpen;
  useEffect(() => {
    document.documentElement.classList.toggle("cursor-hidden", shouldHideCursor);
    void desktopApi.setCursorVisible(!shouldHideCursor);
  }, [shouldHideCursor]);
  useEffect(() => {
    return () => {
      document.documentElement.classList.remove("cursor-hidden");
      void desktopApi.setCursorVisible(true);
    };
  }, []);

  const activeSkip = useMemo(
    () => findActiveSkippableMarker(markers, timePos * 1000),
    [markers, timePos]
  );

  const skipPromptStateRef = useRef(createSkipPromptState());
  const prevTimePosRef = useRef(timePos);
  const [showActiveSkipPill, setShowActiveSkipPill] = useState(false);
  const [showNextEpPill, setShowNextEpPill] = useState(false);

  const activeSkipKey = activeSkip ? `${activeSkip.type}:${activeSkip.timeMs}` : null;
  const nextEpCandidate =
    !activeSkip && !notifySkipText && Boolean(onNextEpisode) && duration > 60 && duration - timePos < 45;
  const nextEpKey = nextEpCandidate ? `next_ep:${videoId || title}` : null;

  useEffect(() => {
    resetSkipPromptOnSeek(skipPromptStateRef.current);
    setShowActiveSkipPill(false);
    setShowNextEpPill(false);
    prevTimePosRef.current = timePos;
  }, [videoId, title]);

  useEffect(() => {
    if (Math.abs(timePos - prevTimePosRef.current) > 2.5) {
      resetSkipPromptOnSeek(skipPromptStateRef.current);
    }
    prevTimePosRef.current = timePos;
  }, [timePos]);

  useEffect(() => {
    const state = skipPromptStateRef.current;
    const targetKey = activeSkipKey || nextEpKey;
    const targetDuration = activeSkipKey ? SKIP_PROMPT_DURATION_MS : NEXT_EP_PROMPT_DURATION_MS;
    const targetKind = activeSkipKey ? "skip" : nextEpKey ? "next_ep" : "none";

    const update = () => {
      const visible = stepSkipPrompt(state, targetKey, !paused, Date.now(), targetDuration);
      setShowActiveSkipPill(targetKind === "skip" && visible);
      setShowNextEpPill(targetKind === "next_ep" && visible);
      if (targetKind === "skip" && !visible && activeSkipKey && state.dismissedKeys.has(activeSkipKey)) {
        mpvApi.command(["script-message", "dismiss-skip-overlay"]).catch(() => {});
      }
    };

    update();
    if (!targetKey || state.dismissedKeys.has(targetKey)) return;
    const id = window.setInterval(update, 250);
    return () => window.clearInterval(id);
  }, [activeSkipKey, nextEpKey, paused]);

  const handleDismissSkipPrompt = () => {
    const key = activeSkipKey || nextEpKey;
    if (key) dismissSkipPrompt(skipPromptStateRef.current, key);
    setShowActiveSkipPill(false);
    setShowNextEpPill(false);
    if (notifySkipText || activeSkipKey) {
      mpvApi.command(["script-message", "dismiss-skip-overlay"]).catch(() => {});
    }
  };

  const rtxUi = useMemo(() => {
    if (rtxVsrActive) {
      return {
        cls: "rtx-on",
        label: "RTX VSR ON",
        detail: rtxVsrReason ? `Active (${rtxVsrReason})` : "Active — upscaling stream",
      };
    }
    if (rtxVsrPersisted) {
      const r = rtxVsrReason || "";
      if (/Native|Scale ~1\.0x/i.test(r)) {
        return {
          cls: "rtx-standby",
          label: "RTX VSR N/A (≥ Display)",
          detail: `Upscaling not needed — stream resolution meets or exceeds your display (${r}).`,
        };
      }
      if (/Dolby Vision/i.test(r)) {
        return {
          cls: "rtx-standby",
          label: "RTX VSR N/A (Dolby Vision)",
          detail: "Bypassed to preserve Dolby Vision colors.",
        };
      }
      if (/Anime4K/i.test(r)) {
        return {
          cls: "rtx-standby",
          label: "RTX VSR N/A (Anime4K)",
          detail: "Yielding to active Anime4K shaders.",
        };
      }
      if (/gpu-api/i.test(r)) {
        return {
          cls: "rtx-standby",
          label: "RTX VSR N/A (Non-D3D11)",
          detail: `Requires D3D11 GPU API (${r}).`,
        };
      }
      return {
        cls: "rtx-standby",
        label: "RTX VSR Standby",
        detail: r || "Enabled — waiting for eligible lower-resolution stream.",
      };
    }
    return {
      cls: "",
      label: "RTX VSR OFF",
      detail: "Click or press Shift+R to enable NVIDIA RTX Video Super Resolution.",
    };
  }, [rtxVsrActive, rtxVsrPersisted, rtxVsrReason]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const key = e.key.toLowerCase();
      if (
        (tag === "INPUT" || tag === "TEXTAREA") &&
        e.code !== "Escape" &&
        e.key !== "Escape" &&
        e.code !== "Tab" &&
        e.key !== "Tab"
      ) {
        return;
      }
      // Volume & Mute update the centered Volume HUD without waking the full player controls
      if (!e.shiftKey && (e.code === "ArrowUp" || e.key === "ArrowUp")) {
        e.preventDefault();
        changeVolumeBy(VOLUME_STEP);
        return;
      }
      if (!e.shiftKey && (e.code === "ArrowDown" || e.key === "ArrowDown")) {
        e.preventDefault();
        changeVolumeBy(-VOLUME_STEP);
        return;
      }
      if (e.code === "KeyM" || key === "m") {
        if (e.repeat) {
          e.preventDefault();
          return;
        }
        e.preventDefault();
        toggleMuteWithHud();
        return;
      }
      bumpHud();
      if (e.repeat && (e.code === "Tab" || e.key === "Tab" || e.code === "Enter" || e.key === "Enter" || e.code === "Space" || e.key === " " || e.code === "KeyF" || key === "f" || e.code === "Escape" || key === "Escape")) {
        e.preventDefault();
        return;
      }
      if (e.code === "Space" || e.key === " " || e.code === "KeyK" || key === "k") {
        e.preventDefault();
        mpvApi.command(["cycle", "pause"]);
      } else if (e.code === "ArrowLeft" || e.key === "ArrowLeft" || e.code === "KeyJ" || key === "j") {
        mpvApi.command(["seek", e.shiftKey ? "-30" : "-10", "relative"]);
      } else if (e.code === "ArrowRight" || e.key === "ArrowRight" || e.code === "KeyL" || key === "l") {
        mpvApi.command(["seek", e.shiftKey ? "30" : "10", "relative"]);
      } else if (e.shiftKey && (e.code === "ArrowUp" || e.key === "ArrowUp")) {
        e.preventDefault();
        setSubtitlePos(subPos - 2);
      } else if (e.shiftKey && (e.code === "ArrowDown" || e.key === "ArrowDown")) {
        e.preventDefault();
        setSubtitlePos(subPos + 2);
      } else if (e.code === "KeyF" || key === "f") {
        onToggleFullscreen();
      } else if (e.altKey && (e.code === "KeyP" || key === "p")) {
        mpvApi.togglePip();
      } else if (e.code === "KeyI" || key === "i") {
        mpvApi.command(["script-binding", "stats/display-stats-toggle"]);
      } else if (e.code === "KeyA" || key === "a") {
        setDrawer((d) => (d === "audio" ? "none" : "audio"));
      } else if (e.code === "KeyV" || key === "v") {
        setDrawer((d) => (d === "video" ? "none" : "video"));
      } else if ((e.code === "KeyS" || key === "s") && streams.length > 0) {
        setDrawer((d) => (d === "sources" ? "none" : "sources"));
      } else if (e.code === "Tab" || e.key === "Tab") {
        e.preventDefault();
        if (activeSkip?.endMs) {
          mpvApi.command(["seek", String(activeSkip.endMs / 1000), "absolute"]);
        } else {
          mpvApi.command(["script-message", "perform-skip"]);
        }
      } else if ((e.code === "Enter" || e.key === "Enter") && activeSkip?.endMs) {
        e.preventDefault();
        mpvApi.command(["seek", String(activeSkip.endMs / 1000), "absolute"]);
      } else if (e.code === "Escape" || e.key === "Escape") {
        if (drawer !== "none") setDrawer("none");
        else if (showActiveSkipPill || Boolean(!activeSkip && notifySkipText) || showNextEpPill) {
          handleDismissSkipPrompt();
        } else if (isFullscreen) onToggleFullscreen();
      } else if (e.shiftKey && (e.code === "KeyR" || key === "r")) {
        mpvApi.toggleRtxVsr();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer, isFullscreen, volume, muted, subPos, streams.length, activeSkip, showActiveSkipPill, notifySkipText, showNextEpPill, onToggleFullscreen]);

  const etaStr = useMemo(() => {
    if (!duration || duration <= timePos) return "";
    const remainingMs = ((duration - timePos) / Math.max(speed, 0.25)) * 1000;
    const end = new Date(now.getTime() + remainingMs);
    return end.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }, [duration, timePos, speed, now]);

  const clockStr = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  const audioTracks = tracks.filter((t) => t.type === "audio");
  const subTracks = tracks.filter((t) => t.type === "sub");
  const activeSubTrack = useMemo(
    () => (activeSid && activeSid !== "no" ? subTracks.find((t) => String(t.id) === activeSid) ?? null : null),
    [subTracks, activeSid]
  );
  const visibleSubTracks = useMemo(() => {
    const prefSet = new Set(parseLangPrefs(settings.subLangs));
    const matched = subTracks.filter(
      (t) =>
        String(t.id) === activeSid ||
        t.external ||
        !t.lang ||
        prefSet.has(normalizeSubtitleLang(t.lang).code)
    );
    return matched.length > 0 ? matched : subTracks;
  }, [subTracks, settings.subLangs, activeSid]);

  // Quick cycle to next subtitle in the currently active language (HUD button)
  const handleCycleSameLangSub = async () => {
    const langCode =
      activeSubLangCode ||
      (activeSubTrack?.lang ? normalizeSubtitleLang(activeSubTrack.lang).code : null) ||
      (rememberedSubLang && rememberedSubLang !== "off" ? normalizeSubtitleLang(rememberedSubLang).code : null) ||
      parseLangPrefs(settings.subLangs || "eng,en")[0] ||
      "en";
    const grp = langGroups.find((g) => g.code === langCode);
    const embSameLang = subTracks.filter(
      (t) => !t.external && t.lang && normalizeSubtitleLang(t.lang).code === langCode
    );
    if (grp && grp.candidates.length > 0) {
      const nextSkip =
        triedSubUrls.length >= grp.candidates.length ? [] : triedSubUrls;
      const res = await pickBestForLanguage(grp, nextSkip, true);
      if (res) {
        onShowToast?.(`${grp.name} (${res.idx}/${res.total})`);
      }
      return;
    }
    if (embSameLang.length > 1) {
      const curIdx = embSameLang.findIndex((t) => String(t.id) === activeSid);
      const nextTrack = embSameLang[(curIdx + 1) % embSameLang.length];
      setActiveAddonSubUrl(null);
      setActiveSubLangCode(null);
      setSubPickerStatus("");
      await mpvApi.command(["script-message", "user-sub-override", String(nextTrack.id)]).catch(() => {});
      await mpvApi.setProperty("sid", String(nextTrack.id));
      onShowToast?.(
        `${nextTrack.title || nextTrack.lang?.toUpperCase() || "Subtitle"} (${((curIdx + 1) % embSameLang.length) + 1}/${embSameLang.length})`
      );
      return;
    }
    onShowToast?.("No alternate subtitles in this language");
  };
  const pct = duration > 0 ? Math.min(100, Math.max(0, (timePos / duration) * 100)) : 0;

  return (
    <div
      className={`player-overlay ${shouldHideCursor ? "hud-hidden" : ""}`}
      onMouseMove={bumpHud}
      onMouseLeave={() => {
        document.documentElement.classList.remove("cursor-hidden");
        void desktopApi.setCursorVisible(true);
      }}
      onWheel={(e) => {
        if (drawer !== "none" || speedMenuOpen) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest(".player-drawer") || target?.closest(".speed-popover")) return;
        e.preventDefault();
        changeVolumeBy(e.deltaY < 0 ? VOLUME_STEP : -VOLUME_STEP);
      }}
      onDoubleClick={(e) => {
        if (e.target === e.currentTarget) onToggleFullscreen();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          if (speedMenuOpen) setSpeedMenuOpen(false);
          else if (drawer !== "none") setDrawer("none");
          else mpvApi.command(["cycle", "pause"]);
        }
      }}
    >
      {/* Top Bar */}
      <div className="player-top">
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <button className="btn-secondary" style={{ padding: "8px 14px" }} onClick={onBack}>
            <ArrowLeft size={16} /> Back
          </button>
          <div>
            <div style={{ fontFamily: "var(--font-serif)", fontSize: 24, lineHeight: 1.1 }}>{title}</div>
            {subtitle && <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>{subtitle}</div>}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <button
            className={`badge-chip ${rtxUi.cls}`}
            style={{ cursor: "pointer", padding: "6px 12px" }}
            onClick={() => mpvApi.toggleRtxVsr()}
            title={`${rtxUi.detail} (Shift+R)`}
          >
            <Sparkles size={13} />
            {rtxUi.label}
          </button>

          <div className="badge-chip" style={{ padding: "6px 12px" }}>
            {clockStr}
            {etaStr ? ` · Ends ${etaStr}` : ""}
          </div>

          <button
            className="nav-btn"
            data-tooltip="Picture-in-Picture"
            aria-label="Picture-in-Picture"
            onClick={() => mpvApi.togglePip()}
          >
            <PictureInPicture2 size={18} />
          </button>
          <button
            className="nav-btn"
            data-tooltip="Fullscreen (F)"
            aria-label="Fullscreen (F)"
            onClick={onToggleFullscreen}
          >
            {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
          </button>
        </div>
      </div>

      {/* Centered Stremio-Kai Volume HUD (visible even when player controls are hidden) */}
      <div
        className={`volume-hud ${volumeHud.visible ? "visible" : ""}`}
        data-volume-tier={getVolumeTier(volumeHud.volume, volumeHud.muted)}
        aria-live="polite"
      >
        <VolumeIcon volume={volumeHud.volume} muted={volumeHud.muted} size={42} />
        <div className="volume-hud-bar">
          <div
            className={`volume-hud-fill ${!volumeHud.muted && volumeHud.volume > 100 ? "boost" : ""}`}
            style={{ width: `${volumeFillPercent(volumeHud.volume, volumeHud.muted, MAX_VOLUME)}%` }}
          />
          <div
            className="volume-hud-dot"
            style={{ left: `${volumeFillPercent(volumeHud.volume, volumeHud.muted, MAX_VOLUME)}%` }}
          />
        </div>
        <div className={`volume-hud-label ${!volumeHud.muted && volumeHud.volume > 100 ? "boost" : ""}`}>
          {formatVolumeHudLabel(volumeHud.volume, volumeHud.muted)}
        </div>
      </div>

      {/* Failover / Buffering Banners */}
      {(failoverBanner || buffering || lowerQualityOffer !== null) && (
        <div
          style={{
            position: "fixed",
            top: 84,
            left: "50%",
            transform: "translateX(-50%)",
            display: "flex",
            alignItems: "center",
            gap: 12,
            background: "rgba(14,16,21,0.92)",
            border: "1px solid var(--border-strong)",
            padding: "9px 18px",
            borderRadius: 999,
            fontSize: 13,
            zIndex: 120,
          }}
        >
          <span>{failoverBanner || (buffering ? "Buffering stream…" : "Stream is buffering repeatedly")}</span>
          {lowerQualityOffer !== null && (
            <button
              className="btn-primary"
              style={{ padding: "5px 12px", fontSize: 12 }}
              onClick={() => onSwitchStream(lowerQualityOffer)}
            >
              Switch Stream ({streams[lowerQualityOffer]?.quality || "Next"})
            </button>
          )}
        </div>
      )}

      {/* Skip Intro / Recap Pill */}
      {showActiveSkipPill && activeSkip && activeSkip.endMs && (
        <div className="skip-pill-wrap">
          <button
            className="skip-pill"
            onClick={() => {
              handleDismissSkipPrompt();
              mpvApi.command(["seek", String(activeSkip.endMs! / 1000), "absolute"]);
            }}
          >
            <FastForward size={16} />
            Skip {activeSkip.title}
          </button>
          <button
            className="skip-pill-dismiss"
            aria-label="Dismiss skip prompt"
            title="Dismiss (Esc)"
            onClick={(e) => {
              e.stopPropagation();
              handleDismissSkipPrompt();
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {!activeSkip && notifySkipText && (
        <div className="skip-pill-wrap">
          <button
            className="skip-pill"
            onClick={() => {
              handleDismissSkipPrompt();
              mpvApi.command(["script-message", "perform-skip"]);
            }}
            title="Press Tab to skip (works for unregistered intros/outros too)"
          >
            <FastForward size={16} />
            <span>{notifySkipText}</span>
            {notifySkipHint && (
              <span style={{ fontSize: 11.5, opacity: 0.72, fontWeight: 500 }}>
                · {notifySkipHint}
              </span>
            )}
          </button>
          <button
            className="skip-pill-dismiss"
            aria-label="Dismiss skip prompt"
            title="Dismiss (Esc)"
            onClick={(e) => {
              e.stopPropagation();
              handleDismissSkipPrompt();
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {showNextEpPill && onNextEpisode && (
        <div className="skip-pill-wrap">
          <button
            className="skip-pill"
            onClick={() => {
              handleDismissSkipPrompt();
              onNextEpisode();
            }}
          >
            <FastForward size={16} />
            Next Episode
          </button>
          <button
            className="skip-pill-dismiss"
            aria-label="Dismiss next episode prompt"
            title="Dismiss (Esc)"
            onClick={(e) => {
              e.stopPropagation();
              handleDismissSkipPrompt();
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Audio / Video / Sources Drawers */}
      {drawer === "audio" && (
        <div className="player-drawer" onClick={(e) => e.stopPropagation()}>
          <h4 style={{ margin: "0 0 10px" }}>Audio &amp; Subtitles</h4>

          <div className="setting-row" style={{ paddingTop: 4 }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>Dialogue Boost</div>
              <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                Lifts center speech above music &amp; effects
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.dialogueBoost}
              onChange={(e) => {
                const enabled = e.target.checked;
                onUpdateSettings({ dialogueBoost: enabled });
                const ch = audioTracks.find((t) => t.selected)?.["demux-channel-count"] ?? 2;
                mpvApi.setDialogueBoost(enabled, ch);
              }}
            />
          </div>

          <div className="setting-row">
            <span style={{ fontSize: 13.5 }}>Audio Preset</span>
            <select
              className="select-field"
              value={settings.audioPreset}
              onChange={(e) => {
                const preset = e.target.value as AudioPreset;
                onUpdateSettings({ audioPreset: preset });
                mpvApi.setAudioPreset(preset);
              }}
            >
              <option value="default">Standard</option>
              <option value="cinema">Cinema (Bass)</option>
              <option value="night">Night Mode</option>
            </select>
          </div>

          <div style={{ fontSize: 12, color: "var(--text-dim)", margin: "12px 0 6px" }}>AUDIO TRACKS</div>
          {audioTracks.map((t) => (
            <button
              key={t.id}
              className={`tab-btn ${t.selected ? "active" : ""}`}
              style={{ width: "100%", textAlign: "left", marginBottom: 6 }}
              onClick={() => mpvApi.setProperty("aid", String(t.id))}
            >
              {t.lang ? `[${t.lang.toUpperCase()}] ` : ""}
              {t.title || `Track ${t.id}`} {t.codec ? `(${t.codec})` : ""}
            </button>
          ))}

          <div style={{ fontSize: 12, color: "var(--text-dim)", margin: "12px 0 6px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span>SUBTITLES</span>
            <button
              className="btn-secondary"
              style={{ padding: "3px 9px", fontSize: 11.5 }}
              onClick={async () => {
                setAddonSubError("");
                const path = await desktopApi.pickSubtitleFile();
                if (path) {
                  try {
                    const prefLang = parseLangPrefs(settings.subLangs)[0];
                    const prepared = await desktopApi.prepareSubtitleFile(path, prefLang);
                    await mpvApi.command(["sub-add", prepared, "select"]);
                    setActiveAddonSubUrl(null);
                  } catch (err: any) {
                    setAddonSubError(err?.message || "Failed to load subtitle file");
                  }
                }
              }}
            >
              <FilePlus size={12} /> Load File…
            </button>
          </div>
          {addonSubError && (
            <div style={{ fontSize: 11.5, color: "#f87171", marginBottom: 6 }}>{addonSubError}</div>
          )}
          <button
            className={`tab-btn ${activeSid === "no" && !activeSubLangCode ? "active" : ""}`}
            style={{ width: "100%", textAlign: "left", marginBottom: 6 }}
            onClick={() => {
              setActiveAddonSubUrl(null);
              setActiveSubLangCode(null);
              setSubPickerStatus("");
              onRememberSubLang?.("off");
              mpvApi.command(["script-message", "user-sub-override", "no"]).catch(() => {});
              mpvApi.setProperty("sid", "no");
            }}
          >
            Off
          </button>
          {visibleSubTracks.map((t) => {
            const isTrackActive = String(t.id) === activeSid;
            return (
              <button
                key={t.id}
                className={`tab-btn ${isTrackActive ? "active" : ""}`}
                style={{ width: "100%", textAlign: "left", marginBottom: 6 }}
                onClick={() => {
                  setActiveAddonSubUrl(null);
                  setActiveSubLangCode(null);
                  setSubPickerStatus("");
                  onRememberSubLang?.(t.lang ? normalizeSubtitleLang(t.lang).code : null);
                  mpvApi.command(["script-message", "user-sub-override", String(t.id)]).catch(() => {});
                  mpvApi.setProperty("sid", String(t.id));
                }}
              >
                {t.lang ? `[${t.lang.toUpperCase()}] ` : ""}
                {t.title || `Subtitle ${t.id}`}
              </button>
            );
          })}

          <div style={{ fontSize: 12, color: "var(--text-dim)", margin: "12px 0 6px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span>SUBTITLE LANGUAGE (AUTO-MATCH)</span>
            {filteredLangGroups.length > 0 && (
              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                {filteredLangGroups.length}{" "}
                {filteredLangGroups.length === 1 ? "language" : "languages"} ·{" "}
                {filteredLangGroups.reduce((sum, g) => sum + g.count, 0)} files
              </span>
            )}
          </div>
          {subPickerStatus && (
            <div
              style={{
                fontSize: 11.5,
                color: "var(--accent, #e5a00d)",
                background: "rgba(255,255,255,0.05)",
                borderRadius: 6,
                padding: "6px 8px",
                marginBottom: 8,
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <span>{subPickerStatus}</span>
              {activeSubLangCode && !subPickerBusy && (
                <button
                  className="btn-secondary"
                  style={{ padding: "2px 8px", fontSize: 11, whiteSpace: "nowrap" }}
                  onClick={() => {
                    const grp = langGroups.find((g) => g.code === activeSubLangCode);
                    if (grp) pickBestForLanguage(grp, triedSubUrls);
                  }}
                >
                  Try Next
                </button>
              )}
            </div>
          )}
          {addonSubsLoading && addonSubtitles.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 8 }}>
              Searching subtitle addons…
            </div>
          ) : addonSubtitles.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 8 }}>
              No addon subtitles found
            </div>
          ) : (
            <>
              <input
                className="input-field"
                style={{ width: "100%", padding: "6px 10px", fontSize: 12.5, marginBottom: 8 }}
                placeholder="Filter language (e.g. Korean, English)…"
                value={subLangQuery}
                onChange={(e) => setSubLangQuery(e.target.value)}
              />
              <div style={{ maxHeight: 190, overflowY: "auto", marginBottom: 6 }}>
                {filteredLangGroups.map((grp) => (
                  <button
                    key={grp.code}
                    className={`tab-btn ${Boolean(activeSubTrack?.external && activeSubLangCode === grp.code) ? "active" : ""}`}
                    disabled={subPickerBusy}
                    style={{
                      width: "100%",
                      textAlign: "left",
                      marginBottom: 6,
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                    onClick={() => pickBestForLanguage(grp, [])}
                  >
                    <span>{grp.name}</span>
                    <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                      {grp.count} {grp.count === 1 ? "file" : "files"}
                    </span>
                  </button>
                ))}
              </div>
              {activeSubLangCode && (
                <div style={{ marginBottom: 6 }}>
                  <button
                    className="btn-secondary"
                    style={{ width: "100%", fontSize: 11.5, padding: "4px 8px" }}
                    onClick={() => setShowSubFiles((v) => !v)}
                  >
                    {showSubFiles ? "Hide individual files" : "Browse individual files"}
                  </button>
                  {showSubFiles && (
                    <div style={{ maxHeight: 140, overflowY: "auto", marginTop: 6 }}>
                      {rankSubtitleCandidates(
                        langGroups.find((g) => g.code === activeSubLangCode)?.candidates || [],
                        { releaseText: streamReleaseText, videoId, titleName: title }
                      ).map((sub) => (
                        <button
                          key={`${sub.addonName}-${sub.url}`}
                          className={`tab-btn ${activeAddonSubUrl === sub.url ? "active" : ""}`}
                          style={{ width: "100%", textAlign: "left", marginBottom: 4, fontSize: 11.5 }}
                          onClick={async () => {
                            setAddonSubError("");
                            setSubPickerBusy(true);
                            try {
                              const fpsStr = await mpvApi.getProperty("container-fps");
                              const videoFps = fpsStr ? parseFloat(fpsStr) : undefined;
                              const refSub = addonSubtitles.find((s) => s.matchType?.toLowerCase() === "h");
                              const verified = await desktopApi.fetchAndVerifySubtitle(
                                sub.url,
                                duration > 0 ? duration : undefined,
                                Number.isFinite(videoFps) ? videoFps : undefined,
                                sub.fpsMilli,
                                sub.matchType?.toLowerCase() === "h" ? undefined : refSub?.url,
                                sub.lang
                              );
                              const prevExternal = tracks.filter((t) => t.type === "sub" && t.external);
                              for (const ext of prevExternal) {
                                await mpvApi.command(["sub-remove", String(ext.id)]).catch(() => {});
                              }
                              await mpvApi.setProperty("sub-delay", "0");
                              setSubDelay(0);
                              await mpvApi.command([
                                "sub-add",
                                verified.path,
                                "select",
                                `${sub.lang.toUpperCase()} (${sub.addonName})`,
                                sub.lang,
                              ]);
                              setActiveAddonSubUrl(sub.url);
                              onRememberSubLang?.(activeSubLangCode);
                              setSubPickerStatus(
                                `${sub.addonName} · ${verified.cue_count} cues${verified.resync_note ? ` · ${verified.resync_note}` : ""}`
                              );
                            } catch (err: any) {
                              setAddonSubError(err?.message || "Failed to load subtitle");
                            } finally {
                              setSubPickerBusy(false);
                            }
                          }}
                        >
                          <div>{sub.addonName}</div>
                          {sub.label && (
                            <div style={{ fontSize: 10.5, color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {sub.label}
                            </div>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          <div className="setting-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <span style={{ fontSize: 13 }}>Subtitle Delay</span>
                {subAutoSyncStatus && (
                  <span style={{ fontSize: 11, color: "var(--accent, #e8c99b)" }}>
                    {subAutoSyncStatus}
                  </span>
                )}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <button
                  className="btn-secondary"
                  style={{ padding: "4px 8px", fontSize: 11.5 }}
                  title="Re-run live subtitle auto-sync"
                  onClick={() => {
                    setEditingDelay(false);
                    setSubDelay(0);
                    mpvApi.command(["script-message-to", "sub_autosync", "resync"]);
                  }}
                >
                  Auto
                </button>
                <button
                  className="btn-secondary"
                  style={{
                    padding: "4px 8px",
                    fontSize: 11.5,
                    color: Math.abs(subDelay) >= 0.01 ? "#f3d9b1" : undefined,
                    borderColor: Math.abs(subDelay) >= 0.01 ? "rgba(243,217,177,0.45)" : undefined,
                  }}
                  title="Reset subtitle delay to 0.0s and stop auto-sync"
                  onClick={resetDelay}
                >
                  Reset
                </button>
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
              <button
                className="btn-secondary"
                style={{ padding: "4px 8px", fontSize: 12 }}
                onClick={() => applyManualDelay(subDelay - 0.5)}
              >
                -0.5s
              </button>
              <button
                className="btn-secondary"
                style={{ padding: "4px 8px", fontSize: 12 }}
                onClick={() => applyManualDelay(subDelay - 0.1)}
              >
                -0.1s
              </button>
              {editingDelay ? (
                <input
                  autoFocus
                  className="input-field"
                  style={{ width: 78, padding: "4px 6px", fontSize: 12.5, textAlign: "center" }}
                  value={delayDraft}
                  placeholder="0.0"
                  onChange={(e) => setDelayDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      const parsed = parseFloat(delayDraft.replace(",", "."));
                      if (Number.isFinite(parsed)) applyManualDelay(parsed);
                      setEditingDelay(false);
                    } else if (e.key === "Escape") {
                      e.stopPropagation();
                      setEditingDelay(false);
                    }
                  }}
                  onBlur={() => {
                    const parsed = parseFloat(delayDraft.replace(",", "."));
                    if (Number.isFinite(parsed)) applyManualDelay(parsed);
                    setEditingDelay(false);
                  }}
                />
              ) : (
                <button
                  className="btn-secondary"
                  style={{
                    padding: "4px 8px",
                    fontSize: 12.5,
                    minWidth: 72,
                    textAlign: "center",
                    fontVariantNumeric: "tabular-nums",
                  }}
                  title="Click to type exact delay in seconds (e.g. -2.5 or 10.3)"
                  onClick={() => {
                    setDelayDraft(subDelay === 0 ? "0" : subDelay.toFixed(2));
                    setEditingDelay(true);
                  }}
                >
                  {subDelay >= 0 ? `+${subDelay.toFixed(2)}` : subDelay.toFixed(2)}s
                </button>
              )}
              <button
                className="btn-secondary"
                style={{ padding: "4px 8px", fontSize: 12 }}
                onClick={() => applyManualDelay(subDelay + 0.1)}
              >
                +0.1s
              </button>
              <button
                className="btn-secondary"
                style={{ padding: "4px 8px", fontSize: 12 }}
                onClick={() => applyManualDelay(subDelay + 0.5)}
              >
                +0.5s
              </button>
            </div>
          </div>

          <div className="setting-row">
            <span style={{ fontSize: 13 }}>Subtitle Size</span>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button
                className="btn-secondary"
                style={{ padding: "4px 10px" }}
                onClick={() => {
                  const next = Math.max(0.5, +(subScale - 0.1).toFixed(1));
                  onUpdateSettings({ subScale: next });
                  mpvApi.setProperty("sub-scale", String(next));
                }}
              >
                -
              </button>
              <span style={{ fontSize: 12.5, minWidth: 42, textAlign: "center" }}>{subScale.toFixed(1)}x</span>
              <button
                className="btn-secondary"
                style={{ padding: "4px 10px" }}
                onClick={() => {
                  const next = Math.min(2.0, +(subScale + 0.1).toFixed(1));
                  onUpdateSettings({ subScale: next });
                  mpvApi.setProperty("sub-scale", String(next));
                }}
              >
                +
              </button>
            </div>
          </div>

          <div className="setting-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: 13 }}>Subtitle Position (Top → Bottom)</span>
              <span style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                {subPos <= 20 ? "Top" : subPos <= 60 ? "Middle" : subPos <= 94 ? "Raised" : "Bottom"} · {subPos}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={subPos}
              onChange={(e) => setSubtitlePos(Number(e.target.value))}
              style={{ width: "100%", accentColor: "#f3f4f7", cursor: "pointer" }}
            />
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {[
                { label: "Top", val: 8 },
                { label: "Upper", val: 25 },
                { label: "Raised", val: 85 },
                { label: "Default", val: 92 },
                { label: "Bottom", val: 100 },
              ].map((p) => (
                <button
                  key={p.label}
                  className={`tab-btn ${subPos === p.val ? "active" : ""}`}
                  style={{ padding: "3px 9px", fontSize: 11.5 }}
                  onClick={() => setSubtitlePos(p.val)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="setting-row">
            <span style={{ fontSize: 13 }}>Subtitle Color</span>
            <select
              className="select-field"
              value={subColor}
              onChange={(e) => {
                onUpdateSettings({ subColor: e.target.value });
                mpvApi.setProperty("sub-color", e.target.value);
              }}
            >
              <option value="#FFFFFF">White</option>
              <option value="#FDE047">Yellow</option>
              <option value="#67E8F9">Cyan</option>
              <option value="#E5E7EB">Soft Gray</option>
            </select>
          </div>
        </div>
      )}

      {drawer === "video" && (
        <div className="player-drawer" onClick={(e) => e.stopPropagation()}>
          <h4 style={{ margin: "0 0 10px" }}>Video, RTX VSR &amp; Kai</h4>

          <div className="setting-row">
            <div>
              <div>NVIDIA RTX VSR</div>
              <div style={{ fontSize: 11.5, color: rtxUi.cls === "rtx-standby" ? "#fcd34d" : "var(--text-muted)", marginTop: 2 }}>
                {rtxUi.detail}
              </div>
            </div>
            <input
              type="checkbox"
              checked={rtxVsrActive || rtxVsrPersisted}
              onChange={() => mpvApi.toggleRtxVsr()}
            />
          </div>

          <div className="setting-row">
            <span>Anime4K Shaders</span>
            <select
              className="select-field"
              value={settings.anime4kPreset}
              onChange={(e) => {
                const p = e.target.value as Anime4KPreset;
                onUpdateSettings({ anime4kPreset: p });
                mpvApi.setAnime4K(p);
              }}
            >
              <option value="off">Off</option>
              <option value="fast">Fast</option>
              <option value="hq">High Quality</option>
            </select>
          </div>

          <div className="setting-row">
            <span>SVP Interpolation</span>
            <input
              type="checkbox"
              checked={settings.svpEnabled}
              onChange={(e) => {
                const v = e.target.checked;
                onUpdateSettings({ svpEnabled: v });
                mpvApi.setSvp(v);
              }}
            />
          </div>

          <div className="setting-row">
            <span>Visual Profile</span>
            <select
              className="select-field"
              value={settings.visualProfile}
              onChange={(e) => {
                const v = e.target.value as VisualProfile;
                onUpdateSettings({ visualProfile: v });
                mpvApi.setVisualProfile(v);
              }}
            >
              <option value="kai">Kai (Cinematic)</option>
              <option value="vivid">Vivid</option>
              <option value="original">Original</option>
            </select>
          </div>
        </div>
      )}

          {drawer === "sources" && (
            <div className="player-drawer" style={{ width: 440 }} onClick={(e) => e.stopPropagation()}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                <h4 style={{ margin: 0 }}>Switch Source</h4>
                <button
                  className="btn-secondary"
                  style={{ padding: "4px 10px", fontSize: 11.5 }}
                  onClick={async () => {
                    setPreloadEnabled(true);
                    await mpvApi.setProperty("cache-secs", "14400");
                    await mpvApi.setProperty("demuxer-readahead-secs", "14400");
                    await mpvApi.setProperty("demuxer-max-bytes", "8GiB");
                  }}
                >
                  {preloadEnabled ? "Preloading Full Video…" : "Preload Full Video"}
                </button>
              </div>
              {cacheDuration > 0 && (
                <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginBottom: 8 }}>
                  Buffered ahead: {fmtTime(cacheDuration)}
                </div>
              )}
              {streams.map((s, idx) => (
                <button
                  key={idx}
                  className={`tab-btn ${idx === currentStreamIdx ? "active" : ""}`}
                  style={{ width: "100%", textAlign: "left", marginBottom: 6 }}
                  onClick={() => {
                    setDrawer("none");
                    onSwitchStream(idx);
                  }}
                >
                  <strong>{s.quality}</strong> · {s.sizeLabel} · {s.release.slice(0, 42)}
                </button>
              ))}
            </div>
          )}

      {/* Bottom Controls */}
      <div className="player-bottom">
        {hoverTime && (
          <div
            style={{
              position: "fixed",
              left: hoverTime.x,
              bottom: 92,
              transform: "translateX(-50%)",
              background: "rgba(12,14,18,0.95)",
              border: "1px solid var(--border-strong)",
              padding: "4px 9px",
              borderRadius: 6,
              fontSize: 12,
              pointerEvents: "none",
            }}
          >
            {hoverTime.marker ? `${fmtTime(hoverTime.sec)} · ${hoverTime.marker}` : fmtTime(hoverTime.sec)}
          </div>
        )}

        <div
          className="timeline-track"
          onMouseMove={(e) => {
            if (!duration) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
            const sec = ratio * duration;
            const ms = sec * 1000;
            const currentMarker = markers.filter((m) => ms >= m.timeMs).pop();
            setHoverTime({ x: e.clientX, sec, marker: currentMarker?.title });

            const nowMs = Date.now();
            if (nowMs - lastThumbRef.current >= 120) {
              lastThumbRef.current = nowMs;
              const dpr = window.devicePixelRatio || 1;
              const tx = Math.max(20, Math.min(window.innerWidth - 220, e.clientX - 100));
              const ty = Math.max(20, rect.top - 140);
              mpvApi.command([
                "script-message-to",
                "thumbfast",
                "thumb",
                String(Math.floor(sec)),
                String(Math.round(tx * dpr)),
                String(Math.round(ty * dpr)),
              ]);
            }
          }}
          onMouseLeave={() => {
            setHoverTime(null);
            mpvApi.command(["script-message-to", "thumbfast", "clear"]);
          }}
          onClick={(e) => {
            if (!duration) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
            mpvApi.command(["seek", String(ratio * duration), "absolute"]);
          }}
        >
          <div className="timeline-fill" style={{ width: `${pct}%` }} />
          {duration > 0 &&
            markers.map((m, i) => {
              const left = Math.min(100, (m.timeMs / 1000 / duration) * 100);
              const color =
                m.type === "intro" || m.type === "recap"
                  ? "#fbbf24"
                  : m.type === "credits"
                  ? "#6b8aff"
                  : "rgba(255,255,255,0.6)";
              return (
                <div
                  key={i}
                  className="timeline-marker-tick"
                  style={{ left: `${left}%`, background: color }}
                  title={m.title}
                />
              );
            })}
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "8px 16px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <button className="nav-btn" onClick={() => mpvApi.command(["cycle", "pause"])}>
              {paused ? <Play size={20} /> : <Pause size={20} />}
            </button>
            <button className="nav-btn" onClick={() => mpvApi.command(["seek", "-10", "relative"])}>
              <RotateCcw size={18} />
            </button>
            <button className="nav-btn" onClick={() => mpvApi.command(["seek", "10", "relative"])}>
              <RotateCw size={18} />
            </button>
            <span style={{ fontSize: 13.5, fontVariantNumeric: "tabular-nums", marginLeft: 4 }}>
              {fmtTime(timePos)} / {fmtTime(duration)}
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div className="volume-control">
              <button
                className="nav-btn"
                onClick={toggleMuteWithHud}
                title={`Volume: ${formatVolumeHudLabel(volume, muted)} (M to mute)`}
                aria-label={`Volume: ${formatVolumeHudLabel(volume, muted)}`}
              >
                <VolumeIcon volume={volume} muted={muted} size={19} />
              </button>
              <div className="volume-slider-wrap">
                <span className="volume-unity-tick" title="100%" />
                <input
                  type="range"
                  className={`volume-slider ${!muted && volume > 100 ? "boost" : ""}`}
                  min={0}
                  max={MAX_VOLUME}
                  value={muted ? 0 : clampVolume(volume, MAX_VOLUME)}
                  aria-label="Volume"
                  style={
                    {
                      "--vol-pct": `${volumeFillPercent(volume, muted, MAX_VOLUME)}%`,
                    } as React.CSSProperties
                  }
                  onChange={(e) => {
                    const next = clampVolume(Number(e.target.value), MAX_VOLUME);
                    if (muted && next > 0) {
                      mpvApi.setProperty("mute", "no");
                    }
                    mpvApi.setProperty("volume", String(next));
                  }}
                />
              </div>
              <span className={`volume-pct ${!muted && volume > 100 ? "boost" : ""}`}>
                {formatVolumeBarLabel(volume, muted)}
              </span>
            </div>
            <div className="speed-popover-wrap">
              {speedMenuOpen && (
                <div className="speed-popover" onClick={(e) => e.stopPropagation()}>
                  <div className="speed-popover-custom">
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--text-muted)", marginBottom: 6 }}>
                      <span>Custom</span>
                      <span style={{ color: "var(--text)", fontWeight: 600 }}>{speed.toFixed(2).replace(/\.?0+$/, "")}x</span>
                    </div>
                    <input
                      type="range"
                      min={0.25}
                      max={2.0}
                      step={0.05}
                      value={speed}
                      aria-label="Custom playback speed"
                      style={{ width: "100%", accentColor: "#f3f4f7", cursor: "pointer" }}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (onSpeedChange) onSpeedChange(val);
                        else mpvApi.setProperty("speed", String(val));
                      }}
                    />
                  </div>
                  {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((sp) => {
                    const isActive = Math.abs(speed - sp) < 0.01;
                    return (
                      <button
                        key={sp}
                        type="button"
                        className={`speed-popover-item ${isActive ? "active" : ""}`}
                        onClick={() => {
                          if (onSpeedChange) onSpeedChange(sp);
                          else mpvApi.setProperty("speed", String(sp));
                          setSpeedMenuOpen(false);
                        }}
                      >
                        <span>{sp === 1 ? "Normal" : `${sp}x`}</span>
                        {isActive && <Check size={14} />}
                      </button>
                    );
                  })}
                </div>
              )}
              <button
                type="button"
                className="btn-secondary"
                style={{ padding: "6px 12px", fontSize: 12.5 }}
                title="Playback speed"
                onClick={(e) => {
                  e.stopPropagation();
                  setDrawer("none");
                  setSpeedMenuOpen((v) => !v);
                }}
              >
                {speed === 1 ? "1x" : `${speed.toFixed(2).replace(/\.?0+$/, "")}x`}
              </button>
            </div>
            <button
              type="button"
              className="btn-secondary"
              style={{ padding: "6px 12px", fontSize: 12.5 }}
              disabled={subPickerBusy}
              title="Switch to next subtitle in the current language"
              onClick={() => {
                void handleCycleSameLangSub();
              }}
            >
              <Subtitles size={14} /> Switch Sub
            </button>
            {streams.length > 1 && (
              <button
                className="btn-secondary"
                style={{ padding: "6px 12px", fontSize: 12.5 }}
                title="Switch to next stream immediately"
                onClick={() => onSwitchStream((currentStreamIdx + 1) % streams.length)}
              >
                Switch Stream
              </button>
            )}
            {streams.length > 0 && (
              <button
                className="btn-secondary"
                style={{ padding: "6px 12px", fontSize: 12.5 }}
                onClick={() => setDrawer(drawer === "sources" ? "none" : "sources")}
              >
                Sources
              </button>
            )}
            <button
              className="btn-secondary"
              style={{ padding: "6px 12px", fontSize: 12.5 }}
              onClick={() => setDrawer(drawer === "video" ? "none" : "video")}
            >
              <Sparkles size={14} /> Video / RTX
            </button>
            <button
              className="btn-secondary"
              style={{ padding: "6px 12px", fontSize: 12.5 }}
              onClick={() => setDrawer(drawer === "audio" ? "none" : "audio")}
            >
              <SlidersHorizontal size={14} /> Audio &amp; Subs
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
