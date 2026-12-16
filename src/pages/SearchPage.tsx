import React, { useState } from "react";
import { Search as SearchIcon } from "lucide-react";
import { PosterCard } from "../components/PosterCard";
import { addRecentSearch, getRecentSearches } from "../services/profiles";
import { fetchCatalog } from "../services/stremio";
import type { MetaPreview, StremioAddon } from "../services/types";

interface Props {
  profileId: string;
  addons: StremioAddon[];
  hideRatings?: boolean;
  onOpenDetails: (item: MetaPreview) => void;
  onPlayNow: (item: MetaPreview) => void;
}

export const SearchPage: React.FC<Props> = ({
  profileId,
  addons,
  hideRatings,
  onOpenDetails,
  onPlayNow,
}) => {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MetaPreview[]>([]);
  const [loading, setLoading] = useState(false);
  const [recent, setRecent] = useState<string[]>(() => getRecentSearches(profileId));

  const runSearch = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    setLoading(true);
    setRecent(addRecentSearch(profileId, trimmed));
    try {
      const searchable = addons.flatMap((addon) =>
        (addon.manifest.catalogs || [])
          .filter((c) => c.extra?.some((e) => e.name === "search"))
          .map((c) => ({ addon, catalog: c }))
      );

      // Fallback to Cinemeta movie/series search if no explicit search catalog declared
      const targets =
        searchable.length > 0
          ? searchable
          : addons
              .filter((a) => a.manifest.id === "com.linvo.cinemeta")
              .flatMap((addon) => [
                { addon, catalog: { type: "movie", id: "top" } },
                { addon, catalog: { type: "series", id: "top" } },
              ]);

      const settled = await Promise.allSettled(
        targets.map(({ addon, catalog }) =>
          fetchCatalog(addon, catalog.type, catalog.id, { search: trimmed })
        )
      );

      const seen = new Set<string>();
      const merged: MetaPreview[] = [];
      for (const r of settled) {
        if (r.status === "fulfilled") {
          for (const item of r.value) {
            if (!seen.has(item.id)) {
              seen.add(item.id);
              merged.push(item);
            }
          }
        }
      }
      setResults(merged);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="page-pad">
      <h1 className="page-heading">Search</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          runSearch(query);
        }}
        style={{ display: "flex", gap: 10, maxWidth: 640, marginBottom: 18 }}
      >
        <div style={{ position: "relative", flex: 1 }}>
          <SearchIcon
            size={18}
            style={{ position: "absolute", left: 14, top: "50%", transform: "translateY(-50%)", opacity: 0.5 }}
          />
          <input
            className="input-field"
            style={{ width: "100%", paddingLeft: 42, fontSize: 15 }}
            placeholder="Search films, series, anime across all addons…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
          />
        </div>
        <button className="btn-primary" type="submit" disabled={loading}>
          {loading ? "Searching…" : "Search"}
        </button>
      </form>

      {recent.length > 0 && results.length === 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 24 }}>
          {recent.map((r) => (
            <button
              key={r}
              className="tab-btn"
              onClick={() => {
                setQuery(r);
                runSearch(r);
              }}
            >
              {r}
            </button>
          ))}
        </div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 20 }}>
        {results.map((item) => (
          <PosterCard
            key={item.id}
            item={item}
            hideRatings={hideRatings}
            onOpen={onOpenDetails}
            onPlay={onPlayNow}
          />
        ))}
      </div>
    </div>
  );
};
