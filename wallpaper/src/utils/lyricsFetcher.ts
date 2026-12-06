import { EMPTY_LYRICS, type LyricLine, type LyricsState } from "../providers/types";

const LRC_TAG_RE = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

export function parseLrcText(raw: string): { synced: boolean; lines: LyricLine[] } {
  const syncedLines: LyricLine[] = [];
  const plainLines: LyricLine[] = [];

  for (const rawLine of String(raw || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const matches = [...line.matchAll(LRC_TAG_RE)];
    if (matches.length > 0) {
      const text = line.replace(LRC_TAG_RE, "").trim();
      if (!text) continue;
      for (const m of matches) {
        const min = Number(m[1] || 0);
        const sec = Number(m[2] || 0);
        const fracStr = m[3] || "0";
        const frac = Number(fracStr) / Math.pow(10, fracStr.length);
        syncedLines.push({ time: min * 60 + sec + frac, text });
      }
    } else if (!/^\[[a-zA-Z]+:.*\]$/.test(line)) {
      plainLines.push({ time: 0, text: line });
    }
  }

  if (syncedLines.length > 0) {
    syncedLines.sort((a, b) => a.time - b.time);
    return { synced: true, lines: syncedLines };
  }
  return { synced: false, lines: plainLines };
}

function mergeTranslations(main: LyricLine[], trans: LyricLine[]): LyricLine[] {
  if (!trans.length) return main;
  return main.map((line) => {
    let best: LyricLine | null = null;
    let bestDiff = 0.6;
    for (const t of trans) {
      const d = Math.abs(t.time - line.time);
      if (d < bestDiff) {
        bestDiff = d;
        best = t;
      }
    }
    return best && best.text !== line.text ? { ...line, translation: best.text } : line;
  });
}

function cleanTrackQuery(s: string): string {
  return String(s || "")
    .replace(/\s*[\(\[【（][^)\]】）]*(?:remaster|live|ver\.|version|edit|feat\.|ft\.|bonus|台版|首版)[^)\]】）]*[\)\]】）]/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

const lyricsCache = new Map<string, LyricsState>();

export function buildEmbeddedLyricsState(trackId: string, rawTag: string): LyricsState | null {
  const parsed = parseLrcText(rawTag);
  if (parsed.lines.length === 0) return null;
  return {
    trackId,
    source: "embedded",
    synced: parsed.synced,
    lines: parsed.lines,
  };
}

