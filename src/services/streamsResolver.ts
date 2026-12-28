import type { RankedStream, RawStream, StreamPreference, StreamSortOrder } from "./types";

export const FAILOVER_MAX_TRIES = 3;
export const FAILOVER_STALL_MS = 12_000;

function extractResolution(text: string): { res: number; label: string } {
  const lower = text.toLowerCase();
  if (/\b(2160p|4k|uhd)\b/.test(lower)) return { res: 2160, label: "4K" };
  if (/\b1080p\b/.test(lower)) return { res: 1080, label: "1080p" };
  if (/\b720p\b/.test(lower)) return { res: 720, label: "720p" };
  if (/\b(480p|576p|sd)\b/.test(lower)) return { res: 480, label: "480p" };
  return { res: 0, label: "SD" };
}

function extractHdr(text: string): string {
  const lower = text.toLowerCase();
  const hasDv = /\b(dv|dovi|dolby\.?vision)\b/.test(lower);
  const hasHdr10Plus = /\bhdr10\+|hdr10plus\b/.test(lower);
  const hasHdr = /\b(hdr|hdr10|10bit|10-bit)\b/.test(lower);
  if (hasDv && (hasHdr10Plus || hasHdr)) return "DV + HDR";
  if (hasDv) return "Dolby Vision";
  if (hasHdr10Plus) return "HDR10+";
  if (hasHdr) return "HDR10";
  return "";
}

function extractAudio(text: string): string {
  const lower = text.toLowerCase();
  if (/\btruehd\b/.test(lower) && /\batmos\b/.test(lower)) return "TrueHD Atmos";
  if (/\btruehd\b/.test(lower)) return "TrueHD";
  if (/\bdts-?hd\.?\s?ma\b/.test(lower)) return "DTS-HD MA";
  if (/\bdts-?x\b/.test(lower)) return "DTS:X";
  if (/\batmos\b/.test(lower)) return "Atmos";
  if (/\b(dd\+|ddp|eac3|e-ac-3)\b/.test(lower)) return "DD+";
  if (/\b(ac3|dd5\.1)\b/.test(lower)) return "DD 5.1";
  if (/\bflac\b/.test(lower)) return "FLAC";
  if (/\baac\b/.test(lower)) return "AAC";
  return "";
}

function extractCodec(text: string): string {
  const lower = text.toLowerCase();
  if (/\bav1\b/.test(lower)) return "AV1";
  if (/\b(hevc|h\.?265|x265)\b/.test(lower)) return "HEVC";
  if (/\b(h\.?264|x264|avc)\b/.test(lower)) return "H.264";
  return "";
}

function extractSizeGb(text: string): number | null {
  const match = text.match(/(\d+(?:[.,]\d+)?)\s*(gb|gib|mb|mib)\b/i);
  if (!match) return null;
  const num = parseFloat(match[1].replace(",", "."));
  if (Number.isNaN(num)) return null;
  const unit = match[2].toLowerCase();
  if (unit.startsWith("m")) return +(num / 1024).toFixed(2);
  return +num.toFixed(2);
}

function extractRelease(stream: RawStream): string {
  const fname = stream.behaviorHints?.filename;
  if (fname) {
    return fname.replace(/\.[a-z0-9]{2,4}$/i, "");
  }
  const raw = (stream.title || stream.description || stream.name || "Stream").trim();
  const firstLine = raw.split(/\r?\n/)[0] || raw;
  return firstLine.slice(0, 80);
}

export function resolveStreamUrl(
  stream: RawStream,
  streamingServerUrl: string
): { url: string | null; isP2P: boolean } {
  if (stream.url) {
    return { url: stream.url, isP2P: false };
  }
  if (stream.infoHash) {
    const base = streamingServerUrl.replace(/\/+$/, "");
    const idx = stream.fileIdx ?? 0;
    return { url: `${base}/${stream.infoHash}/${idx}`, isP2P: true };
  }
  return { url: null, isP2P: false };
}

export function detectCacheTier(text: string, isP2P: boolean): number {
  if (isP2P) return 0;
  const lower = text.toLowerCase();
  if (
    /\b(rd|ad|pm|tb|ed|dl|oc)\s*(download|uncached)\b|\b(uncached|not\s*cached)\b|⏳/.test(lower)
  ) {
    return 1; // Uncached debrid (plays placeholder or stalls)
  }
  if (
    /\[(rd|ad|pm|tb|ed|dl|oc)\+\]|\b(rd\+|ad\+|pm\+|tb\+|cached|instant)\b|⚡/.test(lower)
  ) {
    return 3; // Cached debrid
  }
  return 2; // Direct HTTP / unspecified
}

