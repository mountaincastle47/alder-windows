import { TtlCache } from "./cache";
import { fetchJson } from "./http";
import { findWorldLang, parseLangPrefs } from "./languages";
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

export async function saveLibraryItems(
  authKey: string,
  items: Record<string, any>[]
): Promise<void> {
  if (!authKey || items.length === 0) return;
  await fetchJson<any>(`${STREMIO_API}datastorePut`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "DatastorePut",
      authKey,
      collection: "libraryItem",
      changes: items,
    }),
  });
}

export async function saveLibraryItem(
  authKey: string,
  item: Record<string, any>
): Promise<void> {
  return saveLibraryItems(authKey, [item]);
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
    clearProgress?: boolean;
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
  const offsetMs = opts.clearProgress
    ? 0
    : opts.nextEpisodePending
    ? 1
    : opts.finished
    ? 0
    : hasProgress
    ? Math.max(0, Math.round(opts.timeOffsetSec! * 1000))
    : prevState.timeOffset ?? 0;
  const durationMs = opts.clearProgress
    ? prevState.duration ?? 0
    : hasProgress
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
      timeWatched: opts.clearProgress
        ? prevState.timeWatched ?? 0
        : opts.nextEpisodePending
        ? 0
        : prevState.timeWatched ?? 0,
      flaggedWatched: opts.clearProgress
        ? prevState.flaggedWatched ?? 0
        : opts.nextEpisodePending
        ? 0
        : opts.finished
        ? 1
        : prevState.flaggedWatched ?? 0,
      lastWatched: opts.clearProgress ? prevState.lastWatched ?? now : now,
      timeOffset: offsetMs,
      duration: durationMs,
      video_id: opts.videoId ?? prevState.video_id ?? null,
    },
  };
}

export interface LibraryIdentityLike {
  id?: string;
  _id?: string;
  imdb_id?: string;
  type?: string;
  name?: string;
  year?: number | string;
  releaseInfo?: string;
  poster?: string;
  background?: string;
  videoId?: string;
  state?: { video_id?: string | null; lastWatched?: string; timeOffset?: number; duration?: number };
  _progress?: { videoId?: string; timeOffset?: number; duration?: number };
}

