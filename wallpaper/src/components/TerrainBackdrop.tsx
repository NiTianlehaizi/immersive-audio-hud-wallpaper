import React, { useEffect, useRef } from "react";
import type { RealtimeAudioFrame } from "../providers/types";
import type { PaperPalette } from "../theme/hctColor";
import { TERRAIN_BANDS } from "../utils/spectrumAxis";
import {
  createWebGL2TerrainRenderer,
  type TerrainHistoryBuffer,
  type WebGLTerrainRenderer,
} from "./terrainWebGL";

interface Props {
  audioRef: React.MutableRefObject<RealtimeAudioFrame>;
  palette: PaperPalette;
  theme: "dark" | "light";
  enabled: boolean;
  paused: boolean;
  isPlaybackPaused: boolean;
  fpsLimit: number;
}

// Exact original Paper Terrain parameters from foo-webview-default-theme v0.4.0:
//   - Primary surface: WebGL2 3-pass SDF anti-aliased shader (`M(gl, canvas)`)
//   - Fallback surface: 2D `Skyline` renderer (only if EXT_color_buffer_float unavailable)
//   - Uncapped physical devicePixelRatio (`$s(1) = window.devicePixelRatio || 1`)
//   - rows = 120, bands = 384, horizonRatio = 0.425, farWidth = 0.70, amplitude = 0.50,
//     alphaNear = 0.10, alphaFar = 0.10, pu = 0.03 (`yT(dt) = 0.03^(dt / 16.67ms)`)
const ROWS = 120;
const BANDS = 384;
const HORIZON_RATIO = 0.425;
const FAR_WIDTH = 0.7;
const AMPLITUDE_RATIO = 0.5;
const ALPHA_NEAR = 0.1;
const ALPHA_FAR = 0.1;
const TEMPORAL_BASE = 0.03;
const TEMPORAL_UNIT_MS = 1000 / 60;
const OPEN_Y = 1e9;
const OCCLUSION_EPS = 0.01;
const FLATNESS_BASE = 0.05;

interface PolyRuns {
  x: Float32Array;
  y: Float32Array;
  length: number;
  starts: Int32Array;
  runs: number;
  firstY: number;
  lastY: number;
}

class Skyline2D {
  private buf: Float32Array;
  private len: number;

  constructor(width: number) {
    this.len = Math.max(2, Math.ceil(width) + 2);
    this.buf = new Float32Array(this.len);
    this.buf.fill(OPEN_Y);
  }

  public reset(): void {
    this.buf.fill(OPEN_Y);
  }

  private clampIdx(x: number): number {
    return Math.max(0, Math.min(this.len - 2, Math.floor(x)));
  }

  public at(x: number): number {
    const i = this.clampIdx(x);
    const f = Math.min(1, Math.max(0, x - i));
    return this.buf[i] * (1 - f) + this.buf[i + 1] * f;
  }

  public lowestIn(x0: number, x1: number): number {
    const a = this.clampIdx(x0 - OCCLUSION_EPS);
    const b = Math.min(this.len - 1, this.clampIdx(x1 + OCCLUSION_EPS) + 1);
    let lowest = -1e9;
    for (let i = a; i <= b; i++) {
      if (this.buf[i] > lowest) lowest = this.buf[i];
    }
    return lowest;
  }

  public strokeVisible(ctx: CanvasRenderingContext2D, poly: PolyRuns): void {
    for (let r = 0; r < poly.runs; r++) {
      const start = poly.starts[r];
      const end = r + 1 < poly.runs ? poly.starts[r + 1] : poly.length;
      if (end - start < 2) continue;

      let x0 = poly.x[start];
      let y0 = poly.y[start];
      let diff0 = this.at(x0) - y0;
      let vis = diff0 > 0;
      if (vis) ctx.moveTo(x0, y0);

      for (let i = start + 1; i < end; i++) {
        const x1 = poly.x[i];
        const y1 = poly.y[i];
        const diff1 = this.at(x1) - y1;
        if ((diff1 > 0) !== (diff0 > 0)) {
          const t = diff0 / (diff0 - diff1);
          const cx = x0 + (x1 - x0) * t;
          const cy = y0 + (y1 - y0) * t;
          if (vis) ctx.lineTo(cx, cy);
          else ctx.moveTo(cx, cy);
          vis = diff1 > 0;
        }
        if (vis) ctx.lineTo(x1, y1);
        x0 = x1;
        y0 = y1;
        diff0 = diff1;
      }
    }
  }

