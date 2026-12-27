import { TtlCache } from "./cache";
import { fetchJson, nativeFetch } from "./http";
import type {
  CastMember,
  EnrichedMetadata,
  EnrichedRatings,
  MetaPreview,
  RatingsDisplay,
} from "./types";

const metaCache = new TtlCache<EnrichedMetadata>(30 * 60_000, 250);
const animeScheduleCache = new TtlCache<MetaPreview[]>(15 * 60_000, 10);

export const DEFAULT_RPDB_KEY = "t0-free-rpdb";
export const DEFAULT_TMDB_KEY = "844dba0bfd8f3a4f3799f6130ef9e335";

export async function verifyRpdbApiKey(
  apiKey: string
): Promise<{ ok: boolean; error?: string }> {
  const key = apiKey.trim();
  if (!key) return { ok: true };
  try {
    const res = await nativeFetch(
      `https://api.ratingposterdb.com/${encodeURIComponent(key)}/isValid`,
      { timeoutMs: 6000 }
    );
    if (res.status === 200) {
      try {
        const parsed = JSON.parse(res.body);
        if (parsed && parsed.valid === false) {
          return { ok: false, error: "Invalid RPDB API key" };
        }
      } catch {
        // treat 200 as valid
      }
      return { ok: true };
    }
    return { ok: false, error: `Invalid RPDB API key (HTTP ${res.status})` };
  } catch (err: any) {
    return { ok: false, error: err?.message || "Could not reach RPDB to verify key" };
  }
}

export function resolvePosterWithRatings(
  item: {
    id: string;
    imdb_id?: string;
    type?: string;
    poster?: string;
    _progress?: { videoId?: string };
  },
  opts: { enabled: boolean; apiKey?: string }
): { src?: string; fallback?: string } {
  const rawPoster = item.poster?.trim() || undefined;
  const videoBase = item._progress?.videoId?.split(":")[0];
  const imdbCandidate = [item.imdb_id, item.id, videoBase].find(
    (c): c is string => typeof c === "string" && /^tt\d+$/i.test(c.trim())
  )?.trim().toLowerCase();
  const cleanMetaHub = imdbCandidate
    ? `https://images.metahub.space/poster/medium/${imdbCandidate}/img`
    : undefined;
  const rawIsRpdb = Boolean(rawPoster && rawPoster.includes("api.ratingposterdb.com"));

  if (!opts.enabled) {
    if (rawIsRpdb && cleanMetaHub) {
      return { src: cleanMetaHub, fallback: rawPoster };
    }
    return { src: rawPoster };
  }

  const customKey = opts.apiKey?.trim() || "";
  const effectiveKey = customKey || DEFAULT_RPDB_KEY;
  if (rawIsRpdb && !customKey) {
    return { src: rawPoster, fallback: cleanMetaHub };
  }

  if (imdbCandidate) {
    const rpdb = `https://api.ratingposterdb.com/${encodeURIComponent(effectiveKey)}/imdb/poster-default/${imdbCandidate}.jpg`;
    return { src: rpdb, fallback: rawPoster || cleanMetaHub };
  }

  const tmdbMatch = item.id.trim().match(/^tmdb:(\d+)$/i);
  if (tmdbMatch) {
    const media = (item.type || "movie").toLowerCase() === "series" ? "series" : "movie";
    const rpdb = `https://api.ratingposterdb.com/${encodeURIComponent(effectiveKey)}/tmdb/poster-default/${media}-${tmdbMatch[1]}.jpg`;
    return { src: rpdb, fallback: rawPoster };
  }

  return { src: rawPoster };
}

export async function verifyTmdbApiKey(
  apiKey: string
): Promise<{ ok: boolean; error?: string }> {
  const key = apiKey.trim();
  if (!key) return { ok: true };
  try {
    const res = await nativeFetch(
      `https://api.themoviedb.org/3/configuration?api_key=${encodeURIComponent(key)}`,
      { timeoutMs: 6000 }
    );
    if (res.status === 200) return { ok: true };
    try {
      const parsed = JSON.parse(res.body);
      return {
        ok: false,
        error: parsed.status_message || `Invalid TMDB API key (HTTP ${res.status})`,
      };
    } catch {
      return { ok: false, error: `Invalid TMDB API key (HTTP ${res.status})` };
    }
  } catch (err: any) {
    return { ok: false, error: err?.message || "Could not reach TMDB to verify key" };
  }
}

