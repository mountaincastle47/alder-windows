import React from "react";
import { getVolumeTier } from "../services/volume";

interface Props {
  volume: number;
  muted: boolean;
  size?: number;
  className?: string;
}

/**
 * 4-state Stremio-Kai-style dynamic speaker icon:
 *  - muted: speaker + slash
 *  - low (1–33%): 1 sound wave
 *  - medium (34–66%): 2 sound waves
 *  - high (67%+): 3 sound waves
 */
export const VolumeIcon: React.FC<Props> = ({ volume, muted, size = 20, className }) => {
  const tier = getVolumeTier(volume, muted);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      data-volume-tier={tier}
      aria-hidden="true"
    >
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      {tier === "muted" && (
        <>
          <line x1="22" y1="9" x2="16" y2="15" />
          <line x1="16" y1="9" x2="22" y2="15" />
        </>
      )}
      {tier !== "muted" && (
        <path d="M14.5 9.3a4 4 0 0 1 0 5.4" />
      )}
      {(tier === "medium" || tier === "high") && (
        <path d="M17.3 6.8a7.4 7.4 0 0 1 0 10.4" />
      )}
      {tier === "high" && (
        <path d="M20.2 4.3a10.9 10.9 0 0 1 0 15.4" />
      )}
    </svg>
  );
};
