import { TtlCache } from "./cache";
import { fetchJson } from "./http";
import type { AddonSubtitle, MetaDetail, MetaPreview, RawStream, StremioAddon, VideoEpisode } from "./types";

const catalogCache = new TtlCache<MetaPreview[]>(5 * 60_000, 120);
const metaCache = new TtlCache<MetaDetail | null>(10 * 60_000, 150);
const streamCache = new TtlCache<Array<{ addonName: string; stream: RawStream }>>(2 * 60_000, 80);

const STREMIO_API = "https://api.strem.io/api/";
const STREMIO_LINK = "https://link.stremio.com/api/v2/";

export interface LinkCode {
  code: string;
  link: string;
}

export async function createLink(): Promise<LinkCode> {
  const json = await fetchJson<any>(`${STREMIO_LINK}create?type=Create`);
  if (json.error) throw new Error(json.error.message || "Failed to create link");
  return {
    code: json.result.code,
    link: json.result.link,
  };
}

export async function readLink(code: string): Promise<string | null> {
  const json = await fetchJson<any>(
    `${STREMIO_LINK}read?type=Read&code=${encodeURIComponent(code)}`
  );
  if (json.error) {
    if (json.error.code === 101) return null; // Waiting for user approval
    throw new Error(json.error.message || "Link read failed");
  }
  return json.result?.authKey ?? null;
}

export async function loginWithPassword(
  email: string,
  password: string
): Promise<{ authKey: string; email: string }> {
  const json = await fetchJson<any>(`${STREMIO_API}login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "Login",
      email,
      password,
      facebook: false,
    }),
  });
  if (json.error) throw new Error(json.error.message || "Login failed");
  return {
    authKey: json.result.authKey,
    email: json.result.user?.email || email,
  };
}

export async function getAddons(authKey: string): Promise<StremioAddon[]> {
  if (!authKey) {
    return [DEFAULT_CINEMETA_ADDON];
  }
  const json = await fetchJson<any>(`${STREMIO_API}addonCollectionGet`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "AddonCollectionGet",
      authKey,
      update: true,
    }),
  });
  if (json.error) throw new Error(json.error.message || "Failed to fetch addons");
  return (json.result?.addons ?? []) as StremioAddon[];
}

export async function setAddons(
  authKey: string,
  addons: StremioAddon[]
): Promise<void> {
  if (!authKey) return;
  const json = await fetchJson<any>(`${STREMIO_API}addonCollectionSet`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "AddonCollectionSet",
      authKey,
      addons,
    }),
  });
  if (json.error) throw new Error(json.error.message || "Failed to save addons");
}

export async function fetchAddonManifest(transportUrl: string): Promise<StremioAddon> {
  const normalized = transportUrl.trim().replace(/^stremio:\/\//i, "https://");
  const manifestUrl = normalized.endsWith("/manifest.json")
    ? normalized
    : `${normalized.replace(/\/+$/, "")}/manifest.json`;
  const manifest = await fetchJson<any>(manifestUrl, { timeoutMs: 8000 });
  return {
    transportUrl: manifestUrl,
    manifest,
  };
}

export async function getLibrary(authKey: string): Promise<any[]> {
  if (!authKey) return [];
  const json = await fetchJson<any>(`${STREMIO_API}datastoreGet`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "DatastoreGet",
      authKey,
      collection: "libraryItem",
      all: true,
    }),
  });
  if (json.error) throw new Error(json.error.message || "Failed to load library");
  return Array.isArray(json.result) ? json.result : [];
}

export async function saveLibraryItem(
  authKey: string,
  item: Record<string, any>
): Promise<void> {
  if (!authKey) return;
  await fetchJson<any>(`${STREMIO_API}datastorePut`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "DatastorePut",
      authKey,
      collection: "libraryItem",
      changes: [item],
    }),
  });
}

function addonBase(transportUrl: string): string {
  return transportUrl
    .trim()
    .replace(/^stremio:\/\//i, "https://")
    .replace(/\/manifest\.json$/i, "")
    .replace(/\/+$/, "");
}

/**
 * Stremio Addon Protocol keeps `:` unencoded in video/meta IDs (e.g. `tt0121955:23:9`).
 */
export function encodeStremioId(id: string): string {
  return encodeURIComponent(id).replace(/%3A/gi, ":");
}

export function addonSupportsResource(
  addon: StremioAddon,
  resourceName: string,
  type?: string,
  id?: string
): boolean {
  const resources = addon.manifest.resources ?? [];
  for (const r of resources) {
    if (typeof r === "string") {
      if (r === resourceName) {
        const types = addon.manifest.types;
        const typeOk = !type || !types || types.length === 0 || types.includes(type);
        const prefixes = addon.manifest.idPrefixes;
        const prefixOk =
          !id ||
          !prefixes ||
          prefixes.length === 0 ||
          prefixes.some((p) => id.startsWith(p));
        if (typeOk && prefixOk) return true;
      }
    } else if (r.name === resourceName) {
      const types = r.types && r.types.length > 0 ? r.types : addon.manifest.types;
      const typeOk = !type || !types || types.length === 0 || types.includes(type);
      const prefixes = r.idPrefixes;
      const prefixOk =
        !id ||
        !prefixes ||
        prefixes.length === 0 ||
        prefixes.some((p) => id.startsWith(p));
      if (typeOk && prefixOk) return true;
    }
  }
  return false;
}

export async function fetchCatalog(
  addon: StremioAddon,
  type: string,
  id: string,
  extra?: Record<string, string>
): Promise<MetaPreview[]> {
  const base = addonBase(addon.transportUrl);
  let extraStr = "";
  if (extra && Object.keys(extra).length > 0) {
    const parts = Object.entries(extra).map(
      ([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`
    );
    extraStr = `/${parts.join("&")}`;
  }
  const cacheKey = `${addon.transportUrl}|${type}|${id}|${extraStr}`;
  return catalogCache.getOrFetch(
    cacheKey,
    async () => {
      const url = `${base}/catalog/${encodeURIComponent(type)}/${encodeURIComponent(id)}${extraStr}.json`;
      const json = await fetchJson<{ metas?: MetaPreview[] }>(url, { timeoutMs: 8000 });
      return json.metas ?? [];
    },
    undefined,
    (items) => items.length > 0
  );
}

