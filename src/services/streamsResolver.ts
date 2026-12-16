import type { RankedStream, RawStream, StreamPreference } from "./types";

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

export function rankStreams(
  items: Array<{ addonName: string; stream: RawStream }>,
  preference: StreamPreference,
  streamingServerUrl = "http://127.0.0.1:11470",
  options?: { disableP2P?: boolean }
): RankedStream[] {
  const ranked: RankedStream[] = [];

  for (const { addonName, stream } of items) {
    const { url, isP2P } = resolveStreamUrl(stream, streamingServerUrl);
    if (!url) continue;
    if (options?.disableP2P && isP2P) continue;

    const combined = [
      stream.name || "",
      stream.title || "",
      stream.description || "",
      stream.behaviorHints?.filename || "",
    ].join(" ");

    const { res, label } = extractResolution(combined);
    const hdr = extractHdr(combined);
    const audio = extractAudio(combined);
    const codec = extractCodec(combined);
    const sizeGb = extractSizeGb(combined);
    const release = extractRelease(stream);

    let score = 0;
    // Debrid / direct HTTP strongly preferred over P2P torrents (Alder rule)
    if (!isP2P) score += 5000;
    if (/cached|\[\+\]|rd\+|ad\+|pm\+|tb\+|debrid/i.test(combined)) score += 600;
    if (/\bremux\b/i.test(combined)) score += preference === "best_picture" ? 300 : preference === "balanced" ? 120 : -200;

    if (preference === "best_picture") {
      score += res === 2160 ? 2000 : res === 1080 ? 1200 : res === 720 ? 500 : 100;
      if (hdr) score += 250;
      if (audio.includes("TrueHD") || audio.includes("DTS-HD") || audio.includes("Atmos")) score += 180;
      if (sizeGb) score += Math.min(sizeGb * 8, 250);
    } else if (preference === "balanced") {
      score += res === 1080 ? 1800 : res === 2160 ? 1500 : res === 720 ? 800 : 100;
      if (hdr) score += 120;
      if (codec === "HEVC" || codec === "AV1") score += 100;
      if (sizeGb !== null) {
        if (sizeGb >= 1.5 && sizeGb <= 18) score += 220;
        else if (sizeGb > 35) score -= 250;
      }
    } else {
      // fast_start
      score += res === 1080 ? 1800 : res === 720 ? 1500 : res === 2160 ? 900 : 200;
      if (sizeGb !== null) {
        if (sizeGb <= 6) score += 400;
        else if (sizeGb <= 15) score += 150;
        else score -= Math.min((sizeGb - 15) * 20, 600);
      }
    }

    // Penalize cam/ts/screener
    if (/\b(cam|hdcam|ts|telesync|hdts|screener|r5)\b/i.test(combined)) {
      score -= 3000;
    }

    const reqHeaders = stream.behaviorHints?.proxyHeaders?.request;
    const headers: string[] = [];
    if (reqHeaders) {
      for (const [k, v] of Object.entries(reqHeaders)) {
        headers.push(`${k}: ${v}`);
      }
    }

    ranked.push({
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
      score,
      isBestMatch: false,
      headers,
    });
  }

  ranked.sort((a, b) => b.score - a.score);
  if (ranked.length > 0) {
    ranked[0].isBestMatch = true;
  }
  return ranked;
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
