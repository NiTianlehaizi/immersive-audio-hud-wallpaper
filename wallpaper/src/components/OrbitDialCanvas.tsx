import React, { useEffect, useRef } from "react";
import type { PaperPalette } from "../theme/hctColor";

interface Props {
  palette: PaperPalette;
  theme: "dark" | "light";
  showCompass: boolean;
  stageScale: number;
  stageOrigin: { x: number; y: number };
  positionSeconds: number;
  isPlaying: boolean;
  paused: boolean;
  fpsLimit: number;
}

// Flicker-free 1:1 port of foo-webview-default-theme v0.4.0 `Gf` + `Bf` + `Yc`:
//   - Persistent single rAF loop (palette/theme/pos stored in refs so rAF NEVER tears down or blanks canvas!)
//   - Canvas width/height only resized when physical pixel dimensions actually change, followed by immediate synchronous paint
//   - Exact integer dash counts + `ctx.rotate()` around origin (eliminates Chromium/Skia `arc(a, a+2π)` dash-phase popping!)
//   - Inner dashed ring (r=304, +0.10 rad/s), outer dashed ring (r=386, +0.065 rad/s), 24 spokes (-0.16 rad/s) rotate even when paused!
const DIAL_CENTER = { x: 380, y: 512 };
const EXTENT = 450;
const DASHED = { inner: 304, outer: 386 };
const SPOKES = { outer: 434, innerLong: 402, innerShort: 418 };
const DOTS = [
  { radius: 440, degrees: 202, diameter: 10 },
  { radius: 416, degrees: 16, diameter: 8 },
  { radius: 366, degrees: 300, diameter: 6 },
  { radius: 328, degrees: 128, diameter: 6 },
];
const SPEEDS = { inner: 0.1, spokes: -0.16, outer: 0.065 };
const TWO_PI = Math.PI * 2;
const DEG_TO_RAD = Math.PI / 180;
const MAX_STEP_MS = 100;

const SPOKE_LIST = Array.from({ length: 24 }, (_, n) => {
  const long = n % 6 === 0;
  return {
    angle: (n * TWO_PI) / 24,
    from: long ? SPOKES.innerLong : SPOKES.innerShort,
    to: SPOKES.outer,
    long,
  };
});

/** Compute seamless integer-count `[dash, gap]` pattern around circumference `2πR` so the seam never pops or shimmers. */
function seamlessDashPattern(radiusPx: number, u: number): [number, number] {
  const circ = TWO_PI * Math.max(1, radiusPx);
  const targetPeriod = Math.max(8, 27 * u);
  const count = Math.max(12, Math.round(circ / targetPeriod));
  const period = circ / count;
  const dash = period * (12 / 27);
  const gap = period - dash;
  return [dash, gap];
}

