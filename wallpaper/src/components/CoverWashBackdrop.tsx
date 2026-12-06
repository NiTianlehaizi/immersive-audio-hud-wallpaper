import React from "react";
import type { PaperTheme, WashMode } from "../providers/types";

interface Props {
  coverUrl: string;
  washMode: WashMode;
  theme: PaperTheme;
  paused: boolean;
}

/**
 * Exact port of foo-webview-default-theme's `_wash_1evmx_2` Paper Wash layer:
 * Composites the ACTUAL blurred album cover directly over `--paper-tint`
 * at strength 0.40 (dark) / 0.50 (light) + subtle paper grain.
 * Produces pure, faithful cover color atmosphere with ZERO artificial rainbow hue shifts.
 */
export const CoverWashBackdrop: React.FC<Props> = ({ coverUrl, washMode, theme, paused }) => {
  if (washMode === "off" || !coverUrl) return null;

  const strength = theme === "dark" ? 0.4 : 0.48;
  const flowing = washMode === "flow" && !paused;

  return (
    <div className="paper-wash-layer" aria-hidden="true">
      <div
        className={`paper-wash-image ${flowing ? "flowing" : ""}`}
        style={{
          backgroundImage: `url("${coverUrl}")`,
          opacity: strength,
        }}
      />
      <div className="paper-wash-grain" />
    </div>
  );
};