export function isSampleOrExtra(text: string, titleName?: string): boolean {
  const lower = text.toLowerCase();
  const titleLower = (titleName || "").toLowerCase();
  const words = ["sample", "trailer", "featurette", "behind the scenes", "behind_the_scenes", "bonus"];
  for (const w of words) {
    if (!titleLower.includes(w) && new RegExp(`\\b${w.replace(/ /g, "[\\s._-]+")}\\b`, "i").test(lower)) {
      return true;
    }
  }
  if (!titleLower.includes("extra") && /\bextras?\b/i.test(lower) && !/\bextraordinary\b/i.test(lower)) {
    return true;
  }
  return false;
}

export function computeEpisodeAccuracy(text: string, targetVideoId?: string): number {
  if (!targetVideoId) return 1;
  const parts = targetVideoId.split(":");
  if (parts.length < 3) return 1;
  const targetS = parseInt(parts[parts.length - 2], 10);
  const targetE = parseInt(parts[parts.length - 1], 10);
  if (Number.isNaN(targetS) || Number.isNaN(targetE)) return 1;

  // Match S01E01, S01E01-E02, 1x01, Season 1 Episode 1
  const patterns = [
    /s(\d{1,3})[\s._-]*e(\d{1,4})(?:\s*[-–~]\s*e?(\d{1,4}))?/gi,
    /\b(\d{1,2})x(\d{1,4})(?:\s*[-–~]\s*(\d{1,4}))?\b/gi,
    /season[\s._-]*(\d{1,3})[\s._-]+episode[\s._-]*(\d{1,4})/gi,
  ];
  const found: Array<{ s: number; e1: number; e2: number }> = [];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const s = parseInt(m[1], 10);
      const e1 = parseInt(m[2], 10);
      const e2 = m[3] ? parseInt(m[3], 10) : e1;
      if (!Number.isNaN(s) && !Number.isNaN(e1)) {
        found.push({ s, e1, e2: Number.isNaN(e2) ? e1 : Math.max(e1, e2) });
      }
    }
  }
  if (found.length === 0) {
    // Check season-only mismatch (e.g. target S04E01 vs explicit "Season 1" or "S01" pack)
    const seasonOnlyRe = /\b(?:season[\s._-]*(\d{1,2})|s(\d{2}))\b/gi;
    const seasons: number[] = [];
    let sm: RegExpExecArray | null;
    while ((sm = seasonOnlyRe.exec(text)) !== null) {
      const sv = parseInt(sm[1] || sm[2], 10);
      if (!Number.isNaN(sv)) seasons.push(sv);
    }
    if (seasons.length > 0 && !seasons.includes(targetS)) {
      return 0;
    }
    return 1; // Neutral: no explicit episode marker
  }
  if (found.some((f) => f.s === targetS && targetE >= f.e1 && targetE <= f.e2)) {
    return 2; // Exact match
  }
  return 0; // Explicit mismatch (wrong season or episode)
}

export function computeTitleAccuracy(text: string, titleName?: string): number {
  if (!titleName) return 1;
  const stopWords = new Set(["the", "and", "for", "with", "from", "of", "in", "on", "at", "to", "a", "an"]);
  const tokens = titleName
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !stopWords.has(t));
  if (tokens.length === 0) return 1; // Safe for non-Latin localized titles (e.g. Korean)
  const textTokens = new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 2)
  );
  let matches = 0;
  for (const tok of tokens) {
    if (textTokens.has(tok)) matches += 1;
  }
  if (matches === 0) return 0;
  if (matches === tokens.length || (tokens.length >= 2 && matches >= 2)) return 2;
  return 1;
}