export function normalizeTitleKey(name?: string): string {
  if (!name) return "";
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function extractImdbId(
  id?: string | null,
  imdbId?: string | null,
  videoId?: string | null
): string | undefined {
  const candidates = [id, imdbId, videoId ? String(videoId).split(":")[0] : undefined];
  for (const c of candidates) {
    if (typeof c === "string" && /^tt\d+$/i.test(c.trim())) {
      return c.trim().toLowerCase();
    }
  }
  return undefined;
}

export function extractReleaseYear(
  year?: number | string | null,
  releaseInfo?: string | null
): number | null {
  for (const src of [year, releaseInfo]) {
    if (src === undefined || src === null) continue;
    const m = String(src).match(/\b((?:19|20)\d{2})\b/);
    if (m) return parseInt(m[1], 10);
  }
  return null;
}

export function isSameLibraryTitle(a: LibraryIdentityLike, b: LibraryIdentityLike): boolean {
  const idA = (a.id ?? a._id ?? "").trim();
  const idB = (b.id ?? b._id ?? "").trim();
  if (idA && idB && idA === idB) return true;

  const typeA = (a.type || "movie").toLowerCase();
  const typeB = (b.type || "movie").toLowerCase();
  if (typeA !== typeB) return false;

  const imdbA = extractImdbId(idA, a.imdb_id, a._progress?.videoId ?? a.state?.video_id ?? a.videoId);
  const imdbB = extractImdbId(idB, b.imdb_id, b._progress?.videoId ?? b.state?.video_id ?? b.videoId);
  if (imdbA && imdbB) {
    return imdbA === imdbB;
  }

  const keyA = normalizeTitleKey(a.name);
  const keyB = normalizeTitleKey(b.name);
  if (!keyA || !keyB || keyA !== keyB) return false;

  const yearA = extractReleaseYear(a.year, a.releaseInfo);
  const yearB = extractReleaseYear(b.year, b.releaseInfo);
  if (yearA !== null && yearB !== null && Math.abs(yearA - yearB) > 1) {
    return false;
  }
  return true;
}

export function dedupeContinueWatching<T extends MetaPreview>(items: T[]): T[] {
  const out: T[] = [];
  for (const item of items) {
    const existingIdx = out.findIndex((existing) => isSameLibraryTitle(existing, item));
    if (existingIdx < 0) {
      out.push({ ...item });
      continue;
    }
    const existing = out[existingIdx];
    out[existingIdx] = {
      ...existing,
      poster: existing.poster || item.poster,
      background: existing.background || item.background,
      imdb_id: existing.imdb_id || item.imdb_id || extractImdbId(item.id, item.imdb_id, item._progress?.videoId),
    };
  }
  return out;
}

export function findMatchingRawLibraryItems(
  rawMap: Map<string, any>,
  target: LibraryIdentityLike
): any[] {
  const matches: any[] = [];
  for (const raw of rawMap.values()) {
    if (raw && isSameLibraryTitle(raw, target)) {
      matches.push(raw);
    }
  }
  return matches;
}

export function resolveLibraryTargetId(
  rawMap: Map<string, any>,
  item: LibraryIdentityLike,
  videoId?: string
): string {
  const itemId = (item.id ?? item._id ?? "").trim();
  const directImdb = extractImdbId(itemId, item.imdb_id, videoId ?? item._progress?.videoId ?? item.state?.video_id);
  if (directImdb) return directImdb;

  const matches = findMatchingRawLibraryItems(rawMap, item);
  const imdbMatch = matches.find((m) => /^tt\d+$/i.test(String(m._id || "")));
  if (imdbMatch?._id) return String(imdbMatch._id);
  if (matches.length > 0 && matches[0]._id) return String(matches[0]._id);
  return itemId;
}

export function resolveCanonicalMetaDetail(preview: MetaPreview, fetched: MetaDetail): MetaDetail {
  const previewIsImdb = /^tt\d+$/i.test(preview.id);
  const fetchedIsImdb = /^tt\d+$/i.test(fetched.id);
  const imdbFromMeta = extractImdbId(fetched.id, fetched.imdb_id, preview.imdb_id);

  let canonicalId = fetched.id;
  if (previewIsImdb && !fetchedIsImdb) {
    canonicalId = preview.id;
  } else if (!previewIsImdb && !fetchedIsImdb && imdbFromMeta) {
    const isMovie = (fetched.type || preview.type || "movie") === "movie";
    const videosUseImdb = Boolean(
      fetched.videos?.length && fetched.videos.some((v) => String(v.id).startsWith(`${imdbFromMeta}:`))
    );
    if (isMovie || videosUseImdb) {
      canonicalId = imdbFromMeta;
    }
  }

  return {
    ...fetched,
    id: canonicalId,
    imdb_id: imdbFromMeta || (previewIsImdb ? preview.id : undefined),
    _progress: preview._progress,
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

const ISO_LANG_MAP: Array<{ code: string; name: string; aliases: string[] }> = [
  { code: "ko", name: "Korean", aliases: ["ko", "kor", "korean"] },
  { code: "en", name: "English", aliases: ["en", "eng", "english"] },
  { code: "ja", name: "Japanese", aliases: ["ja", "jpn", "japanese"] },
  { code: "zh", name: "Chinese", aliases: ["zh", "chi", "zho", "chinese", "chs", "cht", "zht", "zhe", "zhc"] },
  { code: "es", name: "Spanish", aliases: ["es", "spa", "spl", "spanish"] },
  { code: "fr", name: "French", aliases: ["fr", "fre", "fra", "french"] },
  { code: "de", name: "German", aliases: ["de", "ger", "deu", "german"] },
  { code: "it", name: "Italian", aliases: ["it", "ita", "italian"] },
  { code: "pt-br", name: "Portuguese (BR)", aliases: ["pob", "pt-br", "pb"] },
  { code: "pt", name: "Portuguese", aliases: ["pt", "por", "portuguese"] },
  { code: "ru", name: "Russian", aliases: ["ru", "rus", "russian"] },
  { code: "ar", name: "Arabic", aliases: ["ar", "ara", "arabic"] },
  { code: "hi", name: "Hindi", aliases: ["hi", "hin", "hindi"] },
  { code: "nl", name: "Dutch", aliases: ["nl", "dut", "nld", "dutch"] },
  { code: "pl", name: "Polish", aliases: ["pl", "pol", "polish"] },
  { code: "tr", name: "Turkish", aliases: ["tr", "tur", "turkish"] },
  { code: "vi", name: "Vietnamese", aliases: ["vi", "vie", "vietnamese"] },
  { code: "th", name: "Thai", aliases: ["th", "tha", "thai"] },
  { code: "id", name: "Indonesian", aliases: ["id", "ind", "indonesian"] },
  { code: "sv", name: "Swedish", aliases: ["sv", "swe", "swedish"] },
  { code: "no", name: "Norwegian", aliases: ["no", "nor", "nob", "nno", "norwegian"] },
  { code: "da", name: "Danish", aliases: ["da", "dan", "danish"] },
  { code: "fi", name: "Finnish", aliases: ["fi", "fin", "finnish"] },
  { code: "el", name: "Greek", aliases: ["el", "gre", "ell", "greek"] },
  { code: "he", name: "Hebrew", aliases: ["he", "heb", "hebrew"] },
  { code: "cs", name: "Czech", aliases: ["cs", "cze", "ces", "czech"] },
  { code: "hu", name: "Hungarian", aliases: ["hu", "hun", "hungarian"] },
  { code: "ro", name: "Romanian", aliases: ["ro", "rum", "ron", "romanian"] },
  { code: "uk", name: "Ukrainian", aliases: ["uk", "ukr", "ukrainian"] },
  { code: "bg", name: "Bulgarian", aliases: ["bg", "bul", "bulgarian"] },
  { code: "hr", name: "Croatian", aliases: ["hr", "hrv", "croatian"] },
  { code: "sr", name: "Serbian", aliases: ["sr", "srp", "serbian"] },
  { code: "sk", name: "Slovak", aliases: ["sk", "slo", "slk", "slovak"] },
  { code: "sl", name: "Slovenian", aliases: ["sl", "slv", "slovenian"] },
  { code: "ms", name: "Malay", aliases: ["ms", "may", "msa", "malay"] },
  { code: "fa", name: "Persian", aliases: ["fa", "per", "fas", "persian"] },
];

export function normalizeSubtitleLang(lang: string): { code: string; name: string } {
  const raw = (lang || "und").trim().toLowerCase();
  if (raw === "und" || !raw) return { code: "und", name: "Unknown" };
  const world = findWorldLang(raw);
  if (world) return { code: world.code, name: world.name };
  for (const entry of ISO_LANG_MAP) {
    if (entry.aliases.includes(raw)) return { code: entry.code, name: entry.name };
  }
  const base = raw.split(/[-_]/)[0];
  for (const entry of ISO_LANG_MAP) {
    if (entry.aliases.includes(base)) return { code: entry.code, name: entry.name };
  }
  try {
    const dn = new Intl.DisplayNames(["en"], { type: "language" });
    const display = dn.of(base) || dn.of(raw);
    if (display && display.toLowerCase() !== base) {
      return { code: base, name: display };
    }
  } catch {
    // ignore
  }
  return { code: base, name: raw.toUpperCase() };
}

function normalizeLangGroup(lang: string): string {
  return normalizeSubtitleLang(lang).code;
}

export interface LanguageSubtitleGroup {
  code: string;
  name: string;
  count: number;
  candidates: AddonSubtitle[];
}

export function groupSubtitlesByLanguage(
  subs: AddonSubtitle[],
  preferredLangs?: string
): LanguageSubtitleGroup[] {
  const prefs = (preferredLangs || "eng,en")
    .split(",")
    .map((s) => normalizeLangGroup(s))
    .filter((c) => c && c !== "und");
  if (!prefs.includes("en")) prefs.push("en");

  const map = new Map<string, { code: string; name: string; candidates: AddonSubtitle[] }>();
  for (const sub of subs) {
    const norm = normalizeSubtitleLang(sub.lang);
    const existing = map.get(norm.code);
    if (existing) {
      existing.candidates.push(sub);
    } else {
      map.set(norm.code, { code: norm.code, name: norm.name, candidates: [sub] });
    }
  }

  const rank = (code: string): number => {
    const idx = prefs.indexOf(code);
    return idx >= 0 ? idx : prefs.length;
  };

  return Array.from(map.values())
    .map((g) => ({ ...g, count: g.candidates.length }))
    .sort((a, b) => {
      const ra = rank(a.code);
      const rb = rank(b.code);
      if (ra !== rb) return ra - rb;
      if (a.code === "und" && b.code !== "und") return 1;
      if (b.code === "und" && a.code !== "und") return -1;
      return a.name.localeCompare(b.name);
    });
}

export function filterLanguageGroupsToPreferred(
  groups: LanguageSubtitleGroup[],
  preferredLangs?: string,
  activeLangCode?: string | null
): LanguageSubtitleGroup[] {
  const preferredSet = new Set(parseLangPrefs(preferredLangs || "eng,en"));
  const active = activeLangCode?.trim().toLowerCase();
  const filtered = groups.filter(
    (g) => preferredSet.has(g.code) || Boolean(active && g.code.toLowerCase() === active)
  );
  return filtered.length > 0 ? filtered : groups;
}

/**
 * Pick which addon subtitle language group should auto-load based on per-title memory
 * and Settings priority order. Returns null when subtitles were explicitly turned off,
 * or when the currently active embedded track already has equal or higher priority.
 */
export function pickAutoSubtitleGroup(opts: {
  langGroups: LanguageSubtitleGroup[];
  preferredLangs?: string;
  rememberedSubLang?: string | null;
  activeEmbeddedLang?: string | null;
}): LanguageSubtitleGroup | null {
  const rem = opts.rememberedSubLang?.trim().toLowerCase() || "";
  if (rem === "off") return null;

  const priority: string[] = [];
  if (rem) {
    const remCode = normalizeSubtitleLang(rem).code;
    if (remCode && remCode !== "und") priority.push(remCode);
  }
  for (const code of parseLangPrefs(opts.preferredLangs || "eng,en")) {
    if (code && code !== "und" && !priority.includes(code)) {
      priority.push(code);
    }
  }
  if (priority.length === 0) return null;

  const embCode = opts.activeEmbeddedLang
    ? normalizeSubtitleLang(opts.activeEmbeddedLang).code
    : "";
  const embRank = embCode && embCode !== "und" ? priority.indexOf(embCode) : -1;
  const effectiveEmbRank = embRank >= 0 ? embRank : Number.POSITIVE_INFINITY;

  for (let i = 0; i < priority.length; i++) {
    const match = opts.langGroups.find((g) => g.code === priority[i]);
    if (match) {
      return i < effectiveEmbRank ? match : null;
    }
  }
  return null;
}

const KNOWN_RELEASE_GROUPS = [
  "ntb", "flux", "syncopy", "tepes", "avs", "sparks", "evo", "cmrg",
  "yts", "yify", "monkee", "monke", "tbs", "kogi", "kraken", "fgt",
  "ion10", "rarbg", "psa", "mzabi", "nosferatu", "framestor", "epsilon",
  "tigole", "qxr", "successfulcrab", "playweb", "hulu", "amzn",
  "atvp", "dsnp", "nf", "hmax", "pcok", "hone", "sylix", "smurf",
  "rmteam", "megusta", "nogrp", "bitor", "glhf", "sic", "roen",
  "strife", "monolith", "vyndros", "d3g", "cinefeel",
  "bone", "ethel", "edith", "naisu", "cakes", "peculate", "ggez", "mixed",
  "kitsune", "subsplease", "erai", "judas", "asw",
];

const KNOWN_SOURCE_TOKENS = ["web-dl", "webdl", "webrip", "bluray", "blu-ray", "remux", "hdtv"];

function matchKnownReleaseGroup(text: string): string | null {
  const tokens = extractReleaseTokens(text);
  for (const grp of KNOWN_RELEASE_GROUPS) {
    if (tokens.has(grp)) return grp;
  }
  return null;
}

function matchKnownSourceToken(text: string): string | null {
  const lower = text.toLowerCase();
  const tokens = extractReleaseTokens(lower);
  for (const src of KNOWN_SOURCE_TOKENS) {
    const cleanSrc = src.replace("-", "");
    if (lower.includes(src) || tokens.has(cleanSrc)) return cleanSrc;
  }
  return null;
}

function extractReleaseTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 2)
  );
}

