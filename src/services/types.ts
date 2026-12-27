export type StreamPreference = "best_picture" | "balanced" | "fast_start";
export type StreamSortOrder = "quality_size" | "size_quality" | "quality_smallest" | "addon_order";
export type AutoSkipMode = "verified_only" | "verified_and_auto";
export type RatingsDisplay = "off" | "imdb" | "letterboxd" | "both" | "all";
export type Anime4KPreset = "off" | "fast" | "hq";
export type VisualProfile = "kai" | "vivid" | "original";
export type AudioPreset = "default" | "cinema" | "night";

export interface ProfileSettings {
  streamPreference: StreamPreference;
  streamSortOrder?: StreamSortOrder;
  autoPlayBest: boolean;
  autoSwitchOnBuffer?: boolean;
  disableP2P: boolean;
  rtxVsrEnabled: boolean;
  anime4kPreset: Anime4KPreset;
  svpEnabled: boolean;
  visualProfile: VisualProfile;
  audioPreset: AudioPreset;
  dialogueBoost: boolean;
  oledMode: boolean;
  uiScale?: number;
  autoHideNav: boolean;
  ratingsDisplay: RatingsDisplay;
  posterRatings?: boolean;
  rpdbApiKey?: string;
  tmdbApiKey: string;
  mdblistApiKey: string;
  metadataLanguage: string;
  heroSource: "cinemeta" | "anime_schedule" | "mdblist" | "off";
  mdblistHeroUrl: string;
  audioLangs: string;
  audioDubPreference?: "original" | "dub" | "none";
  subLangs: string;
  rejectSubWords: string;
  subPos?: number;
  subScale?: number;
  subColor?: string;
  autoSkipIntro?: boolean;
  autoSkipBinge?: boolean;
  autoSkipMode?: AutoSkipMode;
  autoSkipOutro?: boolean;
  autoSkipOutroBinge?: boolean;
  autoSkipOutroMode?: AutoSkipMode;
  showSkipNotifications?: boolean;
  streamingServerUrl: string;
  firstRunDone: boolean;
}

export interface Profile {
  id: string;
  name: string;
  color: string;
  authKey: string;
  email?: string;
  pinHash?: string;
  shareStreams: boolean;
  settings: ProfileSettings;
}

export interface StremioAddon {
  transportUrl: string;
  manifest: {
    id: string;
    name: string;
    version?: string;
    description?: string;
    logo?: string;
    idPrefixes?: string[];
    resources?: Array<string | { name: string; types?: string[]; idPrefixes?: string[] }>;
    types?: string[];
    catalogs?: Array<{
      type: string;
      id: string;
      name?: string;
      extra?: Array<{ name: string; isRequired?: boolean; options?: string[] }>;
    }>;
    behaviorHints?: {
      configurable?: boolean;
      configurationRequired?: boolean;
    };
  };
  flags?: {
    official?: boolean;
    protected?: boolean;
  };
}

export interface MetaPreview {
  id: string;
  imdb_id?: string;
  type: string;
  name: string;
  poster?: string;
  background?: string;
  logo?: string;
  description?: string;
  releaseInfo?: string;
  year?: number;
  imdbRating?: string;
  genres?: string[];
  runtime?: string;
  _progress?: {
    timeOffset: number;
    duration: number;
    videoId?: string;
    season?: number;
    episode?: number;
    nextEpisodePending?: boolean;
  };
}

export interface VideoEpisode {
  id: string;
  title?: string;
  name?: string;
  season?: number;
  episode?: number;
  number?: number;
  released?: string;
  overview?: string;
  thumbnail?: string;
}

export interface MetaDetail extends MetaPreview {
  cast?: string[];
  director?: string[];
  writer?: string[];
  country?: string;
  language?: string;
  awards?: string;
  videos?: VideoEpisode[];
}

export interface RawStream {
  name?: string;
  title?: string;
  description?: string;
  url?: string;
  infoHash?: string;
  fileIdx?: number;
  externalUrl?: string;
  subtitles?: Array<{ id?: string; url: string; lang: string }>;
  behaviorHints?: {
    bingeGroup?: string;
    filename?: string;
    notWebReady?: boolean;
    proxyHeaders?: {
      request?: Record<string, string>;
    };
  };
}

export interface AddonSubtitle {
  id: string;
  url: string;
  lang: string;
  addonName: string;
  label?: string;
  releaseName?: string;
  releaseGroup?: string;
  fpsMilli?: number;
  matchType?: string;
}

export interface RankedStream {
  raw: RawStream;
  addonName: string;
  url: string | null;
  infoHash?: string;
  fileIdx?: number;
  isP2P: boolean;
  quality: string;
  resolution: number;
  hdr: string;
  audio: string;
  codec: string;
  release: string;
  sizeGb: number | null;
  sizeLabel: string;
  score: number;
  isBestMatch: boolean;
  headers: string[];
}

export type MarkerType = "chapter" | "intro" | "recap" | "credits";

export interface TimelineMarker {
  timeMs: number;
  endMs?: number;
  title: string;
  type: MarkerType;
}

export interface MpvTrack {
  id: number;
  type: "video" | "audio" | "sub";
  title?: string;
  lang?: string;
  selected?: boolean;
  codec?: string;
  "demux-channel-count"?: number;
  forced?: boolean;
  default?: boolean;
  external?: boolean;
}

export interface EnrichedRatings {
  imdb?: string;
  letterboxd?: string;
  trakt?: string;
  tmdb?: string;
  rt?: string;
  mal?: string;
  anilist?: string;
}

export interface CastMember {
  name: string;
  character?: string;
  photo?: string;
}

export interface EnrichedMetadata {
  localizedTitle?: string;
  localizedOverview?: string;
  ratings: EnrichedRatings;
  cast: CastMember[];
  studios: string[];
  networks: string[];
}
