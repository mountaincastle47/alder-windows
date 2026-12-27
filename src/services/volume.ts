export const MAX_VOLUME = 150;
export const VOLUME_STEP = 5;
export const VOLUME_HUD_DURATION_MS = 1100;

export type VolumeTier = "muted" | "low" | "medium" | "high";

export function clampVolume(volume: number, max: number = MAX_VOLUME): number {
  if (!Number.isFinite(volume)) return 0;
  return Math.max(0, Math.min(max, Math.round(volume)));
}

export function getVolumeTier(volume: number, muted: boolean): VolumeTier {
  const v = clampVolume(volume);
  if (muted || v <= 0) return "muted";
  if (v <= 33) return "low";
  if (v <= 66) return "medium";
  return "high";
}

export function formatVolumeHudLabel(volume: number, muted: boolean): string {
  const v = clampVolume(volume);
  if (muted || v <= 0) return "Muted";
  return `${v}%`;
}

export function formatVolumeBarLabel(volume: number, muted: boolean): string {
  const v = clampVolume(volume);
  if (muted || v <= 0) return "0%";
  return `${v}%`;
}

export function volumeFillPercent(
  volume: number,
  muted: boolean,
  max: number = MAX_VOLUME
): number {
  if (muted || !Number.isFinite(volume) || volume <= 0 || max <= 0) return 0;
  return Math.min(100, Math.max(0, (volume / max) * 100));
}