export async function verifyMdblistApiKey(
  apiKey: string
): Promise<{ ok: boolean; error?: string }> {
  const key = apiKey.trim();
  if (!key) return { ok: true };
  try {
    const res = await nativeFetch(
      `https://api.mdblist.com/imdb/movie/tt0111161?apikey=${encodeURIComponent(key)}`,
      { timeoutMs: 6000 }
    );
    let parsed: any = null;
    try {
      parsed = JSON.parse(res.body);
    } catch {
      parsed = null;
    }
    if (res.status === 200 && parsed && !parsed.error) {
      return { ok: true };
    }
    return {
      ok: false,
      error: parsed?.error || `Invalid MDBList API key (HTTP ${res.status})`,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || "Could not reach MDBList to verify key" };
  }
}

export function parseLetterboxdFromMdblist(json: any): string | undefined {
  const ratings = Array.isArray(json?.ratings) ? json.ratings : [];
  const r = ratings.find((x: any) => x?.source === "letterboxd");
  if (!r || typeof r.score !== "number" || r.score <= 0) return undefined;
  const val =
    typeof r.value === "number" &&
    r.value >= 0 &&
    r.value <= 5 &&
    Math.abs(r.value * 20 - r.score) <= 2
      ? r.value
      : r.score / 20;
  return val.toFixed(1);
}

export function parseMdblistRatings(json: any): Partial<EnrichedRatings> {
  const out: Partial<EnrichedRatings> = {};
  const ratings = Array.isArray(json?.ratings) ? json.ratings : [];
  for (const r of ratings) {
    if (!r?.source) continue;
    if (r.source === "imdb" && r.value) out.imdb = String(r.value);
    if (r.source === "trakt" && r.score) out.trakt = `${r.score}%`;
    if (r.source === "tomatoes" && r.score) out.rt = `${r.score}%`;
    if (r.source === "tmdb" && r.score) out.tmdb = `${r.score}%`;
  }
  const lb = parseLetterboxdFromMdblist(json);
  if (lb) out.letterboxd = lb;
  return out;
}

export function filterShownRatings(
  display: RatingsDisplay,
  imdbFallback?: string,
  enriched?: EnrichedRatings
): Array<{ label: string; value: string }> {
  if (display === "off") return [];
  const imdb = enriched?.imdb || imdbFallback;
  const lb = enriched?.letterboxd;
  if (display === "imdb") {
    return imdb ? [{ label: "IMDb", value: imdb }] : [];
  }
  if (display === "letterboxd") {
    if (lb) return [{ label: "Letterboxd", value: `${lb}/5` }];
    return imdb ? [{ label: "IMDb", value: imdb }] : [];
  }
  if (display === "both") {
    const out: Array<{ label: string; value: string }> = [];
    if (imdb) out.push({ label: "IMDb", value: imdb });
    if (lb) out.push({ label: "Letterboxd", value: `${lb}/5` });
    return out;
  }
  // "all"
  const out: Array<{ label: string; value: string }> = [];
  if (imdb) out.push({ label: "IMDb", value: imdb });
  if (lb) out.push({ label: "Letterboxd", value: `${lb}/5` });
  if (enriched?.rt) out.push({ label: "RT", value: enriched.rt });
  if (enriched?.trakt) out.push({ label: "Trakt", value: enriched.trakt });
  if (enriched?.tmdb) out.push({ label: "TMDB", value: enriched.tmdb });
  if (enriched?.mal) out.push({ label: "MAL", value: enriched.mal });
  return out;
}

