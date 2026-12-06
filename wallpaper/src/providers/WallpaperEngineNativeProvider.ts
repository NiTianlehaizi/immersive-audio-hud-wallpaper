import { fetchOnlineLyrics } from "../utils/lyricsFetcher";
import { RealtimeBpmTracker } from "../utils/realtimeBpm";
import {
  buildHybridSpectrumAxis,
  terrainIndexToFreq,
} from "../utils/spectrumAxis";
import {
  subscribeWeAudio,
  subscribeWeMedia,
  type WeRuntimeState,
} from "../we/wallpaperEngineApi";
import {
  EMPTY_ANALYSIS,
  EMPTY_LYRICS,
  type OfflineAnalysis,
  type PlaybackState,
  type ProviderCallbacks,
  type TelemetryDataProvider,
  type TrackMetadata,
} from "./types";

const NATIVE_AXIS = buildHybridSpectrumAxis(48000, 8192, 200, 20);

function hzToWeBandPos(hz: number): number {
  const minF = 24;
  const maxF = 18500;
  const clamped = Math.max(minF, Math.min(maxF, hz));
  const t = Math.log(clamped / minF) / Math.log(maxF / minF);
  return t * 63;
}

/** Catmull-Rom smooth interpolation across WE's 64 audio bands to avoid blocky stairsteps */
function sampleStereoWeSmooth(arr: number[], pos: number, gain: number): number {
  const stereo = (idx: number) => {
    const k = Math.max(0, Math.min(63, idx));
    const l = Math.max(0, (arr[k] || 0) * gain);
    const r = Math.max(0, (arr[64 + k] || 0) * gain);
    return Math.sqrt(0.5 * (l * l + r * r));
  };
  const i1 = Math.max(0, Math.min(63, Math.floor(pos)));
  const t = pos - i1;
  const y0 = stereo(i1 - 1);
  const y1 = stereo(i1);
  const y2 = stereo(i1 + 1);
  const y3 = stereo(i1 + 2);
  const t2 = t * t;
  const t3 = t2 * t;
  const v =
    0.5 *
    (2 * y1 +
      (-y0 + y2) * t +
      (2 * y0 - 5 * y1 + 4 * y2 - y3) * t2 +
      (-y0 + 3 * y1 - 3 * y2 + y3) * t3);
  return Math.max(0, v);
}

/**
 * Monotone Cubic Hermite (Fritsch-Carlson) interpolation across 64 bands:
 * Strictly preserves every sharp narrow peak of the 64 WE bands with ZERO overshoot or double-blur!
 */
function buildMonotoneHermiteTangents(y: Float32Array): Float32Array {
  const n = y.length;
  const d = new Float32Array(n - 1);
  const m = new Float32Array(n);
  for (let i = 0; i < n - 1; i++) {
    d[i] = y[i + 1] - y[i];
  }
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) {
      m[i] = 0;
    } else {
      m[i] = 0.5 * (d[i - 1] + d[i]);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(d[i]) < 1e-9) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const a = m[i] / d[i];
      const b = m[i + 1] / d[i];
      const h = Math.hypot(a, b);
      if (h > 3) {
        const tau = 3 / h;
        m[i] = tau * a * d[i];
        m[i + 1] = tau * b * d[i];
      }
    }
  }
  return m;
}

function evalMonotoneHermite(y: Float32Array, m: Float32Array, pos: number): number {
  const n = y.length;
  const clamped = Math.max(0, Math.min(n - 1, pos));
  const i = Math.min(n - 2, Math.floor(clamped));
  const t = clamped - i;
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  return Math.max(0, h00 * y[i] + h10 * m[i] + h01 * y[i + 1] + h11 * m[i + 1]);
}

/** Exact v0.4.0 `yu()` shaping without double box-blur: 7-bin low taper (`su`) + exact gamma `lu = 3 + 3*(1-u^2)` */
function shapeNativeTerrainCrisp(raw: Float32Array): Float32Array {
  const n = raw.length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = raw[i];
    if (i < 7) v *= 0.013334120966221101 * Math.pow(i + 1, 1.6) + 0.7;
    const u = i / n;
    const gamma = 3 + 3 * (1 - u * u);
    out[i] = Math.pow(Math.max(0, Math.min(1, v)), gamma);
  }
  return out;
}

/**
 * Wallpaper Engine Native Provider:
 *  - Reliable playback state & continuous local clock (auto-advances when audio is flowing
 *    even when SMTC omits mediaTimeline or mediaPlayback initial event!)
 *  - LRCLIB duration recovery when SMTC omits track duration
 *  - Real-time low-band autocorrelation BPM tracker + live rolling 3-band waveform
 *  - 200-bar hybrid spectrum + 256-point smooth terrain rows
 */
export class WallpaperEngineNativeProvider implements TelemetryDataProvider {
  readonly name = "wallpaper-engine-native";
  private callbacks: ProviderCallbacks | null = null;
  private unsubMedia: (() => void) | null = null;
  private unsubAudio: (() => void) | null = null;
  private sensitivity = 1.1;
  private lastTrackKey = "";
  private seq = 0;

  private bpmTracker = new RealtimeBpmTracker();
  private lastEmittedBpm: number | null = null;
  private fallbackDuration = 0;
  private lastWeState: WeRuntimeState | null = null;

  // Primitive timeline snapshots (avoids mutated WeRuntimeState reference aliasing bug!)
  private lastTlPos = -1;
  private lastTlDur = -1;
  private lastMediaPlayback = 0;
  private resumedAtMs = 0;

