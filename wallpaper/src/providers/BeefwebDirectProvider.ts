import { buildEmbeddedLyricsState } from "../utils/lyricsFetcher";
import {
  EMPTY_LYRICS,
  EMPTY_PLAYBACK,
  EMPTY_TRACK,
  type ControlResult,
  type LyricsState,
  type PlaybackState,
  type TrackMetadata,
} from "./types";

const BEEFWEB_COLUMNS = [
  "%title%",
  "%artist%",
  "%album%",
  "%genre%",
  "%date%",
  "%tracknumber%",
  "%totaltracks%",
  "%publisher%",
  "%path%",
  "%__samplerate%",
  "%__bitspersample%",
  "%__channels%",
  "%bitrate%",
  "%filesize%",
  "%codec%",
  "%__encoding%",
  "%bpm%",
  "%dynamic range%",
  "%album dynamic range%",
  "%dr%",
  "%synced lyrics%",
  "%lyrics%",
  "%unsynced lyrics%",
  "%lyric%",
  "%subsong%",
];

export interface BeefwebTrackExtras {
  tagBpm: number | null;
  tagDr: number | null;
  embeddedLyrics: LyricsState | null;
  volumeDb: number;
  isMuted: boolean;
}

export interface BeefwebCallbacks {
  onState: (playback: PlaybackState, track: TrackMetadata, extras: BeefwebTrackExtras) => void;
  onStatusChange: (connected: boolean) => void;
}

function cleanCol(cols: unknown[], idx: number): string {
  const raw = idx < cols.length ? cols[idx] : "";
  const s = String(raw ?? "").trim();
  return !s || s === "?" || s === "N/A" ? "" : s;
}

