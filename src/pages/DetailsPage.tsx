import React, { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Bookmark, Check, ListFilter, Play, Search, Star, X } from "lucide-react";
import { extractFilmGlow } from "../services/ambientGlow";
import { fetchEnrichedMetadata, filterShownRatings } from "../services/metadata";
import { fetchMeta, parseVideoId } from "../services/stremio";
import type {
  EnrichedMetadata,
  MetaDetail,
  MetaPreview,
  ProfileSettings,
  StremioAddon,
  VideoEpisode,
} from "../services/types";

interface Props {
  preview: MetaPreview;
  addons: StremioAddon[];
  settings: ProfileSettings;
  inLibrary: boolean;
  onToggleLibrary: (item: MetaDetail | MetaPreview) => void;
  onPlay: (item: MetaPreview, videoId?: string, episodeLabel?: string) => void;
  onShowSources: (item: MetaPreview, videoId?: string, episodeLabel?: string) => void;
  onBack: () => void;
}

export const DetailsPage: React.FC<Props> = ({
  preview,
  addons,
  settings,
  inLibrary,
  onToggleLibrary,
  onPlay,
  onShowSources,
  onBack,
}) => {
  const [detail, setDetail] = useState<MetaDetail>(preview);
  const [enriched, setEnriched] = useState<EnrichedMetadata | null>(null);
  const [glow, setGlow] = useState("rgba(107, 138, 255, 0.24)");
  const [selectedSeason, setSelectedSeason] = useState<number>(1);
  const [episodeQuery, setEpisodeQuery] = useState("");

  const progress = preview._progress || detail._progress;
  const resumeVideoId = progress?.videoId;
  const parsedResume = useMemo(() => parseVideoId(resumeVideoId), [resumeVideoId]);
  const resumeSeason = progress?.season ?? parsedResume.season;
  const resumeEpisode = progress?.episode ?? parsedResume.episode;
  const resumePct =
    progress && progress.duration > 0
      ? Math.min(100, Math.round((progress.timeOffset / progress.duration) * 100))
      : 0;

  const fmtShortTime = (sec: number) => {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    return h > 0
      ? `${h}:${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`
      : `${m}:${String(rem).padStart(2, "0")}`;
  };

  useEffect(() => {
    let cancelled = false;
    fetchMeta(addons, preview.type, preview.id).then((m) => {
      if (!cancelled && m) {
        setDetail({ ...m, _progress: preview._progress });
        const hasResumeSeason =
          resumeSeason !== undefined && m.videos?.some((v) => v.season === resumeSeason);
        const firstSeason = m.videos?.find((v) => (v.season ?? 0) > 0)?.season ?? 1;
        setSelectedSeason(hasResumeSeason ? resumeSeason! : firstSeason);
      }
    });
    const displayedEpisodes = useMemo(() => {
    const q = episodeQuery.trim().toLowerCase();
    if (!q) return seasonEpisodes;
    return (detail.videos || []).filter((ep) => {
      const s = ep.season ?? 1;
      const n = ep.episode ?? ep.number ?? 1;
      const code = `s${s}e${n}`;
      const codePad = `s${String(s).padStart(2, "0")}e${String(n).padStart(2, "0")}`;
      const text = [
        ep.title || "",
        ep.name || "",
        ep.overview || "",
        code,
        codePad,
        `e${n}`,
      ]
        .join(" ")
        .toLowerCase();
      return text.includes(q);
    });
  }, [episodeQuery, seasonEpisodes, detail.videos]);

  return () => {
      cancelled = true;
    };
  }, [preview.id, preview.type, addons, resumeSeason]);

  useEffect(() => {
    let cancelled = false;
    const isAnime =
      preview.genres?.some((g) => g.toLowerCase() === "anime") ||
      preview.id.startsWith("kitsu:") ||
      preview.id.startsWith("mal:");

    fetchEnrichedMetadata({
      imdbId: preview.id,
      type: preview.type,
      title: detail.name,
      tmdbApiKey: settings.tmdbApiKey,
      mdblistApiKey: settings.mdblistApiKey,
      language: settings.metadataLanguage,
      isAnime,
    }).then((e) => {
      if (!cancelled) setEnriched(e);
    });

    extractFilmGlow(detail.background || detail.poster).then((g) => {
      if (!cancelled) setGlow(g);
    });
    const displayedEpisodes = useMemo(() => {
    const q = episodeQuery.trim().toLowerCase();
    if (!q) return seasonEpisodes;
    return (detail.videos || []).filter((ep) => {
      const s = ep.season ?? 1;
      const n = ep.episode ?? ep.number ?? 1;
      const code = `s${s}e${n}`;
      const codePad = `s${String(s).padStart(2, "0")}e${String(n).padStart(2, "0")}`;
      const text = [
        ep.title || "",
        ep.name || "",
        ep.overview || "",
        code,
        codePad,
        `e${n}`,
      ]
        .join(" ")
        .toLowerCase();
      return text.includes(q);
    });
  }, [episodeQuery, seasonEpisodes, detail.videos]);

  return () => {
      cancelled = true;
    };
  }, [detail.id, detail.background, settings.tmdbApiKey, settings.mdblistApiKey, settings.metadataLanguage]);

  const seasons = useMemo(() => {
    const set = new Set<number>();
    for (const v of detail.videos || []) {
      if (typeof v.season === "number") set.add(v.season);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [detail.videos]);

  const seasonEpisodes = useMemo(() => {
    const displayedEpisodes = useMemo(() => {
    const q = episodeQuery.trim().toLowerCase();
    if (!q) return seasonEpisodes;
    return (detail.videos || []).filter((ep) => {
      const s = ep.season ?? 1;
      const n = ep.episode ?? ep.number ?? 1;
      const code = `s${s}e${n}`;
      const codePad = `s${String(s).padStart(2, "0")}e${String(n).padStart(2, "0")}`;
      const text = [
        ep.title || "",
        ep.name || "",
        ep.overview || "",
        code,
        codePad,
        `e${n}`,
      ]
        .join(" ")
        .toLowerCase();
      return text.includes(q);
    });
  }, [episodeQuery, seasonEpisodes, detail.videos]);

  return (detail.videos || []).filter((v) => (v.season ?? 1) === selectedSeason);
  }, [detail.videos, selectedSeason]);

  const displayTitle = enriched?.localizedTitle || detail.name;
  const displayDesc = enriched?.localizedOverview || detail.description;
  const shownRatings = useMemo(
    () => filterShownRatings(settings.ratingsDisplay, detail.imdbRating, enriched?.ratings),
    [settings.ratingsDisplay, detail.imdbRating, enriched?.ratings]
  );

  const playTargetEpisode = (ep?: VideoEpisode) => {
    if (ep) {
      const epNum = ep.episode ?? ep.number ?? 1;
      const epName = ep.title || ep.name || "";
      onPlay(
        detail,
        ep.id,
        `S${ep.season ?? 1} · E${epNum}${epName ? ` — ${epName}` : ""}`
      );
    } else if (resumeVideoId && detail.videos?.length) {
      const match = detail.videos.find((v) => v.id === resumeVideoId);
      if (match) {
        const epNum = match.episode ?? match.number ?? resumeEpisode ?? 1;
        const epName = match.title || match.name || "";
        onPlay(
          detail,
          match.id,
          `S${match.season ?? resumeSeason ?? 1} · E${epNum}${epName ? ` — ${epName}` : ""}`
        );
        return;
      }
      onPlay(detail, resumeVideoId);
    } else if (detail.videos && detail.videos.length > 0) {
      const first = detail.videos.find((v) => (v.season ?? 1) >= 1) || detail.videos[0];
      const epNum = first.episode ?? first.number ?? 1;
      const epName = first.title || first.name || "";
      onPlay(
        detail,
        first.id,
        `S${first.season ?? 1} · E${epNum}${epName ? ` — ${epName}` : ""}`
      );
    } else {
      onPlay(detail);
    }
  };

  const displayedEpisodes = useMemo(() => {
    const q = episodeQuery.trim().toLowerCase();
    if (!q) return seasonEpisodes;
    return (detail.videos || []).filter((ep) => {
      const s = ep.season ?? 1;
      const n = ep.episode ?? ep.number ?? 1;
      const code = `s${s}e${n}`;
      const codePad = `s${String(s).padStart(2, "0")}e${String(n).padStart(2, "0")}`;
      const text = [
        ep.title || "",
        ep.name || "",
        ep.overview || "",
        code,
        codePad,
        `e${n}`,
      ]
        .join(" ")
        .toLowerCase();
      return text.includes(q);
    });
  }, [episodeQuery, seasonEpisodes, detail.videos]);

  return (
    <div style={{ "--glow": glow } as React.CSSProperties}>
      <section className="hero-stage" style={{ minHeight: 540 }}>
        {(detail.background || detail.poster) && (
          <img
            className="hero-backdrop"
            src={detail.background || detail.poster}
            alt={displayTitle}
          />
        )}
        <div className="hero-glow" />

        <button
          className="btn-secondary"
          style={{ position: "absolute", top: 24, left: 56, zIndex: 5, padding: "8px 16px" }}
          onClick={onBack}
        >
          <ArrowLeft size={16} /> Back
        </button>

        <div className="hero-info" style={{ maxWidth: 680 }}>
          {detail.logo ? (
            <img className="hero-logo" src={detail.logo} alt={displayTitle} />
          ) : (
            <h1 className="hero-title">{displayTitle}</h1>
          )}

          <div className="hero-meta">
            {detail.releaseInfo && <span>{detail.releaseInfo}</span>}
            {detail.runtime && <span>· {detail.runtime}</span>}
            {shownRatings.map((r) => (
              <span key={r.label} className="rating-pill">
                <Star size={12} fill="#fbbf24" color="#fbbf24" /> {r.label} {r.value}
              </span>
            ))}
          </div>

          {displayDesc && <p className="hero-desc" style={{ WebkitLineClamp: 4 }}>{displayDesc}</p>}

          <div className="btn-row">
            <button className="btn-primary" onClick={() => playTargetEpisode()}>
              <Play size={16} fill="currentColor" />
              {progress
                ? resumeSeason !== undefined && resumeEpisode !== undefined
                  ? `Resume S${resumeSeason} · E${resumeEpisode} (${fmtShortTime(progress.timeOffset)})`
                  : `Resume (${fmtShortTime(progress.timeOffset)})`
                : "Play"}
            </button>
            <button
              className="btn-secondary"
              onClick={() => {
                const targetEp =
                  (resumeVideoId && detail.videos?.find((v) => v.id === resumeVideoId)) ||
                  seasonEpisodes[0];
                const epLabel = targetEp
                  ? `S${targetEp.season ?? 1} · E${targetEp.episode ?? targetEp.number ?? 1}`
                  : undefined;
                onShowSources(detail, targetEp?.id, epLabel);
              }}
            >
              <ListFilter size={16} /> Choose Source
            </button>
            <button className="btn-secondary" onClick={() => onToggleLibrary(detail)}>
              {inLibrary ? <Check size={16} /> : <Bookmark size={16} />}
              {inLibrary ? "In My Alder" : "Add to Library"}
            </button>
          </div>
        </div>
      </section>

      <div className="rails-container">
        {(enriched?.networks.length || enriched?.studios.length) ? (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {enriched.networks.map((n) => (
              <span key={n} className="badge-chip">
                Network: {n}
              </span>
            ))}
            {enriched.studios.map((s) => (
              <span key={s} className="badge-chip">
                Studio: {s}
              </span>
            ))}
          </div>
        ) : null}

        {/* Episodes */}
        {seasons.length > 0 && (
          <div>
            <div className="rail-header" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", flex: 1 }}>
                <h2 className="rail-title">Episodes</h2>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {seasons.map((s) => {
                    const isResumeSeason = resumeSeason === s;
                    const isSelected = selectedSeason === s && !episodeQuery.trim();
                    return (
                      <button
                        key={s}
                        className={`tab-btn ${isSelected ? "active" : ""}`}
                        style={{
                          padding: "5px 12px",
                          fontSize: 12.5,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          borderColor: isResumeSeason && !isSelected ? "rgba(243, 244, 247, 0.72)" : undefined,
                          color: isResumeSeason && !isSelected ? "#f3f4f7" : undefined,
                        }}
                        onClick={() => {
                          setEpisodeQuery("");
                          setSelectedSeason(s);
                        }}
                      >
                        <span>{s === 0 ? "Specials" : `Season ${s}`}</span>
                        {isResumeSeason && (
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 700,
                              padding: "1px 6px",
                              borderRadius: 999,
                              background: isSelected ? "#0b0c0f" : "#f3f4f7",
                              color: isSelected ? "#f3f4f7" : "#0b0c0f",
                            }}
                          >
                            {resumeEpisode !== undefined ? `E${resumeEpisode}` : "Watching"}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div style={{ position: "relative", minWidth: 250 }}>
                <Search
                  size={15}
                  style={{ position: "absolute", left: 11, top: "50%", transform: "translateY(-50%)", opacity: 0.55 }}
                />
                <input
                  className="input-field"
                  style={{ width: "100%", paddingLeft: 32, paddingRight: 28, paddingTop: 7, paddingBottom: 7, fontSize: 13 }}
                  placeholder="Search episodes in this series…"
                  value={episodeQuery}
                  onChange={(e) => setEpisodeQuery(e.target.value)}
                />
                {episodeQuery && (
                  <button
                    type="button"
                    onClick={() => setEpisodeQuery("")}
                    style={{
                      position: "absolute",
                      right: 8,
                      top: "50%",
                      transform: "translateY(-50%)",
                      background: "transparent",
                      border: "none",
                      color: "var(--text-muted)",
                      cursor: "pointer",
                      padding: 2,
                    }}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            </div>

            {episodeQuery.trim() && (
              <div style={{ fontSize: 12.5, color: "var(--text-muted)", marginBottom: 12 }}>
                {displayedEpisodes.length} matching episode{displayedEpisodes.length === 1 ? "" : "s"} across all seasons
              </div>
            )}

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))", gap: 14 }}>
              {displayedEpisodes.map((ep) => {
                const epSeason = ep.season ?? 1;
                const epNum = ep.episode ?? ep.number ?? 1;
                const isCurrent =
                  ep.id === resumeVideoId ||
                  (resumeSeason === epSeason && resumeEpisode === epNum);
                const isWatched =
                  resumeSeason !== undefined &&
                  resumeEpisode !== undefined &&
                  (epSeason < resumeSeason ||
                    (epSeason === resumeSeason && epNum < resumeEpisode));

                const displayedEpisodes = useMemo(() => {
    const q = episodeQuery.trim().toLowerCase();
    if (!q) return seasonEpisodes;
    return (detail.videos || []).filter((ep) => {
      const s = ep.season ?? 1;
      const n = ep.episode ?? ep.number ?? 1;
      const code = `s${s}e${n}`;
      const codePad = `s${String(s).padStart(2, "0")}e${String(n).padStart(2, "0")}`;
      const text = [
        ep.title || "",
        ep.name || "",
        ep.overview || "",
        code,
        codePad,
        `e${n}`,
      ]
        .join(" ")
        .toLowerCase();
      return text.includes(q);
    });
  }, [episodeQuery, seasonEpisodes, detail.videos]);

  return (
                  <div
                    key={ep.id}
                    style={{
                      background: isCurrent ? "rgba(255, 255, 255, 0.08)" : "var(--bg-card)",
                      border: isCurrent
                        ? "1.5px solid rgba(243, 244, 247, 0.85)"
                        : "1px solid var(--border)",
                      borderRadius: 14,
                      padding: 14,
                      cursor: "pointer",
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                      position: "relative",
                      overflow: "hidden",
                    }}
                    onClick={() => playTargetEpisode(ep)}
                  >
                    {ep.thumbnail && (
                      <div style={{ position: "relative" }}>
                        <img
                          src={ep.thumbnail}
                          alt={ep.title || ep.name}
                          style={{
                            width: "100%",
                            height: 150,
                            objectFit: "cover",
                            borderRadius: 8,
                            display: "block",
                          }}
                        />
                        {isCurrent && resumePct > 0 && (
                          <div
                            style={{
                              position: "absolute",
                              left: 0,
                              right: 0,
                              bottom: 0,
                              height: 4,
                              background: "rgba(0,0,0,0.65)",
                              borderBottomLeftRadius: 8,
                              borderBottomRightRadius: 8,
                              overflow: "hidden",
                            }}
                          >
                            <div style={{ width: `${resumePct}%`, height: "100%", background: "#f3f4f7" }} />
                          </div>
                        )}
                      </div>
                    )}
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <span style={{ fontWeight: 600, fontSize: 14 }}>
                        {episodeQuery.trim() ? `S${epSeason} · ` : ""}E{epNum} · {ep.title || ep.name}
                      </span>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                        {isCurrent && progress && (
                          <span
                            className="badge-chip"
                            style={{
                              background: "#f3f4f7",
                              color: "#0b0c0f",
                              borderColor: "#f3f4f7",
                            }}
                          >
                            Watching · {fmtShortTime(progress.timeOffset)}
                          </span>
                        )}
                        {!isCurrent && isWatched && (
                          <span className="badge-chip" style={{ opacity: 0.7 }}>
                            <Check size={11} /> Watched
                          </span>
                        )}
                        <button
                          className="btn-secondary"
                          style={{ padding: "4px 9px", fontSize: 11.5 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onShowSources(detail, ep.id, `S${epSeason} · E${epNum}`);
                          }}
                        >
                          Sources
                        </button>
                      </div>
                    </div>
                    {ep.overview && (
                      <div style={{ fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.45 }}>
                        {ep.overview}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Cast & Crew */}
        {(enriched?.cast.length || detail.cast?.length) ? (
          <div>
            <h2 className="rail-title" style={{ marginBottom: 12 }}>
              Cast &amp; Crew
            </h2>
            <div className="rail-scroll">
              {enriched?.cast.length
                ? enriched.cast.map((c, idx) => (
                    <div key={idx} style={{ width: 120, flexShrink: 0 }}>
                      <div
                        style={{
                          width: 120,
                          height: 150,
                          borderRadius: 12,
                          overflow: "hidden",
                          background: "var(--bg-card)",
                          border: "1px solid var(--border)",
                          marginBottom: 6,
                        }}
                      >
                        {c.photo && (
                          <img src={c.photo} alt={c.name} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                        )}
                      </div>
                      <div style={{ fontSize: 13, fontWeight: 500 }}>{c.name}</div>
                      {c.character && <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>{c.character}</div>}
                    </div>
                  ))
                : detail.cast?.map((name) => (
                    <span key={name} className="badge-chip">
                      {name}
                    </span>
                  ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
};
