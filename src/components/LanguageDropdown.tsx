import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp } from "lucide-react";
import {
  formatLangPrefsLabel,
  parseLangPrefs,
  serializeLangPrefs,
  WORLD_LANGUAGES,
} from "../services/languages";

interface Props {
  value: string;
  onChange: (serializedCsv: string) => void;
}

export const LanguageDropdown: React.FC<Props> = ({ value, onChange }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  const selectedCodes = useMemo(() => parseLangPrefs(value), [value]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? WORLD_LANGUAGES.filter(
          (l) =>
            l.name.toLowerCase().includes(q) ||
            l.code.toLowerCase().includes(q) ||
            l.iso3.toLowerCase().includes(q)
        )
      : WORLD_LANGUAGES;
    return [...list].sort((a, b) => {
      const ia = selectedCodes.indexOf(a.code);
      const ib = selectedCodes.indexOf(b.code);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.name.localeCompare(b.name);
    });
  }, [query, selectedCodes]);

  const toggleCode = (code: string) => {
    if (selectedCodes.includes(code)) {
      if (selectedCodes.length === 1) return;
      onChange(serializeLangPrefs(selectedCodes.filter((c) => c !== code)));
    } else {
      onChange(serializeLangPrefs([...selectedCodes, code]));
    }
  };

  const moveCode = (code: string, delta: -1 | 1) => {
    const idx = selectedCodes.indexOf(code);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= selectedCodes.length) return;
    const next = [...selectedCodes];
    [next[idx], next[target]] = [next[target], next[idx]];
    onChange(serializeLangPrefs(next));
  };

  return (
    <div ref={containerRef} style={{ position: "relative", minWidth: 250 }}>
      <button
        type="button"
        className="select-field"
        onClick={() => setOpen((o) => !o)}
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
          {formatLangPrefsLabel(value)}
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
              const selIdx = selectedCodes.indexOf(lang.code);
              const selected = selIdx !== -1;
              return (
                <div
                  key={lang.code}
                  onClick={() => toggleCode(lang.code)}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "8px 10px 8px 14px",
                    background: selected ? "rgba(88, 63, 148, 0.55)" : "transparent",
                    color: "#fff",
                    fontSize: 13.5,
                    fontWeight: selected ? 600 : 400,
                    cursor: "pointer",
                    textAlign: "left",
                    gap: 8,
                  }}
                >
                  <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    {selected && (
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          color: "rgba(255,255,255,0.75)",
                          minWidth: 18,
                        }}
                      >
                        #{selIdx + 1}
                      </span>
                    )}
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {lang.name}
                    </span>
                  </span>
                  {selected && (
                    <span style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                      <button
                        type="button"
                        aria-label={`Move ${lang.name} up`}
                        disabled={selIdx === 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          moveCode(lang.code, -1);
                        }}
                        style={{
                          background: "rgba(255,255,255,0.12)",
                          border: "none",
                          borderRadius: 6,
                          color: "#fff",
                          padding: 3,
                          cursor: selIdx === 0 ? "default" : "pointer",
                          opacity: selIdx === 0 ? 0.3 : 1,
                          display: "inline-flex",
                        }}
                      >
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${lang.name} down`}
                        disabled={selIdx === selectedCodes.length - 1}
                        onClick={(e) => {
                          e.stopPropagation();
                          moveCode(lang.code, 1);
                        }}
                        style={{
                          background: "rgba(255,255,255,0.12)",
                          border: "none",
                          borderRadius: 6,
                          color: "#fff",
                          padding: 3,
                          cursor: selIdx === selectedCodes.length - 1 ? "default" : "pointer",
                          opacity: selIdx === selectedCodes.length - 1 ? 0.3 : 1,
                          display: "inline-flex",
                        }}
                      >
                        <ArrowDown size={13} />
                      </button>
                      <span
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: "50%",
                          background: "#22c55e",
                          flexShrink: 0,
                          marginLeft: 2,
                        }}
                      />
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
