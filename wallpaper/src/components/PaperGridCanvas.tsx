import React, { useEffect, useRef } from "react";
import type { PaperPalette } from "../theme/hctColor";

interface Props {
  palette: PaperPalette;
  showCompass: boolean;
  stageScale: number;
  stageOrigin: { x: number; y: number };
}

// Exact original fullscreen 1920x1080 static dial & drafting coordinates from ImmersivePage
// (Rotating dashed rings, 24 spokes, and 4 orbit dots are rendered live by OrbitDialCanvas!)
const DIAL_CENTER = { x: 380, y: 512 };
const SOLID_RINGS = [268, 342, 440];
const CARDINALS = [
  { text: "W", x: 380, y: 161, hot: false },
  { text: "N", x: 22, y: 519, hot: false },
  { text: "270", x: 106, y: 518, hot: false },
  { text: "90", x: 656, y: 518, hot: false },
];
const CROSSES: [number, number][] = [
  [716, 176],
  [1848, 420],
  [96, 1004],
  [716, 1004],
];
const DECOR_ARCS = [
  { cx: 380, cy: 512, r: 548, from: -2.95, to: 0.58, ticks: 11 },
  { cx: 1700, cy: 575, r: 438, from: 2.9, to: 5.05, ticks: 8 },
  { cx: 960, cy: 542, r: 860, from: 3.52, to: 4.42, ticks: 5 },
];

/**
 * Full-bleed native HiDPI engineering drafting grid + exact original 1920x1080
 * compass dial, spokes, orbit dots, decorative arcs, and registration crosses.
 */
export const PaperGridCanvas: React.FC<Props> = ({
  palette,
  showCompass,
  stageScale,
  stageOrigin,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const draw = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const u = stageScale;
      const ox = stageOrigin.x;
      const oy = stageOrigin.y;
      const sx = (x: number) => ox + x * u;
      const sy = (y: number) => oy + y * u;

      // 1. Native crisp architectural drafting grid aligned to stage origin
      const majorStep = Math.max(32, 64 * u);
      const minorStep = majorStep / 4;

      const startXMinor = ((ox % minorStep) + minorStep) % minorStep;
      const startYMinor = ((oy % minorStep) + minorStep) % minorStep;
      ctx.strokeStyle = palette.grid;
      ctx.lineWidth = 0.7 / Math.min(1.5, dpr);
      ctx.beginPath();
      for (let x = startXMinor; x <= w; x += minorStep) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
      }
      for (let y = startYMinor; y <= h; y += minorStep) {
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
      }
      ctx.stroke();

      const startXMajor = ((ox % majorStep) + majorStep) % majorStep;
      const startYMajor = ((oy % majorStep) + majorStep) % majorStep;
      ctx.strokeStyle = palette.ring;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      for (let x = startXMajor; x <= w; x += majorStep) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
      }
      for (let y = startYMajor; y <= h; y += majorStep) {
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
      }
      ctx.stroke();

      if (!showCompass) return;

      const cx = sx(DIAL_CENTER.x);
      const cy = sy(DIAL_CENTER.y);

      // 2. Full-span crosshair axes through dial center
      ctx.strokeStyle = palette.cross;
      ctx.lineWidth = 0.85;
      ctx.setLineDash([4 * u, 6 * u]);
      ctx.beginPath();
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, h);
      ctx.moveTo(0, cy);
      ctx.lineTo(w, cy);
      ctx.stroke();
      ctx.setLineDash([]);

      // 3. Solid concentric rings (`Wc = [268, 342, 440]`)
      ctx.strokeStyle = palette.ring;
      ctx.lineWidth = 1;
      for (const r of SOLID_RINGS) {
        ctx.beginPath();
        ctx.arc(cx, cy, r * u, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 4. Decorative outer engineering arcs (`Qc`)
      ctx.strokeStyle = palette.ring;
      ctx.lineWidth = 0.85;
      for (const arc of DECOR_ARCS) {
        const acx = sx(arc.cx);
        const acy = sy(arc.cy);
        const ar = arc.r * u;
        ctx.beginPath();
        ctx.arc(acx, acy, ar, arc.from, arc.to);
        ctx.stroke();

        // Subtle arc ticks
        ctx.beginPath();
        for (let i = 0; i <= arc.ticks; i++) {
          const ang = arc.from + ((arc.to - arc.from) * i) / arc.ticks;
          ctx.moveTo(acx + Math.cos(ang) * (ar - 4 * u), acy + Math.sin(ang) * (ar - 4 * u));
          ctx.lineTo(acx + Math.cos(ang) * (ar + 4 * u), acy + Math.sin(ang) * (ar + 4 * u));
        }
        ctx.stroke();
      }

      // 5. Cardinal drafting labels (`qc`)
      const fontSize = Math.max(9, Math.round(11 * u));
      ctx.font = `${fontSize}px "JetBrains Mono", "Cascadia Mono", Consolas, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const c of CARDINALS) {
        ctx.fillStyle = c.hot ? palette.hot : palette.text3;
        ctx.fillText(c.text, sx(c.x), sy(c.y));
      }

      // 9. Registration crosses (`Zc`)
      ctx.strokeStyle = palette.cross;
      ctx.lineWidth = 1;
      const arm = Math.max(5, 6.5 * u);
      ctx.beginPath();
      for (const [rx, ry] of CROSSES) {
        const px = sx(rx);
        const py = sy(ry);
        ctx.moveTo(px - arm, py);
        ctx.lineTo(px + arm, py);
        ctx.moveTo(px, py - arm);
        ctx.lineTo(px, py + arm);
      }
      ctx.stroke();
    };

    draw();
    window.addEventListener("resize", draw);
    return () => window.removeEventListener("resize", draw);
  }, [palette, showCompass, stageScale, stageOrigin]);

  return <canvas ref={canvasRef} className="paper-grid-canvas" aria-hidden="true" />;
};
