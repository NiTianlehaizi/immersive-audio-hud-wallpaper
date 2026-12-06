import React, { useRef } from "react";
import type { PlaybackState, TrackMetadata } from "../providers/types";

interface Props {
  track: TrackMetadata;
  playback: PlaybackState;
  discMode: boolean;
  paused: boolean;
  onPlayPause: () => void;
  onPrev: () => void;
  onNext: () => void;
}

export const CoverTransportColumn: React.FC<Props> = ({
  track,
  playback,
  discMode,
  paused,
  onPlayPause,
  onPrev,
  onNext,
}) => {
  const lastClickAtRef = useRef<number>(0);
  const fireOnce = (fn: () => void) => (e: React.SyntheticEvent) => {
    if ("button" in e && (e as React.PointerEvent).button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const now = performance.now();
    if (now - lastClickAtRef.current < 160) return;
    lastClickAtRef.current = now;
    fn();
  };

  const isPlaying = playback.state === "playing";
  const trackLabel =
    track.trackNumber && track.totalTracks
      ? `${track.trackNumber} / ${track.totalTracks}`
      : track.trackNumber || "—";

  return (
    <section className="left-column">
      <div className="cover-origin-top">
        <span className="cover-origin-text">{track.album || track.title || "待机中"}</span>
        <span className="cover-chevron" aria-hidden="true">
          ^
        </span>
      </div>

      {/* 460x460 engineering bay with circular rotating disc mode (`disc > cover`) + 4 L-brackets */}
      <div className={`cover-frame ${discMode ? "disc-mode" : ""}`}>
        <div
          className={`cover-disc-rotor ${discMode ? "is-disc" : ""} ${discMode && isPlaying && !paused ? "spinning" : "spin-paused"}`}
        >
          {track.coverUrl ? (
            <img
              src={track.coverUrl}
              alt={track.album || track.title || "Album cover"}
              className="cover-img"
              draggable={false}
            />
          ) : (
            <div className="cover-placeholder">
              <span>NO SIGNAL</span>
            </div>
          )}
          <div className="cover-grain-overlay" aria-hidden="true" />
        </div>
        <div className="cover-brackets" aria-hidden="true">
          <span className="corner-bracket cb-tl" />
          <span className="corner-bracket cb-tr" />
          <span className="corner-bracket cb-bl" />
          <span className="corner-bracket cb-br" />
        </div>
      </div>

      <span className="cover-chevron cover-chevron-bottom" aria-hidden="true">
        v
      </span>

      <div className="cover-meta-row">
        <div className="cover-meta-cell">
          <span className="telemetry-key">Date</span>
          <span className="cover-meta-val">{track.date || "—"}</span>
        </div>
        <div className="cover-meta-cell">
          <span className="telemetry-key">Track</span>
          <span className="cover-meta-val">{trackLabel}</span>
        </div>
        <div className="cover-meta-cell">
          <span className="telemetry-key">Label</span>
          <span className="cover-meta-val">{track.label || "—"}</span>
        </div>
      </div>

      {/* Exact original transport bar: side=72u, play=108u, always interactive */}
      <div className={`transport-bar ${playback.canControl ? "" : "needs-bridge"}`}>
        <button
          type="button"
          className="transport-btn transport-skip"
          onPointerDown={fireOnce(onPrev)}
          onClick={fireOnce(onPrev)}
          title={playback.canControl ? "上一曲" : "需启用 foo_beefweb 或 82KB 原生微引擎"}
          aria-label="上一曲"
        >
          <svg viewBox="0 0 24 24" className="transport-icon-skip" fill="none" stroke="currentColor" strokeWidth="1.7">
            <line x1="6" y1="5" x2="6" y2="19" />
            <polygon points="18,6 9,12 18,18" fill="none" strokeLinejoin="round" />
          </svg>
        </button>

        <span className={`transport-dot ${isPlaying ? "live" : ""}`} aria-hidden="true" />

        <button
          type="button"
          className="transport-btn transport-play"
          onPointerDown={fireOnce(onPlayPause)}
          onClick={fireOnce(onPlayPause)}
          title={
            playback.canControl
              ? isPlaying
                ? "暂停"
                : "播放"
              : "需启用 foo_beefweb 或 82KB 原生微引擎"
          }
          aria-label={isPlaying ? "暂停" : "播放"}
        >
          {isPlaying ? (
            <svg viewBox="0 0 24 24" className="transport-icon-play" fill="currentColor">
              <rect x="6.5" y="5" width="3.8" height="14" rx="1" />
              <rect x="13.7" y="5" width="3.8" height="14" rx="1" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" className="transport-icon-play" fill="currentColor">
              <polygon points="8,5 19,12 8,19" />
            </svg>
          )}
        </button>

        <span className="transport-dot-spacer" aria-hidden="true" />

        <button
          type="button"
          className="transport-btn transport-skip"
          onPointerDown={fireOnce(onNext)}
          onClick={fireOnce(onNext)}
          title={playback.canControl ? "下一曲" : "需启用 foo_beefweb 或 82KB 原生微引擎"}
          aria-label="下一曲"
        >
          <svg viewBox="0 0 24 24" className="transport-icon-skip" fill="none" stroke="currentColor" strokeWidth="1.7">
            <polygon points="6,6 15,12 6,18" fill="none" strokeLinejoin="round" />
            <line x1="18" y1="5" x2="18" y2="19" />
          </svg>
        </button>
      </div>
    </section>
  );
};