export function scoreSubtitleCandidate(
  sub: AddonSubtitle,
  ctx: { releaseText?: string; videoId?: string; videoFps?: number; titleName?: string }
): number {
  let score = 0;
  const isHash = sub.matchType?.toLowerCase() === "h";
  if (isHash) {
    score += 500;
  }

  let urlTail = "";
  if (sub.url) {
    try {
      urlTail = decodeURIComponent(sub.url.split("?")[0].split("/").pop() || "");
    } catch {
      urlTail = sub.url.split("?")[0].split("/").pop() || "";
    }
  }
  const subText = [sub.label, sub.releaseName, sub.releaseGroup, urlTail]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const streamText = (ctx.releaseText || "").toLowerCase();

  if (subText && streamText) {
    const subTokens = extractReleaseTokens(subText);
    const streamTokens = extractReleaseTokens(streamText);

    for (const grp of KNOWN_RELEASE_GROUPS) {
      if (subTokens.has(grp) && streamTokens.has(grp)) {
        score += 220;
        break;
      }
    }

    const sources = ["web-dl", "webdl", "webrip", "bluray", "blu-ray", "remux", "hdtv", "amzn", "nf", "dsnp", "atvp", "hulu", "max"];
    for (const src of sources) {
      const cleanSrc = src.replace("-", "");
      if (
        (subText.includes(src) || subTokens.has(cleanSrc)) &&
        (streamText.includes(src) || streamTokens.has(cleanSrc))
      ) {
        score += 120;
        break;
      }
    }

    for (const res of ["2160p", "1080p", "720p"]) {
      if (subTokens.has(res) && streamTokens.has(res)) {
        score += 40;
        break;
      }
    }

    const streamIsHd = /\b(2160p|1080p|720p|bluray|blu-ray|remux|web-dl|webdl|webrip)\b/i.test(streamText);
    const subIsLowSrc = /\b(dvdscr|dvd-scr|cam|camrip|hdcam|ts|telesync|r5|xvid|divx|tc|screener)\b/i.test(subText);
    if (streamIsHd && subIsLowSrc) {
      score -= 250;
    }

    let overlap = 0;
    for (const tok of subTokens) {
      if (tok.length >= 3 && streamTokens.has(tok)) {
        overlap += 15;
      }
    }
    score += Math.min(120, overlap);
  }

  // Show / title mismatch guard (skip for hash matches and non-Latin titles)
  if (!isHash && ctx.titleName) {
    const stopWords = new Set(["the", "and", "for", "with", "from", "of", "in", "on", "at", "to", "a", "an"]);
    const titleTokens = ctx.titleName
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 2 && !stopWords.has(t));
    const nameMeta = [sub.label, sub.releaseName, sub.releaseGroup].filter(Boolean).join(" ").toLowerCase();
    const nameTokens = new Set(
      nameMeta
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((t) => t.length >= 2 && !stopWords.has(t))
    );
    if (titleTokens.length >= 2 && nameTokens.size >= 2) {
      const matched = titleTokens.some((t) => nameTokens.has(t));
      if (!matched) score -= 1_500;
    }
  }

  // Hard episode & season mismatch rejection
  if (ctx.videoId && ctx.videoId.includes(":")) {
    const parts = ctx.videoId.split(":");
    const s = parseInt(parts[parts.length - 2], 10);
    const e = parseInt(parts[parts.length - 1], 10);
    if (!Number.isNaN(s) && !Number.isNaN(e)) {
      const epMatch = subText.match(/s(\d{1,3})[\s._-]*e(\d{1,4})/i) || subText.match(/\b(\d{1,2})x(\d{1,4})\b/i);
      if (epMatch) {
        const subS = parseInt(epMatch[1], 10);
        const subE = parseInt(epMatch[2], 10);
        score += subS === s && subE === e ? 200 : -10_000;
      } else {
        const seasonMatch = subText.match(/\b(?:season[\s._-]*(\d{1,2})|s(\d{2}))\b/i);
        if (seasonMatch) {
          const subS = parseInt(seasonMatch[1] || seasonMatch[2], 10);
          if (!Number.isNaN(subS) && subS !== s) {
            score -= 10_000;
          }
        }
      }
    }
  }

  if (ctx.videoFps && ctx.videoFps > 0 && sub.fpsMilli && sub.fpsMilli > 0) {
    const subFps = sub.fpsMilli / 1000;
    if (Math.abs(subFps - ctx.videoFps) <= 0.15) {
      score += 80;
    }
  }

  if (/\b(sdh|hi|hearing[\s._-]?impaired)\b/i.test(subText)) {
    score -= 40;
  }
  if (/\b(machine|auto[\s._-]?translated|mt)\b/i.test(subText)) {
    score -= 40;
  }
  if (sub.addonName === "Stream") {
    score += 180;
  }
  return score;
}

