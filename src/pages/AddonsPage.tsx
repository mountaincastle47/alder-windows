import React, { useState } from "react";
import { ArrowDown, ArrowUp, ExternalLink, Plus, Trash2 } from "lucide-react";
import { fetchAddonManifest, setAddons } from "../services/stremio";
import type { Profile, StremioAddon } from "../services/types";

interface Props {
  profile: Profile;
  addons: StremioAddon[];
  onAddonsUpdated: (next: StremioAddon[]) => void;
}

export const AddonsPage: React.FC<Props> = ({ profile, addons, onAddonsUpdated }) => {
  const [urlInput, setUrlInput] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const persist = async (next: StremioAddon[]) => {
    onAddonsUpdated(next);
    if (profile.authKey) {
      await setAddons(profile.authKey, next);
    }
  };

  const handleInstall = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = urlInput.trim().replace(/^stremio:\/\//i, "https://");
    if (!raw) return;
    setError("");
    setBusy(true);
    try {
      const addon = await fetchAddonManifest(raw);
      const filtered = addons.filter((a) => a.transportUrl !== addon.transportUrl);
      await persist([...filtered, addon]);
      setUrlInput("");
    } catch (err: any) {
      setError(err.message || "Could not load addon manifest");
    } finally {
      setBusy(false);
    }
  };

  const move = async (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= addons.length) return;
    const copy = [...addons];
    [copy[idx], copy[target]] = [copy[target], copy[idx]];
    await persist(copy);
  };

  const remove = async (idx: number) => {
    const copy = addons.filter((_, i) => i !== idx);
    await persist(copy);
  };

  return (
    <div className="page-pad">
      <h1 className="page-heading">Addons</h1>
      <p style={{ color: "var(--text-muted)", marginTop: -10, marginBottom: 22, fontSize: 14 }}>
        Synced directly with your Stremio account. Reordering prioritizes which addon&apos;s streams and catalogs appear first.
      </p>

      <form onSubmit={handleInstall} style={{ display: "flex", gap: 10, maxWidth: 680, marginBottom: 22 }}>
        <input
          className="input-field"
          style={{ flex: 1 }}
          placeholder="Paste addon manifest URL (https://.../manifest.json or stremio://...)"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
        />
        <button className="btn-primary" type="submit" disabled={busy}>
          <Plus size={16} /> {busy ? "Installing…" : "Install Addon"}
        </button>
      </form>
      {error && <div style={{ color: "#f87171", marginBottom: 14 }}>{error}</div>}

      <div style={{ display: "flex", flexDirection: "column", gap: 10, maxWidth: 880 }}>
        {addons.map((a, idx) => {
          const configurable = a.manifest.behaviorHints?.configurable;
          const configUrl = a.transportUrl.replace(/\/manifest\.json$/i, "/configure");
          return (
            <div
              key={a.transportUrl}
              className="settings-section"
              style={{ marginBottom: 0, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16 }}
            >
              <div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>
                  {a.manifest.name}{" "}
                  <span style={{ fontSize: 12, color: "var(--text-dim)" }}>v{a.manifest.version || "1.0"}</span>
                </div>
                {a.manifest.description && (
                  <div style={{ fontSize: 12.5, color: "var(--text-muted)", marginTop: 2 }}>
                    {a.manifest.description}
                  </div>
                )}
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                {configurable && (
                  <a
                    href={configUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn-secondary"
                    style={{ padding: "6px 12px", fontSize: 12.5, textDecoration: "none" }}
                  >
                    <ExternalLink size={13} /> Configure
                  </a>
                )}
                <button className="nav-btn" title="Move Up" onClick={() => move(idx, -1)}>
                  <ArrowUp size={16} />
                </button>
                <button className="nav-btn" title="Move Down" onClick={() => move(idx, 1)}>
                  <ArrowDown size={16} />
                </button>
                {!a.flags?.protected && (
                  <button className="nav-btn" title="Uninstall" onClick={() => remove(idx)}>
                    <Trash2 size={16} />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
