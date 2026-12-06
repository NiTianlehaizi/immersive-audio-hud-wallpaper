/**
 * SPDX-License-Identifier: AGPL-3.0-only
 * Adapted from NereaFantasia/foo-webview-default-theme v0.4.0 (AGPL-3.0-only).
 * Modified 2026-12 for Steam Wallpaper Engine Web Wallpaper runtime.
 *
 * Exact ports of foo-webview-default-theme `ImmersivePage` frequency axes:
 *   - `sm` / `cm`: 200-bar hybrid linear-log spectrum axis (20Hz .. Nyquist)
 *   - `_u` / `vu`: 20Hz..16kHz power-law terrain axis (`f = 20 + 15980 * u^2.5`)
 */

export interface HybridSpectrumAxis {
  edges: Float64Array;
  binBars: number;
  binHz: number;
}

export function buildHybridSpectrumAxis(
  sampleRate = 48000,
  fftSize = 8192,
  numBars = 200,
  minFreq = 20
): HybridSpectrumAxis {
  const binHz = sampleRate / fftSize;
  const nyquist = sampleRate / 2;
  const firstBin = Math.max(1, Math.ceil(minFreq / binHz));
  const linEdge = (idx: number) => (idx === 0 ? minFreq : (firstBin + idx - 0.5) * binHz);

  let binBars = 0;
  while (binBars < numBars - 1 && linEdge(binBars + 1) < nyquist) {
    const f = linEdge(binBars);
    if (f * (Math.pow(nyquist / f, 1 / (numBars - binBars)) - 1) >= binHz) break;
    binBars += 1;
  }

  const edges = new Float64Array(numBars + 1);
  for (let i = 0; i <= binBars; i++) edges[i] = linEdge(i);
  const startLog = linEdge(binBars);
  const rem = numBars - binBars;
  for (let i = 1; i < rem; i++) {
    edges[binBars + i] = startLog * Math.pow(nyquist / startLog, i / rem);
  }
  edges[numBars] = nyquist;
  return { edges, binBars, binHz };
}

/** Map a frequency (Hz) to normalized [0..1] X position along the hybrid axis (`cm`). */
export function freqToHybridX(axis: HybridSpectrumAxis, hz: number): number {
  const { edges, binBars } = axis;
  const n = edges.length - 1;
  if (n <= 0 || hz <= edges[0]) return 0;
  if (hz >= edges[n]) return 1;
  let i = 0;
  while (i < n - 1 && hz >= edges[i + 1]) i += 1;
  const lo = edges[i];
  const hi = edges[i + 1];
  const frac = i < binBars ? (hz - lo) / (hi - lo) : Math.log(hz / lo) / Math.log(hi / lo);
  return (i + frac) / n;
}

export const TERRAIN_MAX_HZ = 16000;
export const TERRAIN_POWER = 2.5;

export function terrainIndexToFreq(index: number, count: number): number {
  return 20 + (TERRAIN_MAX_HZ - 20) * Math.pow(index / Math.max(1, count - 1), TERRAIN_POWER);
}

export function terrainFreqToX(hz: number): number {
  return Math.pow(Math.min(1, Math.max(0, (hz - 20) / (TERRAIN_MAX_HZ - 20))), 1 / TERRAIN_POWER);
}

export const TERRAIN_BANDS = [
  { label: "SUB", from: 20, to: 60 },
  { label: "BASS", from: 60, to: 250 },
  { label: "LOW-MID", from: 250, to: 500 },
  { label: "MID", from: 500, to: 2000 },
  { label: "HIGH-MID", from: 2000, to: 6000 },
  { label: "HIGH", from: 6000, to: TERRAIN_MAX_HZ },
].map((b) => ({
  ...b,
  left: terrainFreqToX(b.from),
  width: terrainFreqToX(b.to) - terrainFreqToX(b.from),
}));

/**
 * Shape a 0..1 normalized terrain array with the exact original low-end taper (`su`),
 * 5-tap box spatial smooth (`cu`), and position-adaptive gamma (`lu`).
 */
export function shapeTerrainRow(raw: Float32Array): Float32Array {
  const n = raw.length;
  const out = new Float32Array(n);
  // 1. Low-end 7-point gentle taper (`su`)
  for (let i = 0; i < n; i++) {
    let v = raw[i];
    if (i < 7) {
      v *= 0.013334120966221101 * Math.pow(i + 1, 1.6) + 0.7;
    }
    out[i] = v;
  }
  // 2. 5-point box smooth (`cu`)
  const sm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let d = -2; d <= 2; d++) {
      sum += out[Math.max(0, Math.min(n - 1, i + d))];
    }
    sm[i] = sum / 5;
  }
  // 3. Position-adaptive gamma `v^(3 + 3*(1 - (i/n)^2))` (`lu`)
  for (let i = 0; i < n; i++) {
    const u = i / n;
    const gamma = 3 + 3 * (1 - u * u);
    out[i] = Math.pow(Math.max(0, Math.min(1, sm[i])), gamma);
  }
  return out;
}
