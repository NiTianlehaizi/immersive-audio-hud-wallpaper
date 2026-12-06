import { isWallpaperEngineEnvironment } from "../we/wallpaperEngineApi";
import { fetchOnlineLyrics } from "../utils/lyricsFetcher";
import { BeefwebDirectProvider, type BeefwebTrackExtras } from "./BeefwebDirectProvider";
import { MicroAgentClient } from "./MicroAgentClient";
import { MockDemoProvider } from "./MockDemoProvider";
import {
  EMPTY_ANALYSIS,
  EMPTY_LYRICS,
  EMPTY_PLAYBACK,
  EMPTY_TRACK,
  type ControlResult,
  type DataSourceMode,
  type LyricsState,
  type OfflineAnalysis,
  type PlaybackState,
  type RealtimeAudioFrame,
  type TrackMetadata,
} from "./types";
import { WallpaperEngineNativeProvider } from "./WallpaperEngineNativeProvider";

export interface HubState {
  activeSource: "beefweb" | "native" | "demo";
  beefwebConnected: boolean;
  microAgentConnected: boolean;
  playback: PlaybackState;
  track: TrackMetadata;
  analysis: OfflineAnalysis;
  lyrics: LyricsState;
}

/**
 * Zero-Python Multi-Channel Provider Hub (v1.0.0):
 *  1. Direct `foo_beefweb` HTTP plugin (`http://127.0.0.1:8880`) -> foobar2000 Play/Pause/Prev/Next/Seek
 *     + lossless tech metadata, embedded lyrics, CUE subsong info & software volume level.
 *  2. Zero-dependency single-file Win32 C Native Micro-Engine (`hud-media-keys.exe`, 82 KB)
 *     -> 60 FPS WASAPI Loopback 1440-pt PCM DSP (`IAUD v2`), whole-track/.cue offline analyzer,
 *     foobar2000 volume reverse-gain compensation, global media keys/hotkeys & Windows Fonts picker.
 *  3. Wallpaper Engine Native Provider -> zero-config out-of-the-box support for all players.
 */
export class ProviderHub {
  private mode: DataSourceMode = "auto";
  private beefwebUrl: string;
  private microAgentUrl: string;

  private beefweb: BeefwebDirectProvider;
  private microAgent: MicroAgentClient;
  private native: WallpaperEngineNativeProvider;
  private demo: MockDemoProvider;

  private beefwebOnline = false;
  private microAgentOnline = false;
  private microWasapiOnline = false;
  private lastMicroAudioTs = 0;

  private beefwebPlayback: PlaybackState = { ...EMPTY_PLAYBACK };
  private beefwebTrack: TrackMetadata = { ...EMPTY_TRACK };
  private beefwebTagBpm: number | null = null;
  private beefwebTagDr: number | null = null;
  private beefwebEmbeddedLyrics: LyricsState | null = null;
  private beefwebOnlineLyrics: LyricsState = { ...EMPTY_LYRICS };
  private lastBeefwebLyricsTrackId = "";
  private beefwebCompGainDb = 0;

  private microAnalysis: OfflineAnalysis = { ...EMPTY_ANALYSIS };
  private lastMicroAnalyzedKey = "";

  private fallbackPlayback: PlaybackState = { ...EMPTY_PLAYBACK };
  private fallbackTrack: TrackMetadata = { ...EMPTY_TRACK };
  private fallbackAnalysis: OfflineAnalysis = { ...EMPTY_ANALYSIS };
  private fallbackLyrics: LyricsState = { ...EMPTY_LYRICS };

  private audioHandler: ((frame: RealtimeAudioFrame) => void) | null = null;
  private stateListeners = new Set<(state: HubState) => void>();

  private hubState: HubState = {
    activeSource: isWallpaperEngineEnvironment() ? "native" : "demo",
    beefwebConnected: false,
    microAgentConnected: false,
    playback: { ...EMPTY_PLAYBACK },
    track: { ...EMPTY_TRACK },
    analysis: { ...EMPTY_ANALYSIS },
    lyrics: { ...EMPTY_LYRICS },
  };

