/**
 * SPDX-License-Identifier: AGPL-3.0-only
 * Beat pendulum math adapted from NereaFantasia/foo-webview-default-theme v0.4.0 (AGPL-3.0-only).
 * Modified 2026-12 for Steam Wallpaper Engine Web Wallpaper runtime.
 */
import React, { useEffect, useRef } from "react";
import type { OfflineAnalysis } from "../providers/types";
import { formatTime } from "../utils/format";

interface Props {
  analysis: OfflineAnalysis;
  genre: string;
  position: number;
  duration: number;
  isPlaying: boolean;
  paused?: boolean;
}

// Verbatim v0.4.0 metronome pendulum math (`i_`, `a_`, `o_`, `s_` in ImmersivePage.js)
function computeBeatFloat(
  bpm: number | null,
  beats: number[],
  t: number
): number | null {
  if (!Number.isFinite(t)) return null;
  if (beats.length >= 2) {
    const first = beats[0] ?? 0;
    const last = beats[beats.length - 1] ?? 0;
    const avg = (last - first) / (beats.length - 1);
    if (avg > 0) {
      if (t < first) return (t - first) / avg;
      if (t >= last) return beats.length - 1 + (t - last) / avg;
      let lo = 0;
      let hi = beats.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if ((beats[mid] ?? 0) <= t) lo = mid;
        else hi = mid;
      }
      const b0 = beats[lo] ?? 0;
      const b1 = beats[lo + 1] ?? b0;
      return lo + (b1 > b0 ? (t - b0) / (b1 - b0) : 0);
    }
  }
  if (bpm && bpm > 0) {
    return (t * bpm) / 60;
  }
  return null;
}

/** Triangle-wave pendulum position in [0..1] (0 on even beats, 1 on odd beats) */
function pendulumPos(beatFloat: number | null): number {
  if (beatFloat === null) return 0.5;
  const phase = ((beatFloat % 2) + 2) % 2;
  return phase <= 1 ? phase : 2 - phase;
}

/** Beat-impact pulse factor in [0..1] right as the marker strikes either end of the rail */
function strikePulse(s: number): number {
  const EDGE_WINDOW = 0.22;
  return Math.max(0, 1 - Math.min(s, 1 - s) / EDGE_WINDOW);
}

/** 4-beat bar dot index (0..3) */
function barDotIndex(beatFloat: number | null): number {
  if (beatFloat === null) return -1;
  return ((Math.floor(beatFloat) % 4) + 4) % 4;
}

export const BpmDurationRow: React.FC<Props> = ({
  analysis,
  genre,
  position,
  duration,
  isPlaying,
  paused = false,
}) => {
  const bpm = analysis.bpm;
  const remain = duration > 0 ? Math.max(0, duration - position) : 0;

  const markerRef = useRef<HTMLSpanElement | null>(null);
  const dotRefs = useRef<(HTMLElement | null)[]>([null, null, null, null]);

  // Smooth high-precision playback clock synced from props so rAF pendulum runs at true 60fps
  const clockRef = useRef({
    basePos: position,
    syncedAtMs: performance.now(),
    isPlaying,
    paused,
    bpm,
    beats: analysis.beats,
  });

  useEffect(() => {
    clockRef.current = {
      basePos: position,
      syncedAtMs: performance.now(),
      isPlaying,
      paused,
      bpm,
      beats: analysis.beats,
    };
  }, [position, isPlaying, paused, bpm, analysis.beats]);

  useEffect(() => {
    let rafId = 0;
    let lastLitDot = -2;

    const renderPendulum = (nowMs: number) => {
      const c = clockRef.current;
      const elapsedSec = c.isPlaying && !c.paused ? Math.max(0, (nowMs - c.syncedAtMs) / 1000) : 0;
      const curT = c.basePos + elapsedSec;
      const beatF = c.bpm || c.beats.length >= 2 ? computeBeatFloat(c.bpm, c.beats, curT) : null;
      const s = pendulumPos(beatF);
      const d = beatF !== null && c.isPlaying ? strikePulse(s) : 0;

      const marker = markerRef.current;
      if (marker) {
        // Verbatim v0.4.0 dimensions: width 4 -> 7, overshoot 3 -> 8 on beat strike
        const w = 4 + 3 * d;
        const p = 3 + 5 * d;
        // Swing across 6%..94% of rail width (`l_ = 8` on 136px track)
        const leftPct = 6 + s * 88;
        marker.style.left = `${leftPct.toFixed(2)}%`;
        marker.style.width = `calc(${w.toFixed(2)} * var(--u))`;
        marker.style.top = `calc(${(-p).toFixed(2)} * var(--u))`;
        marker.style.bottom = `calc(${(-p).toFixed(2)} * var(--u))`;
        marker.style.opacity = beatF !== null ? "1" : "0.35";
      }

      const litIdx = c.isPlaying ? barDotIndex(beatF) : -1;
      if (litIdx !== lastLitDot) {
        lastLitDot = litIdx;
        for (let i = 0; i < 4; i++) {
          const el = dotRefs.current[i];
          if (el) {
            if (i === litIdx) el.classList.add("lit");
            else el.classList.remove("lit");
          }
        }
      }

      if (c.isPlaying && !c.paused && (c.bpm || c.beats.length >= 2)) {
        rafId = requestAnimationFrame(renderPendulum);
      } else {
        rafId = 0;
      }
    };

    renderPendulum(performance.now());

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [isPlaying, paused, bpm, analysis.beats, position]);

  return (
    <>
      <div className="bpm-cell">
        <span className="telemetry-key">BPM</span>
        <div className="meter-rail bpm-rail" aria-hidden="true">
          <span className="bpm-rail-tick" style={{ left: "0%" }} />
          <span className="bpm-rail-tick" style={{ left: "50%" }} />
          <span className="bpm-rail-tick" style={{ left: "100%" }} />
          <span ref={markerRef} className="meter-cursor bpm-pendulum-marker" />
        </div>
        <div className="bpm-value">{bpm ? Math.round(bpm) : "—"}</div>
        <div className="bpm-beat-row">
          <span className="telemetry-key-inline">Beat</span>
          <span className="beat-dots">
            {[0, 1, 2, 3].map((i) => (
              <i
                key={i}
                ref={(el) => {
                  dotRefs.current[i] = el;
                }}
                className="beat-dot"
              />
            ))}
          </span>
        </div>
      </div>

      <div className="genre-cell">
        <span className="telemetry-key">Genre</span>
        <div className="genre-value">{genre || "—"}</div>
      </div>

      <div className="duration-cell">
        <span className="telemetry-key">Duration</span>
        <div className="duration-value">{duration > 0 ? formatTime(duration) : "—"}</div>
        <div className="duration-remain">
          <span className="telemetry-key-inline">Remain</span>{" "}
          <span>{duration > 0 ? `-${formatTime(remain)}` : "—"}</span>
        </div>
      </div>
    </>
  );
};