  public strokeLevel(ctx: CanvasRenderingContext2D, y: number, x0: number, x1: number): void {
    const lo = Math.max(0, Math.ceil(x0));
    const hi = Math.min(this.len - 1, Math.floor(x1));
    let runStart = -1;
    for (let x = lo; x <= hi + 1; x++) {
      if (x <= hi && y < this.buf[x]) {
        if (runStart < 0) runStart = x;
        continue;
      }
      if (runStart >= 0) {
        ctx.moveTo(Math.max(x0, runStart), y);
        ctx.lineTo(Math.min(x1, x), y);
        runStart = -1;
      }
    }
  }

  public raise(poly: PolyRuns): void {
    for (let r = 0; r < poly.runs; r++) {
      const start = poly.starts[r];
      const end = r + 1 < poly.runs ? poly.starts[r + 1] : poly.length;
      for (let i = start + 1; i < end; i++) {
        const x0 = poly.x[i - 1];
        const x1 = poly.x[i];
        const y0 = poly.y[i - 1];
        const y1 = poly.y[i];
        const lo = Math.max(0, Math.ceil(x0));
        const hi = Math.min(this.len - 1, Math.floor(x1));
        const span = x1 - x0;
        for (let x = lo; x <= hi; x++) {
          const t = span > 0 ? (x - x0) / span : 0;
          const y = y0 + (y1 - y0) * t;
          if (y < this.buf[x]) this.buf[x] = y;
        }
      }
    }
  }
}

function buildCurvedRuns(
  left: number,
  stepX: number,
  baseline: number,
  amp: number,
  ring: Float32Array,
  rowOff: number,
  flatness: number,
  skyline: Skyline2D,
  out: PolyRuns
): void {
  let c = 0;
  let u = 0;
  let active = false;

  const pushPt = (x: number, y: number) => {
    out.x[c] = x;
    out.y[c] = y;
    c += 1;
  };
  const hidden = (x0: number, x1: number, minY: number) => skyline.lowestIn(x0, x1) <= minY - OCCLUSION_EPS;
  const ensureStart = (x: number, y: number) => {
    if (!active) {
      out.starts[u] = c;
      u += 1;
      active = true;
      pushPt(x, y);
    }
  };

  const x0 = left;
  const y0 = baseline - amp * ring[rowOff];
  const xLast = left + (BANDS - 1) * stepX;
  const yLast = baseline - amp * ring[rowOff + BANDS - 1];
  out.firstY = Math.fround(y0);
  out.lastY = Math.fround(yLast);

  let rx = x0;
  let ry = y0;
  let cx = left + stepX;
  let cy = baseline - amp * ring[rowOff + 1];

  for (let j = 1; j < BANDS - 1; j++) {
    const nx = left + (j + 1) * stepX;
    const ny = baseline - amp * ring[rowOff + j + 1];
    const hx = (cx + nx) * 0.5;
    const hy = (cy + ny) * 0.5;

    if (hidden(rx, hx, Math.min(ry, cy, hy))) {
      active = false;
      rx = hx;
      ry = hy;
      cx = nx;
      cy = ny;
      continue;
    }

    ensureStart(rx, ry);
    const dev = Math.hypot(rx - 2 * cx + hx, ry - 2 * cy + hy) / 4;
    const segs = flatness > 0 ? Math.min(4, Math.max(1, Math.ceil(Math.sqrt(dev / flatness)))) : 4;
    for (let s = 1; s <= segs; s++) {
      const t = s / segs;
      const mt = 1 - t;
      pushPt(mt * mt * rx + 2 * mt * t * cx + t * t * hx, mt * mt * ry + 2 * mt * t * cy + t * t * hy);
    }

    rx = hx;
    ry = hy;
    cx = nx;
    cy = ny;
  }

  if (hidden(rx, xLast, Math.min(ry, yLast))) {
    active = false;
  } else {
    ensureStart(rx, ry);
    pushPt(xLast, yLast);
  }

  out.length = c;
  out.runs = u;
}