  constructor(
    beefwebUrl = "http://127.0.0.1:8880",
    microAgentUrl = "http://127.0.0.1:28766"
  ) {
    this.beefwebUrl = beefwebUrl;
    this.microAgentUrl = microAgentUrl;
    this.beefweb = new BeefwebDirectProvider(beefwebUrl);
    this.microAgent = new MicroAgentClient(microAgentUrl);
    this.native = new WallpaperEngineNativeProvider();
    this.demo = new MockDemoProvider();
  }

  public setAudioHandler(fn: (frame: RealtimeAudioFrame) => void): void {
    this.audioHandler = fn;
  }

  public subscribe(fn: (state: HubState) => void): () => void {
    this.stateListeners.add(fn);
    fn(this.hubState);
    return () => this.stateListeners.delete(fn);
  }

  private mergeBeefwebWithFallback(): {
    playback: PlaybackState;
    track: TrackMetadata;
    analysis: OfflineAnalysis;
    lyrics: LyricsState;
  } {
    const mergedTrack: TrackMetadata = {
      ...this.beefwebTrack,
      coverUrl: this.beefwebTrack.coverUrl || this.fallbackTrack.coverUrl,
      date: this.beefwebTrack.date || this.fallbackTrack.date,
      trackNumber: this.beefwebTrack.trackNumber || this.fallbackTrack.trackNumber,
      totalTracks: this.beefwebTrack.totalTracks || this.fallbackTrack.totalTracks,
      label: this.beefwebTrack.label || this.fallbackTrack.label,
      genre: this.beefwebTrack.genre || this.fallbackTrack.genre,
    };

    const hasMicroAnalysis =
      this.microAnalysis.trackId === this.beefwebTrack.id &&
      this.microAnalysis.status === "ready";

    const mergedAnalysis: OfflineAnalysis = hasMicroAnalysis
      ? {
          ...this.microAnalysis,
          dynamicRange: this.microAnalysis.dynamicRange ?? this.beefwebTagDr,
          bpm: this.microAnalysis.bpm ?? this.beefwebTagBpm,
        }
      : {
          ...this.fallbackAnalysis,
          dynamicRange: this.beefwebTagDr ?? this.fallbackAnalysis.dynamicRange,
          bpm:
            this.fallbackAnalysis.bpm !== null
              ? this.fallbackAnalysis.bpm
              : this.beefwebTagBpm,
          bpmConfidence:
            this.fallbackAnalysis.bpm !== null
              ? this.fallbackAnalysis.bpmConfidence
              : this.beefwebTagBpm !== null
                ? 0.9
                : 0,
        };

    // Priority: 1. foobar2000 embedded lyrics tag -> 2. Online lyrics for active beefweb track -> 3. Fallback lyrics
    const activeLyrics =
      this.beefwebEmbeddedLyrics && this.beefwebEmbeddedLyrics.lines.length > 0
        ? this.beefwebEmbeddedLyrics
        : this.beefwebOnlineLyrics.trackId === this.beefwebTrack.id &&
            this.beefwebOnlineLyrics.lines.length > 0
          ? this.beefwebOnlineLyrics
          : this.fallbackLyrics;

    return {
      playback: {
        ...this.beefwebPlayback,
        canControl: true,
        canSeek: this.beefwebPlayback.duration > 0 && this.beefwebPlayback.state !== "stopped",
      },
      track: mergedTrack,
      analysis: mergedAnalysis,
      lyrics: activeLyrics,
    };
  }