  // Online metadata cache for Date / Track / Label / Genre / Duration when SMTC omits them
  private enrichedMeta: {
    date: string;
    trackNumber: string;
    totalTracks: string;
    label: string;
    genre: string;
  } = { date: "", trackNumber: "", totalTracks: "", label: "", genre: "" };
  private metaCache = new Map<
    string,
    { date: string; trackNumber: string; totalTracks: string; label: string; genre: string; duration: number }
  >();

  // Continuous local clock state so progress advances smoothly even without SMTC timeline
  private localPos = 0;
  private localClockAtMs = performance.now();
  private audioPlaying = false;
  private lastActiveAudioMs = 0;

  private smoothLL = 0;
  private smoothRR = 0;
  private smoothLR = 0;
  private smoothMomentaryPower = 0;
  private smoothShortPower = 0;

  // 16-partial incommensurate stereo harmonic oscillator bank for WE Native 30ms (720-pt) Lissajous reconstruction
  private static readonly SCOPE_BANDS = [1, 3, 5, 8, 11, 15, 19, 24, 29, 34, 39, 44, 49, 53, 57, 61];
  private static readonly SCOPE_HZ = [
    58.3, 97.1, 146.7, 223.4, 337.9, 491.2, 719.6, 1043.8,
    1489.3, 2113.7, 2967.4, 4129.1, 5683.6, 7411.2, 9523.8, 11897.3,
  ];
  private oscPhaseL = new Float64Array(16);
  private oscPhaseR = new Float64Array(16);
  private scopePeakNorm = 0.28;

  // 60Hz 341ms-equivalent sliding-window state over WE's 30Hz 64-band callbacks
  private targetBands64 = new Float32Array(64);
  private winBands64 = new Float32Array(64);
  private latestRawAudio: number[] | null = null;
  private lastWeCallbackMs = 0;
  private pumpTimer: number | null = null;
  private lastPumpMs = 0;

  // Fixed-slot timeline waveform buffer (never scrolls/shifts already-played audio!)
  private static readonly WF_SLOTS = 320;
  private wfLow: number[] = [];
  private wfMid: number[] = [];
  private wfHigh: number[] = [];
  private wfRms: number[] = [];
  private wfPeakNorm = 0.36;
  private wfSeqCursor = 0;
  private lastWfSlotIdx = -1;
  private lastWfEmitMs = 0;
  private wfDirty = false;

  // External high-precision timeline sync (e.g. from direct foo_beefweb) so waveform NEVER lags behind playhead!
  private extTrackKey = "";
  private extPos = 0;
  private extDur = 0;
  private extPlaying = false;
  private extSyncedAtMs = 0;

  // Live rolling Dynamic Range (TT-DR style) & Integrated Loudness estimator
  private drBlockRmsSum = 0;
  private drBlockCount = 0;
  private drBlockPeak = 0;
  private drBlockStartMs = 0;
  private drBlockRmsList: number[] = [];
  private drBlockPeakList: number[] = [];
  private liveDr: number | null = null;
  private liveIntegratedLufs: number | null = null;
  private lufsEnergySum = 0;
  private lufsEnergyCount = 0;

  public setSensitivity(gain: number): void {
    this.sensitivity = Math.max(0.2, Math.min(5, gain));
  }

  /**
   * Sync exact playback clock from an external player (e.g. foo_beefweb direct)
   * so waveform stamping is 100% locked to the visible playhead cursor with zero lag.
   */
  public syncExternalTimeline(
    trackKey: string,
    position: number,
    duration: number,
    isPlaying: boolean,
    syncedAtMs: number
  ): void {
    if (trackKey && trackKey !== this.extTrackKey) {
      this.extTrackKey = trackKey;
      this.resetWaveformSlots();
      this.resetDynamicRangeStats();
      this.bpmTracker.reset();
      this.lastEmittedBpm = null;
    }
    this.extPos = Math.max(0, position);
    this.extDur = Math.max(0, duration);
    this.extPlaying = isPlaying;
    this.extSyncedAtMs = syncedAtMs;
  }

  public clearExternalTimeline(): void {
    this.extTrackKey = "";
    this.extDur = 0;
    this.extPlaying = false;
  }

  public start(callbacks: ProviderCallbacks): void {
    this.callbacks = callbacks;
    this.unsubMedia = subscribeWeMedia((st) => this.handleMedia(st));
    this.unsubAudio = subscribeWeAudio((arr) => this.onWeAudioCallback(arr));
  }

  public stop(): void {
    this.unsubMedia?.();
    this.unsubAudio?.();
    this.unsubMedia = null;
    this.unsubAudio = null;
    if (this.pumpTimer !== null) {
      window.clearInterval(this.pumpTimer);
      this.pumpTimer = null;
    }
    this.callbacks = null;
  }

  private getCurrentLocalPos(nowMs: number, isPlaying: boolean, duration: number): number {
    if (!isPlaying) return this.localPos;
    const next = this.localPos + Math.max(0, (nowMs - this.localClockAtMs) / 1000);
    return duration > 0 ? Math.min(duration, next) : next;
  }

