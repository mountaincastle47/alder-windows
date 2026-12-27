import { describe, expect, it, vi } from "vitest";
import { TtlCache } from "./cache";
import { compareSemver } from "./updater";
import { defaultSettings, normalizeUiScale, UI_SCALE_OPTIONS } from "./profiles";
import { findMetadataLanguage, formatMetadataLanguageLabel } from "./languages";
import {
  clampVolume,
  formatVolumeBarLabel,
  formatVolumeHudLabel,
  getVolumeTier,
  volumeFillPercent,
} from "./volume";
import { findLowerQualityFallback, rankStreams } from "./streamsResolver";
import {
  autoOutroWindowMs,
  createSkipPromptState,
  dismissSkipPrompt,
  findActiveSkippableMarker,
  mergeTimelineMarkers,
  NEXT_EP_PROMPT_DURATION_MS,
  resetSkipPromptOnSeek,
  shouldAutoSkipIntro,
  shouldAutoSkipOutro,
  SKIP_PROMPT_DURATION_MS,
  stepSkipPrompt,
} from "./timelineMarkers";
import {
  DEFAULT_RPDB_KEY,
  DEFAULT_TMDB_KEY,
  filterShownRatings,
  parseLetterboxdFromMdblist,
  parseMdblistRatings,
  resolvePosterWithRatings,
} from "./metadata";
import {
  addonSupportsResource,
  buildEffectiveSubtitleAddons,
  buildStremioLibraryPutItem,
  computeSafeResumeSecs,
  dedupeContinueWatching,
  DEFAULT_OPENSUBTITLES_V3_ADDON,
  encodeStremioId,
  fetchSubtitles,
  filterLanguageGroupsToPreferred,
  findMatchingRawLibraryItems,
  findNextEpisode,
  groupSubtitlesByLanguage,
  isNextEpisodePendingRaw,
  isSameLibraryTitle,
  normalizeLibraryTimeSec,
  normalizeTitleKey,
  pickConsensusReferenceCandidates,
  parseVideoId,
  pickAutoSubtitleGroup,
  pickBestReferenceSubtitle,
  rankSubtitleCandidates,
  resolveCanonicalMetaDetail,
  resolveLibraryTargetId,
  sortAddonSubtitles,
} from "./stremio";

describe("StreamsResolver", () => {
  it("ranks direct/debrid 4K HDR above P2P for best_picture", () => {
    const ranked = rankStreams(
      [
        {
          addonName: "Torrentio",
          stream: {
            name: "Torrentio 4K",
            title: "Movie.2024.2160p.WEB-DL.DV.Atmos.15.2 GB",
            infoHash: "abcdef123456",
            fileIdx: 0,
          },
        },
        {
          addonName: "Torrentio RD",
          stream: {
            name: "[RD+] Torrentio 4K",
            title: "Movie.2024.2160p.REMUX.HDR10.TrueHD.Atmos.48.5 GB",
            url: "https://debrid.example/movie.mkv",
          },
        },
        {
          addonName: "Torrentio RD",
          stream: {
            name: "[RD+] Torrentio 1080p",
            title: "Movie.2024.1080p.WEB-DL.H264.3.2 GB",
            url: "https://debrid.example/movie1080.mkv",
          },
        },
      ],
      "best_picture"
    );

    expect(ranked).toHaveLength(3);
    expect(ranked[0].isBestMatch).toBe(true);
    expect(ranked[0].quality).toBe("4K");
    expect(ranked[0].isP2P).toBe(false);
    expect(ranked[2].isP2P).toBe(true);
    expect(findLowerQualityFallback(ranked, 0)).toBe(1);
  });

  it("prefers compact files for fast_start", () => {
    const ranked = rankStreams(
      [
        {
          addonName: "Addon",
          stream: {
            title: "Show.2160p.REMUX.62 GB",
            url: "https://cdn.example/big.mkv",
          },
        },
        {
          addonName: "Addon",
          stream: {
            title: "Show.1080p.WEB.HEVC.2.1 GB",
            url: "https://cdn.example/small.mkv",
          },
        },
      ],
      "fast_start"
    );
    expect(ranked[0].quality).toBe("1080p");
    expect(ranked[0].sizeGb).toBe(2.1);
  });

  it("filters out all P2P streams when disableP2P is true", () => {
    const ranked = rankStreams(
      [
        {
          addonName: "Torrentio",
          stream: { title: "Movie.1080p", infoHash: "abcdef", fileIdx: 0 },
        },
        {
          addonName: "Torrentio RD",
          stream: { title: "Movie.1080p.RD", url: "https://debrid.example/m.mkv" },
        },
      ],
      "balanced",
      "http://127.0.0.1:11470",
      { disableP2P: true }
    );
    expect(ranked).toHaveLength(1);
    expect(ranked[0].isP2P).toBe(false);
  });
});

describe("TimelineMarkers", () => {
  it("merges IntroDB segments with MKV chapters and gives IntroDB precedence", () => {
    const markers = mergeTimelineMarkers(
      [
        { title: "OP", startMs: 12_000 },
        { title: "Part B", startMs: 600_000 },
      ],
      [{ label: "Intro", startMs: 10_000, endMs: 100_000 }],
      1_320_000,
      1_400_000
    );

    expect(markers[0].title).toBe("Intro");
    expect(markers.some((m) => m.title === "OP")).toBe(false);
    expect(markers.some((m) => m.title === "Episode" && m.timeMs === 100_000)).toBe(true);
    expect(markers.some((m) => m.type === "credits")).toBe(true);

    const active = findActiveSkippableMarker(markers, 45_000);
    expect(active?.type).toBe("intro");
    expect(active?.endMs).toBe(100_000);
  });
});