export function rankSubtitleCandidates(
  subs: AddonSubtitle[],
  ctx: { releaseText?: string; videoId?: string; videoFps?: number; titleName?: string }
): AddonSubtitle[] {
  const scored = subs.map((sub, idx) => ({ sub, idx, score: scoreSubtitleCandidate(sub, ctx) }));
  const nonMismatched = scored.some((x) => x.score > -5_000)
    ? scored.filter((x) => x.score > -5_000)
    : scored;
  return nonMismatched
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
    .map((x) => x.sub);
}

/**
 * Pick the best reference subtitle across ALL languages for pre-load cross-correlation:
 * Priority 1: `m === "h"` exact OpenSubtitles hash match.
 * Priority 2: Inline `"Stream"` subtitle bundled with the stream itself.
 * Priority 3 (strict Tier-1B): exact release-group AND exact source match (only when
 * target is NOT already `m === "h"` and does NOT already match both group and source).
 */
export function pickBestReferenceSubtitle(
  allSubs: AddonSubtitle[],
  targetUrl: string,
  ctx: { releaseText?: string; videoId?: string; videoFps?: number }
): AddonSubtitle | undefined {
  const hashRef = allSubs.find(
    (s) => s.url !== targetUrl && s.matchType?.toLowerCase() === "h"
  );
  if (hashRef) return hashRef;

  const streamRef = allSubs.find(
    (s) => s.url !== targetUrl && s.addonName === "Stream"
  );
  if (streamRef) return streamRef;

  const streamText = (ctx.releaseText || "").toLowerCase();
  const streamGrp = matchKnownReleaseGroup(streamText);
  const streamSrc = matchKnownSourceToken(streamText);
  if (!streamGrp || !streamSrc) return undefined;

  const targetSub = allSubs.find((s) => s.url === targetUrl);
  if (targetSub) {
    if (targetSub.matchType?.toLowerCase() === "h") return undefined;
    const tgtText = [targetSub.label, targetSub.releaseName, targetSub.releaseGroup]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (matchKnownReleaseGroup(tgtText) === streamGrp && matchKnownSourceToken(tgtText) === streamSrc) {
      return undefined;
    }
  }

  let expectedS: number | null = null;
  let expectedE: number | null = null;
  if (ctx.videoId && ctx.videoId.includes(":")) {
    const parts = ctx.videoId.split(":");
    const ps = parseInt(parts[parts.length - 2], 10);
    const pe = parseInt(parts[parts.length - 1], 10);
    if (!Number.isNaN(ps) && !Number.isNaN(pe)) {
      expectedS = ps;
      expectedE = pe;
    }
  }

  const lowSrcRe = /\b(dvdscr|dvd-scr|cam|camrip|hdcam|ts|telesync|r5|xvid|divx|tc|screener)\b/i;
  let best: AddonSubtitle | undefined;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const s of allSubs) {
    if (s.url === targetUrl) continue;
    const subText = [s.label, s.releaseName, s.releaseGroup].filter(Boolean).join(" ").toLowerCase();
    if (!subText || lowSrcRe.test(subText)) continue;
    if (matchKnownReleaseGroup(subText) !== streamGrp || matchKnownSourceToken(subText) !== streamSrc) {
      continue;
    }
    if (expectedS !== null && expectedE !== null) {
      const epMatch = subText.match(/s(\d{1,2})e(\d{1,2})/i);
      if (epMatch && (parseInt(epMatch[1], 10) !== expectedS || parseInt(epMatch[2], 10) !== expectedE)) {
        continue;
      }
    }
    const sc = scoreSubtitleCandidate(s, ctx);
    if (sc > bestScore) {
      bestScore = sc;
      best = s;
    }
  }
  return best;
}