  private emitCurrentMedia(st: WeRuntimeState, forceTimelineSync = false): void {
    if (!this.callbacks) return;
    const now = performance.now();
    const p = st.mediaProps;
    const thumb = st.mediaThumbnail;
    const tl = st.mediaTimeline;

    const title = p?.title || "";
    const artist = p?.artist || p?.albumArtist || "";
    const album = p?.albumTitle || "";
    const key = `${title}|${artist}|${album}`;
    const duration = (tl?.duration && tl.duration > 0 ? tl.duration : 0) || this.fallbackDuration;

    // Detect pause -> playing resume transition on the same track
    if (this.lastMediaPlayback === 2 && st.mediaPlayback === 1) {
      this.resumedAtMs = now;
    }
    this.lastMediaPlayback = st.mediaPlayback;

    // Infer playing state: explicit PLAYING (1), OR live audio flowing when not explicitly PAUSED (2)
    const isPlaying =
      st.mediaPlayback === 1 || (st.mediaPlayback !== 2 && this.audioPlaying);
    const playState: "playing" | "paused" | "stopped" = isPlaying
      ? "playing"
      : st.mediaPlayback === 2
        ? "paused"
        : title
          ? "paused"
          : "stopped";

    if (forceTimelineSync && tl && typeof tl.position === "number" && tl.position >= 0) {
      const current = this.getCurrentLocalPos(now, isPlaying, duration);
      // Guard against Windows SMTC sending spurious position=0 / 0.01 right after Pause -> Resume!
      const isSpuriousResumeZero =
        current > 2.0 &&
        tl.position <= 0.6 &&
        (now - this.resumedAtMs < 4500 || tl.position <= 0.05);

      if (!isSpuriousResumeZero && (current <= 0.1 || Math.abs(current - tl.position) > 1.5)) {
        this.localPos = tl.position;
        this.localClockAtMs = now;
      } else {
        this.localPos = current;
        this.localClockAtMs = now;
      }
    } else {
      // Preserve continuously advancing local clock across metadata/lyrics/pause updates
      this.localPos = this.getCurrentLocalPos(now, isPlaying, duration);
      this.localClockAtMs = now;
    }

    const track: TrackMetadata = {
      id: key,
      title,
      artist,
      album,
      genre: p?.genres || this.enrichedMeta.genre || "",
      date: this.enrichedMeta.date || "",
      trackNumber: this.enrichedMeta.trackNumber || "",
      totalTracks: this.enrichedMeta.totalTracks || "",
      label: this.enrichedMeta.label || "",
      duration,
      coverUrl: thumb?.thumbnail || "",
      source: "Windows SMTC (WE 原生)",
      tech: {},
    };

    const playback: PlaybackState = {
      connected: Boolean(st.mediaEnabled || title),
      providerName: "壁纸引擎原生",
      state: playState,
      position: this.localPos,
      duration,
      canControl: false,
      canSeek: false,
      syncedAtMs: now,
    };

    this.callbacks.onState(playback, track);
  }

  private emitNativeAnalysis(bpm: number | null, confidence: number): void {
    if (!this.callbacks) return;
    const invNorm = 1 / Math.max(0.22, this.wfPeakNorm);
    const scaleArr = (src: number[], boost = 1.0) =>
      src.map((v) => (v <= 0 ? 0 : Math.min(1, Math.pow(v * invNorm * boost, 0.72))));
    const dur = this.extDur > 0 ? this.extDur : this.fallbackDuration;
    const analysis: OfflineAnalysis = {
      ...EMPTY_ANALYSIS,
      trackId: this.extTrackKey || this.lastTrackKey,
      status: bpm !== null || this.liveDr !== null || this.wfRms.length > 0 ? "ready" : "unavailable",
      duration: dur,
      dynamicRange: this.liveDr,
      integratedLufs: this.liveIntegratedLufs,
      bpm,
      bpmConfidence: confidence,
      waveform: {
        low: scaleArr(this.wfLow, 1.08),
        mid: scaleArr(this.wfMid, 1.0),
        high: scaleArr(this.wfHigh, 0.96),
        rms: scaleArr(this.wfRms, 1.05),
      },
    };
    this.callbacks.onAnalysis(analysis);
  }

  private resetDynamicRangeStats(): void {
    this.drBlockRmsSum = 0;
    this.drBlockCount = 0;
    this.drBlockPeak = 0;
    this.drBlockStartMs = 0;
    this.drBlockRmsList = [];
    this.drBlockPeakList = [];
    this.liveDr = null;
    this.liveIntegratedLufs = null;
    this.lufsEnergySum = 0;
    this.lufsEnergyCount = 0;
  }

  private resetWaveformSlots(): void {
    const n = WallpaperEngineNativeProvider.WF_SLOTS;
    this.wfLow = new Array<number>(n).fill(0);
    this.wfMid = new Array<number>(n).fill(0);
    this.wfHigh = new Array<number>(n).fill(0);
    this.wfRms = new Array<number>(n).fill(0);
    this.wfPeakNorm = 0.36;
    this.wfSeqCursor = 0;
    this.lastWfSlotIdx = -1;
    this.wfDirty = false;
  }