  private recomputeAndEmit(): void {
    const fbKind = isWallpaperEngineEnvironment() ? "native" : "demo";
    const anyControl = this.beefwebOnline || this.microAgentOnline;
    const beefwebHasTrack = this.beefwebOnline && Boolean(this.beefwebTrack.title.trim());

    if (this.mode === "beefweb") {
      if (beefwebHasTrack) {
        const merged = this.mergeBeefwebWithFallback();
        this.hubState = {
          activeSource: "beefweb",
          beefwebConnected: true,
          microAgentConnected: this.microAgentOnline,
          ...merged,
        };
      } else {
        this.hubState = {
          activeSource: "beefweb",
          beefwebConnected: this.beefwebOnline,
          microAgentConnected: this.microAgentOnline,
          playback: {
            ...this.fallbackPlayback,
            canControl: anyControl,
            providerName: this.beefwebOnline ? "foobar2000 (beefweb 就绪)" : "beefweb · 等待连接",
          },
          track: this.fallbackTrack,
          analysis: this.fallbackAnalysis,
          lyrics: this.fallbackLyrics,
        };
      }
    } else if (this.mode === "native") {
      this.hubState = {
        activeSource: "native",
        beefwebConnected: false,
        microAgentConnected: this.microAgentOnline,
        playback: {
          ...this.fallbackPlayback,
          canControl: this.microAgentOnline,
          providerName: this.microAgentOnline ? "壁纸引擎原生 + 微引擎" : this.fallbackPlayback.providerName,
        },
        track: this.fallbackTrack,
        analysis: this.fallbackAnalysis,
        lyrics: this.fallbackLyrics,
      };
    } else if (this.mode === "demo") {
      this.hubState = {
        activeSource: "demo",
        beefwebConnected: false,
        microAgentConnected: this.microAgentOnline,
        playback: this.fallbackPlayback,
        track: this.fallbackTrack,
        analysis: this.fallbackAnalysis,
        lyrics: this.fallbackLyrics,
      };
    } else {
      // Smart Auto Fusion: Direct foo_beefweb (if active track) -> WE Native/Demo (+ micro-engine WASAPI & controls)
      if (beefwebHasTrack) {
        const merged = this.mergeBeefwebWithFallback();
        this.hubState = {
          activeSource: "beefweb",
          beefwebConnected: true,
          microAgentConnected: this.microAgentOnline,
          ...merged,
        };
      } else {
        this.hubState = {
          activeSource: fbKind,
          beefwebConnected: this.beefwebOnline,
          microAgentConnected: this.microAgentOnline,
          playback: {
            ...this.fallbackPlayback,
            canControl: anyControl || this.fallbackPlayback.canControl,
            providerName:
              this.microAgentOnline && fbKind === "native"
                ? "壁纸引擎原生 + 微引擎"
                : this.beefwebOnline && fbKind === "native"
                  ? "壁纸引擎原生 + beefweb"
                  : this.fallbackPlayback.providerName,
          },
          track: this.fallbackTrack,
          analysis: this.fallbackAnalysis,
          lyrics: this.fallbackLyrics,
        };
      }
    }

    const snap = { ...this.hubState };
    this.stateListeners.forEach((fn) => fn(snap));
  }

  public configure(
    mode: DataSourceMode,
    sensitivity: number,
    beefwebUrl = "http://127.0.0.1:8880",
    microAgentUrl = "http://127.0.0.1:28766"
  ): void {
    this.native.setSensitivity(sensitivity);
    const beefwebChanged = beefwebUrl !== this.beefwebUrl;
    const microChanged = microAgentUrl !== this.microAgentUrl;
    const modeChanged = mode !== this.mode;

    this.mode = mode;
    this.beefwebUrl = beefwebUrl;
    this.microAgentUrl = microAgentUrl;

    if (beefwebChanged) this.beefweb.updateUrl(beefwebUrl);
    if (microChanged) this.microAgent.updateUrl(microAgentUrl);
    if (modeChanged) this.restart();
  }

  public start(): void {
    this.restart();
  }

  public stop(): void {
    this.beefweb.stop();
    this.microAgent.stop();
    this.native.stop();
    this.demo.stop();
  }

