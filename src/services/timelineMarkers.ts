import { fetchJson } from "./http";
import type { AutoSkipMode, TimelineMarker } from "./types";

export interface IntroSegment {
  label: string;
  startMs: number;
  endMs: number;
}

export interface MkvChapter {
  title: string;
  startMs: number;
}

export async function fetchIntroDbSegments(
  imdbId: string,
  season?: number,
  episode?: number
): Promise<{ segments: IntroSegment[]; outroAtMs: number }> {
  if (!imdbId.startsWith("tt") || !season || !episode) {
    return { segments: [], outroAtMs: 0 };
  }
  try {
    const url = `https://api.introdb.app/segments?imdb_id=${encodeURIComponent(imdbId)}&season=${season}&episode=${episode}`;
    const data = await fetchJson<any>(url, { timeoutMs: 3500 });
    const segments: IntroSegment[] = [];
    let outroAtMs = 0;

    if (data.intro?.start_sec != null && data.intro?.end_sec != null) {
      segments.push({
        label: "Intro",
        startMs: Math.round(data.intro.start_sec * 1000),
        endMs: Math.round(data.intro.end_sec * 1000),
      });
    }
    if (data.recap?.start_sec != null && data.recap?.end_sec != null) {
      segments.push({
        label: "Recap",
        startMs: Math.round(data.recap.start_sec * 1000),
        endMs: Math.round(data.recap.end_sec * 1000),
      });
    }
    if (data.outro?.start_sec != null) {
      outroAtMs = Math.round(data.outro.start_sec * 1000);
    }
    return { segments, outroAtMs };
  } catch {
    return { segments: [], outroAtMs: 0 };
  }
}

export function mergeTimelineMarkers(
  mkvChapters: MkvChapter[],
  introSegments: IntroSegment[],
  outroAtMs: number,
  durationMs: number
): TimelineMarker[] {
  const result: TimelineMarker[] = [];
  const introMarkers: TimelineMarker[] = [];

  for (const seg of introSegments) {
    const isRecap = seg.label.toLowerCase().includes("recap");
    introMarkers.push({
      timeMs: seg.startMs,
      endMs: seg.endMs,
      title: isRecap ? "Recap" : "Intro",
      type: isRecap ? "recap" : "intro",
    });
  }

  if (outroAtMs > 0) {
    introMarkers.push({
      timeMs: outroAtMs,
      endMs: durationMs > outroAtMs ? durationMs : undefined,
      title: "Credits",
      type: "credits",
    });
  }

  result.push(...introMarkers);

  for (const chap of mkvChapters) {
    const collides = introMarkers.some((m) => Math.abs(m.timeMs - chap.startMs) <= 5000);
    if (!collides) {
      result.push({
        timeMs: chap.startMs,
        title: chap.title || "Chapter",
        type: "chapter",
      });
    }
  }

  if (result.length === 0) return [];

  for (const seg of introSegments) {
    const end = seg.endMs;
    if (end > seg.startMs && (durationMs <= 0 || end < durationMs - 10_000)) {
      const hasPost = result.some((m) => Math.abs(m.timeMs - end) <= 5000);
      if (!hasPost) {
        result.push({ timeMs: end, title: "Episode", type: "chapter" });
      }
    }
  }

  result.sort((a, b) => a.timeMs - b.timeMs);

  if (result[0].timeMs > 10_000) {
    result.unshift({ timeMs: 0, title: "Start", type: "chapter" });
  }

  return result;
}

export function shouldAutoSkipIntro(opts: {
  alwaysSkip?: boolean;
  bingeSkip?: boolean;
  isBinge?: boolean;
  mode?: AutoSkipMode;
  hasVerifiedIntro: boolean;
}): "verified" | "auto" | "none" {
  const active = Boolean(opts.alwaysSkip) || (opts.bingeSkip !== false && Boolean(opts.isBinge));
  if (!active) return "none";
  if (opts.hasVerifiedIntro) return "verified";
  return opts.mode === "verified_and_auto" ? "auto" : "none";
}

export function autoOutroWindowMs(durationMs: number): number {
  return Math.min(90_000, Math.max(30_000, Math.round(durationMs * 0.04)));
}

export function shouldAutoSkipOutro(opts: {
  alwaysSkip?: boolean;
  bingeSkip?: boolean;
  isBinge?: boolean;
  mode?: AutoSkipMode;
  hasVerifiedOutro: boolean;
  hasNextEpisode: boolean;
}): "verified" | "auto" | "none" {
  if (!opts.hasNextEpisode) return "none";
  const active = Boolean(opts.alwaysSkip) || (opts.bingeSkip !== false && Boolean(opts.isBinge));
  if (!active) return "none";
  if (opts.hasVerifiedOutro) return "verified";
  return opts.mode === "verified_and_auto" ? "auto" : "none";
}

export const SKIP_PROMPT_DURATION_MS = 6_000;
export const NEXT_EP_PROMPT_DURATION_MS = 8_000;

export interface SkipPromptState {
  activeKey: string | null;
  elapsedMs: number;
  lastTickMs: number | null;
  dismissedKeys: Set<string>;
}

export function createSkipPromptState(): SkipPromptState {
  return {
    activeKey: null,
    elapsedMs: 0,
    lastTickMs: null,
    dismissedKeys: new Set(),
  };
}

/**
 * Pause-aware skip/next-ep prompt countdown.
 * Returns true if the prompt for [key] should currently be visible.
 */
export function stepSkipPrompt(
  state: SkipPromptState,
  key: string | null,
  playing: boolean,
  nowMs: number,
  durationMs: number = SKIP_PROMPT_DURATION_MS
): boolean {
  if (!key) {
    state.activeKey = null;
    state.elapsedMs = 0;
    state.lastTickMs = null;
    return false;
  }
  if (state.dismissedKeys.has(key)) {
    if (state.activeKey === key) {
      state.activeKey = null;
      state.elapsedMs = 0;
      state.lastTickMs = null;
    }
    return false;
  }
  if (state.activeKey !== key) {
    state.activeKey = key;
    state.elapsedMs = 0;
    state.lastTickMs = nowMs;
    return true;
  }
  if (playing && state.lastTickMs !== null) {
    const dt = nowMs - state.lastTickMs;
    if (dt > 0) {
      // Clamp single tick deltas so tab backgrounding or clock jumps don't skip the entire prompt
      state.elapsedMs += Math.min(dt, 1_000);
    }
  }
  state.lastTickMs = nowMs;
  if (state.elapsedMs >= durationMs) {
    state.dismissedKeys.add(key);
    state.activeKey = null;
    state.elapsedMs = 0;
    state.lastTickMs = null;
    return false;
  }
  return true;
}

export function dismissSkipPrompt(state: SkipPromptState, key: string | null): void {
  if (key) {
    state.dismissedKeys.add(key);
  }
  if (!key || state.activeKey === key) {
    state.activeKey = null;
    state.elapsedMs = 0;
    state.lastTickMs = null;
  }
}

export function resetSkipPromptOnSeek(state: SkipPromptState): void {
  state.activeKey = null;
  state.elapsedMs = 0;
  state.lastTickMs = null;
  state.dismissedKeys.clear();
}

export function findActiveSkippableMarker(
  markers: TimelineMarker[],
  timeMs: number
): TimelineMarker | null {
  for (const m of markers) {
    if (
      (m.type === "intro" || m.type === "recap") &&
      m.endMs &&
      timeMs >= m.timeMs &&
      timeMs < m.endMs - 1500
    ) {
      return m;
    }
  }
  return null;
}