describe("Metadata Parsers", () => {
  it("parses Letterboxd and MDBList ratings accurately", () => {
    const sample = {
      ratings: [
        { source: "imdb", value: 8.4, score: 84 },
        { source: "letterboxd", value: 4.1, score: 82 },
        { source: "tomatoes", score: 94 },
      ],
    };
    expect(parseLetterboxdFromMdblist(sample)).toBe("4.1");
    const all = parseMdblistRatings(sample);
    expect(all.imdb).toBe("8.4");
    expect(all.letterboxd).toBe("4.1");
    expect(all.rt).toBe("94%");

    expect(filterShownRatings("imdb", "8.4", all)).toEqual([{ label: "IMDb", value: "8.4" }]);
    expect(filterShownRatings("off", "8.4", all)).toEqual([]);
    expect(filterShownRatings("letterboxd", "8.4", { imdb: "8.4" })).toEqual([{ label: "IMDb", value: "8.4" }]);
    expect(filterShownRatings("both", "8.4", all)).toHaveLength(2);
    expect(filterShownRatings("all", "8.4", all)).toHaveLength(3);
  });
});

describe("Episode Progression", () => {
  it("finds next regular episode across seasons", () => {
    const eps = [
      { id: "tt1:0:1", season: 0, episode: 1 },
      { id: "tt1:1:1", season: 1, episode: 1 },
      { id: "tt1:1:2", season: 1, episode: 2 },
      { id: "tt1:2:1", season: 2, episode: 1 },
    ];
    expect(findNextEpisode(eps, "tt1:1:1")?.id).toBe("tt1:1:2");
    expect(findNextEpisode(eps, "tt1:1:2")?.id).toBe("tt1:2:1");
    expect(findNextEpisode(eps, "tt1:2:1")).toBeNull();
    expect(parseVideoId("tt0121955:14:3")).toEqual({ season: 14, episode: 3 });
    expect(parseVideoId("tt0121955")).toEqual({});

    expect(normalizeLibraryTimeSec(200_000, 1_337_000)).toEqual({
      timeOffsetSec: 200,
      durationSec: 1337,
    });
    expect(normalizeLibraryTimeSec(200, 1337)).toEqual({
      timeOffsetSec: 200,
      durationSec: 1337,
    });

    const put = buildStremioLibraryPutItem(undefined, {
      id: "tt0121955",
      type: "series",
      name: "South Park",
      timeOffsetSec: 200,
      durationSec: 1337,
      videoId: "tt0121955:23:9",
    });
    expect(put.removed).toBe(true);
    expect(put.temp).toBe(true);
    expect(put.state.timeOffset).toBe(200_000);
    expect(put.state.duration).toBe(1_337_000);
    expect(put.state.video_id).toBe("tt0121955:23:9");
  });
});