  private maybeAnalyzeBeefwebTrack(tr: TrackMetadata): void {
    if (!this.microAgentOnline) return;
    const fp = (tr.filePath || "").trim();
    if (!tr.id || !fp) return;
    const subsong = typeof tr.subsong === "number" ? tr.subsong : 0;
    const key = `${tr.id}|${fp}|${subsong}`;
    if (key === this.lastMicroAnalyzedKey) return;
    this.lastMicroAnalyzedKey = key;
    this.microAnalysis = { ...EMPTY_ANALYSIS, trackId: tr.id, status: "pending" };
    void this.microAgent.analyzeTrack(fp, subsong, tr.id).then((res) => {
      if (this.lastMicroAnalyzedKey !== key) return;
      if (res && res.status === "ready") {
        this.microAnalysis = res;
        this.recomputeAndEmit();
      } else {
        this.lastMicroAnalyzedKey = "";
      }
    });
  }

  private restart(): void {
    this.stop();
    this.beefwebOnline = false;
    this.microAgentOnline = false;
    this.microWasapiOnline = false;
    this.lastMicroAudioTs = 0;
    this.microAnalysis = { ...EMPTY_ANALYSIS };
    this.lastMicroAnalyzedKey = "";

    const startBeefweb = () =>
      this.beefweb.start({
        onState: (pb, tr, extras: BeefwebTrackExtras) => {
          this.beefwebPlayback = pb;
          this.beefwebTrack = tr;
          this.beefwebTagBpm = extras.tagBpm;
          this.beefwebTagDr = extras.tagDr;
          this.beefwebEmbeddedLyrics = extras.embeddedLyrics;

          if (pb.connected && tr.title.trim()) {
            this.native.syncExternalTimeline(
              tr.id,
              pb.position,
              pb.duration,
              pb.state === "playing",
              pb.syncedAtMs
            );
          } else {
            this.native.clearExternalTimeline();
          }

          if (tr.id && tr.title.trim() && tr.id !== this.lastBeefwebLyricsTrackId) {
            this.lastBeefwebLyricsTrackId = tr.id;
            this.beefwebOnlineLyrics = { ...EMPTY_LYRICS, trackId: tr.id };
            if (!extras.embeddedLyrics || extras.embeddedLyrics.lines.length === 0) {
              const targetId = tr.id;
              void fetchOnlineLyrics(targetId, tr.title, tr.artist, tr.album, tr.duration).then(
                ({ lyrics }) => {
                  if (this.lastBeefwebLyricsTrackId !== targetId) return;
                  if (lyrics.lines.length > 0) {
                    this.beefwebOnlineLyrics = lyrics;
                    this.recomputeAndEmit();
                  }
                }
              );
            }
          }

          this.maybeAnalyzeBeefwebTrack(tr);

          // Automatically undo foobar2000 software volume attenuation on WASAPI Loopback
          const compDb =
            pb.connected && !extras.isMuted && extras.volumeDb < -0.05 && extras.volumeDb > -55
              ? Math.min(36, -extras.volumeDb)
              : 0;
          this.beefwebCompGainDb = compDb;
          this.microAgent.setGainCompensation(compDb);

          this.recomputeAndEmit();
        },
        onStatusChange: (connected) => {
          this.beefwebOnline = connected;
          if (!connected) {
            this.native.clearExternalTimeline();
            this.lastMicroAnalyzedKey = "";
            this.microAnalysis = { ...EMPTY_ANALYSIS };
            this.beefwebCompGainDb = 0;
            this.microAgent.setGainCompensation(0);
          }
          this.recomputeAndEmit();
        },
      });

    const startMicroAgent = () =>
      this.microAgent.start({
        onStatusChange: (online, wasapiReady) => {
          this.microAgentOnline = online;
          this.microWasapiOnline = wasapiReady;
          if (online) {
            this.microAgent.setGainCompensation(this.beefwebOnline ? this.beefwebCompGainDb : 0);
            if (this.beefwebTrack.filePath) {
              this.maybeAnalyzeBeefwebTrack(this.beefwebTrack);
            }
          }
          this.recomputeAndEmit();
        },
        onAudioFrame: (frame) => {
          if (this.mode === "demo") return;
          const shouldTakeOver =
            this.mode === "beefweb" ||
            this.mode === "native" ||
            frame.active ||
            this.beefwebOnline ||
            isWallpaperEngineEnvironment();
          if (shouldTakeOver) {
            this.lastMicroAudioTs = performance.now();
            this.audioHandler?.(frame);
          }
        },
      });

    const startFallback = (useDemo: boolean) => {
      const target = useDemo ? this.demo : this.native;
      target.start({
        onState: (pb, tr) => {
          this.fallbackPlayback = pb;
          this.fallbackTrack = tr;
          this.recomputeAndEmit();
        },
        onAnalysis: (a) => {
          this.fallbackAnalysis = a;
          this.recomputeAndEmit();
        },
        onLyrics: (l) => {
          this.fallbackLyrics = l;
          this.recomputeAndEmit();
        },
        onAudioFrame: (frame) => {
          const now = performance.now();
          const microOwnsAudio =
            this.mode !== "demo" &&
            this.microWasapiOnline &&
            now - this.lastMicroAudioTs < 1200;
          if (!microOwnsAudio) {
            this.audioHandler?.(frame);
          }
        },
      });
    };

    if (this.mode === "beefweb") {
      startFallback(!isWallpaperEngineEnvironment());
      startBeefweb();
      startMicroAgent();
    } else if (this.mode === "native") {
      startFallback(false);
      startMicroAgent();
    } else if (this.mode === "demo") {
      startFallback(true);
      startMicroAgent();
    } else {
      // "auto": WE Native/Demo audio + Direct foo_beefweb + Zero-Python Native Micro-Engine
      startFallback(!isWallpaperEngineEnvironment());
      startBeefweb();
      startMicroAgent();
    }
    this.recomputeAndEmit();
  }

