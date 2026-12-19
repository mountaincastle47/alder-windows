import type { Profile, ProfileSettings } from "./types";

const STORAGE_KEY = "alder_profiles_v1";
const ACTIVE_KEY = "alder_active_profile_v1";
const RECENT_SEARCH_PREFIX = "alder_recent_search_";

export const MAX_PROFILES = 5;

export const PROFILE_COLORS = [
  "#6B8AFF",
  "#E879A0",
  "#4ADE80",
  "#FBBF24",
  "#A78BFA",
];

export function defaultSettings(): ProfileSettings {
  return {
    streamPreference: "best_picture",
    streamSortOrder: "quality_size",
    autoPlayBest: true,
    disableP2P: false,
    rtxVsrEnabled: false,
    anime4kPreset: "off",
    svpEnabled: false,
    visualProfile: "kai",
    audioPreset: "default",
    dialogueBoost: false,
    oledMode: false,
    autoHideNav: false,
    ratingsDisplay: "both",
    tmdbApiKey: "",
    mdblistApiKey: "",
    metadataLanguage: "en-US",
    heroSource: "cinemeta",
    mdblistHeroUrl: "",
    audioLangs: "eng,en,jpn,ja,und",
    audioDubPreference: "original",
    subLangs: "eng,en",
    rejectSubWords: "signs,songs,forced",
    subPos: 92,
    subScale: 1.0,
    subColor: "#FFFFFF",
    autoSkipIntro: false,
    autoSkipBinge: true,
    autoSkipMode: "verified_only",
    autoSkipOutro: false,
    autoSkipOutroBinge: true,
    autoSkipOutroMode: "verified_only",
    showSkipNotifications: true,
    streamingServerUrl: "http://127.0.0.1:11470",
    firstRunDone: false,
  };
}

export function loadProfiles(): Profile[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Profile[];
    return parsed.map((p) => ({
      ...p,
      settings: { ...defaultSettings(), ...(p.settings || {}) },
    }));
  } catch {
    return [];
  }
}

export function saveProfiles(profiles: Profile[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(profiles.slice(0, MAX_PROFILES)));
}

export function getActiveProfileId(): string | null {
  return localStorage.getItem(ACTIVE_KEY);
}

export function setActiveProfileId(id: string | null): void {
  if (id) localStorage.setItem(ACTIVE_KEY, id);
  else localStorage.removeItem(ACTIVE_KEY);
}

export async function hashPin(pin: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`alder:${pin}`));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function verifyPin(pin: string, expectedHash?: string): Promise<boolean> {
  if (!expectedHash) return true;
  const h = await hashPin(pin);
  return h === expectedHash;
}

export function createProfile(input: {
  name: string;
  authKey: string;
  email?: string;
  color?: string;
  pinHash?: string;
  shareStreams?: boolean;
}): Profile {
  const existing = loadProfiles();
  if (existing.length >= MAX_PROFILES) {
    throw new Error(`Maximum of ${MAX_PROFILES} profiles reached`);
  }
  const usedIds = new Set(existing.map((p) => p.id));
  let nextNum = 1;
  while (usedIds.has(String(nextNum))) nextNum++;

  const profile: Profile = {
    id: String(nextNum),
    name: input.name.trim() || `Profile ${nextNum}`,
    color: input.color || PROFILE_COLORS[(nextNum - 1) % PROFILE_COLORS.length],
    authKey: input.authKey,
    email: input.email,
    pinHash: input.pinHash,
    shareStreams: input.shareStreams ?? false,
    settings: defaultSettings(),
  };

  saveProfiles([...existing, profile]);
  setActiveProfileId(profile.id);
  return profile;
}

export function updateProfile(updated: Profile): void {
  const list = loadProfiles().map((p) => (p.id === updated.id ? updated : p));
  saveProfiles(list);
}

export function deleteProfile(id: string): void {
  const list = loadProfiles().filter((p) => p.id !== id);
  saveProfiles(list);
  localStorage.removeItem(`${RECENT_SEARCH_PREFIX}${id}`);
  if (getActiveProfileId() === id) {
    setActiveProfileId(list[0]?.id ?? null);
  }
}

export function getRecentSearches(profileId: string): string[] {
  try {
    const raw = localStorage.getItem(`${RECENT_SEARCH_PREFIX}${profileId}`);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function addRecentSearch(profileId: string, query: string): string[] {
  const q = query.trim();
  if (!q) return getRecentSearches(profileId);
  const next = [q, ...getRecentSearches(profileId).filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 10);
  localStorage.setItem(`${RECENT_SEARCH_PREFIX}${profileId}`, JSON.stringify(next));
  return next;
}