  private handleMedia(st: WeRuntimeState): void {
    this.lastWeState = st;
    const p = st.mediaProps;
    const tl = st.mediaTimeline;
    const title = p?.title || "";
    const artist = p?.artist || p?.albumArtist || "";
    const album = p?.albumTitle || "";
    const key = `${title}|${artist}|${album}`;

    const curTlPos = tl && typeof tl.position === "number" && Number.isFinite(tl.position) ? tl.position : -1;
    const curTlDur = tl && typeof tl.duration === "number" && Number.isFinite(tl.duration) ? tl.duration : -1;

    if (key !== this.lastTrackKey) {
      this.lastTrackKey = key;
      this.lastTlPos = curTlPos;
      this.lastTlDur = curTlDur;
      const cached = this.metaCache.get(key);
      this.enrichedMeta = cached
        ? {
            date: cached.date,
            trackNumber: cached.trackNumber,
            totalTracks: cached.totalTracks,
            label: cached.label,
            genre: cached.genre,
          }
        : { date: "", trackNumber: "", totalTracks: "", label: "", genre: "" };
      this.fallbackDuration =
        curTlDur > 0 ? curTlDur : cached && cached.duration > 0 ? cached.duration : 0;
      this.localPos = curTlPos > 0 ? curTlPos : 0;
      this.localClockAtMs = performance.now();
      this.bpmTracker.reset();
      this.lastEmittedBpm = null;
      this.resumedAtMs = 0;
      this.resetWaveformSlots();
      this.resetDynamicRangeStats();
      this.emitCurrentMedia(st, true);
      this.callbacks?.onAnalysis({ ...EMPTY_ANALYSIS, trackId: key, status: "unavailable" });
      this.callbacks?.onLyrics({ ...EMPTY_LYRICS, trackId: key });
      if (title) {
        void this.fetchLyricsForNative(key, title, artist, album, this.fallbackDuration);
        if (!cached) {
          void this.fetchPublicTrackMetadata(key, title, artist, album);
        }
      }
      return;
    }

    const timelinePosChanged = curTlPos >= 0 && curTlPos !== this.lastTlPos;
    const timelineDurChanged = curTlDur > 0 && curTlDur !== this.lastTlDur;
    this.lastTlPos = curTlPos;
    this.lastTlDur = curTlDur;

    if (curTlDur > 0) {
      this.fallbackDuration = curTlDur;
    }
    this.emitCurrentMedia(st, timelinePosChanged || timelineDurChanged);
  }

  private cleanCopyrightLabel(raw: string): string {
    return raw
      .replace(/^[\s℗©®]+/, "")
      .replace(/^\([pPcC]\)\s*/, "")
      .replace(/^(?:19|20)\d{2}(?:\s*[-–/]\s*(?:19|20)?\d{2,4})?\s*/, "")
      .replace(/\s*All rights reserved\.?$/i, "")
      .replace(/^[\s\-–,.;:]+|[\s\-–,.;:]+$/g, "")
      .trim();
  }

  private async fetchPublicTrackMetadata(
    trackId: string,
    title: string,
    artist: string,
    album: string
  ): Promise<void> {
    let date = "";
    let trackNumber = "";
    let totalTracks = "";
    let label = "";
    let genre = "";
    let duration = 0;

    const cleanTitle = title.trim().toLowerCase();
    const cleanArtist = artist.trim().toLowerCase();

    // 1. iTunes Search API (fast CDN, CORS-enabled, zero API key: Date, Track/Total, Genre, Duration)
    try {
      const term = [title, artist].filter(Boolean).join(" ");
      const resp = await fetch(
        `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=6`
      );
      if (resp.ok) {
        const json = await resp.json();
        const items: any[] = Array.isArray(json?.results) ? json.results : [];
        const match =
          items.find((it) => {
            const tn = String(it?.trackName || "").toLowerCase();
            const an = String(it?.artistName || "").toLowerCase();
            return (
              (tn.includes(cleanTitle) || cleanTitle.includes(tn)) &&
              (!cleanArtist || an.includes(cleanArtist) || cleanArtist.includes(an))
            );
          }) || items[0];

        if (match) {
          const rd = String(match.releaseDate || "");
          const ym = rd.match(/^((?:19|20)\d{2})/);
          if (ym) date = ym[1];
          if (match.trackNumber) trackNumber = String(match.trackNumber).padStart(2, "0");
          if (match.trackCount) totalTracks = String(match.trackCount).padStart(2, "0");
          if (match.primaryGenreName) genre = String(match.primaryGenreName);
          if (Number(match.trackTimeMillis) > 0) {
            duration = Math.round(Number(match.trackTimeMillis) / 1000);
          }
          if (match.copyright) {
            label = this.cleanCopyrightLabel(String(match.copyright));
          }
        }
      }
    } catch {
      // ignore offline/CORS errors
    }

    // 2. MusicBrainz API v2 (CORS-enabled, zero key: real Record Label + fallback Date/Track)
    if (!label || !date || !trackNumber) {
      try {
        const qParts = [`recording:"${title.replace(/"/g, "")}"`];
        if (artist) qParts.push(`artist:"${artist.replace(/"/g, "")}"`);
        if (album) qParts.push(`release:"${album.replace(/"/g, "")}"`);
        const mbResp = await fetch(
          `https://musicbrainz.org/ws/2/recording/?query=${encodeURIComponent(qParts.join(" AND "))}&fmt=json&limit=3`
        );
        if (mbResp.ok) {
          const mb = await mbResp.json();
          const rec = Array.isArray(mb?.recordings) ? mb.recordings[0] : null;
          if (rec) {
            if (!duration && Number(rec.length) > 0) {
              duration = Math.round(Number(rec.length) / 1000);
            }
            const rels: any[] = Array.isArray(rec.releases) ? rec.releases : [];
            const rel = rels.find((r) => r?.date) || rels[0];
            if (rel) {
              if (!date && typeof rel.date === "string") {
                const ym = rel.date.match(/^((?:19|20)\d{2})/);
                if (ym) date = ym[1];
              }
              const media = Array.isArray(rel.media) ? rel.media[0] : null;
              const tr = media?.track?.[0];
              if (!trackNumber && tr?.number) {
                trackNumber = String(tr.number).padStart(2, "0");
              }
              if (!totalTracks && media?.["track-count"]) {
                totalTracks = String(media["track-count"]).padStart(2, "0");
              }
              // Fetch release label-info if release ID available and label still empty
              if (!label && rel.id) {
                try {
                  const rResp = await fetch(
                    `https://musicbrainz.org/ws/2/release/${encodeURIComponent(rel.id)}?inc=labels&fmt=json`
                  );
                  if (rResp.ok) {
                    const rData = await rResp.json();
                    const lbl = rData?.["label-info"]?.[0]?.label?.name;
                    if (typeof lbl === "string" && lbl && lbl !== "[no label]") {
                      label = lbl;
                    }
                  }
                } catch {
                  // ignore secondary lookup error
                }
              }
            }
          }
        }
      } catch {
        // ignore offline/rate-limit errors
      }
    }

    const entry = { date, trackNumber, totalTracks, label, genre, duration };
    this.metaCache.set(trackId, entry);

    if (this.lastTrackKey !== trackId || !this.callbacks) return;
    this.enrichedMeta = { date, trackNumber, totalTracks, label, genre };
    if (duration > 0 && this.fallbackDuration <= 0) {
      this.fallbackDuration = duration;
    }
    if (this.lastWeState) {
      this.emitCurrentMedia(this.lastWeState, false);
    }
  }

