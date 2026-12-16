import React, { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Lock, Pencil, Plus, QrCode, Shield, Sparkles, UserCheck } from "lucide-react";
import { verifyMdblistApiKey, verifyTmdbApiKey } from "../services/metadata";
import { desktopApi } from "../services/mpv";
import {
  createProfile,
  hashPin,
  MAX_PROFILES,
  PROFILE_COLORS,
  updateProfile,
  verifyPin,
} from "../services/profiles";
import { createLink, loginWithPassword, readLink } from "../services/stremio";
import type { Profile, StreamPreference } from "../services/types";

interface Props {
  profiles: Profile[];
  onSelect: (profile: Profile) => void;
  onProfilesChanged: () => void;
}

export const ProfilePicker: React.FC<Props> = ({
  profiles,
  onSelect,
  onProfilesChanged,
}) => {
  const [pinTarget, setPinTarget] = useState<Profile | null>(null);
  const [pinPurpose, setPinPurpose] = useState<"select" | "rename">("select");
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState("");

  const [renameTarget, setRenameTarget] = useState<Profile | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const [adding, setAdding] = useState(false);
  const [authMode, setAuthMode] = useState<"qr" | "email" | "guest">("qr");
  const [name, setName] = useState("");
  const [color, setColor] = useState(PROFILE_COLORS[profiles.length % PROFILE_COLORS.length]);
  const [pin, setPin] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [shareStreams, setShareStreams] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // QR / Code Link state
  const [linkCode, setLinkCode] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState("");

  // First-time setup wizard after creating first profile
  const [wizardProfile, setWizardProfile] = useState<Profile | null>(null);
  const [pref, setPref] = useState<StreamPreference>("best_picture");
  const [rtxVsr, setRtxVsr] = useState(true);
  const [oled, setOled] = useState(false);
  const [tmdbKey, setTmdbKey] = useState("");
  const [mdblistKey, setMdblistKey] = useState("");
  const [tmdbError, setTmdbError] = useState("");
  const [mdblistError, setMdblistError] = useState("");
  const [verifyingKeys, setVerifyingKeys] = useState(false);

  useEffect(() => {
    if (!adding || authMode !== "qr") return;
    let cancelled = false;
    let timer: number | undefined;

    (async () => {
      try {
        const res = await createLink();
        if (cancelled) return;
        setLinkCode(res.code);
        setLinkUrl(res.link);
        const qr = await QRCode.toDataURL(res.link, { width: 190, margin: 1 });
        if (!cancelled) setQrDataUrl(qr);

        timer = window.setInterval(async () => {
          try {
            const authKey = await readLink(res.code);
            if (authKey && !cancelled) {
              window.clearInterval(timer);
              const pinHash = pin.trim() ? await hashPin(pin.trim()) : undefined;
              const p = createProfile({
                name: name || "Living Room",
                authKey,
                color,
                pinHash,
                shareStreams,
              });
              onProfilesChanged();
              setAdding(false);
              if (!p.settings.firstRunDone) setWizardProfile(p);
              else onSelect(p);
            }
          } catch {
            // keep polling
          }
        }, 2500);
      } catch (e: any) {
        if (!cancelled) setError(e.message || "Could not start Stremio link");
      }
    })();

    return () => {
      cancelled = true;
      if (timer) window.clearInterval(timer);
    };
  }, [adding, authMode]);

  const handleTileClick = (p: Profile) => {
    if (p.pinHash) {
      setPinTarget(p);
      setPinPurpose("select");
      setPinInput("");
      setPinError("");
    } else {
      onSelect(p);
    }
  };

  const handleRenameClick = (p: Profile) => {
    if (p.pinHash) {
      setPinTarget(p);
      setPinPurpose("rename");
      setPinInput("");
      setPinError("");
    } else {
      setRenameTarget(p);
      setRenameValue(p.name);
    }
  };

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinTarget) return;
    const ok = await verifyPin(pinInput, pinTarget.pinHash);
    if (ok) {
      const target = pinTarget;
      const purpose = pinPurpose;
      setPinTarget(null);
      if (purpose === "rename") {
        setRenameTarget(target);
        setRenameValue(target.name);
      } else {
        onSelect(target);
      }
    } else {
      setPinError("Incorrect PIN");
    }
  };

  const handleRenameSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget) return;
    const trimmed = renameValue.trim();
    if (!trimmed) return;
    updateProfile({ ...renameTarget, name: trimmed });
    onProfilesChanged();
    setRenameTarget(null);
  };

  const handleCreateManual = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      let authKey = "";
      let userEmail: string | undefined;
      if (authMode === "email") {
        const res = await loginWithPassword(email.trim(), password);
        authKey = res.authKey;
        userEmail = res.email;
      }
      const pinHash = pin.trim() ? await hashPin(pin.trim()) : undefined;
      const p = createProfile({
        name: name || (authMode === "guest" ? "Guest" : "Alder"),
        authKey,
        email: userEmail,
        color,
        pinHash,
        shareStreams,
      });
      onProfilesChanged();
      setAdding(false);
      setWizardProfile(p);
    } catch (err: any) {
      setError(err.message || "Failed to create profile");
    } finally {
      setBusy(false);
    }
  };

  const finishWizard = async () => {
    if (!wizardProfile) return;
    const trimmedTmdb = tmdbKey.trim();
    const trimmedMdblist = mdblistKey.trim();
    setTmdbError("");
    setMdblistError("");

    if (trimmedTmdb || trimmedMdblist) {
      setVerifyingKeys(true);
      try {
        if (trimmedTmdb) {
          const res = await verifyTmdbApiKey(trimmedTmdb);
          if (!res.ok) {
            setTmdbError(res.error || "Invalid TMDB API key");
            return;
          }
        }
        if (trimmedMdblist) {
          const res = await verifyMdblistApiKey(trimmedMdblist);
          if (!res.ok) {
            setMdblistError(res.error || "Invalid MDBList API key");
            return;
          }
        }
      } finally {
        setVerifyingKeys(false);
      }
    }

    const updated: Profile = {
      ...wizardProfile,
      settings: {
        ...wizardProfile.settings,
        streamPreference: pref,
        rtxVsrEnabled: rtxVsr,
        oledMode: oled,
        tmdbApiKey: trimmedTmdb,
        mdblistApiKey: trimmedMdblist,
        firstRunDone: true,
      },
    };
    updateProfile(updated);
    desktopApi.setRtxVsrPersisted(rtxVsr);
    onProfilesChanged();
    setWizardProfile(null);
    onSelect(updated);
  };

  if (wizardProfile) {
    return (
      <div className="picker-screen">
        <div className="modal-card" style={{ maxWidth: 620 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
            <Sparkles size={20} />
            <span style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--text-muted)" }}>
              First-Time Setup
            </span>
          </div>
          <h2 className="page-heading" style={{ marginBottom: 6 }}>
            Welcome, {wizardProfile.name}
          </h2>
          <p style={{ color: "var(--text-muted)", fontSize: 14, marginTop: 0 }}>
            Tune how Alder picks streams, renders video on your GPU, and enriches metadata.
          </p>

          <div className="settings-section">
            <div className="setting-row">
              <div>
                <div style={{ fontWeight: 600 }}>Stream Preference</div>
                <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                  Used when pressing Play (Alder picks the best match automatically)
                </div>
              </div>
              <select
                className="select-field"
                value={pref}
                onChange={(e) => setPref(e.target.value as StreamPreference)}
              >
                <option value="best_picture">Best picture (4K / HDR / Atmos)</option>
                <option value="balanced">Balanced (1080p–4K, modest size)</option>
                <option value="fast_start">Fast start (Compact & instant)</option>
              </select>
            </div>

            <div className="setting-row">
              <div>
                <div style={{ fontWeight: 600 }}>NVIDIA RTX Video Super Resolution</div>
                <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                  Native D3D11 RTX VSR upscaling on RTX 30/40/50 GPUs (Shift+R)
                </div>
              </div>
              <input
                type="checkbox"
                checked={rtxVsr}
                onChange={(e) => setRtxVsr(e.target.checked)}
              />
            </div>

            <div className="setting-row">
              <div>
                <div style={{ fontWeight: 600 }}>OLED Pure Black Theme</div>
                <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                  True #000000 background for OLED monitors and TVs
                </div>
              </div>
              <input
                type="checkbox"
                checked={oled}
                onChange={(e) => setOled(e.target.checked)}
              />
            </div>

            <div className="setting-row">
              <div>
                <div style={{ fontWeight: 600 }}>TMDB API Key (Optional)</div>
                <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                  Enables cast photos, studios, networks, and localized titles
                </div>
                {tmdbError && (
                  <div style={{ fontSize: 12, color: "#f87171", marginTop: 4 }}>{tmdbError}</div>
                )}
              </div>
              <input
                className="input-field"
                placeholder="Optional TMDB v3 key"
                value={tmdbKey}
                onChange={(e) => {
                  setTmdbKey(e.target.value);
                  setTmdbError("");
                }}
              />
            </div>

            <div className="setting-row">
              <div>
                <div style={{ fontWeight: 600 }}>MDBList API Key (Optional)</div>
                <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                  Enables Letterboxd, Trakt, and Rotten Tomatoes ratings
                </div>
                {mdblistError && (
                  <div style={{ fontSize: 12, color: "#f87171", marginTop: 4 }}>{mdblistError}</div>
                )}
              </div>
              <input
                className="input-field"
                placeholder="Optional MDBList key"
                value={mdblistKey}
                onChange={(e) => {
                  setMdblistKey(e.target.value);
                  setMdblistError("");
                }}
              />
            </div>
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button className="btn-primary" onClick={finishWizard} disabled={verifyingKeys}>
              {verifyingKeys ? "Verifying keys…" : "Start Watching"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="picker-screen">
      <div style={{ fontFamily: "var(--font-serif)", fontSize: 22, opacity: 0.7, marginBottom: 8 }}>
        Alder
      </div>
      <h1 className="picker-title">Who&apos;s here tonight?</h1>
      <p style={{ color: "var(--text-muted)", margin: 0, fontSize: 14 }}>
        Each profile has its own Stremio account, watch history, and playback preferences.
      </p>

      <div className="profiles-grid">
        {profiles.map((p) => (
          <div key={p.id} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
            <button className="profile-tile" onClick={() => handleTileClick(p)}>
              <div className="profile-avatar-lg" style={{ background: p.color }}>
                {p.name.slice(0, 1).toUpperCase()}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 15, fontWeight: 500 }}>
                {p.pinHash && <Lock size={13} opacity={0.7} />}
                <span>{p.name}</span>
              </div>
            </button>
            <button
              type="button"
              onClick={() => handleRenameClick(p)}
              style={{
                background: "transparent",
                border: "none",
                color: "var(--text-dim)",
                fontSize: 12,
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
              }}
              title={`Rename ${p.name}`}
            >
              <Pencil size={11} /> Rename
            </button>
          </div>
        ))}

        {profiles.length < MAX_PROFILES && (
          <button
            className="profile-tile"
            onClick={() => {
              setAdding(true);
              setError("");
            }}
          >
            <div
              className="profile-avatar-lg"
              style={{
                background: "rgba(255,255,255,0.06)",
                color: "#fff",
                border: "1px dashed var(--border-strong)",
              }}
            >
              <Plus size={32} />
            </div>
            <span style={{ fontSize: 15, color: "var(--text-muted)" }}>Add Profile</span>
          </button>
        )}
      </div>

      {renameTarget && (
        <div className="modal-backdrop" onClick={() => setRenameTarget(null)}>
          <form className="modal-card" style={{ maxWidth: 380 }} onClick={(e) => e.stopPropagation()} onSubmit={handleRenameSubmit}>
            <h3 style={{ marginTop: 0, display: "flex", alignItems: "center", gap: 8 }}>
              <Pencil size={17} /> Rename {renameTarget.name}
            </h3>
            <input
              className="input-field"
              autoFocus
              required
              placeholder="New profile name"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              style={{ width: "100%", marginBottom: 14 }}
            />
            <div className="btn-row" style={{ justifyContent: "flex-end" }}>
              <button type="button" className="btn-secondary" onClick={() => setRenameTarget(null)}>
                Cancel
              </button>
              <button type="submit" className="btn-primary">
                Save Name
              </button>
            </div>
          </form>
        </div>
      )}

      {pinTarget && (
        <div className="modal-backdrop" onClick={() => setPinTarget(null)}>
          <form className="modal-card" style={{ maxWidth: 380 }} onClick={(e) => e.stopPropagation()} onSubmit={handlePinSubmit}>
            <h3 style={{ marginTop: 0, display: "flex", alignItems: "center", gap: 8 }}>
              <Shield size={18} /> Enter PIN for {pinTarget.name}
            </h3>
            <input
              className="input-field"
              type="password"
              autoFocus
              placeholder="PIN"
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value)}
              style={{ width: "100%", marginBottom: 10 }}
            />
            {pinError && <div style={{ color: "#f87171", fontSize: 13, marginBottom: 10 }}>{pinError}</div>}
            <div className="btn-row" style={{ justifyContent: "flex-end" }}>
              <button type="button" className="btn-secondary" onClick={() => setPinTarget(null)}>
                Cancel
              </button>
              <button type="submit" className="btn-primary">
                Unlock
              </button>
            </div>
          </form>
        </div>
      )}

      {adding && (
        <div className="modal-backdrop" onClick={() => setAdding(false)}>
          <div className="modal-card" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <h2 style={{ marginTop: 0, fontFamily: "var(--font-serif)", fontSize: 32, fontWeight: 400 }}>
              Add Profile
            </h2>

            <div className="settings-tabs">
              <button
                className={`tab-btn ${authMode === "qr" ? "active" : ""}`}
                onClick={() => setAuthMode("qr")}
              >
                <QrCode size={14} style={{ marginRight: 6, verticalAlign: "middle" }} />
                Stremio Code / QR
              </button>
              <button
                className={`tab-btn ${authMode === "email" ? "active" : ""}`}
                onClick={() => setAuthMode("email")}
              >
                Email &amp; Password
              </button>
              <button
                className={`tab-btn ${authMode === "guest" ? "active" : ""}`}
                onClick={() => setAuthMode("guest")}
              >
                <UserCheck size={14} style={{ marginRight: 6, verticalAlign: "middle" }} />
                Local / Guest
              </button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 14 }}>
              <div>
                <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 4 }}>Profile Name</div>
                <input
                  className="input-field"
                  style={{ width: "100%" }}
                  placeholder="e.g. Living Room"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div>
                <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 4 }}>Optional PIN</div>
                <input
                  className="input-field"
                  style={{ width: "100%" }}
                  type="password"
                  placeholder="Leave blank for no PIN"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                />
              </div>
            </div>

            <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 16 }}>
              <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Color:</span>
              {PROFILE_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: "50%",
                    background: c,
                    border: color === c ? "2px solid #fff" : "2px solid transparent",
                    cursor: "pointer",
                  }}
                />
              ))}
              <label style={{ marginLeft: "auto", fontSize: 12.5, color: "var(--text-muted)", display: "flex", alignItems: "center", gap: 6 }}>
                <input
                  type="checkbox"
                  checked={shareStreams}
                  onChange={(e) => setShareStreams(e.target.checked)}
                />
                Share addons with family profiles
              </label>
            </div>

            {authMode === "qr" ? (
              <div style={{ display: "flex", gap: 20, alignItems: "center", background: "rgba(255,255,255,0.04)", padding: 16, borderRadius: 14 }}>
                {qrDataUrl && (
                  <img
                    src={qrDataUrl}
                    alt="Stremio QR"
                    style={{ width: 140, height: 140, borderRadius: 10, background: "#fff" }}
                  />
                )}
                <div>
                  <div style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 6 }}>
                    Scan with your phone or open{" "}
                    <a href={linkUrl} target="_blank" rel="noreferrer" style={{ color: "var(--accent-blue)" }}>
                      link.stremio.com
                    </a>{" "}
                    and enter:
                  </div>
                  <div style={{ fontSize: 28, fontWeight: 700, letterSpacing: "0.14em", marginBottom: 8 }}>
                    {linkCode || "······"}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-dim)" }}>
                    Waiting for approval… Alder never sees your password.
                  </div>
                </div>
              </div>
            ) : (
              <form onSubmit={handleCreateManual}>
                {authMode === "email" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 14 }}>
                    <input
                      className="input-field"
                      type="email"
                      required
                      placeholder="Stremio Email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                    <input
                      className="input-field"
                      type="password"
                      required
                      placeholder="Stremio Password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </div>
                )}
                {error && <div style={{ color: "#f87171", fontSize: 13, marginBottom: 10 }}>{error}</div>}
                <div className="btn-row" style={{ justifyContent: "flex-end" }}>
                  <button type="button" className="btn-secondary" onClick={() => setAdding(false)}>
                    Cancel
                  </button>
                  <button type="submit" className="btn-primary" disabled={busy}>
                    {busy ? "Signing in…" : authMode === "guest" ? "Continue as Guest" : "Sign In"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
