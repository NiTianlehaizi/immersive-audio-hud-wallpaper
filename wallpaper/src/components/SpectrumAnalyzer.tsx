import React, { useEffect, useMemo, useRef } from "react";
import type { RealtimeAudioFrame } from "../providers/types";
import type { PaperPalette } from "../theme/hctColor";
import { buildHybridSpectrumAxis, freqToHybridX } from "../utils/spectrumAxis";

interface Props {
  audioRef: React.MutableRefObject<RealtimeAudioFrame>;
  palette: PaperPalette;
  paused: boolean;
  fpsLimit: number;
}

const NUM_BARS = 200;
const DB_TICKS = [0, -10, -20, -30, -40, -50, -60];
const HZ_TICKS = [
  { label: "20", f: 20 },
  { label: "200", f: 200 },
  { label: "1K", f: 1000 },
  { label: "2K", f: 2000 },
  { label: "5K", f: 5000 },
  { label: "10K", f: 10000 },
  { label: "20K", f: 20000 },
];

// Exact original decay & peak-hold constants from ImmersivePage (`lm`, `um`, `_m`)
const BAR_DECAY_BASE = 0.3;
const BAR_DECAY_UNIT_MS = 1000 / 30;
const PEAK_HOLD_MS = 500;
const PEAK_FALL_PER_SEC = 0.5;

/**
 * Exact 200-bar Band Power (dB) Frequency Spectrum Analyzer:
 *  - Hybrid linear-log frequency axis (`sm`/`cm`, 20Hz..Nyquist)
 *  - Original `0.3^(dt/33.3ms)` exponential fall + `500ms` peak-hold + `0.5/s` peak drop
 *  - Native physical-pixel Canvas resolution (crisp at 1080p / 2K / 4K)
 */
export const SpectrumAnalyzer: React.FC<Props> = ({ audioRef, palette, paused, fpsLimit }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const levelsRef = useRef<Float32Array>(new Float32Array(NUM_BARS));
  const peaksRef = useRef<Float32Array>(new Float32Array(NUM_BARS));
  const peakHoldUntilRef = useRef<Float64Array>(new Float64Array(NUM_BARS));

  const axis = useMemo(() => buildHybridSpectrumAxis(48000, 8192, NUM_BARS, 20), []);
  const hz200Pct = useMemo(() => freqToHybridX(axis, 200) * 100, [axis]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = 1020;
    let height = 184;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(100, rect.width);
      height = Math.max(60, rect.height);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    let rafId = 0;
    let lastDraw = performance.now();

    const draw = (now: number) => {
      rafId = requestAnimationFrame(draw);
      if (paused) return;
      const minMs = 1000 / Math.max(15, Math.min(60, fpsLimit || 60));
      const dtMs = now - lastDraw;
      if (dtMs < minMs - 1) return;
      lastDraw = now;

      const clampedDt = Math.min(80, Math.max(1, dtMs));
      const decay = Math.pow(BAR_DECAY_BASE, clampedDt / BAR_DECAY_UNIT_MS);
      const peakFall = (PEAK_FALL_PER_SEC * clampedDt) / 1000;

      ctx.clearRect(0, 0, width, height);

      // Horizontal dB gridlines (0 to -60 dB)
      ctx.strokeStyle = palette.grid;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 4]);
      for (let i = 0; i < DB_TICKS.length; i++) {
        const y = Math.round((i / (DB_TICKS.length - 1)) * (height - 2)) + 1;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      const frame = audioRef.current;
      const src = frame.spectrumDb;
      const srcLen = src.length || NUM_BARS;
      const levels = levelsRef.current;
      const peaks = peaksRef.current;
      const holdUntil = peakHoldUntilRef.current;

      // Exact original `ym(width, 200, 1)` bar width & 1px gap
      const gap = 1;
      const barW = Math.max(1, (width - (NUM_BARS - 1) * gap) / NUM_BARS);
      const peakH = Math.max(1.8, Math.min(2.6, barW * 0.65));

      const [ar, ag, ab] = palette.accentRgb;
      const barGrad = ctx.createLinearGradient(0, 0, 0, height);
      barGrad.addColorStop(0, `rgba(${ar}, ${ag}, ${ab}, 0.96)`);
      barGrad.addColorStop(0.55, `rgba(${Math.min(255, ar + 30)}, ${Math.min(255, ag + 30)}, ${Math.min(255, ab + 28)}, 0.88)`);
      barGrad.addColorStop(1, "rgba(235, 232, 242, 0.78)");

      ctx.fillStyle = barGrad;
      for (let i = 0; i < NUM_BARS; i++) {
        let target = 0;
        if (frame.active) {
          const sIdx =
            srcLen === NUM_BARS
              ? i
              : Math.min(srcLen - 1, Math.floor((i * srcLen) / NUM_BARS));
          const db = src[sIdx] ?? -60;
          target = Math.max(0, Math.min(1, (db + 60) / 60));
        }

        const prev = levels[i];
        const decayed = prev * decay;
        const next = target > decayed ? target : decayed;
        levels[i] = Math.abs(next - target) < 0.001 ? target : next;

        const barH = Math.round(levels[i] * height);
        if (barH > 0) {
          ctx.fillRect(i * (barW + gap), height - barH, barW, barH);
        }

        // Exact original peak-hold physics (`vm`)
        if (levels[i] >= peaks[i]) {
          peaks[i] = levels[i];
          holdUntil[i] = now + PEAK_HOLD_MS;
        } else if (now >= holdUntil[i]) {
          peaks[i] = Math.max(levels[i], peaks[i] - peakFall);
        }
      }

      // Draw crisp peak-hold caps (`nh = 2px`, `rh = 1px` gap above bar)
      ctx.fillStyle = palette.hot;
      for (let i = 0; i < NUM_BARS; i++) {
        const ph = Math.round(peaks[i] * height);
        if (ph <= 1) continue;
        const py = Math.max(0, height - ph - 1 - peakH);
        ctx.fillRect(i * (barW + gap), py, barW, peakH);
      }
    };

    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [audioRef, palette, paused, fpsLimit]);

  return (
    <div className="spectrum-section">
      <div className="spectrum-hz-axis">
        <span
          className="spectrum-caption"
          style={{ left: `calc(${hz200Pct.toFixed(2)}% + calc(40 * var(--u)))` }}
        >
          band power · dB
        </span>
        {HZ_TICKS.map((t) => (
          <span
            key={t.label}
            className="spectrum-hz-tick"
            style={{ left: `${(freqToHybridX(axis, t.f) * 100).toFixed(2)}%` }}
          >
            {t.label}
          </span>
        ))}
      </div>

      <div className="spectrum-body">
        <div className="spectrum-db-axis">
          {DB_TICKS.map((db) => (
            <span key={db}>{db}</span>
          ))}
        </div>
        <div className="spectrum-plot">
          <canvas ref={canvasRef} className="spectrum-canvas" />
        </div>
      </div>
    </div>
  );
};