function cleanInt(cols: unknown[], idx: number): number | null {
  const s = cleanCol(cols, idx);
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function parseDrTag(raw: string): number | null {
  if (!raw) return null;
  const m = raw.match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const v = Math.round(Number(m[1]));
  return Number.isFinite(v) && v >= 1 && v <= 25 ? v : null;
}

function normalizeHttpBase(url: string): string {
  const trimmed = String(url || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "http://127.0.0.1:8880";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

function hashTrackId(src: string): string {
  let h = 2166136261;
  for (let i = 0; i < src.length; i++) {
    h ^= src.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `bw_${(h >>> 0).toString(16)}`;
}

/**
 * Zero-Bridge Direct HTTP Provider for foobar2000 `foo_beefweb` plugin.
 *
 * Connects directly from Wallpaper Engine WebView to `http://127.0.0.1:8880/api/...`.
 * Provides:
 *  - Bidirectional playback controls (Play/Pause, Next, Previous, exact Seek)
 *  - Lossless tech metadata (Sample Rate, Bit Depth, Channels, Bitrate, File Size, Codec)
 *  - Accurate Date, Track Number / Total Tracks, Publisher/Label, Genre, Tag BPM, Tag DR
 *  - Direct foobar2000 embedded lyrics (`%synced lyrics%` / `%lyrics%` / `%unsynced lyrics%`)
 */
export class BeefwebDirectProvider {
  private baseUrl: string;
  private callbacks: BeefwebCallbacks | null = null;
  private stopped = true;
  private timer: number | null = null;
  private connected = false;
  private inFlight = false;
  private lastPlaybackState: PlaybackState = { ...EMPTY_PLAYBACK };
  private lastParsedLyricsKey = "";
  private lastParsedLyrics: LyricsState | null = null;

  constructor(baseUrl = "http://127.0.0.1:8880") {
    this.baseUrl = normalizeHttpBase(baseUrl);
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  public updateUrl(url: string): void {
    const next = normalizeHttpBase(url);
    if (next === this.baseUrl) return;
    this.baseUrl = next;
    if (!this.stopped && this.callbacks) {
      const cb = this.callbacks;
      this.stop();
      this.start(cb);
    }
  }

  public start(callbacks: BeefwebCallbacks): void {
    this.callbacks = callbacks;
    this.stopped = false;
    this.scheduleNext(80);
  }

  public stop(): void {
    this.stopped = true;
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.connected) {
      this.connected = false;
      this.callbacks?.onStatusChange(false);
    }
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopped) return;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.pollOnce();
    }, delayMs);
  }

  private async pollOnce(): Promise<void> {
    if (this.stopped || this.inFlight) return;
    this.inFlight = true;
    const ctrl = new AbortController();
    const abortTimer = window.setTimeout(() => ctrl.abort(), 1400);
    try {
      const qs = encodeURIComponent(BEEFWEB_COLUMNS.join(","));
      const resp = await fetch(`${this.baseUrl}/api/player?columns=${qs}`, {
        method: "GET",
        cache: "no-store",
        signal: ctrl.signal,
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      const player = data?.player ?? {};
      const active = player?.activeItem ?? {};
      const cols: unknown[] = Array.isArray(active?.columns) ? active.columns : [];

      const title = cleanCol(cols, 0);
      const artist = cleanCol(cols, 1);
      const album = cleanCol(cols, 2);
      const genre = cleanCol(cols, 3);
      const date = cleanCol(cols, 4);
      const trackNumber = cleanCol(cols, 5);
      const totalTracks = cleanCol(cols, 6);
      const label = cleanCol(cols, 7);
      const filePath = cleanCol(cols, 8);

      const duration = Math.max(0, Number(active?.duration || 0));
      const position = Math.max(0, Number(active?.position || 0));
      const rawState = String(player?.playbackState || "stopped").toLowerCase();
      const state: PlaybackState["state"] =
        rawState === "playing" ? "playing" : rawState === "paused" ? "paused" : "stopped";

      const plId = active?.playlistId;
      const itemIdx = active?.index;
      const subsongRaw = cleanCol(cols, 24);
      const subsongNum = subsongRaw ? Number(subsongRaw) : 0;
      const subsong = Number.isFinite(subsongNum) && subsongNum >= 0 ? Math.round(subsongNum) : 0;
      const trackId = hashTrackId(
        filePath ? `${filePath}#${subsong}` : `${title}|${artist}|${album}|${duration}`
      );
      const coverUrl =
        plId !== undefined && plId !== null && typeof itemIdx === "number" && itemIdx >= 0
          ? `${this.baseUrl}/api/artwork/${encodeURIComponent(String(plId))}/${itemIdx}?t=${trackId}`
          : "";

      const bpmRaw = cleanCol(cols, 16);
      const bpmNum = bpmRaw ? Number(bpmRaw) : NaN;
      const tagBpm = Number.isFinite(bpmNum) && bpmNum >= 35 && bpmNum <= 240 ? Math.round(bpmNum) : null;

      const tagDr =
        parseDrTag(cleanCol(cols, 17)) ??
        parseDrTag(cleanCol(cols, 18)) ??
        parseDrTag(cleanCol(cols, 19));

      // Extract foobar2000's own current lyrics tag (`%synced lyrics%` > `%lyrics%` > `%unsynced lyrics%` > `%lyric%`)
      const rawLyrics =
        cleanCol(cols, 20) ||
        cleanCol(cols, 21) ||
        cleanCol(cols, 22) ||
        cleanCol(cols, 23);

      const lrcKey = `${trackId}:${rawLyrics.length}`;
      if (lrcKey !== this.lastParsedLyricsKey) {
        this.lastParsedLyricsKey = lrcKey;
        const parsed = rawLyrics ? buildEmbeddedLyricsState(trackId, rawLyrics) : null;
        this.lastParsedLyrics = parsed ? { ...parsed, source: "foobar2000" } : null;
      }

      const sampleRate = cleanInt(cols, 9);
      const bitDepth = cleanInt(cols, 10);
      const channels = cleanInt(cols, 11);
      const bitrate = cleanInt(cols, 12);
      const rawFileSize = cleanInt(cols, 13);
      const codec = cleanCol(cols, 14);
      const encoding = cleanCol(cols, 15);

      // CUE sheet fix: for `.cue` subsongs, `%filesize%` returns the tiny ~1KB `.cue` text file size!
      // Compute true subsong audio byte size from PCM parameters or bitrate * duration.
      const isCue = /\.cue$/i.test(filePath) || (rawFileSize !== null && rawFileSize < 65536 && duration > 5);
      let fileSize = rawFileSize;
      if (isCue && duration > 0) {
        if (codec.toUpperCase() === "PCM" && sampleRate && bitDepth && channels) {
          fileSize = Math.round(sampleRate * channels * (bitDepth / 8) * duration);
        } else if (bitrate && bitrate > 0) {
          fileSize = Math.round(((bitrate * 1000) / 8) * duration);
        }
      }

      const track: TrackMetadata = {
        ...EMPTY_TRACK,
        id: trackId,
        title,
        artist,
        album,
        genre,
        date,
        trackNumber,
        totalTracks,
        label,
        duration,
        coverUrl,
        source: "foobar2000 (beefweb)",
        filePath,
        subsong,
        tech: {
          sampleRate,
          bitDepth,
          channels,
          bitrate,
          fileSize,
          codec,
          encoding,
        },
      };

      const playback: PlaybackState = {
        connected: true,
        providerName: "foobar2000 (beefweb 直连)",
        state,
        position,
        duration,
        canControl: true,
        canSeek: duration > 0 && state !== "stopped",
        syncedAtMs: performance.now(),
      };
      this.lastPlaybackState = playback;

      if (!this.connected) {
        this.connected = true;
        this.callbacks?.onStatusChange(true);
      }
      const volObj = player?.volume ?? {};
      const rawVolVal = Number(volObj?.value);
      const volumeDb =
        volObj?.type === "db" && Number.isFinite(rawVolVal) ? rawVolVal : 0;
      const isMuted = Boolean(volObj?.isMuted);

      this.callbacks?.onState(playback, track, {
        tagBpm,
        tagDr,
        embeddedLyrics: this.lastParsedLyrics,
        volumeDb,
        isMuted,
      });
      this.scheduleNext(state === "playing" ? 500 : 1100);
    } catch {
      if (this.connected) {
        this.connected = false;
        this.lastPlaybackState = { ...EMPTY_PLAYBACK };
        this.lastParsedLyricsKey = "";
        this.lastParsedLyrics = null;
        this.callbacks?.onStatusChange(false);
        this.callbacks?.onState(
          { ...EMPTY_PLAYBACK },
          { ...EMPTY_TRACK },
          { tagBpm: null, tagDr: null, embeddedLyrics: { ...EMPTY_LYRICS }, volumeDb: 0, isMuted: false }
        );
      }
      this.scheduleNext(3500);
    } finally {
      window.clearTimeout(abortTimer);
      this.inFlight = false;
    }
  }

  private async postCommand(path: string, body?: Record<string, unknown>): Promise<boolean> {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 1100);
    try {
      const init: RequestInit = {
        method: "POST",
        signal: ctrl.signal,
      };
      if (body) {
        init.headers = { "Content-Type": "application/json" };
        init.body = JSON.stringify(body);
      }
      const resp = await fetch(`${this.baseUrl}${path}`, init);
      return resp.ok;
    } catch {
      if (this.connected) {
        try {
          let fallbackUrl = `${this.baseUrl}${path}`;
          if (body && typeof body.position === "number") {
            fallbackUrl += `?position=${encodeURIComponent(String(body.position))}`;
          }
          await fetch(fallbackUrl, { method: "POST", mode: "no-cors" });
          return true;
        } catch {
          return false;
        }
      }
      return false;
    } finally {
      window.clearTimeout(timer);
    }
  }

  public async playPause(): Promise<ControlResult> {
    let ok = await this.postCommand("/api/player/play-pause");
    if (!ok) {
      const fallbackPath =
        this.lastPlaybackState.state === "stopped" ? "/api/player/play" : "/api/player/pause/toggle";
      ok = await this.postCommand(fallbackPath);
    }
    if (ok) {
      this.scheduleNext(120);
      return { ok: true, method: "beefweb", detail: "foo_beefweb 播放/暂停" };
    }
    return { ok: false, method: "offline", detail: "foo_beefweb offline" };
  }

  public async nextTrack(): Promise<ControlResult> {
    const ok = await this.postCommand("/api/player/next");
    if (ok) {
      this.scheduleNext(140);
      return { ok: true, method: "beefweb", detail: "foo_beefweb 下一曲" };
    }
    return { ok: false, method: "offline", detail: "foo_beefweb offline" };
  }

  public async previousTrack(): Promise<ControlResult> {
    const ok = await this.postCommand("/api/player/previous");
    if (ok) {
      this.scheduleNext(140);
      return { ok: true, method: "beefweb", detail: "foo_beefweb 上一曲" };
    }
    return { ok: false, method: "offline", detail: "foo_beefweb offline" };
  }

  public async seek(positionSec: number): Promise<ControlResult> {
    const pos = Math.max(0, Number(positionSec) || 0);
    const ok = await this.postCommand("/api/player", { position: pos });
    if (ok) {
      this.scheduleNext(120);
      return { ok: true, method: "beefweb", detail: `foo_beefweb seek ${pos.toFixed(1)}s` };
    }
    return { ok: false, method: "offline", detail: "foo_beefweb offline" };
  }
}