/**
 * Tier 1C consensus reference candidates when no exact hash / Stream / release-group+source
 * match exists (e.g., Apple TV+ Slow Horses Korean subs with no embedded English track).
 */
export function pickConsensusReferenceCandidates(
  allSubs: AddonSubtitle[],
  targetUrl: string,
  originalLang: string | undefined,
  ctx: { releaseText?: string; videoId?: string; videoFps?: number },
  limit = 3
): AddonSubtitle[] {
  const targetSub = allSubs.find((s) => s.url === targetUrl);
  const origNorm = normalizeLangGroup(originalLang || "en") || "en";
  if (targetSub && normalizeLangGroup(targetSub.lang) === origNorm) {
    return [];
  }
  const badRe = /\b(dvdscr|dvd-scr|cam|camrip|hdcam|ts|telesync|r5|xvid|divx|tc|screener|forced|signs|songs)\b/i;
  const seen = new Set<string>();
  const filtered: AddonSubtitle[] = [];
  for (const s of allSubs) {
    if (!s.url || s.url === targetUrl || seen.has(s.url)) continue;
    if (normalizeLangGroup(s.lang) !== origNorm) continue;
    const text = [s.label, s.releaseName, s.releaseGroup].filter(Boolean).join(" ").toLowerCase();
    if (text && badRe.test(text)) continue;
    seen.add(s.url);
    filtered.push(s);
  }
  return rankSubtitleCandidates(filtered, ctx).slice(0, Math.max(1, limit));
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

export const DEFAULT_OPENSUBTITLES_V3_ADDON: StremioAddon = {
  transportUrl: "https://opensubtitles-v3.strem.io/manifest.json",
  manifest: {
    id: "org.stremio.opensubtitlesv3",
    name: "OpenSubtitles v3",
    version: "1.0.0",
    resources: ["subtitles"],
    types: ["movie", "series"],
    idPrefixes: ["tt"],
  },
  flags: { official: true },
};

export function buildEffectiveSubtitleAddons(
  addons: StremioAddon[],
  type: string,
  videoId: string
): StremioAddon[] {
  const subAddons = addons.filter((a) =>
    addonSupportsResource(a, "subtitles", type, videoId)
  );
  const hasOsv3 = subAddons.some(
    (a) =>
      a.manifest?.id === "org.stremio.opensubtitlesv3" ||
      a.transportUrl.toLowerCase().includes("opensubtitles-v3.strem.io")
  );
  if (
    !hasOsv3 &&
    addonSupportsResource(DEFAULT_OPENSUBTITLES_V3_ADDON, "subtitles", type, videoId)
  ) {
    subAddons.push(DEFAULT_OPENSUBTITLES_V3_ADDON);
  }
  return subAddons;
}

export async function fetchSubtitles(
  addons: StremioAddon[],
  type: string,
  videoId: string,
  opts?: {
    filename?: string;
    videoSize?: number;
    videoHash?: string;
    inlineSubtitles?: Array<{ id?: string; url: string; lang: string }>;
    preferredLangs?: string;
  }
): Promise<AddonSubtitle[]> {
  const subAddons = buildEffectiveSubtitleAddons(addons, type, videoId);
  const preferredCodes = Array.from(
    new Set(
      (opts?.preferredLangs || "")
        .split(",")
        .map((s) => normalizeLangGroup(s))
        .filter((c) => c && c !== "und")
    )
  );

  const extraParts: string[] = [];
  if (opts?.videoHash) {
    extraParts.push(`videoHash=${encodeURIComponent(opts.videoHash)}`);
  }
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

      const returnedCodes = new Set(
        rawSubs.map((s) => normalizeLangGroup(String(s?.lang ?? "und")))
      );
      const missingPreferred =
        preferredCodes.length > 0 &&
        preferredCodes.some((code) => !returnedCodes.has(code));

      if (extraStr && (rawSubs.length === 0 || missingPreferred)) {
        try {
          const fallbackJson = await fetchJson<{ subtitles?: any[] }>(bareUrl, {
            timeoutMs: 8000,
          });
          const bareSubs = Array.isArray(fallbackJson.subtitles)
            ? fallbackJson.subtitles
            : [];
          if (bareSubs.length > 0) {
            const seenUrls = new Set(
              rawSubs
                .map((s) => (typeof s?.url === "string" ? s.url : ""))
                .filter(Boolean)
            );
            for (const s of bareSubs) {
              const u = typeof s?.url === "string" ? s.url : "";
              if (u && !seenUrls.has(u)) {
                seenUrls.add(u);
                rawSubs.push(s);
              }
            }
          }
        } catch {
          // keep primaryUrl results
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
            releaseName:
              typeof s.movieReleaseName === "string"
                ? s.movieReleaseName
                : undefined,
            releaseGroup:
              typeof s.releaseGroup === "string" ? s.releaseGroup : undefined,
            fpsMilli:
              typeof s.fpsMilli === "number" ? s.fpsMilli : undefined,
            matchType: typeof s.m === "string" ? s.m : undefined,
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
