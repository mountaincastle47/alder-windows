import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import {
  findMetadataLanguage,
  formatMetadataLanguageLabel,
  METADATA_LANGUAGES,
} from "../services/languages";

interface Props {
  value: string;
  onChange: (tag: string) => void;
}

export const MetadataLanguageDropdown: React.FC<Props> = ({ value, onChange }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  const selected = useMemo(() => findMetadataLanguage(value), [value]);
  const selectedTag = selected?.tag || value.trim() || "en-US";

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? METADATA_LANGUAGES.filter(
          (l) =>
            l.name.toLowerCase().includes(q) ||
            l.tag.toLowerCase().includes(q) ||
            l.aliases.some((a) => a.toLowerCase().includes(q))
        )
      : METADATA_LANGUAGES;
    return [...list].sort((a, b) => {
      if (a.tag.toLowerCase() === selectedTag.toLowerCase()) return -1;
      if (b.tag.toLowerCase() === selectedTag.toLowerCase()) return 1;
      return a.name.localeCompare(b.name);
    });
  }, [query, selectedTag]);

  return (
    <div ref={containerRef} style={{ position: "relative", minWidth: 250 }}>
      <button
        type="button"
        className="select-field"
        onClick={() => {
          setQuery("");
          setOpen((o) => !o);
        }}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          textAlign: "left",
          cursor: "pointer",
          borderRadius: 20,
          padding: "8px 16px",
        }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {formatMetadataLanguageLabel(value)}
        </span>
        {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
      </button>

      {open && (
        <div
          style={{
            position: "absolute",
            right: 0,
            top: "calc(100% + 6px)",
            width: 280,
            background: "#0d0d10",
            border: "1px solid var(--border-strong)",
            borderRadius: 12,
            boxShadow: "0 16px 40px rgba(0,0,0,0.75)",
            zIndex: 60,
            overflow: "hidden",
          }}
        >
          <div style={{ padding: 8, borderBottom: "1px solid var(--border-subtle)" }}>
            <input
              className="input-field"
              style={{ width: "100%", padding: "6px 10px", fontSize: 12.5 }}
              placeholder="Search language…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoFocus
            />
          </div>
          <div style={{ maxHeight: 280, overflowY: "auto" }}>
            {filtered.map((lang) => {
              const isSelected = lang.tag.toLowerCase() === selectedTag.toLowerCase();
              return (
                <button
                  key={lang.tag}
                  type="button"
                  onClick={() => {
                    onChange(lang.tag);
                    setOpen(false);
                    setQuery("");
                  }}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "8px 12px 8px 14px",
                    background: isSelected ? "rgba(88, 63, 148, 0.55)" : "transparent",
                    border: "none",
                    color: "#fff",
                    fontSize: 13.5,
                    fontWeight: isSelected ? 600 : 400,
                    cursor: "pointer",
                    textAlign: "left",
                    gap: 8,
                  }}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {lang.name}
                  </span>
                  <span style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    <span style={{ fontSize: 11.5, color: "rgba(255,255,255,0.55)" }}>{lang.tag}</span>
                    {isSelected && (
                      <span
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: "50%",
                          background: "#22c55e",
                          flexShrink: 0,
                        }}
                      />
                    )}
                  </span>
                </button>
              );
            })}
            {filtered.length === 0 && (
              <div style={{ padding: "12px 14px", fontSize: 12.5, color: "var(--text-muted)" }}>
                No matching language
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