  private async fetchLyricsForNative(
    trackId: string,
    title: string,
    artist: string,
    album: string,
    duration: number
  ): Promise<void> {
    const { lyrics, durationSec } = await fetchOnlineLyrics(trackId, title, artist, album, duration);
    if (this.lastTrackKey !== trackId || !this.callbacks) return;
    if (durationSec > 0 && this.fallbackDuration <= 0) {
      this.fallbackDuration = durationSec;
      if (this.lastWeState) this.emitCurrentMedia(this.lastWeState, false);
    }
    if (lyrics.lines.length > 0) {
      this.callbacks.onLyrics(lyrics);
    }
  }

  /**
   * Wallpaper Engine fires audio callbacks at ~30Hz with zero inter-frame window overlap.
   * Store latest 64-band targets and run an internal 60Hz (16.67ms) sliding-window pump
   * (`tau_attack=28ms`, `tau_release=190ms`, matching a 341ms 16384-pt Hann window at 60Hz!)
   * so the 120-row terrain receives true 60 rows/sec with organic multi-row contour continuity.
   */
  private onWeAudioCallback(audioArray: number[]): void {
    this.latestRawAudio = audioArray;
    this.lastWeCallbackMs = performance.now();
    const gain = this.sensitivity;
    for (let i = 0; i < 64; i++) {
      const l = Math.max(0, (audioArray[i] || 0) * gain);
      const r = Math.max(0, (audioArray[64 + i] || 0) * gain);
      const peak = Math.max(l, r);
      const rms = Math.sqrt(0.5 * (l * l + r * r));
      this.targetBands64[i] = peak * 0.65 + rms * 0.35;
    }

    if (this.pumpTimer === null) {
      this.lastPumpMs = performance.now();
      this.pumpTick();
      this.pumpTimer = window.setInterval(() => this.pumpTick(), 1000 / 60);
    }
  }

  private pumpTick(): void {
    if (!this.callbacks || !this.latestRawAudio) return;
    const now = performance.now();
    // Auto-suspend 60Hz pump if WE stops sending audio callbacks (e.g. wallpaper paused)
    if (now - this.lastWeCallbackMs > 1200) {
      if (this.pumpTimer !== null) {
        window.clearInterval(this.pumpTimer);
        this.pumpTimer = null;
      }
      return;
    }

    const dtMs = Math.max(4, Math.min(50, now - this.lastPumpMs));
    this.lastPumpMs = now;

    // Asymmetric 341ms Hann-equivalent sliding window: fast 28ms attack, smooth 190ms contour release
    const alphaAtk = 1 - Math.exp(-dtMs / 28);
    const alphaRel = 1 - Math.exp(-dtMs / 190);
    for (let i = 0; i < 64; i++) {
      const tgt = this.targetBands64[i];
      const cur = this.winBands64[i];
      this.winBands64[i] = cur + (tgt - cur) * (tgt > cur ? alphaAtk : alphaRel);
    }

    this.emitAudioFrame60Hz(this.latestRawAudio, now, dtMs);
  }

