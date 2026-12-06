import React, { useEffect, useRef, useState } from "react";
import type { OfflineAnalysis, WaveformMode } from "../providers/types";
import type { PaperPalette } from "../theme/hctColor";
import { formatTime } from "../utils/format";

interface Props {
  analysis: OfflineAnalysis;
  position: number;
  duration: number;
  canSeek: boolean;
  mode: WaveformMode;
  palette: PaperPalette;
  onSeek: (sec: number) => void;
  onChangeMode: (mode: WaveformMode) => void;
}

const WAVEFORM_MODES: { id: WaveformMode; label: string }[] = [
  { id: "rms", label: "全频 RMS" },
  { id: "weighted", label: "A 计权" },
  { id: "midHigh", label: "中高频" },
  { id: "layers", label: "三频叠加" },
  { id: "lanes", label: "三频分道" },
];

const RULER_RATIOS = [0, 0.25, 0.5, 0.75, 1];

/**
 * Exact 5-Mode Interactive Waveform Seekbar matching foo-webview-default-theme:
 *  - 5 evenly spaced ruler timestamps (0%, 25%, 50%, 75%, 100%) with vertical tick marks
 *  - Full-height vertical playhead + bottom baseline hairline
 *  - 5-item Chinese dropdown menu (全频 RMS / A 计权 / 中高频 / 三频叠加 / 三频分道)
 *  - Isolated pointer events so clicking the mode chip never triggers track pointer capture
 */