  private async dispatchTransportAction(
    action: "playPause" | "next" | "previous",
    hotkey?: string
  ): Promise<ControlResult> {
    const hk = (hotkey || "").trim();

    if (hk && this.microAgentOnline) {
      const microRes = await this.microAgent.sendControl(action, hk);
      if (microRes.ok) return microRes;
    }

    if (this.beefwebOnline || this.mode === "beefweb") {
      const bwRes =
        action === "playPause"
          ? await this.beefweb.playPause()
          : action === "next"
            ? await this.beefweb.nextTrack()
            : await this.beefweb.previousTrack();
      if (bwRes.ok) return bwRes;
    }

    const microRes = await this.microAgent.sendControl(action, hk);
    if (microRes.ok) return microRes;

    if (this.hubState.activeSource === "demo") {
      if (action === "playPause") this.demo.playPause();
      else if (action === "next") this.demo.nextTrack();
      else this.demo.previousTrack();
      return {
        ok: true,
        method: "demo",
        detail: action === "playPause" ? "演示播放/暂停" : action === "next" ? "演示下一曲" : "演示上一曲",
      };
    }

    return { ok: false, method: "offline", detail: "no control channel online" };
  }

  public async playPause(hotkey?: string): Promise<ControlResult> {
    return this.dispatchTransportAction("playPause", hotkey);
  }

  public async nextTrack(hotkey?: string): Promise<ControlResult> {
    return this.dispatchTransportAction("next", hotkey);
  }

  public async previousTrack(hotkey?: string): Promise<ControlResult> {
    return this.dispatchTransportAction("previous", hotkey);
  }

  public async seek(positionSec: number): Promise<ControlResult> {
    const pos = Math.max(0, positionSec);
    if (this.beefwebOnline || this.mode === "beefweb") {
      const bwRes = await this.beefweb.seek(pos);
      if (bwRes.ok) return bwRes;
    }
    if (this.hubState.activeSource === "demo") {
      this.demo.seek(pos);
      return { ok: true, method: "demo", detail: `seek ${pos.toFixed(1)}s` };
    }
    return { ok: false, method: "offline", detail: "seek requires foo_beefweb" };
  }
}