export const OrbitDialCanvas: React.FC<Props> = ({
  palette,
  theme,
  showCompass,
  stageScale,
  stageOrigin,
  positionSeconds,
  isPlaying,
  paused,
  fpsLimit,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Store all dynamic props in a ref so React re-renders NEVER tear down rAF or clear canvas.width!
  const livePropsRef = useRef({
    palette,
    theme,
    stageScale,
    positionSeconds,
    isPlaying,
    paused,
    fpsLimit,
  });
  livePropsRef.current = {
    palette,
    theme,
    stageScale,
    positionSeconds,
    isPlaying,
    paused,
    fpsLimit,
  };

  useEffect(() => {
    if (!showCompass) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let wallSeconds = 0;
    let lastWallMs: number | null = null;
    let smoothPosSec = livePropsRef.current.positionSeconds;
    let lastPosFrameMs = performance.now();
    let rafId = 0;
    let lastDrawMs = 0;
    let curW = 0;
    let curH = 0;

    const paint = (now: number, force = false) => {
      const p = livePropsRef.current;
      if (p.paused && !force) {
        lastWallMs = null;
        lastPosFrameMs = now;
        return;
      }

      const minFrameMs = 1000 / Math.max(15, Math.min(60, p.fpsLimit || 60));
      if (!force && now - lastDrawMs < minFrameMs - 1) return;
      lastDrawMs = now;

      const u = p.stageScale;
      const half = EXTENT * u;
      const size = half * 2;
      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.max(1, Math.round(size * dpr));
      const targetH = Math.max(1, Math.round(size * dpr));
      if (curW !== targetW || curH !== targetH) {
        curW = targetW;
        curH = targetH;
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (lastWallMs !== null) {
        wallSeconds += Math.min(Math.max(0, now - lastWallMs), MAX_STEP_MS) / 1000;
      }
      lastWallMs = now;

      // Smooth continuous position tracking for the 4 orbit dots (eliminates 80ms React tick jitter!)
      const dtSec = Math.min(0.1, Math.max(0, (now - lastPosFrameMs) / 1000));
      lastPosFrameMs = now;
      if (p.isPlaying) {
        smoothPosSec += dtSec;
        const drift = p.positionSeconds - smoothPosSec;
        if (Math.abs(drift) > 1.5) {
          smoothPosSec = p.positionSeconds;
        } else {
          smoothPosSec += drift * 0.08;
        }
      } else {
        smoothPosSec = p.positionSeconds;
      }

      const innerAng = (wallSeconds * SPEEDS.inner) % TWO_PI;
      const outerAng = (wallSeconds * SPEEDS.outer) % TWO_PI;
      const spokesAng = (wallSeconds * SPEEDS.spokes) % TWO_PI;
      const neutral = p.theme === "dark" ? "#ffffff" : "#181818";

      ctx.clearRect(0, 0, size, size);

      // 1. Two continuously rotating dashed rings via matrix rotation + seamless integer dashes (zero seam/phase pop!)
      const rInner = DASHED.inner * u;
      const rOuter = DASHED.outer * u;
      ctx.globalAlpha = 0.16;
      ctx.strokeStyle = neutral;
      ctx.lineWidth = Math.max(0.9, 1 * u);

      ctx.save();
      ctx.translate(half, half);
      ctx.rotate(innerAng);
      ctx.setLineDash(seamlessDashPattern(rInner, u));
      ctx.beginPath();
      ctx.arc(0, 0, rInner, 0, TWO_PI);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.translate(half, half);
      ctx.rotate(outerAng);
      ctx.setLineDash(seamlessDashPattern(rOuter, u));
      ctx.beginPath();
      ctx.arc(0, 0, rOuter, 0, TWO_PI);
      ctx.stroke();
      ctx.restore();

      // 2. 24 continuously rotating radial spokes (counter-clockwise at -0.16 rad/s)
      ctx.setLineDash([]);
      ctx.save();
      ctx.translate(half, half);
      ctx.rotate(spokesAng);
      for (const isLong of [false, true]) {
        ctx.globalAlpha = isLong ? 0.7 : 0.22;
        ctx.strokeStyle = isLong ? p.palette.ink : neutral;
        ctx.lineWidth = isLong ? Math.max(1.2, 1.6 * u) : Math.max(0.85, 1 * u);
        ctx.beginPath();
        for (const sp of SPOKE_LIST) {
          if (sp.long !== isLong) continue;
          const ca = Math.cos(sp.angle);
          const sa = Math.sin(sp.angle);
          ctx.moveTo(ca * sp.from * u, sa * sp.from * u);
          ctx.lineTo(ca * sp.to * u, sa * sp.to * u);
        }
        ctx.stroke();
      }
      ctx.restore();

      // 3. 4 accent orbit dots driven smoothly by playback position (`degrees + positionSeconds * 3`)
      ctx.globalAlpha = 1;
      ctx.fillStyle = p.palette.hot;
      for (const dot of DOTS) {
        const rad = (dot.degrees + smoothPosSec * 3) * DEG_TO_RAD;
        ctx.beginPath();
        ctx.arc(
          half + Math.cos(rad) * dot.radius * u,
          half + Math.sin(rad) * dot.radius * u,
          (dot.diameter * 0.5) * u,
          0,
          TWO_PI
        );
        ctx.fill();
      }
    };

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      paint(now, false);
    };

    // Paint first frame synchronously so canvas is NEVER blank for 1 frame!
    paint(performance.now(), true);
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [showCompass]);

  if (!showCompass) return null;

  const u = stageScale;
  const half = EXTENT * u;
  const left = stageOrigin.x + DIAL_CENTER.x * u - half;
  const top = stageOrigin.y + DIAL_CENTER.y * u - half;

  return (
    <canvas
      ref={canvasRef}
      className="orbit-dial-canvas"
      style={{
        left: `${left}px`,
        top: `${top}px`,
        width: `${half * 2}px`,
        height: `${half * 2}px`,
      }}
      aria-hidden="true"
    />
  );
};
