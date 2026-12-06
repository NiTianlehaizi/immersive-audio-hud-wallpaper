export type DataSourceMode = "auto" | "beefweb" | "native" | "demo";
export type PaperTheme = "dark" | "light";
export type WaveformMode = "rms" | "weighted" | "midHigh" | "layers" | "lanes";
export type WashMode = "flow" | "static" | "off";
export type FontMode = "default" | "custom";

export interface ControlResult {
  ok: boolean;
  method: "hotkey" | "media_key" | "beefweb" | "micro_agent" | "demo" | "offline";
  detail: string;
}

export interface CustomHotkeys {
  playPause: string;
  previous: string;
  next: string;
}

export interface WallpaperSettings {
  dataSource: DataSourceMode;
  beefwebUrl: string;
  microAgentUrl: string;
  uiScale: number;
  fontMode: FontMode;
  customFontPath: string;       // Zone 1 (Sans): Title / Artist / Main UI font path
  customFontName: string;
  customMonoFontPath: string;   // Zone 2 (Mono): Telemetry numbers / DR / LUFS / BPM / Rulers font path
  customMonoFontName: string;
  customLyricsFontPath: string; // Zone 3 (Lyrics): Bottom synced lyrics capsule font path
  customLyricsFontName: string;
  fontScale: number;            // Global typography scale multiplier (0.75..1.40)
  lyricsFontScale: number;      // Independent lyrics typography scale multiplier (0.75..1.50)
  theme: PaperTheme;
  dynamicColor: boolean;
  washMode: WashMode;
  fallbackAccentHex: string;
  showTerrain: boolean;
  showCompass: boolean;
  showLyrics: boolean;
  showTopChrome: boolean;
  minimalMode: boolean;
  discMode: boolean;
  waveformMode: WaveformMode;
  audioSensitivity: number;
  hotkeys: CustomHotkeys;
  fpsLimit: number;
  paused: boolean;
}

export interface TrackTechMeta {
  sampleRate?: number | null;
  bitDepth?: number | null;
  channels?: number | null;
  bitrate?: number | null;
  fileSize?: number | null;
  codec?: string;
  encoding?: string;
}

export interface TrackMetadata {
  id: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  date: string;
  trackNumber: string;
  totalTracks: string;
  label: string;
  duration: number;
  coverUrl: string;
  source: string;
  filePath?: string;
  subsong?: number;
  tech: TrackTechMeta;
}

export interface PlaybackState {
  connected: boolean;
  providerName: string;
  state: "playing" | "paused" | "stopped";
  position: number;
  duration: number;
  canControl: boolean;
  canSeek: boolean;
  syncedAtMs: number;
}

export interface RealtimeAudioFrame {
  sampleRate: number;
  active: boolean;
  isApprox: boolean;
  frameSeq: number;
  correlation: number; // -1..+1
  width: number; // 0..1
  balanceDb: number; // negative = Left, positive = Right
  momentaryLufs: number; // -70..0
  shortTermLufs: number; // -70..0
  spectrumDb: Float32Array; // 200 bars, -60..0 dB (exact hybrid linear-log axis)
  terrainRow: Float32Array; // 160 points, 0..1 (exact power-law smoothed & shaped)
  scopeL: Float32Array; // 256 stereo samples
  scopeR: Float32Array; // 256 stereo samples
}

export interface OfflineAnalysis {
  trackId: string;
  status: "pending" | "ready" | "unavailable";
  duration: number;
  dynamicRange: number | null;
  integratedLufs: number | null;
  bpm: number | null;
  bpmConfidence: number;
  beats: number[];
  waveform: {
    low: number[];
    mid: number[];
    high: number[];
    rms: number[];
  };
}

export interface LyricLine {
  time: number;
  text: string;
  translation?: string;
}

export interface LyricsState {
  trackId: string;
  source: string;
  synced: boolean;
  lines: LyricLine[];
}

export interface ProviderCallbacks {
  onState: (playback: PlaybackState, track: TrackMetadata) => void;
  onAnalysis: (analysis: OfflineAnalysis) => void;
  onLyrics: (lyrics: LyricsState) => void;
  onAudioFrame: (frame: RealtimeAudioFrame) => void;
  onStatusChange?: (connected: boolean) => void;
}

export interface TelemetryDataProvider {
  readonly name: string;
  start(callbacks: ProviderCallbacks): void;
  stop(): void;
  playPause(): void;
  nextTrack(): void;
  previousTrack(): void;
  seek(positionSec: number): void;
}

export const EMPTY_TRACK: TrackMetadata = {
  id: "",
  title: "",
  artist: "",
  album: "",
  genre: "",
  date: "",
  trackNumber: "",
  totalTracks: "",
  label: "",
  duration: 0,
  coverUrl: "",
  source: "",
  filePath: "",
  subsong: 0,
  tech: {},
};

export const EMPTY_PLAYBACK: PlaybackState = {
  connected: false,
  providerName: "idle",
  state: "stopped",
  position: 0,
  duration: 0,
  canControl: false,
  canSeek: false,
  syncedAtMs: performance.now(),
};

export const EMPTY_ANALYSIS: OfflineAnalysis = {
  trackId: "",
  status: "unavailable",
  duration: 0,
  dynamicRange: null,
  integratedLufs: null,
  bpm: null,
  bpmConfidence: 0,
  beats: [],
  waveform: { low: [], mid: [], high: [], rms: [] },
};

export const EMPTY_LYRICS: LyricsState = {
  trackId: "",
  source: "",
  synced: false,
  lines: [],
};

export function createEmptyAudioFrame(bins = 200, terrain = 256, scope = 256): RealtimeAudioFrame {
  const spectrumDb = new Float32Array(bins);
  spectrumDb.fill(-60);
  return {
    sampleRate: 48000,
    active: false,
    isApprox: false,
    frameSeq: 0,
    correlation: 0,
    width: 0,
    balanceDb: 0,
    momentaryLufs: -70,
    shortTermLufs: -70,
    spectrumDb,
    terrainRow: new Float32Array(terrain),
    scopeL: new Float32Array(scope),
    scopeR: new Float32Array(scope),
  };
}