export async function fetchEnrichedMetadata(opts: {
  imdbId: string;
  type: string;
  title?: string;
  tmdbApiKey?: string;
  mdblistApiKey?: string;
  language?: string;
  isAnime?: boolean;
}): Promise<EnrichedMetadata> {
  const effectiveTmdbKey = opts.tmdbApiKey?.trim() || DEFAULT_TMDB_KEY;
  const key = `${opts.imdbId}:${opts.language || "en-US"}:${effectiveTmdbKey}:${!!opts.mdblistApiKey}`;
  return metaCache.getOrFetch(key, async () => {
    const result: EnrichedMetadata = {
      ratings: {},
      cast: [],
      studios: [],
      networks: [],
    };

    const tasks: Promise<void>[] = [];

    // 1. MDBList (Letterboxd, IMDb, Trakt, RT, TMDB)
    if (opts.mdblistApiKey && opts.imdbId.startsWith("tt")) {
      tasks.push(
        (async () => {
          try {
            const mediaType = opts.type === "series" ? "show" : "movie";
            const url = `https://api.mdblist.com/imdb/${mediaType}/${encodeURIComponent(opts.imdbId)}?apikey=${encodeURIComponent(opts.mdblistApiKey!)}`;
            const data = await fetchJson<any>(url, { timeoutMs: 4500 });
            Object.assign(result.ratings, parseMdblistRatings(data));
          } catch {
            // ignore non-fatal enrichment errors
          }
        })()
      );
    }

    // 2. TMDB (Localized title/overview, Cast with photos, Studios & Networks)
    if (effectiveTmdbKey && opts.imdbId.startsWith("tt")) {
      tasks.push(
        (async () => {
          try {
            const lang = opts.language || "en-US";
            const findUrl = `https://api.themoviedb.org/3/find/${encodeURIComponent(opts.imdbId)}?api_key=${encodeURIComponent(effectiveTmdbKey)}&external_source=imdb_id&language=${encodeURIComponent(lang)}`;
            const found = await fetchJson<any>(findUrl, { timeoutMs: 4500 });
            const isSeries = opts.type === "series";
            const match = isSeries ? found.tv_results?.[0] : found.movie_results?.[0];
            if (!match?.id) return;

            const detailUrl = `https://api.themoviedb.org/3/${isSeries ? "tv" : "movie"}/${match.id}?api_key=${encodeURIComponent(effectiveTmdbKey)}&language=${encodeURIComponent(lang)}&append_to_response=credits`;
            const detail = await fetchJson<any>(detailUrl, { timeoutMs: 4500 });
            result.localizedTitle = detail.title || detail.name;
            result.localizedOverview = detail.overview;
            if (detail.vote_average) {
              result.ratings.tmdb = `${Math.round(detail.vote_average * 10)}%`;
            }
            const castRaw = Array.isArray(detail.credits?.cast) ? detail.credits.cast.slice(0, 14) : [];
            result.cast = castRaw.map(
              (c: any): CastMember => ({
                name: c.name,
                character: c.character,
                photo: c.profile_path
                  ? `https://image.tmdb.org/t/p/w185${c.profile_path}`
                  : undefined,
              })
            );
            result.studios = (detail.production_companies || [])
              .slice(0, 4)
              .map((p: any) => p.name);
            result.networks = (detail.networks || []).slice(0, 4).map((n: any) => n.name);
          } catch {
            // ignore
          }
        })()
      );
    }

    // 3. Jikan (MAL score for Anime — zero API key required)
    if (opts.isAnime && opts.title) {
      tasks.push(
        (async () => {
          try {
            const url = `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(opts.title!)}&limit=1`;
            const j = await fetchJson<any>(url, { timeoutMs: 4000 });
            const item = j.data?.[0];
            if (item?.score) {
              result.ratings.mal = String(item.score);
            }
          } catch {
            // ignore
          }
        })()
      );
    }

    await Promise.all(tasks);
    return result;
  });
}