export const WaveformSeekbar: React.FC<Props> = ({
  analysis,
  position,
  duration,
  canSeek,
  mode,
  palette,
  onSeek,
  onChangeMode,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastModeToggleRef = useRef<number>(0);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const progress = duration > 0 ? Math.max(0, Math.min(1, position / duration)) : 0;
  const activeRatio = dragging && hoverRatio !== null ? hoverRatio : progress;
  const displayTime = duration > 0 ? activeRatio * duration : position;

  // Close dropdown on outside pointerdown
  useEffect(() => {
    if (!menuOpen) return;
    const onDocDown = () => setMenuOpen(false);
    window.addEventListener("pointerdown", onDocDown);
    return () => window.removeEventListener("pointerdown", onDocDown);
  }, [menuOpen]);

  const computeRatio = (clientX: number): number => {
    const el = containerRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (menuOpen) setMenuOpen(false);
    if (!canSeek || duration <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const r = computeRatio(e.clientX);
    setDragging(true);
    setHoverRatio(r);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = computeRatio(e.clientX);
    setHoverRatio(r);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    const r = computeRatio(e.clientX);
    if (canSeek && duration > 0) {
      onSeek(r * duration);
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(100, rect.width);
      const h = Math.max(40, rect.height);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const wf = analysis.waveform;
      const hasData = wf.rms.length > 0 || wf.low.length > 0;
      const barCount = Math.min(Math.floor(w / 2.0), 460);
      const step = w / barCount;
      const barW = Math.max(1.1, step - 0.55);

      // Peak-preserving sampling so transient spikes stay razor-sharp like original foo-webview-default-theme
      const sampleAt = (arr: number[], idx: number): number => {
        if (!arr.length) return 0;
        const startF = (idx / Math.max(1, barCount)) * arr.length;
        const endF = ((idx + 1) / Math.max(1, barCount)) * arr.length;
        const i0 = Math.max(0, Math.min(arr.length - 1, Math.floor(startF)));
        const i1 = Math.max(i0, Math.min(arr.length - 1, Math.floor(endF)));
        if (i1 > i0) {
          let mx = 0;
          for (let k = i0; k <= i1; k++) {
            if (arr[k] > mx) mx = arr[k];
          }
          return mx;
        }
        const pos = (idx / Math.max(1, barCount - 1)) * (arr.length - 1);
        const a = Math.floor(pos);
        const b = Math.min(arr.length - 1, a + 1);
        const f = pos - a;
        return arr[a] * (1 - f) + arr[b] * f;
      };

      const plotH = h - 4;

      if (mode === "lanes" && hasData && wf.low.length > 0) {
        // 3 separate horizontal lanes: high (top), mid (middle), low (bottom)
        const laneH = plotH / 3;
        const lanes = [
          { arr: wf.high, color: palette.waveHigh, yMid: laneH * 0.5 },
          { arr: wf.mid, color: palette.waveMid, yMid: laneH * 1.5 },
          { arr: wf.low, color: palette.waveLow, yMid: laneH * 2.5 },
        ];
        for (const lane of lanes) {
          ctx.strokeStyle = palette.grid;
          ctx.lineWidth = 0.75;
          ctx.beginPath();
          ctx.moveTo(0, lane.yMid);
          ctx.lineTo(w, lane.yMid);
          ctx.stroke();

          const maxA = laneH * 0.44;
          for (let i = 0; i < barCount; i++) {
            const u = i / Math.max(1, barCount - 1);
            const played = u <= activeRatio;
            const amp = Math.max(0.9, sampleAt(lane.arr, i) * maxA);
            ctx.fillStyle = played ? lane.color : palette.waveIdle;
            ctx.fillRect(i * step, lane.yMid - amp, barW, amp * 2);
          }
        }
      } else {
        const midY = plotH * 0.5;
        const maxAmp = plotH * 0.485;

        for (let i = 0; i < barCount; i++) {
          const u = i / Math.max(1, barCount - 1);
          const played = u <= activeRatio;
          const x = i * step;

          if (!hasData) {
            const idleH = 1.2;
            ctx.fillStyle = played ? palette.ink : palette.waveIdle;
            ctx.fillRect(x, midY - idleH, barW, idleH * 2);
            continue;
          }

          const l = sampleAt(wf.low, i);
          const m = sampleAt(wf.mid, i);
          const hi = sampleAt(wf.high, i);
          const r = sampleAt(wf.rms, i);

          // Unrecorded future slots in WE Native mode sit on a clean subtle center hairline
          if (l <= 0.001 && m <= 0.001 && hi <= 0.001 && r <= 0.001) {
            const idleH = 1.0;
            ctx.fillStyle = played ? palette.waveLow : "rgba(170, 170, 178, 0.16)";
            ctx.fillRect(x, midY - idleH, barW, idleH * 2);
            continue;
          }

          if (mode === "rms" || !wf.low.length) {
            const amp = Math.max(1.2, r * maxAmp);
            ctx.fillStyle = played ? palette.ink : palette.waveIdle;
            ctx.fillRect(x, midY - amp, barW, amp * 2);
          } else if (mode === "weighted") {
            // A-weighted perceptual emphasis (mid + high dominant, attenuated sub-bass)
            const aw = Math.min(1, l * 0.35 + m * 0.95 + hi * 0.65);
            const amp = Math.max(1.2, aw * maxAmp);
            ctx.fillStyle = played ? palette.ink : palette.waveIdle;
            ctx.fillRect(x, midY - amp, barW, amp * 2);
          } else if (mode === "midHigh") {
            // Mid + High focus (vocals & transients)
            const mh = Math.min(1, m * 0.78 + hi * 0.92);
            const amp = Math.max(1.2, mh * maxAmp);
            ctx.fillStyle = played ? palette.hot : palette.waveIdle;
            ctx.fillRect(x, midY - amp, barW, amp * 2);
          } else {
            // "layers" (三频叠加 - aligned to original full-height outer spikes + bright mid/high core)
            const aLow = Math.max(1.4, Math.max(r, l) * maxAmp);
            const aMid = Math.max(1.0, Math.min(aLow, m * maxAmp * 0.86));
            const aHigh = Math.max(0.7, Math.min(aMid, hi * maxAmp * 0.64));

            ctx.fillStyle = played ? palette.waveLow : "rgba(170, 170, 178, 0.24)";
            ctx.fillRect(x, midY - aLow, barW, aLow * 2);

            ctx.fillStyle = played ? palette.waveMid : "rgba(205, 205, 214, 0.27)";
            ctx.fillRect(x, midY - aMid, barW, aMid * 2);

            ctx.fillStyle = played ? palette.waveHigh : "rgba(235, 235, 242, 0.24)";
            ctx.fillRect(x, midY - aHigh, barW, aHigh * 2);
          }
        }
      }

      // Bottom horizontal baseline hairline matching screenshot #2
      ctx.strokeStyle = palette.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, h - 0.5);
      ctx.lineTo(w, h - 0.5);
      ctx.stroke();

      // Full-height crisp playhead line
      const px = Math.max(1, Math.min(w - 1, activeRatio * w));
      ctx.strokeStyle = palette.hot;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();

      if (hoverRatio !== null && !dragging && canSeek) {
        const hx = hoverRatio * w;
        ctx.strokeStyle = "rgba(255,255,255,0.35)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(hx, 0);
        ctx.lineTo(hx, h);
        ctx.stroke();
      }
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [analysis, activeRatio, hoverRatio, dragging, canSeek, mode, palette]);

  const currentLabel = WAVEFORM_MODES.find((m) => m.id === mode)?.label || "三频叠加";

  return (
    <div className="waveform-section">
      {/* 5-Tick Ruler (0%, 25%, 50%, 75%, 100%) with vertical tick marks matching screenshot #2 */}
      <div className="waveform-ruler">
        {RULER_RATIOS.map((ratio, idx) => {
          const tooClose = Math.abs(activeRatio - ratio) < 0.065;
          const isFirst = idx === 0;
          const isLast = idx === RULER_RATIOS.length - 1;
          const cls = isFirst
            ? "ruler-mark ruler-first"
            : isLast
              ? "ruler-mark ruler-last"
              : "ruler-mark";
          return (
            <span
              key={ratio}
              className={cls}
              style={{
                left: `${ratio * 100}%`,
                opacity: tooClose ? 0 : 1,
              }}
            >
              {duration > 0 ? formatTime(duration * ratio) : isFirst ? "0:00" : "—"}
              <i className="ruler-tick-line" aria-hidden="true" />
            </span>
          );
        })}

        <span
          className="playhead-pill"
          style={{ left: `${Math.max(3, Math.min(97, activeRatio * 100)).toFixed(2)}%` }}
        >
          {formatTime(displayTime, true)}
        </span>
      </div>

      <div
        ref={containerRef}
        className={`waveform-track ${canSeek ? "seekable" : ""}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          if (!dragging) setHoverRatio(null);
        }}
      >
        {mode === "lanes" && (
          <div className="waveform-lane-labels" aria-hidden="true">
            <span>high</span>
            <span>mid</span>
            <span>low</span>
          </div>
        )}

        <canvas ref={canvasRef} className="waveform-canvas" />

        {analysis.status === "pending" && (
          <span className="waveform-status-badge">正在解析 PCM…</span>
        )}

        {/* Mode Selector Chip & 5-Option Menu (instant pointerdown for WE OSR CEF + dedupe!) */}
        <div
          className="waveform-mode-wrap"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="waveform-mode-chip"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              e.stopPropagation();
              const now = performance.now();
              if (now - lastModeToggleRef.current < 160) return;
              lastModeToggleRef.current = now;
              setMenuOpen((o) => !o);
            }}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const now = performance.now();
              if (now - lastModeToggleRef.current < 160) return;
              lastModeToggleRef.current = now;
              setMenuOpen((o) => !o);
            }}
            title="切换波形显示模式"
          >
            {mode === "layers" ? (
              <>
                <i className="band-dot band-low" />
                <span>low</span>
                <i className="band-dot band-mid" />
                <span>mid</span>
                <i className="band-dot band-high" />
                <span>high</span>
                <span>▾</span>
              </>
            ) : (
              <span>{currentLabel} ▾</span>
            )}
          </button>

          {menuOpen && (
            <div className="waveform-mode-menu" role="menu">
              {WAVEFORM_MODES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={mode === item.id}
                  className={`waveform-mode-option ${mode === item.id ? "selected" : ""}`}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onChangeMode(item.id);
                    setMenuOpen(false);
                  }}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onChangeMode(item.id);
                    setMenuOpen(false);
                  }}
                >
                  <span className="wf-opt-check">{mode === item.id ? "✓" : ""}</span>
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