  private emitAudioFrame60Hz(audioArray: number[], now: number, dtMs: number): void {
    if (!this.callbacks) return;
    const gain = this.sensitivity;

    let sumL = 0;
    let sumR = 0;
    let dot = 0;
    let diffEnergy = 0;
    let sumEnergy = 0;

    for (let i = 0; i < 64; i++) {
      const l = Math.max(0, (audioArray[i] || 0) * gain);
      const r = Math.max(0, (audioArray[64 + i] || 0) * gain);
      sumL += l * l;
      sumR += r * r;
      dot += l * r;
      diffEnergy += (l - r) * (l - r);
      sumEnergy += (l + r) * (l + r);
    }

    const active = sumL + sumR > 1e-5;
    if (active) this.lastActiveAudioMs = now;
    const inferredPlaying = active || now - this.lastActiveAudioMs < 900;
    if (inferredPlaying !== this.audioPlaying) {
      this.audioPlaying = inferredPlaying;
      if (this.lastWeState) {
        this.emitCurrentMedia(this.lastWeState, false);
      }
    }

    // 1. 200-bar hybrid axis `band power · dB` spectrum
    //    Phase-1 WE Native fix: remove artificial +10 dB high-band boost that created a flat -40 dB noise wall;
    //    apply crisp 2-point linear sampling + WE FFT noise-floor subtraction (`<= 0.006` gated cleanly to -60 dB).
    const spec = new Float32Array(200);
    for (let i = 0; i < 200; i++) {
      if (!active) {
        spec[i] = -60;
        continue;
      }
      const f0 = NATIVE_AXIS.edges[i];
      const f1 = NATIVE_AXIS.edges[i + 1];
      const centerHz = Math.sqrt(f0 * f1);
      const wePos = hzToWeBandPos(centerHz);
      const b0 = Math.max(0, Math.min(63, Math.floor(wePos)));
      const b1 = Math.min(63, b0 + 1);
      const frac = wePos - b0;
      const l0 = Math.max(0, (audioArray[b0] || 0) * gain);
      const r0 = Math.max(0, (audioArray[64 + b0] || 0) * gain);
      const l1 = Math.max(0, (audioArray[b1] || 0) * gain);
      const r1 = Math.max(0, (audioArray[64 + b1] || 0) * gain);
      const a0 = Math.sqrt(0.5 * (l0 * l0 + r0 * r0));
      const a1 = Math.sqrt(0.5 * (l1 * l1 + r1 * r1));
      const rawAmp = a0 + (a1 - a0) * frac;
      const noiseFloor = 0.0055;
      const adjAmp = Math.max(0, rawAmp - noiseFloor) / (1 - noiseFloor);
      const db = adjAmp > 1e-5 ? 20 * Math.log10(adjAmp) - 1.2 : -60;
      spec[i] = Math.max(-60, Math.min(0, db));
    }

    // 2. Exact 384-point crisp terrain row via Monotone Cubic Hermite over 341ms-windowed 64 bands
    const rawTerrain = new Float32Array(384);
    if (active) {
      const tangents = buildMonotoneHermiteTangents(this.winBands64);
      for (let i = 0; i < 384; i++) {
        const hz = terrainIndexToFreq(i, 384);
        const wePos = hzToWeBandPos(hz);
        const amp = evalMonotoneHermite(this.winBands64, tangents, wePos);
        const tilt = hz > 1000 ? 3 * Math.log2(hz / 1000) : 0;
        const db = 20 * Math.log10(Math.max(1e-5, amp)) - 20 + tilt;
        rawTerrain[i] = Math.max(0, Math.min(1, (db + 100) / 90));
      }
    }
    const terrainRow = active ? shapeNativeTerrainCrisp(rawTerrain) : new Float32Array(384);

    // 3. Real-time BPM + Fixed-Slot Timeline Waveform (never shifts/pushes played audio left!)
    const bpmRes = this.bpmTracker.push(spec, active, now);
    let analysisDirty = false;
    if (bpmRes.bpm !== this.lastEmittedBpm) {
      this.lastEmittedBpm = bpmRes.bpm;
      analysisDirty = true;
    }

    if (active) {
      const n = WallpaperEngineNativeProvider.WF_SLOTS;
      if (this.wfRms.length !== n) this.resetWaveformSlots();

      // Peak + RMS blended band amplitude so transients match original full-height waveform spikes
      const bandEnergy = (a: number, b: number) => {
        let sumSq = 0;
        let peak = 0;
        for (let i = a; i < b; i++) {
          const v = sampleStereoWeSmooth(audioArray, i, gain);
          sumSq += v * v;
          if (v > peak) peak = v;
        }
        const rms = Math.sqrt(sumSq / Math.max(1, b - a));
        return peak * 0.58 + rms * 0.42;
      };

      const bl = bandEnergy(0, 10);
      const bm = bandEnergy(10, 32);
      const bh = bandEnergy(32, 64);
      const br = Math.max(bl * 0.92, Math.sqrt(bl * bl * 0.46 + bm * bm * 0.38 + bh * bh * 0.16));

      const framePeak = Math.max(bl, bm, bh, br);
      if (framePeak > this.wfPeakNorm) {
        this.wfPeakNorm = this.wfPeakNorm * 0.72 + framePeak * 0.28;
      }

      // Prefer high-precision external timeline (foo_beefweb) when connected so waveform NEVER trails playhead!
      const useExt = this.extDur > 0 && now - this.extSyncedAtMs < 5000;
      const dur = useExt ? this.extDur : this.fallbackDuration;
      let idx = 0;
      if (dur > 0) {
        const curPos = useExt
          ? Math.min(
              dur,
              this.extPos + (this.extPlaying ? Math.max(0, (now - this.extSyncedAtMs) / 1000) : 0)
            )
          : this.getCurrentLocalPos(now, true, dur);
        idx = Math.max(0, Math.min(n - 1, Math.round((curPos / dur) * (n - 1))));
      } else {
        idx = Math.min(n - 1, Math.floor(this.wfSeqCursor));
        this.wfSeqCursor = Math.min(n - 1, this.wfSeqCursor + 0.08);
      }

      // Gapless slot stamping: bridge any skipped slots [prev+1..idx] and pre-stamp leading edge idx
      const stampSlot = (slot: number, scale = 1.0) => {
        if (slot < 0 || slot >= n) return;
        const sl = bl * scale;
        const sm = bm * scale;
        const sh = bh * scale;
        const sr = br * scale;
        if (sl > this.wfLow[slot]) this.wfLow[slot] = sl;
        if (sm > this.wfMid[slot]) this.wfMid[slot] = sm;
        if (sh > this.wfHigh[slot]) this.wfHigh[slot] = sh;
        if (sr > this.wfRms[slot]) this.wfRms[slot] = sr;
      };

      if (this.lastWfSlotIdx >= 0 && idx > this.lastWfSlotIdx && idx - this.lastWfSlotIdx <= 8) {
        for (let s = this.lastWfSlotIdx + 1; s <= idx; s++) {
          stampSlot(s, 1.0);
        }
      } else {
        stampSlot(idx, 1.0);
      }
      if (idx + 1 < n && this.wfRms[idx + 1] === 0) {
        stampSlot(idx + 1, 0.92);
      }
      this.lastWfSlotIdx = idx;
      this.wfDirty = true;
    }

    // Fast 50ms (~20Hz) emit cadence so waveform stays glued to the moving playhead cursor
    if (this.wfDirty && now - this.lastWfEmitMs >= 50) {
      this.lastWfEmitMs = now;
      this.wfDirty = false;
      analysisDirty = true;
    }

    // 4. Exact v0.4.0 stereo energy smoothing (`dh(dt) = exp(-dt/300)`) & `mh` Mid/Side power-ratio Width!
    const eDecay = Math.exp(-dtMs / 300);
    if (active) {
      this.smoothLL = this.smoothLL * eDecay + sumL;
      this.smoothRR = this.smoothRR * eDecay + sumR;
      this.smoothLR = this.smoothLR * eDecay + dot;
    } else {
      this.smoothLL *= eDecay;
      this.smoothRR *= eDecay;
      this.smoothLR *= eDecay;
    }

    const denomCorr = Math.sqrt(this.smoothLL * this.smoothRR);
    const correlation = denomCorr > 1e-12 ? Math.max(-1, Math.min(1, this.smoothLR / denomCorr)) : 0;
    const midPower = this.smoothLL + this.smoothRR + 2 * this.smoothLR;
    const width = midPower > 1e-12 ? Math.min(2, Math.max(0, this.smoothLL + this.smoothRR - 2 * this.smoothLR) / midPower) : 0;
    const balanceDb =
      this.smoothLL > 1e-12 && this.smoothRR > 1e-12
        ? Math.max(-24, Math.min(24, 10 * Math.log10(this.smoothRR / this.smoothLL)))
        : 0;

    // Parseval's Theorem + ITU-R BS.1770 K-Weighted Band Power Sum (fixes the -18.1 dB `/128` mean bug!)
    let kwPowerSum = 0;
    if (active) {
      for (let i = 0; i < 64; i++) {
        const fHz = 24 * Math.pow(18500 / 24, i / 63);
        // Approximate BS.1770 K-weighting: RLB high-pass < 80Hz + +4dB high-shelf > 1.6kHz
        const hpDb = fHz < 90 ? -12 * Math.pow(Math.max(0, 1 - fHz / 90), 1.6) : 0;
        const shelfDb = fHz > 1500 ? 3.99 * (1 / (1 + Math.pow(1682 / fHz, 2))) : 0;
        const kwGain = Math.pow(10, (hpDb + shelfDb) / 10);
        const l = Math.max(0, (audioArray[i] || 0) * gain);
        const r = Math.max(0, (audioArray[64 + i] || 0) * gain);
        kwPowerSum += (l * l + r * r) * kwGain;
      }
    }
    // Calibrate WE 64-band overlapped power sum (`* 0.24`) to BS.1770 LUFS (`-0.691 + 10*log10(E)`)
    const calPower = kwPowerSum * 0.24;
    const alphaMom = 1 - Math.exp(-dtMs / 180);   // 400ms Momentary window
    const alphaShort = 1 - Math.exp(-dtMs / 1100); // 3.0s Short-Term window
    this.smoothMomentaryPower = this.smoothMomentaryPower + (calPower - this.smoothMomentaryPower) * alphaMom;
    this.smoothShortPower = this.smoothShortPower + (calPower - this.smoothShortPower) * alphaShort;

    const mLufs =
      this.smoothMomentaryPower > 1e-10
        ? Math.max(-60, Math.min(0, -0.691 + 10 * Math.log10(this.smoothMomentaryPower)))
        : -70;
    const sLufs =
      this.smoothShortPower > 1e-10
        ? Math.max(-60, Math.min(0, -0.691 + 10 * Math.log10(this.smoothShortPower)))
        : -70;

    if (active && mLufs > -55) {
      this.lufsEnergySum += this.smoothMomentaryPower;
      this.lufsEnergyCount += 1;
      const nextILufs = Number((-0.691 + 10 * Math.log10(this.lufsEnergySum / this.lufsEnergyCount)).toFixed(1));
      if (this.liveIntegratedLufs === null || Math.abs(nextILufs - this.liveIntegratedLufs) >= 0.2) {
        this.liveIntegratedLufs = Math.max(-60, Math.min(0, nextILufs));
        analysisDirty = true;
      }
    }

    // 5. 720-point (30ms @ 24kHz) 16-band stereo harmonic Lissajous synthesis + Time-Domain Crest Factor TT-DR!
    const SCOPE_N = 720;
    const scopeL = new Float32Array(SCOPE_N);
    const scopeR = new Float32Array(SCOPE_N);
    if (active) {
      const bands = WallpaperEngineNativeProvider.SCOPE_BANDS;
      const freqs = WallpaperEngineNativeProvider.SCOPE_HZ;
      const sampleDt = 0.03 / SCOPE_N;
      const ampL = new Float32Array(16);
      const ampR = new Float32Array(16);
      const dPhiL = new Float64Array(16);
      const dPhiR = new Float64Array(16);

      // Exact phase angle from measured correlation (`cos(delta) = corr`) without false panning decorrelation!
      const basePhaseAngle = Math.acos(Math.max(-0.98, Math.min(1, correlation)));

      for (let m = 0; m < 16; m++) {
        const bIdx = bands[m];
        const lRaw = Math.max(0, (audioArray[bIdx] || 0) * gain);
        const rRaw = Math.max(0, (audioArray[64 + bIdx] || 0) * gain);
        const weight = m < 4 ? 0.95 : m < 10 ? 0.72 : 0.48;
        ampL[m] = lRaw * weight;
        ampR[m] = rRaw * weight;

        const phaseSpread = Math.min(Math.PI * 0.85, basePhaseAngle * (0.85 + 0.3 * (m / 15)));
        const baseStep = 2 * Math.PI * freqs[m] * sampleDt;
        dPhiL[m] = baseStep;
        dPhiR[m] = baseStep * (1 + 0.0008 * ((m % 3) - 1));
        const curDiff = ((this.oscPhaseR[m] - this.oscPhaseL[m]) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
        const desiredSign = m % 2 === 0 ? 1 : -1;
        this.oscPhaseR[m] += (desiredSign * phaseSpread - curDiff) * 0.18;
      }

      let rawPeak = 0;
      let timeSqSum = 0;
      let timeSamplePeak = 0;
      for (let i = 0; i < SCOPE_N; i++) {
        let sl = 0;
        let sr = 0;
        for (let m = 0; m < 16; m++) {
          const pl = this.oscPhaseL[m] + dPhiL[m] * i;
          const pr = this.oscPhaseR[m] + dPhiR[m] * i;
          sl += ampL[m] * Math.sin(pl);
          sr += ampR[m] * Math.sin(pr);
        }
        scopeL[i] = sl;
        scopeR[i] = sr;
        timeSqSum += sl * sl + sr * sr;
        const absMax = Math.max(Math.abs(sl), Math.abs(sr));
        if (absMax > timeSamplePeak) timeSamplePeak = absMax;

        const midAbs = Math.abs(sl + sr) * Math.SQRT1_2;
        const sideAbs = Math.abs(sl - sr) * Math.SQRT1_2;
        const ext = Math.max(midAbs, sideAbs);
        if (ext > rawPeak) rawPeak = ext;
      }

      for (let m = 0; m < 16; m++) {
        this.oscPhaseL[m] = (this.oscPhaseL[m] + dPhiL[m] * SCOPE_N) % (2 * Math.PI);
        this.oscPhaseR[m] = (this.oscPhaseR[m] + dPhiR[m] * SCOPE_N) % (2 * Math.PI);
      }

      // Exact TT-DR Crest Factor (`Ls()` uses `sqrt(2 * sumSq / blockSamples)` = +3.01 dB RMS definition!)
      const timeRms = Math.sqrt((2 * timeSqSum) / (2 * SCOPE_N));
      if (this.drBlockStartMs === 0) this.drBlockStartMs = now;
      this.drBlockRmsSum += timeRms * timeRms;
      this.drBlockCount += 1;
      if (timeSamplePeak > this.drBlockPeak) this.drBlockPeak = timeSamplePeak;

      const blockTargetMs = this.drBlockRmsList.length < 2 ? 1200 : 3000;
      if (now - this.drBlockStartMs >= blockTargetMs && this.drBlockCount >= 12) {
        const blkRms = Math.sqrt(this.drBlockRmsSum / this.drBlockCount);
        if (blkRms > 1e-5 && this.drBlockPeak > 1e-5) {
          this.drBlockRmsList.push(blkRms);
          this.drBlockPeakList.push(this.drBlockPeak);
          if (this.drBlockRmsList.length > 90) {
            this.drBlockRmsList.shift();
            this.drBlockPeakList.shift();
          }
          if (this.drBlockRmsList.length >= 2) {
            const sortedRms = [...this.drBlockRmsList].sort((a, b) => b - a);
            const sortedPeak = [...this.drBlockPeakList].sort((a, b) => b - a);
            const topN = Math.max(1, Math.floor(sortedRms.length * 0.2));
            let rmsSq = 0;
            for (let k = 0; k < topN; k++) rmsSq += sortedRms[k] * sortedRms[k];
            const topRms = Math.sqrt(rmsSq / topN);
            const secondPeak = sortedPeak[Math.min(1, sortedPeak.length - 1)];
            const crestDb = 20 * Math.log10(Math.max(1.0, secondPeak / Math.max(1e-6, topRms)));
            const estDr = Math.max(3, Math.min(20, Math.round(crestDb)));
            if (estDr !== this.liveDr) {
              this.liveDr = estDr;
              analysisDirty = true;
            }
          }
        }
        this.drBlockRmsSum = 0;
        this.drBlockCount = 0;
        this.drBlockPeak = 0;
        this.drBlockStartMs = now;
      }

      // Loudness-coupled amplitude scaling (no over-AGC on quiet intros! Matches original raw ±1.0 dynamic visual size)
      if (rawPeak > this.scopePeakNorm) {
        this.scopePeakNorm = this.scopePeakNorm * 0.7 + rawPeak * 0.3;
      } else {
        this.scopePeakNorm = Math.max(0.12, this.scopePeakNorm * 0.994 + rawPeak * 0.006);
      }
      const loudnessSpan = Math.max(0.14, Math.min(0.96, Math.pow(10, (mLufs + 10.5) / 28)));
      const scale = loudnessSpan / Math.max(0.12, this.scopePeakNorm);
      for (let i = 0; i < SCOPE_N; i++) {
        scopeL[i] = Math.max(-1.05, Math.min(1.05, scopeL[i] * scale));
        scopeR[i] = Math.max(-1.05, Math.min(1.05, scopeR[i] * scale));
      }
    }

    if (analysisDirty) {
      this.emitNativeAnalysis(this.lastEmittedBpm, bpmRes.confidence);
    }

    this.callbacks.onAudioFrame({
      sampleRate: 48000,
      active,
      isApprox: true,
      frameSeq: ++this.seq,
      correlation,
      width,
      balanceDb,
      momentaryLufs: mLufs,
      shortTermLufs: sLufs,
      spectrumDb: spec,
      terrainRow,
      scopeL,
      scopeR,
    });
  }

  public playPause(): void {}
  public nextTrack(): void {}
  public previousTrack(): void {}
  public seek(_positionSec: number): void {}
}