export async function fetchAnimeScheduleToday(): Promise<MetaPreview[]> {
  return animeScheduleCache.getOrFetch(
    "anime:today",
    async () => {
      // Primary: AniList GraphQL (fast, reliable, no API key required)
      try {
        const now = Math.floor(Date.now() / 1000);
        const start = now - 12 * 3600;
        const end = now + 24 * 3600;
        const query = `query ($s: Int, $e: Int) {
      Page(page: 1, perPage: 24) {
        airingSchedules(airingAt_greater: $s, airingAt_lesser: $e, sort: TIME) {
          airingAt
          episode
          media {
            id
            idMal
            isAdult
            title { english romaji }
            coverImage { extraLarge large }
            bannerImage
            description(asHtml: false)
            averageScore
            genres
            seasonYear
          }
        }
      }
    }`;
        const res = await fetchJson<any>("https://graphql.anilist.co", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ query, variables: { s: start, e: end } }),
          timeoutMs: 7000,
        });
        const list = Array.isArray(res?.data?.Page?.airingSchedules)
          ? res.data.Page.airingSchedules
          : [];
        const seen = new Set<number>();
        const mapped: MetaPreview[] = [];
        for (const row of list) {
          const m = row.media;
          if (!m || m.isAdult || seen.has(m.id)) continue;
          seen.add(m.id);
          const timeStr = new Date(row.airingAt * 1000).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          });
          mapped.push({
            id: `anilist:${m.id}`,
            type: "series",
            name: m.title?.english || m.title?.romaji || "Anime",
            poster: m.coverImage?.extraLarge || m.coverImage?.large,
            background: m.bannerImage || m.coverImage?.extraLarge,
            description: m.description,
            releaseInfo: `Ep ${row.episode} · ${timeStr}`,
            imdbRating: m.averageScore ? (m.averageScore / 10).toFixed(1) : undefined,
            genres: Array.isArray(m.genres) ? m.genres : undefined,
            year: m.seasonYear || undefined,
          });
        }
        if (mapped.length > 0) return mapped;
      } catch {
        // fallback to Jikan below
      }

      try {
        const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
        const today = days[new Date().getDay()];
        const url = `https://api.jikan.moe/v4/schedules?filter=${today}&limit=16`;
        const data = await fetchJson<any>(url, { timeoutMs: 6000 });
        const list = Array.isArray(data.data) ? data.data : [];
        return list.map(
          (a: any): MetaPreview => ({
            id: `mal:${a.mal_id}`,
            type: "series",
            name: a.title_english || a.title,
            poster: a.images?.jpg?.large_image_url || a.images?.jpg?.image_url,
            background: a.images?.jpg?.large_image_url,
            description: a.synopsis,
            releaseInfo: a.year ? String(a.year) : a.broadcast?.string,
            imdbRating: a.score ? String(a.score) : undefined,
            genres: (a.genres || []).map((g: any) => g.name),
          })
        );
      } catch {
        return [];
      }
    },
    undefined,
    (items) => items.length > 0
  );
}

export async function fetchAnimeAiringSeason(): Promise<MetaPreview[]> {
  return animeScheduleCache.getOrFetch(
    "anime:season",
    async () => {
      try {
        const query = `query {
      Page(page: 1, perPage: 20) {
        media(type: ANIME, status: RELEASING, isAdult: false, sort: POPULARITY_DESC) {
          id
          title { english romaji }
          coverImage { extraLarge large }
          bannerImage
          description(asHtml: false)
          averageScore
          genres
          seasonYear
        }
      }
    }`;
        const res = await fetchJson<any>("https://graphql.anilist.co", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ query }),
          timeoutMs: 7000,
        });
        const list = Array.isArray(res?.data?.Page?.media) ? res.data.Page.media : [];
        return list.map(
          (m: any): MetaPreview => ({
            id: `anilist:${m.id}`,
            type: "series",
            name: m.title?.english || m.title?.romaji || "Anime",
            poster: m.coverImage?.extraLarge || m.coverImage?.large,
            background: m.bannerImage || m.coverImage?.extraLarge,
            description: m.description,
            releaseInfo: m.seasonYear ? String(m.seasonYear) : "Airing",
            imdbRating: m.averageScore ? (m.averageScore / 10).toFixed(1) : undefined,
            genres: Array.isArray(m.genres) ? m.genres : undefined,
            year: m.seasonYear || undefined,
          })
        );
      } catch {
        return [];
      }
    },
    undefined,
    (items) => items.length > 0
  );
}
