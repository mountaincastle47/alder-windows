import React from "react";
import {
  Bookmark,
  CalendarDays,
  Compass,
  FolderOpen,
  Home,
  Maximize2,
  Minimize2,
  Puzzle,
  Search,
  Settings,
} from "lucide-react";
import type { Profile } from "../services/types";

export type NavTab =
  | "home"
  | "discover"
  | "anime"
  | "library"
  | "search"
  | "addons"
  | "settings";

interface Props {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  profile: Profile;
  onSwitchProfile: () => void;
  onOpenLocalFile: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  autoHide: boolean;
}

export const NavRail: React.FC<Props> = ({
  activeTab,
  onSelectTab,
  profile,
  onSwitchProfile,
  onOpenLocalFile,
  isFullscreen,
  onToggleFullscreen,
  autoHide,
}) => {
  const items: Array<{ id: NavTab; label: string; icon: React.ReactNode }> = [
    { id: "home", label: "Home", icon: <Home size={20} /> },
    { id: "discover", label: "Discover", icon: <Compass size={20} /> },
    { id: "anime", label: "Anime Schedule", icon: <CalendarDays size={20} /> },
    { id: "library", label: "My Alder", icon: <Bookmark size={20} /> },
    { id: "search", label: "Search", icon: <Search size={20} /> },
    { id: "addons", label: "Addons", icon: <Puzzle size={20} /> },
    { id: "settings", label: "Settings", icon: <Settings size={20} /> },
  ];

  return (
    <aside className={`nav-rail ${autoHide ? "auto-hide" : ""}`}>
      <div className="nav-logo" title="Alder for Windows">
        A
      </div>
      {items.map((it) => (
        <button
          key={it.id}
          className={`nav-btn ${activeTab === it.id ? "active" : ""}`}
          title={it.label}
          onClick={() => onSelectTab(it.id)}
        >
          {it.icon}
        </button>
      ))}
      <div className="nav-spacer" />
      <button
        className="nav-btn"
        title="Open Local Video / Torrent"
        onClick={onOpenLocalFile}
      >
        <FolderOpen size={19} />
      </button>
      <button
        className="nav-btn"
        title={isFullscreen ? "Exit Fullscreen (F11)" : "Fullscreen (F11)"}
        onClick={onToggleFullscreen}
      >
        {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
      </button>
      <div
        className="profile-dot"
        style={{ background: profile.color }}
        title={`${profile.name} — Switch Profile`}
        onClick={onSwitchProfile}
      >
        {profile.name.slice(0, 1).toUpperCase()}
      </div>
    </aside>
  );
};
