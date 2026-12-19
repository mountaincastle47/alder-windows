import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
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
              const selected = selectedCodes.includes(lang.code);
              return (
                <button
                  key={lang.code}
                  type="button"
                  onClick={() => toggleCode(lang.code)}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "10px 14px",
                    border: "none",
                    background: selected ? "rgba(88, 63, 148, 0.55)" : "transparent",
                    color: "#fff",
                    fontSize: 13.5,
                    fontWeight: selected ? 600 : 400,
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                >
                  <span>{lang.name}</span>
                  {selected && (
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
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