export function rankStreams(
  items: Array<{ addonName: string; stream: RawStream }>,
  preference: StreamPreference,
  streamingServerUrl = "http://127.0.0.1:11470",
  options?: {
    disableP2P?: boolean;
    sortOrder?: StreamSortOrder;
    videoId?: string;
    titleName?: string;
  }
): RankedStream[] {
  const sortOrder = options?.sortOrder ?? "quality_size";
  const ranked: Array<{
    item: RankedStream;
    epAcc: number;
    titleAcc: number;
    badFile: boolean;
    cacheTier: number;
    qualityScore: number;
    origIdx: number;
  }> = [];

  items.forEach(({ addonName, stream }, origIdx) => {
    const { url, isP2P } = resolveStreamUrl(stream, streamingServerUrl);
    if (!url) return;
    if (options?.disableP2P && isP2P) return;

    const combined = [
      stream.name || "",
      stream.title || "",
      stream.description || "",
      stream.behaviorHints?.filename || "",
    ].join(" ");
    const releaseText = stream.behaviorHints?.filename || stream.title || stream.description || stream.name || "";

    const { res, label } = extractResolution(combined);
    const hdr = extractHdr(combined);
    const audio = extractAudio(combined);
    const codec = extractCodec(combined);
    const sizeGb = extractSizeGb(combined);
    const release = extractRelease(stream);

    const cacheTier = detectCacheTier(combined, isP2P);
    const epAcc = computeEpisodeAccuracy(releaseText, options?.videoId);
    const titleAcc = computeTitleAccuracy(releaseText, options?.titleName);
    const isCam = /\b(cam|camrip|hdcam|ts|telesync|hdts|screener|r5)\b/i.test(combined);
    const badFile = isCam || isSampleOrExtra(releaseText, options?.titleName);

    let qualityScore = 0;
    if (/\bremux\b/i.test(combined)) {
      qualityScore += preference === "best_picture" ? 300 : preference === "balanced" ? 120 : -200;
    }
    if (preference === "best_picture") {
      qualityScore += res === 2160 ? 2000 : res === 1080 ? 1200 : res === 720 ? 500 : 100;
      if (hdr) qualityScore += 250;
      if (audio.includes("TrueHD") || audio.includes("DTS-HD") || audio.includes("Atmos")) qualityScore += 180;
    } else if (preference === "balanced") {
      qualityScore += res === 1080 ? 1800 : res === 2160 ? 1500 : res === 720 ? 800 : 100;
      if (hdr) qualityScore += 120;
      if (codec === "HEVC" || codec === "AV1") qualityScore += 100;
    } else {
      qualityScore += res === 1080 ? 1800 : res === 720 ? 1500 : res === 2160 ? 900 : 200;
    }

    const totalScore =
      epAcc * 100_000 +
      titleAcc * 50_000 +
      (badFile ? -40_000 : 0) +
      cacheTier * 10_000 +
      qualityScore +
      (sizeGb ? Math.round(sizeGb * 10) : 0);

    const reqHeaders = stream.behaviorHints?.proxyHeaders?.request;
    const headers: string[] = [];
    if (reqHeaders) {
      for (const [k, v] of Object.entries(reqHeaders)) {
        headers.push(`${k}: ${v}`);
      }
    }

    ranked.push({
      item: {
        raw: stream,
        addonName,
        url,
        infoHash: stream.infoHash,
        fileIdx: stream.fileIdx,
        isP2P,
        quality: label,
        resolution: res,
        hdr,
        audio,
        codec,
        release,
        sizeGb,
        sizeLabel: sizeGb !== null ? `${sizeGb} GB` : "—",
        score: totalScore,
        isBestMatch: false,
        headers,
      },
      epAcc,
      titleAcc,
      badFile,
      cacheTier,
      qualityScore,
      origIdx,
    });
  });

  ranked.sort((a, b) => {
    if (b.epAcc !== a.epAcc) return b.epAcc - a.epAcc;
    if (b.titleAcc !== a.titleAcc) return b.titleAcc - a.titleAcc;
    if (a.badFile !== b.badFile) return a.badFile ? 1 : -1;
    if (b.cacheTier !== a.cacheTier) return b.cacheTier - a.cacheTier;

    const aSize = a.item.sizeGb ?? -1;
    const bSize = b.item.sizeGb ?? -1;

    if (sortOrder === "addon_order") {
      return a.origIdx - b.origIdx;
    }
    if (sortOrder === "size_quality") {
      if (bSize !== aSize) return bSize - aSize;
      if (b.qualityScore !== a.qualityScore) return b.qualityScore - a.qualityScore;
      return a.origIdx - b.origIdx;
    }
    if (sortOrder === "quality_smallest") {
      if (b.qualityScore !== a.qualityScore) return b.qualityScore - a.qualityScore;
      const aMin = a.item.sizeGb ?? Number.MAX_SAFE_INTEGER;
      const bMin = b.item.sizeGb ?? Number.MAX_SAFE_INTEGER;
      if (aMin !== bMin) return aMin - bMin;
      return a.origIdx - b.origIdx;
    }
    // quality_size (default): Highest quality -> Largest size
    if (b.qualityScore !== a.qualityScore) return b.qualityScore - a.qualityScore;
    if (bSize !== aSize) return bSize - aSize;
    return a.origIdx - b.origIdx;
  });

  const result = ranked.map((r) => r.item);
  if (result.length > 0) {
    result[0].isBestMatch = true;
  }
  return result;
}

export function findLowerQualityFallback(
  streams: RankedStream[],
  currentIndex: number
): number | null {
  const current = streams[currentIndex];
  if (!current) return null;
  for (let i = 0; i < streams.length; i++) {
    if (i === currentIndex) continue;
    const candidate = streams[i];
    if (candidate.resolution > 0 && current.resolution > 0 && candidate.resolution < current.resolution) {
      return i;
    }
    if (candidate.sizeGb && current.sizeGb && candidate.sizeGb < current.sizeGb * 0.65) {
      return i;
    }
  }
  return currentIndex + 1 < streams.length ? currentIndex + 1 : null;
}
