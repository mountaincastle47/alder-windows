import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Play, Star, X } from "lucide-react";
import { resolvePosterWithRatings } from "../services/metadata";
import type { MetaPreview } from "../services/types";

interface Props {
  item: MetaPreview;
  hideRatings?: boolean;
  posterRatings?: boolean;
  rpdbApiKey?: string;
  onOpen: (item: MetaPreview) => void;
  onPlay: (item: MetaPreview) => void;
  onRemoveContinue?: (item: MetaPreview) => void;
}

export const PosterCard: React.FC<Props> = React.memo(({ item, hideRatings, posterRatings, rpdbApiKey, onOpen, onPlay, onRemoveContinue }) => {
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const { src: primaryPoster, fallback: fallbackPoster } = resolvePosterWithRatings(item, {
    enabled: !hideRatings && posterRatings !== false,
    apiKey: rpdbApiKey,
  });
  const [useFallback, setUseFallback] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const activePoster = useFallback ? fallbackPoster : primaryPoster;

  useEffect(() => {
    setUseFallback(false);
    setImgFailed(false);
  }, [primaryPoster, fallbackPoster]);
  const progressPct =
    item._progress && item._progress.duration > 0
      ? Math.min(100, Math.round((item._progress.timeOffset / item._progress.duration) * 100))
      : 0;

  // Dismiss hover metadata popup immediately whenever the user scrolls any container
  useEffect(() => {
    if (!hoverPos) return;
    const hide = () => setHoverPos(null);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("wheel", hide, { passive: true });
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("wheel", hide);
    };
  }, [hoverPos]);

  return (
    <div
      className="poster-card"
      onClick={() => onOpen(item)}
      onMouseEnter={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const x = rect.right + 324 > window.innerWidth ? Math.max(16, rect.left - 322) : rect.right + 12;
        const y = Math.min(window.innerHeight - 230, Math.max(16, rect.top));
        setHoverPos({ x, y });
      }}
      onMouseLeave={() => setHoverPos(null)}
    >
      <div className="poster-img-wrap">
        {activePoster && !imgFailed ? (
          <img
            src={activePoster}
            alt={item.name}
            loading="lazy"
            decoding="async"
            onError={() => {
              if (!useFallback && fallbackPoster && fallbackPoster !== activePoster) {
                setUseFallback(true);
              } else {
                setImgFailed(true);
              }
            }}
          />
        ) : (
          <div style={{ padding: 14, fontSize: 13, color: "var(--text-muted)" }}>{item.name}</div>
        )}
        {onRemoveContinue && (
          <button
            type="button"
            className="poster-remove-btn"
            aria-label="Remove from Continue Watching"
            data-tooltip="Remove from Continue Watching"
            onClick={(e) => {
              e.stopPropagation();
              onRemoveContinue(item);
            }}
          >
            <X size={14} />
          </button>
        )}
        <button
          className="poster-play-badge"
          title="Press Play"
          onClick={(e) => {
            e.stopPropagation();
            onPlay(item);
          }}
        >
          <Play size={16} fill="currentColor" />
        </button>
        {progressPct > 0 && (
          <div className="poster-progress">
            <div className="poster-progress-bar" style={{ width: `${progressPct}%` }} />
          </div>
        )}
      </div>
      <div className="poster-title">{item.name}</div>
      <div className="poster-sub">
        {item._progress?.season !== undefined && item._progress?.episode !== undefined
          ? `S${item._progress.season} · E${item._progress.episode}${progressPct > 0 ? ` · ${progressPct}%` : ""}`
          : item.releaseInfo || item.year || item.type}
        {!hideRatings && item.imdbRating ? ` · ★ ${item.imdbRating}` : ""}
      </div>

      {hoverPos &&
        (item.description || (!hideRatings && item.imdbRating)) &&
        createPortal(
          <div className="kai-hover-popup" style={{ left: hoverPos.x, top: hoverPos.y }}>
            <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 4 }}>{item.name}</div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12, color: "var(--text-muted)", marginBottom: 8 }}>
              {item.releaseInfo && <span>{item.releaseInfo}</span>}
              {!hideRatings && item.imdbRating && (
                <span className="rating-pill">
                  <Star size={11} fill="#fbbf24" color="#fbbf24" /> {item.imdbRating}
                </span>
              )}
              {item.genres?.slice(0, 2).map((g) => (
                <span key={g} className="badge-chip">
                  {g}
                </span>
              ))}
            </div>
            {item.description && (
              <div
                style={{
                  fontSize: 12.5,
                  lineHeight: 1.45,
                  color: "rgba(243,244,247,0.78)",
                  display: "-webkit-box",
                  WebkitLineClamp: 4,
                  WebkitBoxOrient: "vertical",
                  overflow: "hidden",
                }}
              >
                {item.description}
              </div>
            )}
          </div>,
          document.body
        )}
    </div>
  );
});