export async function fetchMeta(
  addons: StremioAddon[],
  type: string,
  id: string
): Promise<MetaDetail | null> {
  const candidates = addons.filter((a) => addonSupportsResource(a, "meta", type, id));
  const list = candidates.length > 0 ? candidates : [DEFAULT_CINEMETA_ADDON];
  const cacheKey = `${type}|${id}|${list.map((a) => a.transportUrl).join(",")}`;
  return metaCache.getOrFetch(
    cacheKey,
    async () => {
      for (const addon of list) {
        try {
          const url = `${addonBase(addon.transportUrl)}/meta/${encodeURIComponent(type)}/${encodeStremioId(id)}.json`;
          const json = await fetchJson<{ meta?: MetaDetail }>(url, { timeoutMs: 7000 });
          if (json.meta && json.meta.name) {
            return json.meta;
          }
        } catch {
          // try next meta addon
        }
      }
      return null;
    },
    undefined,
    (meta) => meta !== null
  );
}

export async function fetchStreams(
  addons: StremioAddon[],
  type: string,
  id: string
): Promise<Array<{ addonName: string; stream: RawStream }>> {
  const streamAddons = addons.filter((a) => addonSupportsResource(a, "stream", type, id));
  const cacheKey = `${type}|${id}|${streamAddons.map((a) => a.transportUrl).join(",")}`;
  return streamCache.getOrFetch(
    cacheKey,
    async () => {
      const results = await Promise.allSettled(
        streamAddons.map(async (addon) => {
          const url = `${addonBase(addon.transportUrl)}/stream/${encodeURIComponent(type)}/${encodeStremioId(id)}.json`;
          const json = await fetchJson<{ streams?: RawStream[] }>(url, { timeoutMs: 25000 });
          return (json.streams ?? []).map((stream) => ({
            addonName: addon.manifest.name,
            stream,
          }));
        })
      );
      const out: Array<{ addonName: string; stream: RawStream }> = [];
      for (const r of results) {
        if (r.status === "fulfilled") out.push(...r.value);
      }
      return out;
    },
    undefined,
    (streams) => streams.length > 0
  );
}

