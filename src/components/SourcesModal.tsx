import React from "react";
import { Check, Play, X } from "lucide-react";
import type { RankedStream } from "../services/types";

interface Props {
  title: string;
  streams: RankedStream[];
  loading: boolean;
  onPick: (index: number) => void;
  onClose: () => void;
}

export const SourcesModal: React.FC<Props> = ({
  title,
  streams,
  loading,
  onPick,
  onClose,
}) => {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div>
            <h2 style={{ margin: 0, fontFamily: "var(--font-serif)", fontSize: 30, fontWeight: 400 }}>
              Sources — {title}
            </h2>
            <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--text-muted)" }}>
              Ranked by your stream preference. Direct/Debrid sources are prioritized before P2P.
            </p>
          </div>
          <button className="nav-btn" onClick={onClose}>
            <X size={20} />
          </button>
        </div>

        {loading ? (
          <div style={{ padding: "40px 0", textAlign: "center", color: "var(--text-muted)" }}>
            Searching your installed addons…
          </div>
        ) : streams.length === 0 ? (
          <div style={{ padding: "40px 0", textAlign: "center", color: "var(--text-muted)" }}>
            No playable streams found from your installed addons.
          </div>
        ) : (
          <table className="sources-table">
            <thead>
              <tr>
                <th>Quality</th>
                <th>Release</th>
                <th>Size</th>
                <th>Addon</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {streams.map((s, idx) => (
                <tr key={idx} className="source-row" onClick={() => onPick(idx)}>
                  <td>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                      <span className="badge-chip">{s.quality}</span>
                      {s.hdr && <span className="badge-chip">{s.hdr}</span>}
                      {s.audio && <span className="badge-chip">{s.audio}</span>}
                      {s.isP2P && <span className="badge-chip">P2P</span>}
                    </div>
                  </td>
                  <td style={{ maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis" }}>
                    <div style={{ fontWeight: 500 }}>{s.release}</div>
                    {s.isBestMatch && (
                      <span style={{ fontSize: 11, color: "#4ade80", display: "inline-flex", alignItems: "center", gap: 3 }}>
                        <Check size={12} /> Best Match
                      </span>
                    )}
                  </td>
                  <td style={{ whiteSpace: "nowrap" }}>{s.sizeLabel}</td>
                  <td style={{ color: "var(--text-muted)", whiteSpace: "nowrap" }}>{s.addonName}</td>
                  <td>
                    <Play size={16} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
