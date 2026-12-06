import { shapeTerrainRow, terrainIndexToFreq } from "../utils/spectrumAxis";
import {
  type LyricsState,
  type OfflineAnalysis,
  type PlaybackState,
  type ProviderCallbacks,
  type TelemetryDataProvider,
  type TrackMetadata,
} from "./types";

function generateDemoCoverSvg(variant: "purple" | "crimson" = "purple"): string {
  const c0 = variant === "crimson" ? "#4e0808" : "#19102e";
  const c1 = variant === "crimson" ? "#b91515" : "#4d2678";
  const c2 = variant === "crimson" ? "#260505" : "#0f1c30";
  const glow = variant === "crimson" ? "#ff5252" : "#e3a8ff";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
    <defs>
      <linearGradient id="g1" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${c0}"/>
        <stop offset="48%" stop-color="${c1}"/>
        <stop offset="100%" stop-color="${c2}"/>
      </linearGradient>
      <radialGradient id="g2" cx="50%" cy="46%" r="48%">
        <stop offset="0%" stop-color="${glow}" stop-opacity="0.95"/>
        <stop offset="50%" stop-color="${c1}" stop-opacity="0.45"/>
        <stop offset="100%" stop-color="${c0}" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="512" height="512" fill="url(#g1)"/>
    <rect width="512" height="512" fill="url(#g2)"/>
    <g stroke="#ffffff" stroke-opacity="0.28" fill="none">
      <circle cx="256" cy="256" r="180" stroke-width="1.5"/>
      <circle cx="256" cy="256" r="126" stroke-width="1" stroke-dasharray="4 6"/>
      <circle cx="256" cy="256" r="68" stroke-width="1.5"/>
      <line x1="36" y1="256" x2="476" y2="256"/>
      <line x1="256" y1="36" x2="256" y2="476"/>
    </g>
    <text x="256" y="438" text-anchor="middle" fill="#ffffff" fill-opacity="0.92" font-family="monospace" font-size="22" letter-spacing="6">TELEMETRY HUD</text>
    <text x="256" y="468" text-anchor="middle" fill="#ffffff" fill-opacity="0.65" font-family="monospace" font-size="13" letter-spacing="3">SIGNAL PREVIEW · 44.1KHZ FLAC</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function generateDemoWaveform(n = 540) {
  const low: number[] = [];
  const mid: number[] = [];
  const high: number[] = [];
  const rms: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = i / n;
    const env =
      x < 0.06
        ? x / 0.06
        : x < 0.14
          ? 0.55 + 0.3 * Math.sin(x * 40)
          : x < 0.58
            ? 0.72 + 0.24 * Math.sin(x * 75)
            : x < 0.68
              ? 0.48 + 0.2 * Math.sin(x * 55)
              : x < 0.93
                ? 0.78 + 0.2 * Math.cos(x * 68)
                : Math.max(0.08, (1 - x) / 0.07);
    const jitter = 0.78 + 0.22 * Math.sin(i * 1.93) * Math.cos(i * 0.71);
    const l = Math.min(1, Math.max(0.05, env * jitter * (0.72 + 0.25 * Math.sin(i * 0.37))));
    const m = Math.min(1, Math.max(0.04, env * jitter * (0.64 + 0.28 * Math.cos(i * 0.53))));
    const h = Math.min(1, Math.max(0.02, env * jitter * (0.42 + 0.3 * Math.sin(i * 1.11))));
    low.push(Number(l.toFixed(3)));
    mid.push(Number(m.toFixed(3)));
    high.push(Number(h.toFixed(3)));
    rms.push(Number(Math.min(1, l * 0.45 + m * 0.4 + h * 0.25).toFixed(3)));
  }
  return { low, mid, high, rms };
}

export class MockDemoProvider implements TelemetryDataProvider {
  readonly name = "demo";
  private callbacks: ProviderCallbacks | null = null;
  private rafId: number | null = null;
  private state: "playing" | "paused" = "playing";
  private position = 148.0;
  private duration = 286.0;
  private lastTick = 0;
  private seq = 0;
  private trackIdx = 0;