export const TerrainBackdrop: React.FC<Props> = ({
  audioRef,
  theme,
  enabled,
  paused,
  isPlaybackPaused,
  fpsLimit,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const historyRef = useRef<TerrainHistoryBuffer>({
    rows: ROWS,
    bands: BANDS,
    head: 0,
    count: 0,
    version: 0,
    data: new Float32Array(ROWS * BANDS),
  });
  const playbackPausedRef = useRef<boolean>(isPlaybackPaused);
  playbackPausedRef.current = isPlaybackPaused;

  useEffect(() => {
    if (!enabled) return;
    const host = hostRef.current;
    if (!host) return;

    // Create a fresh canvas element so WebGL2 or 2D context initializes cleanly
    const canvas = document.createElement("canvas");
    canvas.className = "terrain-canvas";
    host.insertBefore(canvas, host.firstChild);

    let glRenderer: WebGLTerrainRenderer | null = createWebGL2TerrainRenderer(canvas);
    let ctx2d: CanvasRenderingContext2D | null = null;
    if (!glRenderer) {
      ctx2d = canvas.getContext("2d");
    }
    canvas.dataset.surface = glRenderer ? "webgl2" : "2d";

    let w = window.innerWidth;
    let h = window.innerHeight;
    // Exact original `$s(1) = window.devicePixelRatio || 1` (uncapped native HiDPI!)
    let dpr = window.devicePixelRatio || 1;
    let skyline2d = new Skyline2D(w);

    const maxPts = (BANDS - 2) * 4 + 4;
    const poly: PolyRuns = {
      x: new Float32Array(maxPts),
      y: new Float32Array(maxPts),
      length: 0,
      starts: new Int32Array(maxPts),
      runs: 0,
      firstY: 0,
      lastY: 0,
    };

    const resize = () => {
      w = window.innerWidth;
      h = window.innerHeight;
      dpr = window.devicePixelRatio || 1;
      if (glRenderer) {
        glRenderer.resize(w, h, dpr);
      } else if (ctx2d) {
        canvas.width = Math.max(1, Math.round(w * dpr));
        canvas.height = Math.max(1, Math.round(h * dpr));
        ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
        skyline2d = new Skyline2D(w);
      }
    };
    resize();
    window.addEventListener("resize", resize);

    let rafId = 0;
    let lastDraw = 0;
    let lastSeq = -1;
    let lastArrivedMs = performance.now();
    let frameIntervalMs = 1000 / 60;
    let frozenOffset = 0;

    const pushRow = (src: Float32Array, intervalMs: number) => {
      const hist = historyRef.current;
      const ring = hist.data;
      const prevHead = hist.head;
      const hadPrev = hist.count > 0;
      const nextHead = (prevHead + ROWS - 1) % ROWS;
      hist.head = nextHead;
      hist.count = Math.min(ROWS, hist.count + 1);
      hist.version += 1;

      const dstOff = nextHead * BANDS;
      const prevOff = prevHead * BANDS;
      const srcLen = src.length;
      const blend =
        hadPrev && intervalMs > 0 ? Math.min(1, Math.pow(TEMPORAL_BASE, intervalMs / TEMPORAL_UNIT_MS)) : 0;

      if (srcLen === BANDS) {
        for (let i = 0; i < BANDS; i++) {
          const val = Math.max(0, Math.min(1, src[i] ?? 0));
          ring[dstOff + i] = blend > 0 ? ring[prevOff + i] * blend + val * (1 - blend) : val;
        }
        return;
      }

      if (srcLen > BANDS) {
        const ratio = srcLen / BANDS;
        for (let i = 0; i < BANDS; i++) {
          const a = Math.floor(i * ratio);
          const b = Math.max(a + 1, Math.floor((i + 1) * ratio));
          let sum = 0;
          for (let k = a; k < b; k++) sum += Math.max(0, Math.min(1, src[k] ?? 0));
          const val = sum / (b - a);
          ring[dstOff + i] = blend > 0 ? ring[prevOff + i] * blend + val * (1 - blend) : val;
        }
        return;
      }

      const step = BANDS > 1 ? (srcLen - 1) / (BANDS - 1) : 0;
      for (let i = 0; i < BANDS; i++) {
        const pos = i * step;
        const i0 = Math.floor(pos);
        const i1 = Math.min(srcLen - 1, i0 + 1);
        const f = pos - i0;
        const val = Math.max(0, Math.min(1, (src[i0] ?? 0) * (1 - f) + (src[i1] ?? 0) * f));
        ring[dstOff + i] = blend > 0 ? ring[prevOff + i] * blend + val * (1 - blend) : val;
      }
    };

    const lineColorCss = theme === "dark" ? "#ffffff" : "#181818";
    const lineRgba: [number, number, number, number] =
      theme === "dark" ? [1, 1, 1, 1] : [24 / 255, 24 / 255, 24 / 255, 1];

    const draw2DFallback = (ctx: CanvasRenderingContext2D, hist: TerrainHistoryBuffer, offset: number) => {
      ctx.clearRect(0, 0, w, h);
      const drawn = hist.count;
      if (drawn === 0) return;

      skyline2d.reset();
      ctx.lineWidth = 1 / dpr;
      ctx.lineJoin = "round";
      ctx.strokeStyle = lineColorCss;

      const ring = hist.data;
      const head = hist.head;
      const horizon = h * HORIZON_RATIO;
      const last = ROWS - 1;
      const flatness = FLATNESS_BASE / dpr;

      for (let s = 0; s < drawn; s++) {
        const pos = s + offset;
        if (pos > last) break;

        const near = Math.max(0, 1 - pos / last);
        const baseline = horizon + (h - horizon) * near * near;
        const rowWidth = w * (FAR_WIDTH + (1 - FAR_WIDTH) * near);
        const left = (w - rowWidth) * 0.5;
        const right = left + rowWidth;
        const stepX = rowWidth / (BANDS - 1);
        const amp = AMPLITUDE_RATIO * h * (0.5 + 0.5 * near);
        const alpha = ALPHA_FAR + (ALPHA_NEAR - ALPHA_FAR) * near;

        const rOff = ((head + s) % ROWS) * BANDS;
        buildCurvedRuns(left, stepX, baseline, amp, ring, rOff, flatness, skyline2d, poly);

        ctx.globalAlpha = alpha;
        ctx.beginPath();
        skyline2d.strokeVisible(ctx, poly);

        const skyL = Math.min(baseline, skyline2d.at(left));
        if (skyL > poly.firstY) {
          ctx.moveTo(left, poly.firstY);
          ctx.lineTo(left, skyL);
        }
        const skyR = Math.min(baseline, skyline2d.at(right));
        if (skyR > poly.lastY) {
          ctx.moveTo(right, poly.lastY);
          ctx.lineTo(right, skyR);
        }

        skyline2d.strokeLevel(ctx, baseline, left, right);
        ctx.stroke();

        skyline2d.raise(poly);
      }
      ctx.globalAlpha = 1;
    };

    const drawFrame = (now: number) => {
      rafId = requestAnimationFrame(drawFrame);
      if (paused) return;

      const minFrameMs = 1000 / Math.max(15, Math.min(60, fpsLimit || 60));
      if (now - lastDraw < minFrameMs - 1) return;
      lastDraw = now;

      const frame = audioRef.current;
      const canAdvance = frame.active && !playbackPausedRef.current;

      if (canAdvance && frame.frameSeq !== lastSeq) {
        const delta = now - lastArrivedMs;
        if (lastSeq >= 0 && delta > 6 && delta < 250) {
          frameIntervalMs += (delta - frameIntervalMs) * 0.2;
        }
        lastSeq = frame.frameSeq;
        lastArrivedMs = now;
        pushRow(frame.terrainRow, frameIntervalMs);
      }

      let offset = frozenOffset;
      if (canAdvance) {
        const elapsed = now - lastArrivedMs;
        const stalled = elapsed > Math.max(4 * frameIntervalMs, 500);
        offset = stalled ? 1 : Math.min(1, Math.max(0, elapsed / Math.max(1, frameIntervalMs)));
        frozenOffset = offset;
      }

      const hist = historyRef.current;
      if (glRenderer) {
        const ok = glRenderer.draw(hist, {
          width: w,
          height: h,
          horizon: h * HORIZON_RATIO,
          farWidth: FAR_WIDTH,
          amplitude: AMPLITUDE_RATIO,
          alphaNear: ALPHA_NEAR,
          alphaFar: ALPHA_FAR,
          pixelRatio: dpr,
          offset,
          curve: true,
          lineRgba,
        });
        if (!ok) {
          // WebGL context lost -> replace canvas with 2D fallback seamlessly
          glRenderer.dispose();
          glRenderer = null;
          const fb = document.createElement("canvas");
          fb.className = "terrain-canvas";
          fb.dataset.surface = "2d";
          canvas.replaceWith(fb);
          ctx2d = fb.getContext("2d");
          if (ctx2d) {
            fb.width = Math.max(1, Math.round(w * dpr));
            fb.height = Math.max(1, Math.round(h * dpr));
            ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
            draw2DFallback(ctx2d, hist, offset);
          }
        }
      } else if (ctx2d) {
        draw2DFallback(ctx2d, hist, offset);
      }
    };

    rafId = requestAnimationFrame(drawFrame);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
      glRenderer?.dispose();
      host.querySelectorAll("canvas.terrain-canvas").forEach((el) => el.remove());
    };
  }, [audioRef, theme, enabled, paused, fpsLimit]);

  if (!enabled) return null;

  return (
    <div ref={hostRef} className="terrain-layer" aria-hidden="true">
      <div className="terrain-ruler">
        {TERRAIN_BANDS.slice(1).map((b) => (
          <span
            key={`tick-${b.label}`}
            className="terrain-ruler-tick"
            style={{ left: `${(b.left * 100).toFixed(3)}%` }}
          />
        ))}
        {TERRAIN_BANDS.map((b) => (
          <span
            key={b.label}
            className="terrain-ruler-band"
            style={{
              left: `${(b.left * 100).toFixed(3)}%`,
              width: `${(b.width * 100).toFixed(3)}%`,
            }}
          >
            {b.label}
          </span>
        ))}
      </div>
    </div>
  );
};