async function fetchNetEaseLyrics(
  trackId: string,
  title: string,
  artist: string
): Promise<{ lyrics: LyricsState; durationSec: number } | null> {
  const cTitle = cleanTrackQuery(title);
  const cArtist = cleanTrackQuery(artist);
  const query = [cTitle, cArtist].filter(Boolean).join(" ");
  if (!query) return null;

  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 4500);
  try {
    const searchUrl = `https://music.163.com/api/search/get/web?s=${encodeURIComponent(query)}&type=1&limit=6`;
    const resp = await fetch(searchUrl, { signal: ctrl.signal });
    if (!resp.ok) return null;
    const json = await resp.json();
    const songs: any[] = Array.isArray(json?.result?.songs) ? json.result.songs : [];
    if (!songs.length) return null;

    const normTitle = cTitle.toLowerCase();
    const normArtist = cArtist.toLowerCase();

    const pick =
      songs.find((s) => {
        const sn = String(s?.name || "").toLowerCase();
        const an = Array.isArray(s?.artists)
          ? s.artists.map((a: any) => String(a?.name || "").toLowerCase()).join(" ")
          : "";
        return (
          (sn === normTitle || sn.includes(normTitle) || normTitle.includes(sn)) &&
          (!normArtist || an.includes(normArtist) || normArtist.includes(an))
        );
      }) || songs[0];

    const songId = pick?.id;
    if (!songId) return null;
    const durSec = Number(pick?.duration || 0) / 1000;

    const lrcResp = await fetch(
      `https://music.163.com/api/song/lyric?id=${encodeURIComponent(String(songId))}&lv=1&tv=1`,
      { signal: ctrl.signal }
    );
    if (!lrcResp.ok) return null;
    const lrcJson = await lrcResp.json();
    const rawLrc = String(lrcJson?.lrc?.lyric || "");
    const rawTrans = String(lrcJson?.tlyric?.lyric || "");
    const parsedMain = parseLrcText(rawLrc);
    if (!parsedMain.lines.length) return null;

    const parsedTrans = rawTrans ? parseLrcText(rawTrans) : { synced: false, lines: [] };
    const mergedLines =
      parsedMain.synced && parsedTrans.synced
        ? mergeTranslations(parsedMain.lines, parsedTrans.lines)
        : parsedMain.lines;

    return {
      lyrics: {
        trackId,
        source: "netease",
        synced: parsedMain.synced,
        lines: mergedLines,
      },
      durationSec: Number.isFinite(durSec) && durSec > 0 ? durSec : 0,
    };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchLrclibLyrics(
  trackId: string,
  title: string,
  artist: string,
  album: string,
  duration: number
): Promise<{ lyrics: LyricsState; durationSec: number } | null> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 4500);
  try {
    const cTitle = cleanTrackQuery(title) || title;
    const cArtist = cleanTrackQuery(artist) || artist;
    const qs = new URLSearchParams({ track_name: cTitle, artist_name: cArtist });
    if (album) qs.set("album_name", cleanTrackQuery(album) || album);
    if (duration > 0) qs.set("duration", String(Math.round(duration)));

    let resp = await fetch(`https://lrclib.net/api/get?${qs.toString()}`, { signal: ctrl.signal });
    let data: any = resp.ok ? await resp.json() : null;

    if (!data) {
      const sQs = new URLSearchParams({ track_name: cTitle, artist_name: cArtist });
      const sResp = await fetch(`https://lrclib.net/api/search?${sQs.toString()}`, {
        signal: ctrl.signal,
      });
      if (sResp.ok) {
        const list = await sResp.json();
        if (Array.isArray(list) && list.length > 0) {
          data = list.find((it) => it?.syncedLyrics) || list[0];
        }
      }
    }

    if (!data) return null;
    const rawSynced = typeof data?.syncedLyrics === "string" ? data.syncedLyrics : "";
    const rawPlain = typeof data?.plainLyrics === "string" ? data.plainLyrics : "";
    const parsed = rawSynced ? parseLrcText(rawSynced) : parseLrcText(rawPlain);
    if (!parsed.lines.length) return null;

    const lrcDur = Number(data?.duration || 0);
    const inferredDur =
      lrcDur > 0
        ? lrcDur
        : parsed.synced && parsed.lines.length > 0
          ? Math.ceil(parsed.lines[parsed.lines.length - 1].time + 10)
          : 0;

    return {
      lyrics: {
        trackId,
        source: "lrclib",
        synced: parsed.synced,
        lines: parsed.lines,
      },
      durationSec: inferredDur,
    };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Multi-provider online lyrics lookup (NetEase Cloud Music -> LRCLIB) with memory cache.
 * Works directly in Wallpaper Engine CEF without any Python bridge!
 */
export async function fetchOnlineLyrics(
  trackId: string,
  title: string,
  artist: string,
  album = "",
  duration = 0
): Promise<{ lyrics: LyricsState; durationSec: number }> {
  const cacheKey = `${cleanTrackQuery(title).toLowerCase()}|${cleanTrackQuery(artist).toLowerCase()}`;
  if (!title.trim()) {
    return { lyrics: { ...EMPTY_LYRICS, trackId }, durationSec: 0 };
  }
  const hit = lyricsCache.get(cacheKey);
  if (hit) {
    return { lyrics: { ...hit, trackId }, durationSec: 0 };
  }

  // Prefer NetEase for CJK titles (or try NetEase first, then LRCLIB fallback)
  const hasCjk = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(`${title} ${artist}`);
  const first = hasCjk
    ? await fetchNetEaseLyrics(trackId, title, artist)
    : await fetchLrclibLyrics(trackId, title, artist, album, duration);

  if (first && first.lyrics.synced) {
    lyricsCache.set(cacheKey, first.lyrics);
    return first;
  }

  const second = hasCjk
    ? await fetchLrclibLyrics(trackId, title, artist, album, duration)
    : await fetchNetEaseLyrics(trackId, title, artist);

  const chosen = second && second.lyrics.synced ? second : first || second;
  if (chosen && chosen.lyrics.lines.length > 0) {
    lyricsCache.set(cacheKey, chosen.lyrics);
    return chosen;
  }

  return { lyrics: { ...EMPTY_LYRICS, trackId }, durationSec: 0 };
}