export function normalizeLibraryTimeSec(
  timeOffset: number,
  duration: number
): { timeOffsetSec: number; durationSec: number } {
  const isMs = duration >= 30_000 || timeOffset >= 10_000;
  return {
    timeOffsetSec: isMs ? Math.floor(timeOffset / 1000) : Math.floor(timeOffset),
    durationSec: isMs ? Math.floor(duration / 1000) : Math.floor(duration),
  };
}

export function isNextEpisodePendingRaw(raw: any): boolean {
  return (
    raw?.type !== "movie" &&
    Number(raw?.state?.timeOffset) === 1 &&
    Boolean(raw?.state?.video_id)
  );
}

export function computeSafeResumeSecs(
  progress?: MetaPreview["_progress"],
  targetVideoId?: string
): number {
  if (!progress || progress.nextEpisodePending) return 0;
  if (progress.videoId && targetVideoId && progress.videoId !== targetVideoId) {
    return 0;
  }
  if (!Number.isFinite(progress.timeOffset) || progress.timeOffset < 5) {
    return 0;
  }
  if (progress.duration > 0) {
    const ratio = progress.timeOffset / progress.duration;
    if (ratio >= 0.9 || (progress.duration > 60 && progress.duration - progress.timeOffset <= 15)) {
      return 0;
    }
  }
  return Math.floor(progress.timeOffset);
}

export function buildStremioLibraryPutItem(
  existingRaw: any | undefined,
  opts: {
    id: string;
    type: string;
    name: string;
    poster?: string;
    background?: string;
    timeOffsetSec?: number;
    durationSec?: number;
    videoId?: string;
    inLibrary?: boolean;
    nextEpisodePending?: boolean;
    finished?: boolean;
  }
): Record<string, any> {
  const now = new Date().toISOString();
  const base = existingRaw ? { ...existingRaw } : {};
  const prevState = base.state ? { ...base.state } : {};

  const inLib =
    opts.inLibrary !== undefined
      ? opts.inLibrary
      : existingRaw
      ? !existingRaw.removed
      : false;

  const hasProgress =
    opts.timeOffsetSec !== undefined && opts.durationSec !== undefined;
  const offsetMs = opts.nextEpisodePending
    ? 1
    : opts.finished
    ? 0
    : hasProgress
    ? Math.max(0, Math.round(opts.timeOffsetSec! * 1000))
    : prevState.timeOffset ?? 0;
  const durationMs = hasProgress
    ? Math.max(0, Math.round(opts.durationSec! * 1000))
    : prevState.duration ?? 0;

  return {
    ...base,
    _id: opts.id,
    name: opts.name,
    type: opts.type,
    poster: opts.poster ?? base.poster ?? "",
    ...(opts.background || base.background
      ? { background: opts.background ?? base.background }
      : {}),
    posterShape: base.posterShape ?? "poster",
    removed: !inLib,
    temp: !inLib,
    _ctime: base._ctime ?? now,
    _mtime: now,
    behaviorHints: base.behaviorHints ?? {},
    state: {
      overallTimeWatched: prevState.overallTimeWatched ?? 0,
      timesWatched: prevState.timesWatched ?? 0,
      watched: prevState.watched ?? null,
      noNotif: prevState.noNotif ?? false,
      ...prevState,
      timeWatched: opts.nextEpisodePending ? 0 : prevState.timeWatched ?? 0,
      flaggedWatched: opts.nextEpisodePending
        ? 0
        : opts.finished
        ? 1
        : prevState.flaggedWatched ?? 0,
      lastWatched: now,
      timeOffset: offsetMs,
      duration: durationMs,
      video_id: opts.videoId ?? prevState.video_id ?? null,
    },
  };
}