  private tracks: TrackMetadata[] = [
    {
      id: "demo-flourish-before-fading",
      title: "绽放在离开之前",
      artist: "郁乐队",
      album: "绽放在离开之前",
      genre: "Melodic Metal",
      date: "2020",
      trackNumber: "03",
      totalTracks: "10",
      label: "Indie",
      duration: 286.0,
      coverUrl: generateDemoCoverSvg("purple"),
      source: "演示信号",
      tech: {
        sampleRate: 44100,
        bitDepth: 16,
        channels: 2,
        bitrate: 1090,
        fileSize: Math.round(37.2 * 1024 * 1024),
        codec: "FLAC",
        encoding: "lossless",
      },
    },
    {
      id: "demo-song-and-smile",
      title: "歌声与微笑",
      artist: "群星",
      album: "经典红专辑",
      genre: "Pop",
      date: "2021",
      trackNumber: "08",
      totalTracks: "12",
      label: "Studio",
      duration: 215.0,
      coverUrl: generateDemoCoverSvg("crimson"),
      source: "演示信号",
      tech: {
        sampleRate: 48000,
        bitDepth: 24,
        channels: 2,
        bitrate: 1620,
        fileSize: Math.round(41.8 * 1024 * 1024),
        codec: "FLAC",
        encoding: "lossless",
      },
    },
  ];

  private analysis: OfflineAnalysis = {
    trackId: "demo-flourish-before-fading",
    status: "ready",
    duration: 286.0,
    dynamicRange: 4,
    integratedLufs: -4.8,
    bpm: 120,
    bpmConfidence: 0.92,
    beats: Array.from({ length: 572 }, (_, i) => i * 0.5),
    waveform: generateDemoWaveform(540),
  };

  private lyrics: LyricsState = {
    trackId: "demo-flourish-before-fading",
    source: "netease",
    synced: true,
    lines: [
      { time: 0, text: "绽放在离开之前 - 郁乐队" },
      { time: 138, text: "当所有的光都沉入夜色" },
      { time: 145, text: "你说 我是你看不透的颜色" },
      { time: 154, text: "在崩塌之前 让我再一次炽热" },
      { time: 164, text: "把最后的余温留给此刻" },
      { time: 175, text: "绽放在离开之前" },
    ],
  };

  public start(callbacks: ProviderCallbacks): void {
    this.callbacks = callbacks;
    this.lastTick = performance.now();
    this.emitState();
    callbacks.onAnalysis(this.analysis);
    callbacks.onLyrics(this.lyrics);
    this.loop(performance.now());
  }

