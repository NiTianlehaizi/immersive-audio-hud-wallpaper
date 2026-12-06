import React, { useMemo } from "react";
import type { LyricsState } from "../providers/types";

interface Props {
  lyrics: LyricsState;
  position: number;
  visible: boolean;
}

export const LyricsCapsule: React.FC<Props> = ({ lyrics, position, visible }) => {
  const activeLine = useMemo(() => {
    if (!lyrics.lines.length) return null;
    if (!lyrics.synced) return lyrics.lines[0];
    let idx = 0;
    for (let i = 0; i < lyrics.lines.length; i++) {
      if (lyrics.lines[i].time <= position + 0.15) {
        idx = i;
      } else {
        break;
      }
    }
    return lyrics.lines[idx] ?? null;
  }, [lyrics, position]);

  if (!visible || !activeLine) return null;

  const badge = lyrics.source
    ? `${lyrics.source} · ${lyrics.synced ? "synced" : "plain"}`
    : lyrics.synced
      ? "synced"
      : "";

  return (
    <div className="lyrics-capsule-wrap">
      <div className="lyrics-capsule">
        <div className="lyrics-line-main">{activeLine.text}</div>
        {activeLine.translation && <div className="lyrics-line-trans">{activeLine.translation}</div>}
        {badge && <span className="lyrics-source-tag">{badge}</span>}
      </div>
    </div>
  );
};
