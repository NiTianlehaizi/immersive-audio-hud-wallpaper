import {
  argbFromHex,
  argbFromRgb,
  blueFromArgb,
  greenFromArgb,
  Hct,
  hexFromArgb,
  QuantizerCelebi,
  redFromArgb,
  Score,
  TonalPalette,
} from "@material/material-color-utilities";
import type { PaperTheme } from "../providers/types";

export interface ExtractedCoverColors {
  accentArgb: number;
  dominantArgb: number;
  isGray: boolean;
}

export interface PaperPalette {
  ink: string; // --paper-ink (Fluent colorBrandForeground1)
  hot: string; // --paper-hot (Fluent colorBrandForeground2)
  tint: string; // --paper-tint (uniform monochrome cover-tinted paper)
  pad: string; // --paper-pad (translucent telemetry sheet)
  panel: string; // Popover surface
  grid: string;
  ring: string;
  cross: string;
  text1: string;
  text2: string;
  text3: string;
  waveIdle: string;
  waveLow: string;
  waveMid: string;
  waveHigh: string;
  accentRgb: [number, number, number];
  terrainLineColor: string;
}

function argbToRgbTuple(argb: number): [number, number, number] {
  return [redFromArgb(argb), greenFromArgb(argb), blueFromArgb(argb)];
}

/**
 * Exact port of foo-webview-default-theme `coverColorWorker-Cf5OPtmB.js`:
 *  - Downsample cover image on 96x96 canvas
 *  - Deterministic PRNG (seed=42) -> QuantizerCelebi.quantize(pixels, 64)
 *  - Score.score(quantized, { desired: 4, filter: true, fallbackColorARGB: 0 })
 *  - Require >= 5% chromatic pixels (chroma >= 8 && tone >= 5), else fallback
 */
export async function extractCoverColors(
  url: string,
  fallbackHex: string
): Promise<ExtractedCoverColors> {
  const fbArgb = argbFromHex(fallbackHex || "#d49ef5");
  const fallbackResult: ExtractedCoverColors = {
    accentArgb: fbArgb,
    dominantArgb: fbArgb,
    isGray: false,
  };
  if (!url) return fallbackResult;

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const size = 96;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return resolve(fallbackResult);
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);

        const pixels: number[] = [];
        for (let i = 0; i + 3 < data.length; i += 4) {
          if (data[i + 3] < 128) continue;
          pixels.push(argbFromRgb(data[i], data[i + 1], data[i + 2]));
        }
        if (pixels.length === 0) return resolve(fallbackResult);

        const origRandom = Math.random;
        let seed = 42;
        Math.random = () => {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          return seed / 4294967296;
        };

        let quantized: Map<number, number>;
        try {
          quantized = QuantizerCelebi.quantize(pixels, 64);
        } finally {
          Math.random = origRandom;
        }

        let chromaticCount = 0;
        let dominantArgb = fbArgb;
        let dominantPop = -1;
        for (const [argb, pop] of quantized.entries()) {
          const hct = Hct.fromInt(argb);
          if (hct.chroma >= 8 && hct.tone >= 5) {
            chromaticCount += pop;
          }
          if (pop > dominantPop) {
            dominantPop = pop;
            dominantArgb = argb;
          }
        }

        const scored = Score.score(quantized, {
          desired: 4,
          filter: true,
          fallbackColorARGB: 0,
        });
        const valid =
          chromaticCount >= pixels.length * 0.05
            ? scored.filter((argb) => {
                if (argb === 0) return false;
                const h = Hct.fromInt(argb);
                return h.chroma >= 8 && h.tone >= 5;
              })
            : [];

        if (valid.length === 0) {
          return resolve({ accentArgb: fbArgb, dominantArgb, isGray: true });
        }

        resolve({
          accentArgb: valid[0],
          dominantArgb,
          isGray: false,
        });
      } catch {
        resolve(fallbackResult);
      }
    };
    img.onerror = () => resolve(fallbackResult);
    img.src = url;
  });
}

/**
 * Pure monochrome HCT Paper palette matching foo-webview-default-theme `ImmersivePage`:
 *  - ZERO artificial hue-shifted rainbow blobs
 *  - Background ambient wash comes strictly from the actual blurred album cover image
 *    composited over `--paper-tint` at strength 0.40 (dark) / 0.50 (light).
 */
export function buildPaperPalette(
  extracted: ExtractedCoverColors,
  theme: PaperTheme
): PaperPalette {
  const accentHct = Hct.fromInt(extracted.accentArgb);
  const ramp = TonalPalette.fromHueAndChroma(accentHct.hue, Math.max(24, accentHct.chroma));

  if (theme === "dark") {
    const inkArgb = ramp.tone(76); // Fluent Dark colorBrandForeground1
    const hotArgb = ramp.tone(84); // Fluent Dark colorBrandForeground2
    const inkHex = hexFromArgb(inkArgb);
    const hotHex = hexFromArgb(hotArgb);

    const waveLow = hexFromArgb(ramp.tone(68));
    const waveMid = hexFromArgb(ramp.tone(80));
    const waveHigh = hexFromArgb(ramp.tone(92));

    return {
      ink: inkHex,
      hot: hotHex,
      tint: `color-mix(in oklab, ${inkHex} 8%, #1f1f1f)`,
      pad: `color-mix(in srgb, color-mix(in oklab, ${inkHex} 8%, #1a1a1c) 78%, transparent)`,
      panel: `color-mix(in oklab, ${inkHex} 8%, #19191c)`,
      grid: "rgba(255, 255, 255, 0.055)",
      ring: "rgba(255, 255, 255, 0.095)",
      cross: "rgba(255, 255, 255, 0.165)",
      text1: "rgba(255, 255, 255, 0.94)",
      text2: "rgba(255, 255, 255, 0.76)",
      text3: "rgba(255, 255, 255, 0.52)",
      waveIdle: "rgba(255, 255, 255, 0.28)",
      waveLow,
      waveMid,
      waveHigh,
      accentRgb: argbToRgbTuple(inkArgb),
      terrainLineColor: "rgba(255, 255, 255, 0.9)",
    };
  }

  // Light Paper Theme
  const inkArgb = ramp.tone(41);
  const hotArgb = ramp.tone(35);
  const inkHex = hexFromArgb(inkArgb);
  const hotHex = hexFromArgb(hotArgb);

  const waveLow = hexFromArgb(ramp.tone(44));
  const waveMid = hexFromArgb(ramp.tone(34));
  const waveHigh = hexFromArgb(ramp.tone(24));

  return {
    ink: inkHex,
    hot: hotHex,
    tint: `color-mix(in oklab, ${inkHex} 12%, #f5f5f5)`,
    pad: `color-mix(in srgb, color-mix(in oklab, ${inkHex} 10%, #ffffff) 74%, transparent)`,
    panel: `color-mix(in oklab, ${inkHex} 8%, #ffffff)`,
    grid: "rgba(20, 20, 24, 0.065)",
    ring: "rgba(20, 20, 24, 0.11)",
    cross: "rgba(20, 20, 24, 0.2)",
    text1: "rgba(24, 24, 28, 0.94)",
    text2: "rgba(38, 38, 44, 0.78)",
    text3: "rgba(68, 68, 76, 0.58)",
    waveIdle: "rgba(36, 36, 42, 0.24)",
    waveLow,
    waveMid,
    waveHigh,
    accentRgb: argbToRgbTuple(inkArgb),
    terrainLineColor: "rgba(24, 24, 28, 0.85)",
  };
}
