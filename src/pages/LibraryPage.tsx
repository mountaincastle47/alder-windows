import React, { useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { PosterCard } from "../components/PosterCard";
import type { MetaPreview } from "../services/types";

interface Props {
  items: MetaPreview[];
  hideRatings?: boolean;
  posterRatings?: boolean;
  rpdbApiKey?: string;
  onOpenDetails: (item: MetaPreview) => void;
  onPlayNow: (item: MetaPreview) => void;
}

export const LibraryPage: React.FC<Props> = ({ items, hideRatings, posterRatings, rpdbApiKey, onOpenDetails, onPlayNow }) => {
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | "movie" | "series">("all");
  const [genreFilter, setGenreFilter] = useState<string>("All");
  const [decadeFilter, setDecadeFilter] = useState<string>("All");

  const genres = useMemo(() => {
    const s = new Set<string>();
    items.forEach((it) => it.genres?.forEach((g) => s.add(g)));
    return ["All", ...Array.from(s).sort()];
  }, [items]);

  const decades = useMemo(() => {
    const s = new Set<string>();
    items.forEach((it) => {
      const m = (it.releaseInfo || String(it.year || "")).match(/\d{4}/);
      if (m) {
        const dec = `${Math.floor(parseInt(m[0], 10) / 10) * 10}s`;
        s.add(dec);
      }
    });
    return ["All", ...Array.from(s).sort().reverse()];
  }, [items]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((it) => {
      if (typeFilter !== "all" && it.type !== typeFilter) return false;
      if (genreFilter !== "All" && !it.genres?.includes(genreFilter)) return false;
      if (decadeFilter !== "All") {
        const m = (it.releaseInfo || String(it.year || "")).match(/\d{4}/);
        if (!m) return false;
        const dec = `${Math.floor(parseInt(m[0], 10) / 10) * 10}s`;
        if (dec !== decadeFilter) return false;
      }
      if (q) {
        const hay = [it.name, it.releaseInfo || "", String(it.year || ""), ...(it.genres || [])]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, query, typeFilter, genreFilter, decadeFilter]);

  return (
    <div className="page-pad">
      <h1 className="page-heading">My Alder</h1>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", marginBottom: 28 }}>
        <div style={{ position: "relative", minWidth: 240 }}>
          <Search
            size={15}
            style={{ position: "absolute", left: 11, top: "50%", transform: "translateY(-50%)", opacity: 0.55 }}
          />
          <input
            className="input-field"
            style={{ width: "100%", paddingLeft: 32, paddingRight: 28, fontSize: 13.5 }}
            placeholder="Search My Alder…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              title="Clear search"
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

        <div className="settings-tabs" style={{ marginBottom: 0 }}>
          {(["all", "movie", "series"] as const).map((t) => (
            <button
              key={t}
              className={`tab-btn ${typeFilter === t ? "active" : ""}`}
              onClick={() => setTypeFilter(t)}
            >
              {t === "all" ? "All" : t === "movie" ? "Films" : "Series"}
            </button>
          ))}
        </div>

        <select
          className="select-field"
          value={genreFilter}
          onChange={(e) => setGenreFilter(e.target.value)}
        >
          {genres.map((g) => (
            <option key={g} value={g}>
              Genre: {g}
            </option>
          ))}
        </select>

        <select
          className="select-field"
          value={decadeFilter}
          onChange={(e) => setDecadeFilter(e.target.value)}
        >
          {decades.map((d) => (
            <option key={d} value={d}>
              Decade: {d}
            </option>
          ))}
        </select>
      </div>

      {filtered.length === 0 ? (
        <div style={{ color: "var(--text-muted)", padding: "40px 0" }}>
          Nothing saved matching these filters yet.
        </div>
      ) : (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 20 }}>
          {filtered.map((item) => (
            <PosterCard
              key={item.id}
              item={item}
              hideRatings={hideRatings}
              posterRatings={posterRatings}
              rpdbApiKey={rpdbApiKey}
              onOpen={onOpenDetails}
              onPlay={onPlayNow}
            />
          ))}
        </div>
      )}
    </div>
  );
};
