import React, { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Bookmark, Check, ListFilter, Play, Star } from "lucide-react";
import { extractFilmGlow } from "../services/ambientGlow";
import { fetchEnrichedMetadata, filterShownRatings } from "../services/metadata";
import { fetchMeta } from "../services/stremio";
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

  useEffect(() => {
    let cancelled = false;
    fetchMeta(addons, preview.type, preview.id).then((m) => {
      if (!cancelled && m) {
        setDetail(m);
        const firstSeason = m.videos?.find((v) => (v.season ?? 0) > 0)?.season ?? 1;
        setSelectedSeason(firstSeason);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [preview.id, preview.type, addons]);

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
      onPlay(detail, ep.id, `S${ep.season ?? 1}E${ep.episode ?? ep.number ?? 1} · ${ep.title || ep.name || ""}`);
    } else if (detail.videos && detail.videos.length > 0) {
      const first = detail.videos.find((v) => (v.season ?? 1) >= 1) || detail.videos[0];
      onPlay(detail, first.id, `S${first.season ?? 1}E${first.episode ?? 1}`);
    } else {
      onPlay(detail);
    }
  };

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
              {detail._progress ? "Resume" : "Play"}
            </button>
            <button
              className="btn-secondary"
              onClick={() => {
                const first = seasonEpisodes[0];
                onShowSources(detail, first?.id);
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
            <div className="rail-header" style={{ justifyContent: "flex-start", gap: 16 }}>
              <h2 className="rail-title">Episodes</h2>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {seasons.map((s) => (
                  <button
                    key={s}
                    className={`tab-btn ${selectedSeason === s ? "active" : ""}`}
                    style={{ padding: "5px 12px", fontSize: 12.5 }}
                    onClick={() => setSelectedSeason(s)}
                  >
                    {s === 0 ? "Specials" : `Season ${s}`}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))", gap: 14 }}>
              {seasonEpisodes.map((ep) => (
                <div
                  key={ep.id}
                  style={{
                    background: "var(--bg-card)",
                    border: "1px solid var(--border)",
                    borderRadius: 14,
                    padding: 14,
                    cursor: "pointer",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                  onClick={() => playTargetEpisode(ep)}
                >
                  {ep.thumbnail && (
                    <img
                      src={ep.thumbnail}
                      alt={ep.title || ep.name}
                      style={{ width: "100%", height: 150, objectFit: "cover", borderRadius: 8 }}
                    />
                  )}
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontWeight: 600, fontSize: 14 }}>
                      E{ep.episode ?? ep.number} · {ep.title || ep.name}
                    </span>
                    <button
                      className="btn-secondary"
                      style={{ padding: "4px 9px", fontSize: 11.5 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onShowSources(detail, ep.id, `S${ep.season ?? 1}E${ep.episode ?? ep.number}`);
                      }}
                    >
                      Sources
                    </button>
                  </div>
                  {ep.overview && (
                    <div style={{ fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.45 }}>
                      {ep.overview}
                    </div>
                  )}
                </div>
              ))}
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