  public stop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.callbacks = null;
  }

  private emitState(): void {
    if (!this.callbacks) return;
    const track = this.tracks[this.trackIdx];
    this.duration = track.duration;
    const pb: PlaybackState = {
      connected: true,
      providerName: "演示信号",
      state: this.state,
      position: this.position,
      duration: this.duration,
      canControl: true,
      canSeek: true,
      syncedAtMs: performance.now(),
    };
    this.callbacks.onState(pb, track);
  }

  private loop = (now: number): void => {
    const dt = Math.min(0.1, (now - this.lastTick) / 1000);
    this.lastTick = now;

    if (this.state === "playing") {
      this.position += dt;
      if (this.position >= this.duration) this.position = 0;
    }

    const t = now / 1000;
    const beatPhase = (this.position * 2) % 1;
    const kick = this.state === "playing" ? Math.exp(-beatPhase * 6.5) : 0;

    // 200-bar musical spectrum matching realistic FFT shape
    const spec = new Float32Array(200);
    for (let i = 0; i < 200; i++) {
      const u = i / 199;
      if (this.state !== "playing") {
        spec[i] = -60;
        continue;
      }
      const bassBump = Math.exp(-Math.pow((u - 0.14) / 0.11, 2)) * (14 + kick * 12);
      const midBody = Math.exp(-Math.pow((u - 0.44) / 0.24, 2)) * 10;
      const rolloff = u > 0.62 ? (u - 0.62) * 76 : 0;
      const ripple =
        Math.sin(t * 7.2 + i * 0.26) * 4.5 +
        Math.cos(t * 11.4 - i * 0.51) * 3.2 +
        Math.sin(t * 3.1 + i * 0.11) * 3.8;
      spec[i] = Math.max(-60, Math.min(-4, -34 + bassBump + midBody - rolloff + ripple));
    }

    // 384-point dense musical terrain row matching exact v0.4.0 `yu()` shaping
    const rawTerrain = new Float32Array(384);
    if (this.state === "playing") {
      for (let i = 0; i < 384; i++) {
        const hz = terrainIndexToFreq(i, 384);
        const lu = Math.log(hz / 20) / Math.log(16000 / 20);
        // Dense multi-harmonic peaks + gentle floor so ridges look crisp & terraced like real music
        const p1 = Math.exp(-Math.pow((lu - 0.16) / 0.055, 2)) * (0.28 + kick * 0.24);
        const p2 = Math.exp(-Math.pow((lu - 0.34) / 0.045, 2)) * (0.24 + 0.14 * Math.abs(Math.sin(t * 3.1 + 0.4)));
        const p3 = Math.exp(-Math.pow((lu - 0.52) / 0.06, 2)) * (0.26 + 0.16 * Math.abs(Math.cos(t * 4.2 + i * 0.03)));
        const p4 = Math.exp(-Math.pow((lu - 0.71) / 0.05, 2)) * (0.22 + 0.15 * Math.abs(Math.sin(t * 5.7 - i * 0.04)));
        const p5 = Math.exp(-Math.pow((lu - 0.88) / 0.045, 2)) * (0.18 + 0.12 * Math.abs(Math.cos(t * 6.8 + i * 0.05)));
        const fine = 0.09 * Math.abs(Math.sin(i * 0.27 + t * 5.2) * Math.cos(i * 0.13 - t * 3.4));
        rawTerrain[i] = Math.max(0, Math.min(1, 0.36 + p1 + p2 + p3 + p4 + p5 + fine));
      }
    }
    const terrainRow = this.state === "playing" ? shapeTerrainRow(rawTerrain) : new Float32Array(384);

    const SCOPE_N = 720;
    const scopeL = new Float32Array(SCOPE_N);
    const scopeR = new Float32Array(SCOPE_N);
    let ll = 0;
    let rr = 0;
    let lr = 0;
    if (this.state === "playing") {
      const env = 0.68 + kick * 0.28;
      for (let i = 0; i < SCOPE_N; i++) {
        const tau = (i / SCOPE_N) * 0.03 + t;
        const mid =
          0.46 * Math.sin(2 * Math.PI * 110 * tau) +
          0.28 * Math.sin(2 * Math.PI * 277.18 * tau + 0.7) +
          0.19 * Math.sin(2 * Math.PI * 659.25 * tau - 1.2) +
          0.12 * Math.sin(2 * Math.PI * 1480 * tau + 2.1);
        const side =
          0.16 * Math.sin(2 * Math.PI * 164.81 * tau + t * 1.7) +
          0.12 * Math.cos(2 * Math.PI * 523.25 * tau - t * 2.3) +
          0.08 * Math.sin(2 * Math.PI * 1174.66 * tau + t * 3.1);
        const l = env * (mid - side);
        const r = env * (mid + side);
        scopeL[i] = l;
        scopeR[i] = r;
        ll += l * l;
        rr += r * r;
        lr += l * r;
      }
    }
    const corr = ll > 0 && rr > 0 ? lr / Math.sqrt(ll * rr) : 0;
    const midP = ll + rr + 2 * lr;
    const width = midP > 0 ? Math.max(0, ll + rr - 2 * lr) / midP : 0;

    this.callbacks?.onAudioFrame({
      sampleRate: 44100,
      active: this.state === "playing",
      isApprox: false,
      frameSeq: ++this.seq,
      correlation: corr,
      width,
      balanceDb: this.state === "playing" ? -0.1 + Math.sin(t * 0.6) * 0.15 : 0,
      momentaryLufs: this.state === "playing" ? -5.0 + kick * 2.2 - 0.8 : -70,
      shortTermLufs: this.state === "playing" ? -5.3 + Math.sin(t * 0.5) * 0.4 : -70,
      spectrumDb: spec,
      terrainRow,
      scopeL,
      scopeR,
    });

    this.rafId = requestAnimationFrame(this.loop);
  };

  public playPause(): void {
    this.state = this.state === "playing" ? "paused" : "playing";
    this.emitState();
  }

  public nextTrack(): void {
    this.trackIdx = (this.trackIdx + 1) % this.tracks.length;
    this.position = 148 % this.tracks[this.trackIdx].duration;
    this.emitState();
  }

  public previousTrack(): void {
    this.trackIdx = (this.trackIdx - 1 + this.tracks.length) % this.tracks.length;
    this.position = 148 % this.tracks[this.trackIdx].duration;
    this.emitState();
  }

  public seek(positionSec: number): void {
    this.position = Math.max(0, Math.min(this.duration, positionSec));
    this.emitState();
  }
}
