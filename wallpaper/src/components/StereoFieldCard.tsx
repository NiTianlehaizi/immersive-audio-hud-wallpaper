/**
 * SPDX-License-Identifier: AGPL-3.0-only
 * Adapted from NereaFantasia/foo-webview-default-theme v0.4.0 (AGPL-3.0-only).
 * Modified 2026-12 for Steam Wallpaper Engine Web Wallpaper runtime & DPI-normalized rendering.
 */
import React, { useEffect, useMemo, useRef } from "react";
import type { RealtimeAudioFrame } from "../providers/types";
import type { PaperPalette } from "../theme/hctColor";
import { formatBalance } from "../utils/format";

interface Props {
  audioRef: React.MutableRefObject<RealtimeAudioFrame>;
  palette: PaperPalette;
  paused: boolean;
  isPlaybackPaused: boolean;
  fpsLimit: number;
}

interface XYPoint {
  x: number;
  y: number;
}

interface TraceWindow {
  points: XYPoint[];
  at: number;
  span: number;
}

// Exact constants from foo-webview-default-theme v0.4.0 `Uh` / `Rh`:
//   - 30ms waveform window (`Sh = 0.03`), 40ms phosphor half-life (`jh`), 190ms persistence horizon (`Ah`)
//   - Inverse beam-velocity brightness (`Mh(d) = d > 2 ? 2 / d : 1`) quantized into 10 Path2D alpha buckets (`0..9`)
//   - Radial gradient stroke (`Hh`): neutral white/cream core -> `--paper-ink` outer loops
const RETICLE_SIZE = 96;
const SPAN_MS = 30;
const HALF_LIFE_MS = 40;
const MIN_ALPHA = Math.pow(2, -9.5 / 2); // ~0.03716
const MAX_AGE_MS = HALF_LIFE_MS * Math.log2(1 / MIN_ALPHA); // 190 ms

function buildRimTicksPath(size: number): string {
  const half = size / 2;
  const outer = half - 0.5;
  const inner = outer - 3;
  const pt = (r: number, rad: number) =>
    `${(half + r * Math.cos(rad)).toFixed(2)} ${(half + r * Math.sin(rad)).toFixed(2)}`;
  let d = "";
  for (let deg = 15; deg < 360; deg += 15) {
    if (deg % 45 === 0) continue;
    const rad = (deg * Math.PI) / 180;
    d += `M${pt(outer, rad)}L${pt(inner, rad)}`;
  }
  return d;
}

function phosphorDecay(ageMs: number): number {
  return ageMs > 0 ? Math.pow(0.5, ageMs / HALF_LIFE_MS) : 1;
}

function velocityWeight(segLenPx: number): number {
  return segLenPx > 2 ? 2 / segLenPx : 1;
}

function alphaToBucket(alpha: number): number | null {
  return alpha >= MIN_ALPHA ? Math.min(9, Math.max(0, Math.round(-2 * Math.log2(alpha)))) : null;
}

function bucketToAlpha(bucket: number): number {
  return Math.pow(2, -bucket / 2);
}

function windowEnd(w: TraceWindow, next?: TraceWindow): number {
  return Math.min(w.at + w.span, next ? next.at : Infinity);
}