export function parseVideoId(videoId?: string): { season?: number; episode?: number } {
  if (!videoId) return {};
  const parts = videoId.split(":");
  if (parts.length >= 3) {
    const season = parseInt(parts[parts.length - 2], 10);
    const episode = parseInt(parts[parts.length - 1], 10);
    if (!Number.isNaN(season) && !Number.isNaN(episode)) {
      return { season, episode };
    }
  }
  return {};
}

const ISO_LANG_GROUPS: string[][] = [
  ["en", "eng"],
  ["ko", "kor"],
  ["ja", "jpn"],
  ["es", "spa"],
  ["fr", "fre", "fra"],
  ["de", "ger", "deu"],
  ["it", "ita"],
  ["pt", "por"],
  ["ru", "rus"],
  ["zh", "chi", "zho"],
  ["ar", "ara"],
  ["hi", "hin"],
  ["nl", "dut", "nld"],
  ["pl", "pol"],
  ["tr", "tur"],
  ["vi", "vie"],
  ["th", "tha"],
  ["id", "ind"],
];

function normalizeLangGroup(lang: string): string {
  const clean = lang.trim().toLowerCase().split(/[-_]/)[0];
  for (const grp of ISO_LANG_GROUPS) {
    if (grp.includes(clean)) return grp[0];
  }
  return clean;
}

export function sortAddonSubtitles(
  subs: AddonSubtitle[],
  preferredLangs?: string
): AddonSubtitle[] {
  const prefs = (preferredLangs || "eng,en")
    .split(",")
    .map((s) => normalizeLangGroup(s))
    .filter(Boolean);
  if (!prefs.includes("en")) prefs.push("en");

  const rank = (lang: string): number => {
    const g = normalizeLangGroup(lang);
    const idx = prefs.indexOf(g);
    return idx >= 0 ? idx : prefs.length;
  };

  return [...subs].sort((a, b) => {
    const ra = rank(a.lang);
    const rb = rank(b.lang);
    if (ra !== rb) return ra - rb;
    return a.lang.localeCompare(b.lang);
  });
}