describe("TtlCache", () => {
  it("handles hits, misses, TTL expiry, bounded eviction, and in-flight dedupe", async () => {
    vi.useFakeTimers();
    try {
      const cache = new TtlCache<number>(1000, 2);
      expect(cache.get("a")).toBeUndefined();

      cache.set("a", 1);
      expect(cache.get("a")).toBe(1);

      // TTL expiry
      vi.advanceTimersByTime(1001);
      expect(cache.get("a")).toBeUndefined();

      // Bounded max-entries eviction (maxEntries = 2)
      cache.set("k1", 10);
      cache.set("k2", 20);
      cache.set("k3", 30);
      expect(cache.get("k1")).toBeUndefined();
      expect(cache.get("k2")).toBe(20);
      expect(cache.get("k3")).toBe(30);

      // In-flight deduplication
      let calls = 0;
      const fetcher = async () => {
        calls += 1;
        return 42;
      };
      const [r1, r2, r3] = await Promise.all([
        cache.getOrFetch("shared", fetcher),
        cache.getOrFetch("shared", fetcher),
        cache.getOrFetch("shared", fetcher),
      ]);
      expect(calls).toBe(1);
      expect([r1, r2, r3]).toEqual([42, 42, 42]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Updater Semver", () => {
  it("compares semantic versions with optional v prefix", () => {
    expect(compareSemver("v1.0.16", "1.0.15")).toBe(1);
    expect(compareSemver("1.0.16", "v1.0.16")).toBe(0);
    expect(compareSemver("1.0.15", "1.0.16")).toBe(-1);
    expect(compareSemver("1.1.0", "1.0.99")).toBe(1);
  });
});

describe("Playback & Continue Watching Stress Cases", () => {
  it("crosses season boundary and ignores Season 0 specials in findNextEpisode", () => {
    const videos = [
      { id: "tt1:0:1", season: 0, episode: 1, title: "Special" },
      { id: "tt1:2:1", season: 2, episode: 1, title: "S2E1", released: "2020-01-01T00:00:00.000Z" },
      { id: "tt1:1:10", season: 1, episode: 10, title: "S1 Finale", released: "2019-01-01T00:00:00.000Z" },
      { id: "tt1:0:2", season: 0, episode: 2, title: "Special 2" },
    ];
    expect(findNextEpisode(videos, "tt1:1:10")?.id).toBe("tt1:2:1");
    expect(findNextEpisode(videos, "tt1:2:1")).toBeNull();
  });

  it("skips unreleased future episodes when onlyAired=true", () => {
    const videos = [
      { id: "tt1:1:10", season: 1, episode: 10, released: "2020-01-01T00:00:00.000Z" },
      { id: "tt1:2:1", season: 2, episode: 1, released: "2099-01-01T00:00:00.000Z" },
    ];
    expect(findNextEpisode(videos, "tt1:1:10", true)).toBeNull();
    expect(findNextEpisode(videos, "tt1:1:10", false)?.id).toBe("tt1:2:1");
  });

  it("marks nextEpisodePending (1ms offset) for series and finished (0ms) for movies", () => {
    const seriesPut = buildStremioLibraryPutItem(undefined, {
      id: "tt1",
      type: "series",
      name: "South Park",
      durationSec: 1320,
      videoId: "tt1:2:1",
      nextEpisodePending: true,
    });
    expect(seriesPut.state.timeOffset).toBe(1);
    expect(seriesPut.state.video_id).toBe("tt1:2:1");
    expect(isNextEpisodePendingRaw(seriesPut)).toBe(true);

    const moviePut = buildStremioLibraryPutItem(undefined, {
      id: "tt2",
      type: "movie",
      name: "Inception",
      durationSec: 7200,
      videoId: "tt2",
      finished: true,
    });
    expect(moviePut.state.timeOffset).toBe(0);
    expect(moviePut.state.flaggedWatched).toBe(1);
    expect(isNextEpisodePendingRaw(moviePut)).toBe(false);
  });

  it("never resumes at the very end of a stream or across mismatched episodes", () => {
    expect(computeSafeResumeSecs({ timeOffset: 1310, duration: 1320, videoId: "tt1:1:1" }, "tt1:1:1")).toBe(0);
    expect(computeSafeResumeSecs({ timeOffset: 1200, duration: 1320, videoId: "tt1:1:1" }, "tt1:1:1")).toBe(0);
    expect(computeSafeResumeSecs({ timeOffset: 400, duration: 1320, videoId: "tt1:1:1" }, "tt1:1:2")).toBe(0);
    expect(computeSafeResumeSecs({ timeOffset: 400, duration: 1320, videoId: "tt1:1:1", nextEpisodePending: true }, "tt1:1:1")).toBe(0);
    expect(computeSafeResumeSecs({ timeOffset: 400, duration: 1320, videoId: "tt1:1:1" }, "tt1:1:1")).toBe(400);
  });
});

describe("Stream Picking Accuracy & Customizable Sort Order", () => {
  const ldrStreams = [
    {
      addonName: "NoisyAddon",
      stream: {
        name: "Torrentio [RD+]",
        title: "Random.Different.Show.S01E01.2160p.REMUX.50 GB",
        url: "https://debrid/wrong-show",
        behaviorHints: { filename: "Random.Different.Show.S01E01.2160p.REMUX.mkv" },
      },
    },
    {
      addonName: "Torrentio",
      stream: {
        name: "Torrentio [RD+]",
        title: "Love.Death.and.Robots.S02E01.2160p.10 GB",
        url: "https://debrid/wrong-ep",
        behaviorHints: { filename: "Love.Death.and.Robots.S02E01.2160p.mkv" },
      },
    },
    {
      addonName: "Torrentio",
      stream: {
        name: "Torrentio [RD download]",
        title: "Love.Death.and.Robots.S01E01.2160p.REMUX.12 GB",
        url: "https://debrid/uncached",
        behaviorHints: { filename: "Love.Death.and.Robots.S01E01.2160p.REMUX.mkv" },
      },
    },
    {
      addonName: "Torrentio",
      stream: {
        name: "Torrentio [RD+]",
        title: "Love.Death.and.Robots.S01E01.SAMPLE.2160p.2 GB",
        url: "https://debrid/sample",
        behaviorHints: { filename: "Love.Death.and.Robots.S01E01.SAMPLE.2160p.mkv" },
      },
    },
    {
      addonName: "Torrentio",
      stream: {
        name: "Torrentio [RD+]",
        title: "Love.Death.and.Robots.S01E01.1080p.WEB-DL.1.2 GB",
        url: "https://debrid/cached-1080p-small",
        behaviorHints: { filename: "Love.Death.and.Robots.S01E01.1080p.WEB-DL.mkv" },
      },
    },
    {
      addonName: "Torrentio",
      stream: {
        name: "Torrentio [RD+]",
        title: "Love.Death.and.Robots.S01E01.2160p.HDR10.2.5 GB",
        url: "https://debrid/cached-4k-small",
        behaviorHints: { filename: "Love.Death.and.Robots.S01E01.2160p.HDR10.mkv" },
      },
    },
    {
      addonName: "Torrentio",
      stream: {
        name: "Torrentio [RD+]",
        title: "Love.Death.and.Robots.S01E01.2160p.HDR10.8.0 GB",
        url: "https://debrid/cached-4k-large",
        behaviorHints: { filename: "Love.Death.and.Robots.S01E01.2160p.HDR10.mkv" },
      },
    },
    {
      addonName: "Torrentio",
      stream: {
        name: "Torrentio [RD+]",
        title: "Love.Death.and.Robots.S01E01.1080p.REMUX.15.0 GB",
        url: "https://debrid/cached-1080p-huge",
        behaviorHints: { filename: "Love.Death.and.Robots.S01E01.1080p.REMUX.mkv" },
      },
    },
  ];

  it("rejects wrong-show, wrong-episode, uncached, and sample streams and picks accurate cached 4K largest by default", () => {
    const ranked = rankStreams(ldrStreams, "best_picture", undefined, {
      videoId: "tt9561862:1:1",
      titleName: "Love, Death & Robots",
      sortOrder: "quality_size",
    });
    expect(ranked[0].url).toBe("https://debrid/cached-4k-large");
    const urls = ranked.map((r) => r.url);
    expect(urls.indexOf("https://debrid/cached-1080p-small")).toBeLessThan(urls.indexOf("https://debrid/uncached"));
    expect(urls.indexOf("https://debrid/uncached")).toBeLessThan(urls.indexOf("https://debrid/sample"));
    expect(urls.indexOf("https://debrid/sample")).toBeLessThan(urls.indexOf("https://debrid/wrong-show"));
    expect(urls.indexOf("https://debrid/wrong-show")).toBeLessThan(urls.indexOf("https://debrid/wrong-ep"));
  });

  it("supports customizable size_quality, quality_smallest, and addon_order", () => {
    const sizeFirst = rankStreams(ldrStreams, "best_picture", undefined, {
      videoId: "tt9561862:1:1",
      titleName: "Love, Death & Robots",
      sortOrder: "size_quality",
    });
    expect(sizeFirst[0].url).toBe("https://debrid/cached-1080p-huge");

    const smallestQuality = rankStreams(ldrStreams, "best_picture", undefined, {
      videoId: "tt9561862:1:1",
      titleName: "Love, Death & Robots",
      sortOrder: "quality_smallest",
    });
    expect(smallestQuality[0].url).toBe("https://debrid/cached-4k-small");

    const addonOrder = rankStreams(ldrStreams, "best_picture", undefined, {
      videoId: "tt9561862:1:1",
      titleName: "Love, Death & Robots",
      sortOrder: "addon_order",
    });
    expect(addonOrder[0].url).toBe("https://debrid/cached-1080p-small");
  });
});

describe("Binge & Verified/Auto Intro Skip Policy", () => {
  it("skips on binge episodes when bingeSkip is enabled, but not on first episode unless alwaysSkip is true", () => {
    expect(shouldAutoSkipIntro({ alwaysSkip: false, bingeSkip: true, isBinge: false, mode: "verified_only", hasVerifiedIntro: true })).toBe("none");
    expect(shouldAutoSkipIntro({ alwaysSkip: false, bingeSkip: true, isBinge: true, mode: "verified_only", hasVerifiedIntro: true })).toBe("verified");
    expect(shouldAutoSkipIntro({ alwaysSkip: true, bingeSkip: false, isBinge: false, mode: "verified_only", hasVerifiedIntro: true })).toBe("verified");
  });

  it("uses automatic fallback only when mode is verified_and_auto and no verified intro exists", () => {
    expect(shouldAutoSkipIntro({ alwaysSkip: false, bingeSkip: true, isBinge: true, mode: "verified_only", hasVerifiedIntro: false })).toBe("none");
    expect(shouldAutoSkipIntro({ alwaysSkip: false, bingeSkip: true, isBinge: true, mode: "verified_and_auto", hasVerifiedIntro: false })).toBe("auto");
    expect(shouldAutoSkipIntro({ alwaysSkip: true, bingeSkip: false, isBinge: false, mode: "verified_and_auto", hasVerifiedIntro: true })).toBe("verified");
  });

  it("supports binge & always outro auto-skip with verified-only vs automatic fallback", () => {
    expect(shouldAutoSkipOutro({ alwaysSkip: false, bingeSkip: true, isBinge: false, mode: "verified_only", hasVerifiedOutro: true, hasNextEpisode: true })).toBe("none");
    expect(shouldAutoSkipOutro({ alwaysSkip: false, bingeSkip: true, isBinge: true, mode: "verified_only", hasVerifiedOutro: true, hasNextEpisode: true })).toBe("verified");
    expect(shouldAutoSkipOutro({ alwaysSkip: true, bingeSkip: false, isBinge: false, mode: "verified_only", hasVerifiedOutro: true, hasNextEpisode: true })).toBe("verified");
    expect(shouldAutoSkipOutro({ alwaysSkip: false, bingeSkip: true, isBinge: true, mode: "verified_only", hasVerifiedOutro: false, hasNextEpisode: true })).toBe("none");
    expect(shouldAutoSkipOutro({ alwaysSkip: false, bingeSkip: true, isBinge: true, mode: "verified_and_auto", hasVerifiedOutro: false, hasNextEpisode: true })).toBe("auto");
    expect(shouldAutoSkipOutro({ alwaysSkip: true, bingeSkip: true, isBinge: true, mode: "verified_and_auto", hasVerifiedOutro: true, hasNextEpisode: false })).toBe("none");
    expect(autoOutroWindowMs(1_320_000)).toBe(52_800);
    expect(autoOutroWindowMs(300_000)).toBe(30_000);
    expect(autoOutroWindowMs(3_600_000)).toBe(90_000);
  });
});

describe("Stremio Addon Protocol & Subtitles", () => {
  it("preserves colons in Stremio video/meta IDs while encoding unsafe chars", () => {
    expect(encodeStremioId("tt0121955:23:9")).toBe("tt0121955:23:9");
    expect(encodeStremioId("kitsu:12345:1")).toBe("kitsu:12345:1");
  });

  it("matches OpenSubtitles string resources with manifest idPrefixes and object resources inheriting manifest types", () => {
    const osAddon = {
      transportUrl: "https://opensubtitles-v3.strem.io/manifest.json",
      manifest: {
        id: "org.stremio.opensubtitlesv3",
        name: "OpenSubtitles v3",
        resources: ["subtitles"],
        types: ["movie", "series"],
        idPrefixes: ["tt"],
      },
    };
    expect(addonSupportsResource(osAddon, "subtitles", "series", "tt0121955:23:9")).toBe(true);
    expect(addonSupportsResource(osAddon, "subtitles", "series", "kitsu:12345:1")).toBe(false);

    const objAddon = {
      transportUrl: "https://subdl.example/manifest.json",
      manifest: {
        id: "subdl",
        name: "SubDL",
        resources: [{ name: "subtitles" }],
        types: ["movie", "series"],
        idPrefixes: ["tt"],
      },
    };
    expect(addonSupportsResource(objAddon, "subtitles", "movie", "tt1375666")).toBe(true);
  });

  it("sorts preferred subtitle languages and English first", () => {
    const sorted = sortAddonSubtitles(
      [
        { id: "1", url: "https://s/fr", lang: "fre", addonName: "OS" },
        { id: "2", url: "https://s/en", lang: "eng", addonName: "OS" },
        { id: "3", url: "https://s/ko", lang: "kor", addonName: "OS" },
      ],
      "ko,en"
    );
    expect(sorted.map((s) => s.lang)).toEqual(["kor", "eng", "fre"]);
  });

  it("groups subtitles into unique language buckets and ranks best match", () => {
    const subs = [
      { id: "1", url: "https://s/en1", lang: "eng", addonName: "OS", label: "Show.S01E01.720p.HDTV-LOL.srt" },
      { id: "2", url: "https://s/en2", lang: "en", addonName: "OS", label: "Show.S01E01.1080p.WEB-DL-NTb.srt", matchType: "h" },
      { id: "3", url: "https://s/ko1", lang: "kor", addonName: "OS", label: "Show.S01E01.1080p.WEB-DL-NTb.srt" },
      { id: "4", url: "https://s/ko2", lang: "ko", addonName: "SubDL", label: "Show.S01E02.1080p.srt" },
    ];
    const groups = groupSubtitlesByLanguage(subs, "ko,en");
    expect(groups.map((g) => g.code)).toEqual(["ko", "en"]);
    expect(groups[0].count).toBe(2);
    expect(groups[1].count).toBe(2);

    const rankedKo = rankSubtitleCandidates(groups[0].candidates, {
      releaseText: "Show.S01E01.1080p.AMZN.WEB-DL.DDP5.1.H.264-NTb.mkv",
      videoId: "tt1234567:1:1",
    });
    expect(rankedKo[0].url).toBe("https://s/ko1");

    const rankedEn = rankSubtitleCandidates(groups[1].candidates, {
      releaseText: "Show.S01E01.1080p.WEB-DL-NTb.mkv",
      videoId: "tt1234567:1:1",
    });
    expect(rankedEn[0].url).toBe("https://s/en2");
  });

  it("appends OpenSubtitles v3 for IMDb IDs when missing without duplicating it", () => {
    const proOnly = [
      {
        transportUrl: "https://opensubtitlespro.example/lang=en,ko/manifest.json",
        manifest: {
          id: "org.opensubtitles.pro",
          name: "OpenSubtitles PRO",
          resources: ["subtitles"],
          types: ["movie", "series"],
          idPrefixes: ["tt"],
        },
      },
    ];
    const effective = buildEffectiveSubtitleAddons(proOnly, "movie", "tt0477348");
    expect(effective).toHaveLength(2);
    expect(effective[1].manifest.id).toBe(DEFAULT_OPENSUBTITLES_V3_ADDON.manifest.id);

    const alreadyHas = [...proOnly, DEFAULT_OPENSUBTITLES_V3_ADDON];
    expect(buildEffectiveSubtitleAddons(alreadyHas, "series", "tt0903747:1:1")).toHaveLength(2);

    const kitsuOnly = buildEffectiveSubtitleAddons(proOnly, "series", "kitsu:12345:1");
    expect(kitsuOnly).toHaveLength(0);
  });

  it("falls back to OpenSubtitles v3 and bare URL when preferred language (French) is missing", async () => {
    const originalFetch = globalThis.fetch;
    const calledUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes("opensubtitlespro.example")) {
        if (url.includes("videoHash=")) {
          return new Response(
            JSON.stringify({
              subtitles: [
                { id: "en1", url: "https://subs/pro-en.srt", lang: "eng" },
                { id: "ko1", url: "https://subs/pro-ko.srt", lang: "kor" },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            subtitles: [
              { id: "en1", url: "https://subs/pro-en.srt", lang: "eng" },
              { id: "ko1", url: "https://subs/pro-ko.srt", lang: "kor" },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes("opensubtitles-v3.strem.io")) {
        if (url.includes("videoHash=")) {
          return new Response(
            JSON.stringify({
              subtitles: [{ id: "en2", url: "https://subs/osv3-en.srt", lang: "eng" }],
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            subtitles: [
              { id: "en2", url: "https://subs/osv3-en.srt", lang: "eng" },
              { id: "fr1", url: "https://subs/osv3-fr.srt", lang: "fra" },
              { id: "es1", url: "https://subs/osv3-es.srt", lang: "spl" },
              { id: "zh1", url: "https://subs/osv3-zh.srt", lang: "zht" },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    try {
      const proAddon = {
        transportUrl: "https://opensubtitlespro.example/lang=en,ko/manifest.json",
        manifest: {
          id: "org.opensubtitles.pro",
          name: "OpenSubtitles PRO",
          resources: ["subtitles"],
          types: ["movie", "series"],
          idPrefixes: ["tt"],
        },
      };
      const subs = await fetchSubtitles([proAddon], "movie", "tt0477348", {
        videoHash: "8e245d9679d31e12",
        preferredLangs: "eng,en,kor,ko,fre,fr",
      });
      const groups = groupSubtitlesByLanguage(subs, "eng,en,kor,ko,fre,fr");
      expect(groups.map((g) => g.code)).toEqual(["en", "ko", "fr", "zh", "es"]);
      expect(groups[2].name).toBe("French");
      expect(groups[2].count).toBe(1);
      expect(calledUrls.some((u) => u.includes("opensubtitles-v3.strem.io") && !u.includes("videoHash="))).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("filters language groups to only preferred languages with active and empty fallbacks", () => {
    const groups = groupSubtitlesByLanguage(
      [
        { id: "1", url: "https://s/en", lang: "eng", addonName: "OS" },
        { id: "2", url: "https://s/ko", lang: "kor", addonName: "OS" },
        { id: "3", url: "https://s/fr", lang: "fra", addonName: "OS" },
        { id: "4", url: "https://s/sq", lang: "alb", addonName: "OS" },
        { id: "5", url: "https://s/ar", lang: "ara", addonName: "OS" },
      ],
      "eng,en,kor,ko,fre,fr"
    );
    expect(filterLanguageGroupsToPreferred(groups, "eng,en,kor,ko,fre,fr").map((g) => g.code)).toEqual([
      "en",
      "ko",
      "fr",
    ]);
    expect(filterLanguageGroupsToPreferred(groups, "eng,en,kor,ko,fre,fr", "ar").map((g) => g.code)).toEqual([
      "en",
      "ko",
      "fr",
      "ar",
    ]);
    expect(filterLanguageGroupsToPreferred(groups, "jpn,ja").map((g) => g.code)).toEqual(
      groups.map((g) => g.code)
    );
  });

  it("prioritizes hash -> Stream -> exact release-group+source in pickBestReferenceSubtitle", () => {
    const subs = [
      { id: "1", url: "https://s/target", lang: "kor", addonName: "OS", label: "Movie.1080p.WEBRip.YTS.srt", matchType: "i" },
      { id: "2", url: "https://s/mismatch", lang: "eng", addonName: "OS", label: "Movie.1080p.BluRay.SPARKS.srt", matchType: "i" },
      { id: "3", url: "https://s/exact", lang: "eng", addonName: "OS", label: "Movie.1080p.WEB-DL.NTb.srt", matchType: "i" },
    ];
    expect(
      pickBestReferenceSubtitle(subs, "https://s/target", { releaseText: "Movie.2160p.WEB-DL.NTb.mkv" })?.url
    ).toBe("https://s/exact");
    expect(
      pickBestReferenceSubtitle(subs, "https://s/target", { releaseText: "Movie.1080p.WEB-DL.UNKNOWN.mkv" })
    ).toBeUndefined();
    expect(
      pickBestReferenceSubtitle(
        [...subs, { id: "4", url: "https://s/hash", lang: "eng", addonName: "OS", matchType: "h" }],
        "https://s/target",
        { releaseText: "Movie.2160p.WEB-DL.NTb.mkv" }
      )?.url
    ).toBe("https://s/hash");
  });

  it("picks auto subtitle group by priority order, embedded rank, and remembered override", () => {
    const groups = groupSubtitlesByLanguage(
      [
        { id: "1", url: "https://s/en", lang: "eng", addonName: "OS" },
        { id: "2", url: "https://s/ko", lang: "kor", addonName: "OS" },
        { id: "3", url: "https://s/fr", lang: "fra", addonName: "OS" },
      ],
      "kor,ko,eng,en,fre,fr"
    );

    expect(
      pickAutoSubtitleGroup({
        langGroups: groups,
        preferredLangs: "kor,ko,eng,en,fre,fr",
      })?.code
    ).toBe("ko");

    expect(
      pickAutoSubtitleGroup({
        langGroups: groups,
        preferredLangs: "kor,ko,eng,en,fre,fr",
        activeEmbeddedLang: "eng",
      })?.code
    ).toBe("ko");

    expect(
      pickAutoSubtitleGroup({
        langGroups: groups,
        preferredLangs: "kor,ko,eng,en,fre,fr",
        activeEmbeddedLang: "kor",
      })
    ).toBeNull();

    expect(
      pickAutoSubtitleGroup({
        langGroups: groups,
        preferredLangs: "kor,ko,eng,en,fre,fr",
        rememberedSubLang: "fr",
        activeEmbeddedLang: "kor",
      })?.code
    ).toBe("fr");

    expect(
      pickAutoSubtitleGroup({
        langGroups: groups,
        preferredLangs: "kor,ko,eng,en,fre,fr",
        rememberedSubLang: "off",
      })
    ).toBeNull();
  });
});

describe("Continue Watching Deduplication & Removal", () => {
  it("collapses tmdb + tt aliases for the same movie and backfills missing art", () => {
    const items = [
      {
        id: "tmdb:1368337",
        type: "movie",
        name: "The Odyssey",
        poster: "https://rpdb.example/odyssey.jpg",
        _progress: { timeOffset: 1200, duration: 7200 },
      },
      {
        id: "tt33764258",
        imdb_id: "tt33764258",
        type: "movie",
        name: "The Odyssey",
        background: "https://bg.example/odyssey.jpg",
        _progress: { timeOffset: 600, duration: 7200 },
      },
    ];
    const deduped = dedupeContinueWatching(items);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].id).toBe("tmdb:1368337");
    expect(deduped[0].poster).toBe("https://rpdb.example/odyssey.jpg");
    expect(deduped[0].background).toBe("https://bg.example/odyssey.jpg");
    expect(deduped[0].imdb_id).toBe("tt33764258");
  });

  it("never merges distinct remakes with different IMDb IDs or different media types", () => {
    const dune1984 = { id: "tt0087182", type: "movie", name: "Dune", releaseInfo: "1984" };
    const dune2021 = { id: "tt1160419", type: "movie", name: "Dune", releaseInfo: "2021" };
    const westworldMovie = { id: "tt0070909", type: "movie", name: "Westworld" };
    const westworldSeries = { id: "tt0475784", type: "series", name: "Westworld" };
    const westworldTmdbSeries = { id: "tmdb:63247", type: "series", name: "Westworld" };

    expect(isSameLibraryTitle(dune1984, dune2021)).toBe(false);
    expect(isSameLibraryTitle(westworldMovie, westworldSeries)).toBe(false);
    expect(isSameLibraryTitle(westworldSeries, westworldTmdbSeries)).toBe(true);
  });

  it("preserves Unicode letters for Hangul/CJK titles without empty-key collisions", () => {
    expect(normalizeTitleKey("오징어 게임")).toBe("오징어 게임");
    expect(normalizeTitleKey("기생충")).toBe("기생충");
    expect(
      isSameLibraryTitle(
        { id: "tmdb:93405", type: "series", name: "오징어 게임" },
        { id: "tt10919420", type: "series", name: "기생충" }
      )
    ).toBe(false);
    expect(
      isSameLibraryTitle(
        { id: "tmdb:93405", type: "series", name: "오징어 게임" },
        { id: "kitsu:999", type: "series", name: "오징어  게임!" }
      )
    ).toBe(true);
  });

  it("rewinds timeOffset cleanly with clearProgress while preserving library & watched state", () => {
    const existing = {
      _id: "tt33764258",
      type: "movie",
      name: "The Odyssey",
      removed: false,
      temp: false,
      state: {
        timeOffset: 1800000,
        duration: 7200000,
        timeWatched: 1800000,
        overallTimeWatched: 3600000,
        timesWatched: 1,
        flaggedWatched: 0,
        watched: "bitfield",
        video_id: "tt33764258",
        lastWatched: "2026-12-25T10:00:00.000Z",
      },
    };
    const rewound = buildStremioLibraryPutItem(existing, {
      id: existing._id,
      type: existing.type,
      name: existing.name,
      clearProgress: true,
    });
    expect(rewound.removed).toBe(false);
    expect(rewound.temp).toBe(false);
    expect(rewound.state.timeOffset).toBe(0);
    expect(rewound.state.duration).toBe(7200000);
    expect(rewound.state.timesWatched).toBe(1);
    expect(rewound.state.watched).toBe("bitfield");
    expect(rewound.state.video_id).toBe("tt33764258");
    expect(rewound.state.lastWatched).toBe("2026-12-25T10:00:00.000Z");
  });

  it("resolves canonical target IDs and finds all duplicate aliases for cleanup", () => {
    const rawMap = new Map<string, any>([
      ["tmdb:1368337", { _id: "tmdb:1368337", type: "movie", name: "The Odyssey", state: { timeOffset: 900000 } }],
      ["tt33764258", { _id: "tt33764258", type: "movie", name: "The Odyssey", state: { timeOffset: 400000 } }],
      ["tt0000001", { _id: "tt0000001", type: "movie", name: "Other Film", state: { timeOffset: 50000 } }],
    ]);
    const targetId = resolveLibraryTargetId(rawMap, { id: "tmdb:1368337", type: "movie", name: "The Odyssey" });
    expect(targetId).toBe("tt33764258");
    const matches = findMatchingRawLibraryItems(rawMap, { id: "tmdb:1368337", type: "movie", name: "The Odyssey" });
    expect(matches.map((m) => m._id).sort()).toEqual(["tmdb:1368337", "tt33764258"]);
  });

  it("keeps IMDb IDs stable in resolveCanonicalMetaDetail and upgrades tmdb movies", () => {
    const downgraded = resolveCanonicalMetaDetail(
      { id: "tt33764258", type: "movie", name: "The Odyssey", _progress: { timeOffset: 100, duration: 500 } },
      { id: "tmdb:1368337", type: "movie", name: "The Odyssey" }
    );
    expect(downgraded.id).toBe("tt33764258");
    expect(downgraded._progress?.timeOffset).toBe(100);

    const upgraded = resolveCanonicalMetaDetail(
      { id: "tmdb:1368337", type: "movie", name: "The Odyssey" },
      { id: "tmdb:1368337", imdb_id: "tt33764258", type: "movie", name: "The Odyssey" }
    );
    expect(upgraded.id).toBe("tt33764258");
    expect(upgraded.imdb_id).toBe("tt33764258");
  });
});

describe("Universal RPDB Poster Ratings", () => {
  it("rewrites IMDb and TMDB posters to RPDB with clean fallback when enabled", () => {
    const imdb = resolvePosterWithRatings(
      { id: "tt1160419", type: "movie", poster: "https://images.metahub.space/poster/medium/tt1160419/img" },
      { enabled: true }
    );
    expect(imdb.src).toBe(`https://api.ratingposterdb.com/${DEFAULT_RPDB_KEY}/imdb/poster-default/tt1160419.jpg`);
    expect(imdb.fallback).toBe("https://images.metahub.space/poster/medium/tt1160419/img");

    const tmdbSeries = resolvePosterWithRatings(
      { id: "tmdb:63247", type: "series", poster: "https://image.tmdb.org/t/p/w500/abc.jpg" },
      { enabled: true, apiKey: "custom-key" }
    );
    expect(tmdbSeries.src).toBe("https://api.ratingposterdb.com/custom-key/tmdb/poster-default/series-63247.jpg");
    expect(tmdbSeries.fallback).toBe("https://image.tmdb.org/t/p/w500/abc.jpg");
  });

  it("strips existing RPDB poster URLs to clean MetaHub posters when disabled", () => {
    const clean = resolvePosterWithRatings(
      {
        id: "tt33764258",
        type: "movie",
        poster: "https://api.ratingposterdb.com/t0-free-rpdb/imdb/poster-default/tt33764258.jpg",
      },
      { enabled: false }
    );
    expect(clean.src).toBe("https://images.metahub.space/poster/medium/tt33764258/img");
    expect(clean.fallback).toBe("https://api.ratingposterdb.com/t0-free-rpdb/imdb/poster-default/tt33764258.jpg");
  });
});

describe("Metadata Language Helpers", () => {
  it("resolves exact BCP-47 tags, short aliases, and formats readable labels", () => {
    expect(findMetadataLanguage("ja-JP")?.name).toBe("Japanese");
    expect(findMetadataLanguage("ko")?.tag).toBe("ko-KR");
    expect(findMetadataLanguage("fr_FR")?.tag).toBe("fr-FR");
    expect(formatMetadataLanguageLabel("en-US")).toBe("English (US) (en-US)");
    expect(formatMetadataLanguageLabel("es-ES")).toBe("Spanish (Spain) (es-ES)");
  });
});

describe("Skip Prompt Auto-Hide & Dismissal", () => {
  it("auto-hides skip prompts after 6s of active playback and freezes countdown while paused", () => {
    const s = createSkipPromptState();
    expect(SKIP_PROMPT_DURATION_MS).toBe(6_000);
    expect(NEXT_EP_PROMPT_DURATION_MS).toBe(8_000);

    expect(stepSkipPrompt(s, "intro:1000", true, 0)).toBe(true);
    for (let t = 1000; t <= 5000; t += 1000) {
      expect(stepSkipPrompt(s, "intro:1000", true, t)).toBe(true);
    }
    // Paused for 10s should not advance elapsed time
    for (let t = 6000; t <= 15000; t += 1000) {
      expect(stepSkipPrompt(s, "intro:1000", false, t)).toBe(true);
    }
    // One more second of playback hits 6000ms and hides
    expect(stepSkipPrompt(s, "intro:1000", true, 16000)).toBe(false);
    // Does not re-pop for the same segment
    expect(stepSkipPrompt(s, "intro:1000", true, 17000)).toBe(false);
  });

  it("auto-hides next-episode prompts after 8s, supports manual dismiss, and resets on seek", () => {
    const s = createSkipPromptState();
    expect(stepSkipPrompt(s, "next_ep:ep1", true, 0, NEXT_EP_PROMPT_DURATION_MS)).toBe(true);
    for (let t = 1000; t <= 7000; t += 1000) {
      expect(stepSkipPrompt(s, "next_ep:ep1", true, t, NEXT_EP_PROMPT_DURATION_MS)).toBe(true);
    }
    expect(stepSkipPrompt(s, "next_ep:ep1", true, 8000, NEXT_EP_PROMPT_DURATION_MS)).toBe(false);

    expect(stepSkipPrompt(s, "intro:2000", true, 9000)).toBe(true);
    dismissSkipPrompt(s, "intro:2000");
    expect(stepSkipPrompt(s, "intro:2000", true, 10000)).toBe(false);

    resetSkipPromptOnSeek(s);
    expect(stepSkipPrompt(s, "intro:2000", true, 11000)).toBe(true);
  });
});

describe("Volume HUD & Slider Helpers", () => {
  it("maps volume levels and mute state to the 4 Stremio-Kai icon tiers", () => {
    expect(getVolumeTier(0, false)).toBe("muted");
    expect(getVolumeTier(80, true)).toBe("muted");
    expect(getVolumeTier(1, false)).toBe("low");
    expect(getVolumeTier(33, false)).toBe("low");
    expect(getVolumeTier(34, false)).toBe("medium");
    expect(getVolumeTier(66, false)).toBe("medium");
    expect(getVolumeTier(67, false)).toBe("high");
    expect(getVolumeTier(150, false)).toBe("high");
  });

  it("clamps volume and formats HUD and bar percentage labels accurately", () => {
    expect(clampVolume(-10)).toBe(0);
    expect(clampVolume(200)).toBe(150);
    expect(clampVolume(84.6)).toBe(85);
    expect(formatVolumeHudLabel(0, false)).toBe("Muted");
    expect(formatVolumeHudLabel(75, true)).toBe("Muted");
    expect(formatVolumeHudLabel(125, false)).toBe("125%");
    expect(formatVolumeBarLabel(75, true)).toBe("0%");
    expect(formatVolumeBarLabel(100, false)).toBe("100%");
    expect(volumeFillPercent(75, true, 150)).toBe(0);
    expect(volumeFillPercent(75, false, 150)).toBe(50);
    expect(volumeFillPercent(150, false, 150)).toBe(100);
  });

  it("exports built-in DEFAULT_TMDB_KEY fallback so metadata language works out of the box", () => {
    expect(DEFAULT_TMDB_KEY.length).toBeGreaterThan(10);
  });
});

describe("UI Scale", () => {
  it("exposes Windows-10-style scale steps with 100% default", () => {
    expect(UI_SCALE_OPTIONS).toEqual([75, 85, 100, 125, 150, 175, 200, 225]);
    expect(defaultSettings().uiScale).toBe(100);
  });

  it("normalizes and clamps invalid UI scale values", () => {
    expect(normalizeUiScale(undefined)).toBe(100);
    expect(normalizeUiScale(NaN)).toBe(100);
    expect(normalizeUiScale(40)).toBe(75);
    expect(normalizeUiScale(149.6)).toBe(150);
    expect(normalizeUiScale(320)).toBe(225);
  });

  it("picks top clean original-language consensus refs when no hash/release ref exists", () => {
    const subs = [
      { id: "ko1", url: "https://sub/ko1.srt", lang: "kor", addonName: "OpenSubtitles", releaseName: "Slow.Horses.S04E01" },
      { id: "en-cam", url: "https://sub/en-cam.srt", lang: "eng", addonName: "OpenSubtitles", releaseName: "Slow.Horses.S04E01.CAM" },
      { id: "en1", url: "https://sub/en1.srt", lang: "eng", addonName: "OpenSubtitles", releaseName: "Slow.Horses.S04E01.ATVP.WEB-DL" },
      { id: "en2", url: "https://sub/en2.srt", lang: "eng", addonName: "OpenSubtitles", releaseName: "Slow.Horses.S04E01.WEB-DL" },
    ];
    const cands = pickConsensusReferenceCandidates(subs as any, "https://sub/ko1.srt", "en", {
      releaseText: "Slow.Horses.S04E01.2160p.ATVP.WEB-DL.DDP5.1-FLUX",
      videoId: "tt5875444:4:1",
    });
    expect(cands.map((c) => c.id)).toEqual(["en1", "en2"]);
  });
});