export const StereoFieldCard: React.FC<Props> = ({
  audioRef,
  palette,
  paused,
  isPlaybackPaused,
  fpsLimit,
}) => {
  const scopeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const corrTextRef = useRef<HTMLSpanElement | null>(null);
  const corrCursorRef = useRef<HTMLSpanElement | null>(null);
  const widthTextRef = useRef<HTMLSpanElement | null>(null);
  const balTextRef = useRef<HTMLSpanElement | null>(null);

  const rimTicksD = useMemo(() => buildRimTicksPath(RETICLE_SIZE), []);

  const liveRef = useRef({ palette, paused, isPlaybackPaused, fpsLimit });
  liveRef.current = { palette, paused, isPlaybackPaused, fpsLimit };

  useEffect(() => {
    const canvas = scopeCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let size = 128;
    let dpr = window.devicePixelRatio || 1;
    let lineWidth = 1;
    let grad: CanvasGradient | string = palette.ink;
    let gradKey = "";

    const updateGradient = () => {
      const p = liveRef.current.palette;
      const key = `${size}|${p.text1}|${p.ink}`;
      if (key === gradKey) return;
      gradKey = key;
      const half = size * 0.5;
      const g = ctx.createRadialGradient(half, half, 0, half, half, half);
      g.addColorStop(0, p.text1);
      g.addColorStop(1, p.ink);
      grad = g;
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      size = Math.max(64, Math.min(rect.width, rect.height));
      dpr = window.devicePixelRatio || 1;
      lineWidth = Math.max(1, Math.round(dpr)) / dpr;
      const targetPx = Math.max(1, Math.round(size * dpr));
      if (canvas.width !== targetPx || canvas.height !== targetPx) {
        canvas.width = targetPx;
        canvas.height = targetPx;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      gradKey = "";
      updateGradient();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    let windows: TraceWindow[] = [];
    let frozenAt: number | null = null;
    let lastPushedSeq = -1;
    let rafId = 0;
    let lastDraw = 0;
    let lastDomUpdate = 0;

    const draw = (now: number) => {
      rafId = requestAnimationFrame(draw);
      const { paused: isWePaused, isPlaybackPaused: isPbPaused, fpsLimit: cap } = liveRef.current;
      if (isWePaused) return;

      const minMs = 1000 / Math.max(15, Math.min(60, cap || 60));
      if (now - lastDraw < minMs - 1) return;
      lastDraw = now;

      updateGradient();
      const frame = audioRef.current;

      // Freeze / resume phosphor window timestamps cleanly when music pauses/resumes (exact original `held` behavior)
      if (isPbPaused || !frame.active) {
        if (frozenAt === null) frozenAt = now;
      } else {
        if (frozenAt !== null) {
          const pausedSpan = now - frozenAt;
          windows = windows.map((w) => ({ ...w, at: w.at + pausedSpan }));
          frozenAt = null;
        }
        if (frame.frameSeq !== lastPushedSeq && frame.scopeL.length >= 2) {
          lastPushedSeq = frame.frameSeq;
          const n = Math.min(frame.scopeL.length, frame.scopeR.length);
          const pts: XYPoint[] = new Array(n);
          for (let i = 0; i < n; i++) {
            const l = frame.scopeL[i] ?? 0;
            const r = frame.scopeR[i] ?? 0;
            // Verbatim `lh(left, right)` from foo-webview-default-theme v0.4.0 (`ImmersivePage.js`):
            // x = (left - right) * SQRT1_2, y = (left + right) * SQRT1_2
            pts[i] = {
              x: (l - r) * Math.SQRT1_2,
              y: (l + r) * Math.SQRT1_2,
            };
          }
          windows = windows.filter((w, idx) => windowEnd(w, windows[idx + 1]) >= now - MAX_AGE_MS);
          windows.push({ points: pts, at: now - SPAN_MS + 20, span: SPAN_MS });
        }
      }

      const refTime = frozenAt ?? now;
      windows = windows.filter((w, idx) => windowEnd(w, windows[idx + 1]) >= refTime - MAX_AGE_MS);

      ctx.clearRect(0, 0, size, size);

      if (windows.length > 0) {
        const half = size * 0.5;
        const buckets = new Map<number, Path2D>();
        const getPath = (b: number) => {
          let p = buckets.get(b);
          if (!p) {
            p = new Path2D();
            buckets.set(b, p);
          }
          return p;
        };

        // Exact `Rh` segment bucketing by exponential age decay * inverse beam velocity
        for (let wIdx = 0; wIdx < windows.length; wIdx++) {
          const win = windows[wIdx];
          const pts = win.points;
          if (pts.length < 2 || win.span <= 0) continue;

          const dtPerPt = win.span / pts.length;
          const stopTime = Math.min(refTime, windowEnd(win, windows[wIdx + 1]));
          const startIdx = Math.max(1, Math.ceil((refTime - MAX_AGE_MS - win.at) / dtPerPt));
          const endIdx = Math.min(pts.length - 1, Math.floor((stopTime - win.at) / dtPerPt));

          let prevBucket: number | null = null;
          for (let i = startIdx; i <= endIdx; i++) {
            const p0 = pts[i - 1];
            const p1 = pts[i];
            const x0 = half + p0.x * half;
            const y0 = half - p0.y * half;
            const x1 = half + p1.x * half;
            const y1 = half - p1.y * half;

            const age = refTime - (win.at + i * dtPerPt);
            // Normalize segment length to original 96px reference canvas so outer flame velocity-weight matches 1:1 at any UI scale/DPI!
            const segLen = Math.hypot(x1 - x0, y1 - y0) * (RETICLE_SIZE / Math.max(48, size));
            const b = alphaToBucket(phosphorDecay(age) * velocityWeight(segLen));
            if (b !== null) {
              const path = getPath(b);
              if (b !== prevBucket) {
                path.moveTo(x0, y0);
              }
              path.lineTo(x1, y1);
            }
            prevBucket = b;
          }
        }

        ctx.strokeStyle = grad;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.lineWidth = lineWidth;
        for (const [b, path] of buckets) {
          ctx.globalAlpha = bucketToAlpha(b);
          ctx.stroke(path);
        }
        ctx.globalAlpha = 1;
      }

      if (now - lastDomUpdate >= 66) {
        lastDomUpdate = now;
        const hasReading = frame.active || windows.length > 0;
        const corr = hasReading ? frame.correlation : 0;
        const corrFixed = corr.toFixed(2);
        const corrStr = hasReading
          ? corrFixed === "0.00" || corrFixed === "-0.00"
            ? "0.00"
            : corr > 0
              ? `+${corrFixed}`
              : corrFixed
          : "—";
        if (corrTextRef.current) corrTextRef.current.textContent = corrStr;
        if (corrCursorRef.current) {
          const pct = Math.max(0, Math.min(100, ((corr + 1) / 2) * 100));
          corrCursorRef.current.style.left = `${pct.toFixed(1)}%`;
          corrCursorRef.current.dataset.negative = corrStr.startsWith("-") ? "true" : "false";
        }
        if (widthTextRef.current) {
          widthTextRef.current.textContent = hasReading ? frame.width.toFixed(2) : "—";
        }
        if (balTextRef.current) {
          balTextRef.current.textContent = hasReading ? formatBalance(frame.balanceDb) : "—";
        }
      }
    };

    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [audioRef]);

  const half = RETICLE_SIZE / 2;

  return (
    <div className="stereo-cell">
      <div className="scope-box">
        {/* Exact Original SVG Polar Reticle (`_scope_6bppm_1`: inscribed solid circle, r/2 dashed circle, 4 axes, 15° rim ticks) */}
        <svg
          className="scope-reticle-svg"
          viewBox={`0 0 ${RETICLE_SIZE} ${RETICLE_SIZE}`}
          aria-hidden="true"
        >
          <circle cx={half} cy={half} r={half - 0.5} className="scope-ring" />
          <circle cx={half} cy={half} r={RETICLE_SIZE / 4} className="scope-ring scope-ring-half" />
          <line x1={0} y1={0} x2={RETICLE_SIZE} y2={RETICLE_SIZE} className="scope-axis" />
          <line x1={RETICLE_SIZE} y1={0} x2={0} y2={RETICLE_SIZE} className="scope-axis" />
          <line x1={half} y1={0} x2={half} y2={RETICLE_SIZE} className="scope-axis" />
          <line x1={0} y1={half} x2={RETICLE_SIZE} y2={half} className="scope-axis" />
          <path d={rimTicksD} className="scope-rim-ticks" />
        </svg>
        <canvas ref={scopeCanvasRef} className="scope-canvas" />
        <span className="scope-corner scope-l">L</span>
        <span className="scope-corner scope-r">R</span>
      </div>

      <div className="stereo-readouts">
        <div className="stereo-corr-header">
          <span className="telemetry-key">Correlation</span>
          <span ref={corrTextRef} className="stereo-corr-val">
            —
          </span>
        </div>

        <div className="meter-rail">
          <span className="meter-rail-mid" />
          <span ref={corrCursorRef} className="meter-cursor" style={{ left: "50%" }} />
        </div>
        <div className="meter-scale-labels">
          <span>-1</span>
          <span>0</span>
          <span>+1</span>
        </div>

        <div className="stereo-wb-row">
          <span className="stereo-wb-item">
            <em className="telemetry-key-inline">W</em>{" "}
            <strong ref={widthTextRef} className="telemetry-val-sm">
              —
            </strong>
          </span>
          <span className="stereo-wb-item">
            <em className="telemetry-key-inline">B</em>{" "}
            <strong ref={balTextRef} className="telemetry-val-sm">
              —
            </strong>
          </span>
        </div>
      </div>
    </div>
  );
};