export async function fetchSubtitles(
  addons: StremioAddon[],
  type: string,
  videoId: string,
  opts?: {
    filename?: string;
    videoSize?: number;
    inlineSubtitles?: Array<{ id?: string; url: string; lang: string }>;
    preferredLangs?: string;
  }
): Promise<AddonSubtitle[]> {
  const subAddons = addons.filter((a) =>
    addonSupportsResource(a, "subtitles", type, videoId)
  );

  const extraParts: string[] = [];
  if (opts?.videoSize && opts.videoSize > 0) {
    extraParts.push(`videoSize=${opts.videoSize}`);
  }
  if (opts?.filename) {
    extraParts.push(`filename=${encodeURIComponent(opts.filename)}`);
  }
  const extraStr = extraParts.length > 0 ? `/${extraParts.join("&")}` : "";

  const results = await Promise.allSettled(
    subAddons.map(async (addon) => {
      const base = addonBase(addon.transportUrl);
      const bareUrl = `${base}/subtitles/${encodeURIComponent(type)}/${encodeStremioId(videoId)}.json`;
      const primaryUrl = extraStr
        ? `${base}/subtitles/${encodeURIComponent(type)}/${encodeStremioId(videoId)}${extraStr}.json`
        : bareUrl;

      let rawSubs: any[] = [];
      try {
        const json = await fetchJson<{ subtitles?: any[] }>(primaryUrl, {
          timeoutMs: 10000,
        });
        rawSubs = Array.isArray(json.subtitles) ? json.subtitles : [];
      } catch {
        rawSubs = [];
      }

      if (rawSubs.length === 0 && extraStr) {
        try {
          const fallbackJson = await fetchJson<{ subtitles?: any[] }>(bareUrl, {
            timeoutMs: 10000,
          });
          rawSubs = Array.isArray(fallbackJson.subtitles)
            ? fallbackJson.subtitles
            : [];
        } catch {
          rawSubs = [];
        }
      }

      return rawSubs
        .filter((s) => typeof s?.url === "string" && s.url.length > 0)
        .map(
          (s, i): AddonSubtitle => ({
            id: String(s.id ?? `${addon.manifest.id}-${i}`),
            url: s.url,
            lang: String(s.lang ?? "und"),
            addonName: addon.manifest.name,
            label:
              typeof s.subtitleFileName === "string"
                ? s.subtitleFileName
                : typeof s.movieReleaseName === "string"
                ? s.movieReleaseName
                : undefined,
          })
        );
    })
  );

  const merged: AddonSubtitle[] = [];
  if (opts?.inlineSubtitles) {
    for (let i = 0; i < opts.inlineSubtitles.length; i++) {
      const s = opts.inlineSubtitles[i];
      if (s?.url) {
        merged.push({
          id: String(s.id ?? `stream-sub-${i}`),
          url: s.url,
          lang: String(s.lang ?? "und"),
          addonName: "Stream",
        });
      }
    }
  }
  for (const r of results) {
    if (r.status === "fulfilled") {
      merged.push(...r.value);
    }
  }

  const deduped: AddonSubtitle[] = [];
  const seen = new Set<string>();
  for (const s of merged) {
    if (!seen.has(s.url)) {
      seen.add(s.url);
      deduped.push(s);
    }
  }
  return sortAddonSubtitles(deduped, opts?.preferredLangs);
}

export function findNextEpisode(
  videos: VideoEpisode[],
  currentVideoId: string,
  onlyAired = true
): VideoEpisode | null {
  const parsed = parseVideoId(currentVideoId);
  const currentIsSpecial =
    videos.find((v) => v.id === currentVideoId)?.season === 0 || parsed.season === 0;
  const sorted = [...videos]
    .filter((v) => {
      const s = v.season ?? 1;
      return currentIsSpecial ? s === 0 : s >= 1;
    })
    .sort((a, b) => {
      const sa = Number(a.season ?? 1);
      const sb = Number(b.season ?? 1);
      if (sa !== sb) return sa - sb;
      return Number(a.episode ?? a.number ?? 0) - Number(b.episode ?? b.number ?? 0);
    });
  let idx = sorted.findIndex((v) => v.id === currentVideoId);
  if (idx < 0 && parsed.season !== undefined && parsed.episode !== undefined) {
    idx = sorted.findIndex(
      (v) =>
        Number(v.season ?? 1) === parsed.season &&
        Number(v.episode ?? v.number ?? 0) === parsed.episode
    );
  }
  if (idx < 0 || idx + 1 >= sorted.length) return null;
  const next = sorted[idx + 1];
  if (onlyAired && next.released) {
    const rel = Date.parse(next.released);
    if (!Number.isNaN(rel) && rel > Date.now()) {
      return null;
    }
  }
  return next;
}

export const DEFAULT_CINEMETA_ADDON: StremioAddon = {
  transportUrl: "https://v3-cinemeta.strem.io/manifest.json",
  manifest: {
    id: "com.linvo.cinemeta",
    name: "Cinemeta",
    version: "3.0.13",
    resources: ["catalog", "meta"],
    types: ["movie", "series"],
    catalogs: [
      { type: "movie", id: "top", name: "Popular Movies" },
      { type: "series", id: "top", name: "Popular Series" },
      { type: "movie", id: "year", name: "New Movies" },
      { type: "series", id: "year", name: "New Series" },
    ],
  },
  flags: { official: true, protected: true },
};
