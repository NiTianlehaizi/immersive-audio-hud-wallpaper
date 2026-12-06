import React, { useEffect, useRef } from "react";
import type { OfflineAnalysis, RealtimeAudioFrame, TrackTechMeta } from "../providers/types";
import {
  formatBitrate,
  formatChannels,
  formatFileSize,
  formatSampleRate,
} from "../utils/format";

interface Props {
  audioRef: React.MutableRefObject<RealtimeAudioFrame>;
  analysis: OfflineAnalysis;
  tech: TrackTechMeta;
  paused: boolean;
}

function lufsToPercent(lufs: number): number {
  return Math.max(0, Math.min(100, ((lufs + 40) / 40) * 100));
}

/**
 * Bottom Telemetry Row:
 *  - Dynamic range (TT DR Meter, 0..20)
 *  - Loudness (ITU-R BS.1770 Short-Term 3s readout, Momentary fill bar, Integrated marker)
 *  - 6-cell Technical Audio File Specs
 */
export const LoudnessFileInfoRow: React.FC<Props> = ({ audioRef, analysis, tech, paused }) => {
  const shortTermRef = useRef<HTMLSpanElement | null>(null);
  const momentaryFillRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    let rafId = 0;
    let lastUpdate = 0;
    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      if (paused || now - lastUpdate < 80) return;
      lastUpdate = now;
      const frame = audioRef.current;
      const st = frame.shortTermLufs;
      const mo = frame.momentaryLufs;

      if (shortTermRef.current) {
        shortTermRef.current.textContent =
          frame.active && st > -68 ? st.toFixed(1) : "—";
      }
      if (momentaryFillRef.current) {
        const pct = frame.active && mo > -68 ? lufsToPercent(mo) : 0;
        momentaryFillRef.current.style.width = `${pct.toFixed(1)}%`;
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [audioRef, paused]);

  const dr = analysis.dynamicRange;
  const drPct = dr !== null ? Math.max(0, Math.min(100, (dr / 20) * 100)) : 0;
  const integrated = analysis.integratedLufs;
  const intPct = integrated !== null ? lufsToPercent(integrated) : null;

  return (
    <div className="bottom-telemetry-row">
      {/* Left: Dynamic Range + Loudness gauges */}
      <div className="master-gauges">
        <div className="gauge-card">
          <div className="gauge-head">
            <span className="telemetry-key">Dynamic range</span>
          </div>
          <div className="gauge-reading">
            <span className="gauge-big-val">{dr !== null ? `DR${dr}` : "—"}</span>
          </div>
          <div className="gauge-bar-track">
            <span className="gauge-bar-fill" style={{ width: `${drPct.toFixed(1)}%` }} />
          </div>
          <div className="meter-scale-labels">
            <span>0</span>
            <span>10</span>
            <span>20</span>
          </div>
        </div>

        <div className="gauge-card">
          <div className="gauge-head">
            <span className="telemetry-key">Loudness</span>
            <span className="gauge-note">
              {integrated !== null ? `I ${integrated.toFixed(1)}` : ""}
            </span>
          </div>
          <div className="gauge-reading">
            <span ref={shortTermRef} className="gauge-big-val">
              —
            </span>
            <span className="gauge-unit">LUFS</span>
          </div>
          <div className="gauge-bar-track">
            <span ref={momentaryFillRef} className="gauge-bar-fill" style={{ width: "0%" }} />
            {intPct !== null && (
              <span
                className="gauge-integrated-marker"
                style={{ left: `${intPct.toFixed(1)}%` }}
                title={`Integrated: ${integrated?.toFixed(1)} LUFS`}
              />
            )}
          </div>
          <div className="meter-scale-labels">
            <span>-40</span>
            <span>-20</span>
            <span>0</span>
          </div>
        </div>
      </div>

      {/* Right: 3x2 Technical File Specs */}
      <dl className="file-info-grid">
        <div className="file-info-cell">
          <dt>Sample rate</dt>
          <dd>{formatSampleRate(tech.sampleRate)}</dd>
        </div>
        <div className="file-info-cell">
          <dt>Bit depth</dt>
          <dd>{tech.bitDepth ? String(tech.bitDepth) : "—"}</dd>
        </div>
        <div className="file-info-cell">
          <dt>Channels</dt>
          <dd>{formatChannels(tech.channels)}</dd>
        </div>
        <div className="file-info-cell">
          <dt>Bitrate</dt>
          <dd>{formatBitrate(tech.bitrate)}</dd>
        </div>
        <div className="file-info-cell">
          <dt>File size</dt>
          <dd>{formatFileSize(tech.fileSize)}</dd>
        </div>
        <div className="file-info-cell">
          <dt>Format</dt>
          <dd>{tech.codec || "—"}</dd>
        </div>
      </dl>
    </div>
  );
};
