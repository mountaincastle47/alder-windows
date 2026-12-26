import React, { useEffect, useMemo, useState } from "react";
import { PosterCard } from "../components/PosterCard";
import { fetchCatalog } from "../services/stremio";
import type { MetaPreview, StremioAddon } from "../services/types";

interface Props {
  addons: StremioAddon[];
  hideRatings?: boolean;
  posterRatings?: boolean;
  rpdbApiKey?: string;
  onOpenDetails: (item: MetaPreview) => void;
  onPlayNow: (item: MetaPreview) => void;
}

const DEFAULT_GENRES = [
  "Action",
  "Adventure",
  "Animation",
  "Comedy",
  "Crime",
  "Documentary",
  "Drama",
  "Fantasy",
  "Horror",
  "Mystery",
  "Romance",
  "Sci-Fi",
  "Thriller",
];

export const DiscoverPage: React.FC<Props> = ({
  addons,
  hideRatings,
  posterRatings,
  rpdbApiKey,
  onOpenDetails,
  onPlayNow,
}) => {
  const [mediaType, setMediaType] = useState<"movie" | "series">("movie");
  const [selectedKey, setSelectedKey] = useState<string>("");
  const [genre, setGenre] = useState<string>("All");
  const [items, setItems] = useState<MetaPreview[]>([]);
  const [skip, setSkip] = useState(0);
  const [loading, setLoading] = useState(false);

  const catalogs = useMemo(() => {
    const out: Array<{
      key: string;
      label: string;
      addon: StremioAddon;
      id: string;
      type: string;
      genres: string[];
    }> = [];
    for (const addon of addons) {
      for (const c of addon.manifest.catalogs || []) {
        if (c.type !== mediaType) continue;
        const genreExtra = c.extra?.find((e) => e.name === "genre");
        out.push({
          key: `${addon.transportUrl}::${c.type}::${c.id}`,
          label: `${c.name || c.id} (${addon.manifest.name})`,
          addon,
          id: c.id,
          type: c.type,
          genres: genreExtra?.options?.length ? genreExtra.options : DEFAULT_GENRES,
        });
      }
    }
    return out;
  }, [addons, mediaType]);

  const activeCatalog = useMemo(() => {
    return catalogs.find((c) => c.key === selectedKey) || catalogs[0] || null;
  }, [catalogs, selectedKey]);

  useEffect(() => {
    if (catalogs.length > 0 && !catalogs.some((c) => c.key === selectedKey)) {
      setSelectedKey(catalogs[0].key);
      setGenre("All");
    }
  }, [catalogs, selectedKey]);

  const loadPage = async (reset: boolean) => {
    if (!activeCatalog) return;
    const nextSkip = reset ? 0 : skip;
    setLoading(true);
    try {
      const extra: Record<string, string> = {};
      if (genre !== "All") extra.genre = genre;
      if (nextSkip > 0) extra.skip = String(nextSkip);
      const fetched = await fetchCatalog(
        activeCatalog.addon,
        activeCatalog.type,
        activeCatalog.id,
        extra
      );
      setItems((prev) => (reset ? fetched : [...prev, ...fetched]));
      setSkip(nextSkip + fetched.length);
    } catch {
      if (reset) setItems([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPage(true);
  }, [activeCatalog?.key, genre]);

  return (
    <div className="page-pad">
      <h1 className="page-heading">Discover</h1>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", marginBottom: 28 }}>
        <div className="settings-tabs" style={{ marginBottom: 0 }}>
          <button
            className={`tab-btn ${mediaType === "movie" ? "active" : ""}`}
            onClick={() => {
              setMediaType("movie");
              setGenre("All");
            }}
          >
            Films
          </button>
          <button
            className={`tab-btn ${mediaType === "series" ? "active" : ""}`}
            onClick={() => {
              setMediaType("series");
              setGenre("All");
            }}
          >
            Series
          </button>
        </div>

        {catalogs.length > 0 && (
          <select
            className="select-field"
            value={activeCatalog?.key || ""}
            onChange={(e) => {
              setSelectedKey(e.target.value);
              setGenre("All");
            }}
          >
            {catalogs.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </select>
        )}

        <select
          className="select-field"
          value={genre}
          onChange={(e) => setGenre(e.target.value)}
        >
          <option value="All">Genre: All</option>
          {(activeCatalog?.genres || DEFAULT_GENRES).map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </select>
      </div>

      {loading && items.length === 0 ? (
        <div style={{ color: "var(--text-muted)", padding: "40px 0" }}>
          Loading catalog…
        </div>
      ) : items.length === 0 ? (
        <div style={{ color: "var(--text-muted)", padding: "40px 0" }}>
          No items found for this filter.
        </div>
      ) : (
        <>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 20 }}>
            {items.map((item, i) => (
              <PosterCard
                key={`${item.id}-${i}`}
                item={item}
                hideRatings={hideRatings}
                posterRatings={posterRatings}
                rpdbApiKey={rpdbApiKey}
                onOpen={onOpenDetails}
                onPlay={onPlayNow}
              />
            ))}
          </div>

          <div style={{ marginTop: 32, display: "flex", justifyContent: "center" }}>
            <button
              className="btn-secondary"
              disabled={loading}
              onClick={() => loadPage(false)}
            >
              {loading ? "Loading…" : "Load More"}
            </button>
          </div>
        </>
      )}
    </div>
  );
};
