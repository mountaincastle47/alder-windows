import React, { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Info, ListFilter, Play, Sparkles, Star } from "lucide-react";
import { PosterCard } from "../components/PosterCard";
import { extractFilmGlow } from "../services/ambientGlow";
import type { MetaPreview } from "../services/types";

export interface CatalogRail {
  title: string;
  items: MetaPreview[];
}

interface Props {
  heading?: string;
  hero: MetaPreview | null;
  heroItems?: MetaPreview[];
  hideHero?: boolean;
  hideRatings?: boolean;
  posterRatings?: boolean;
  rpdbApiKey?: string;
  continueWatching: MetaPreview[];
  rails: CatalogRail[];
  loading: boolean;
  onOpenDetails: (item: MetaPreview) => void;
  onPlayNow: (item: MetaPreview) => void;
  onShowSources: (item: MetaPreview) => void;
  onRemoveContinue?: (item: MetaPreview) => void;
}

export const HomePage: React.FC<Props> = ({
  heading,
  hero,
  heroItems,
  hideHero,
  hideRatings,
  posterRatings,
  rpdbApiKey,
  continueWatching,
  rails,
  loading,
  onOpenDetails,
  onPlayNow,
  onShowSources,
  onRemoveContinue,
}) => {
  const slides = hideHero ? [] : heroItems && heroItems.length > 0 ? heroItems : hero ? [hero] : [];
  const [slideIdx, setSlideIdx] = useState(0);
  const [hoverHero, setHoverHero] = useState(false);
  const [glow, setGlow] = useState("rgba(107, 138, 255, 0.22)");

  const currentHero = slides[slideIdx % Math.max(slides.length, 1)] || null;

  useEffect(() => {
    setSlideIdx(0);
  }, [slides.length, heading]);

  useEffect(() => {
    if (slides.length <= 1 || hoverHero) return;
    const id = window.setInterval(() => {
      setSlideIdx((prev) => (prev + 1) % slides.length);
    }, 12_000);
    return () => window.clearInterval(id);
  }, [slides.length, hoverHero]);

  useEffect(() => {
    let cancelled = false;
    const art = currentHero?.background || currentHero?.poster;
    extractFilmGlow(art).then((g) => {
      if (!cancelled) setGlow(g);
    });
    return () => {
      cancelled = true;
    };
  }, [currentHero?.id]);

  return (
    <div style={{ "--glow": glow } as React.CSSProperties}>
      {currentHero ? (
        <section
          className="hero-stage"
          onMouseEnter={() => setHoverHero(true)}
          onMouseLeave={() => setHoverHero(false)}
        >
          {(currentHero.background || currentHero.poster) && (
            <img
              className="hero-backdrop"
              src={currentHero.background || currentHero.poster}
              alt={currentHero.name}
              decoding="async"
            />
          )}
          <div className="hero-glow" />
          <div className="hero-info">
            <div className="hero-kicker">
              <Sparkles size={13} />
              {heading || "Featured Tonight"}
            </div>
            <div className="hero-brand-slot">
              {currentHero.logo ? (
                <img className="hero-logo" src={currentHero.logo} alt={currentHero.name} decoding="async" />
              ) : (
                <h1 className="hero-title">{currentHero.name}</h1>
              )}
            </div>
            <div className="hero-meta">
              {currentHero.releaseInfo && <span>{currentHero.releaseInfo}</span>}
              {currentHero.runtime && <span>· {currentHero.runtime}</span>}
              {!hideRatings && currentHero.imdbRating && (
                <span className="rating-pill">
                  <Star size={12} fill="#fbbf24" color="#fbbf24" /> IMDb {currentHero.imdbRating}
                </span>
              )}
              {currentHero.genres?.slice(0, 3).map((g) => (
                <span key={g} className="badge-chip">
                  {g}
                </span>
              ))}
            </div>
            <p className="hero-desc">{currentHero.description || "\u00A0"}</p>
            <div className="btn-row">
              <button className="btn-primary" onClick={() => onPlayNow(currentHero)}>
                <Play size={16} fill="currentColor" />
                {currentHero._progress ? "Resume" : "Play"}
              </button>
              <button className="btn-secondary" onClick={() => onShowSources(currentHero)}>
                <ListFilter size={16} /> Sources
              </button>
              <button className="btn-secondary" onClick={() => onOpenDetails(currentHero)}>
                <Info size={16} /> Details
              </button>
            </div>
          </div>

          {slides.length > 1 && (
            <div
              style={{
                position: "absolute",
                right: 48,
                bottom: 42,
                zIndex: 5,
                display: "flex",
                alignItems: "center",
                gap: 8,
              }}
            >
              <button
                className="nav-btn"
                style={{ width: 34, height: 34, background: "rgba(0,0,0,0.45)" }}
                onClick={() => setSlideIdx((prev) => (prev - 1 + slides.length) % slides.length)}
              >
                <ChevronLeft size={16} />
              </button>
              {slides.map((_, i) => (
                <button
                  key={i}
                  onClick={() => setSlideIdx(i)}
                  style={{
                    width: i === slideIdx % slides.length ? 20 : 7,
                    height: 7,
                    borderRadius: 999,
                    border: "none",
                    cursor: "pointer",
                    background:
                      i === slideIdx % slides.length ? "#f3f4f7" : "rgba(255,255,255,0.3)",
                    transition: "all 0.2s ease",
                  }}
                />
              ))}
              <button
                className="nav-btn"
                style={{ width: 34, height: 34, background: "rgba(0,0,0,0.45)" }}
                onClick={() => setSlideIdx((prev) => (prev + 1) % slides.length)}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}
        </section>
      ) : (
        <div style={{ padding: "36px 56px 12px" }}>
          <h1 className="page-heading">{heading || "Home"}</h1>
        </div>
      )}

      <div className="rails-container">
        {loading && rails.length === 0 && (
          <div style={{ color: "var(--text-muted)", padding: "24px 0" }}>
            Loading catalogs from your addons…
          </div>
        )}

        {continueWatching.length > 0 && (
          <div>
            <div className="rail-header">
              <h2 className="rail-title">Continue Watching</h2>
            </div>
            <div className="rail-scroll">
              {continueWatching.map((item) => (
                <PosterCard
                  key={`cw-${item.id}`}
                  item={item}
                  hideRatings={hideRatings}
                  posterRatings={posterRatings}
                  rpdbApiKey={rpdbApiKey}
                  onOpen={onOpenDetails}
                  onPlay={onPlayNow}
                  onRemoveContinue={onRemoveContinue}
                />
              ))}
            </div>
          </div>
        )}

        {rails.map((rail, idx) => (
          <div key={`${rail.title}-${idx}`}>
            <div className="rail-header">
              <h2 className="rail-title">{rail.title}</h2>
            </div>
            <div className="rail-scroll">
              {rail.items.map((item) => (
                <PosterCard
                  key={`${idx}-${item.id}`}
                  item={item}
                  hideRatings={hideRatings}
                  posterRatings={posterRatings}
                  rpdbApiKey={rpdbApiKey}
                  onOpen={onOpenDetails}
                  onPlay={onPlayNow}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
