import { parseBinaryAudioFrame } from "../utils/iaudParser";
import type { ControlResult, OfflineAnalysis, RealtimeAudioFrame } from "./types";

function normalizeHttpBase(url: string): string {
  const trimmed = String(url || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "http://127.0.0.1:28766";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

function httpToWsUrl(httpBase: string): string {
  if (/^https:\/\//i.test(httpBase)) return `${httpBase.replace(/^https:/i, "wss:")}/ws`;
  return `${httpBase.replace(/^http:/i, "ws:")}/ws`;
}

export interface MicroAgentCallbacks {
  onStatusChange: (online: boolean, wasapiReady: boolean) => void;
  onAudioFrame?: (frame: RealtimeAudioFrame) => void;
}

/**
 * Full-featured client for the zero-Python single-file Win32 native micro-engine
 * (`micro-agent/hud-media-keys.exe`, ~80 KB, zero external DLLs, zero console window):
 *   - WebSocket `/ws`: 60 FPS WASAPI Loopback PCM DSP (`IAUD v2` binary, 8136 B/frame)
 *   - POST `/api/analyze`: Headless ffmpeg whole-track & .cue subsong analysis (TT-DR, I-LUFS, DP-BPM, 640-bucket 3-band waveform)
 *   - POST `/api/control`: Global Win32 media keys & custom hotkeys
 *   - POST `/api/pick-font`: Native Windows `C:\Windows\Fonts` file picker
 */
export class MicroAgentClient {
  private baseUrl: string;
  private callbacks: MicroAgentCallbacks | null = null;
  private stopped = true;
  private online = false;
  private wasapiReady = false;
  private hasAnalyzer = false;
  private timer: number | null = null;
  private ws: WebSocket | null = null;
  private wsReconnectTimer: number | null = null;
  private lastSentGainDb: number | null = null;

  constructor(baseUrl = "http://127.0.0.1:28766") {
    this.baseUrl = normalizeHttpBase(baseUrl);
  }

  public isOnline(): boolean {
    return this.online;
  }

  public isWasapiReady(): boolean {
    return this.wasapiReady;
  }

  public supportsAnalyzer(): boolean {
    return this.online && this.hasAnalyzer;
  }

  public updateUrl(url: string): void {
    const next = normalizeHttpBase(url);
    if (next === this.baseUrl) return;
    this.baseUrl = next;
    if (!this.stopped) {
      this.closeWs();
      this.scheduleProbe(100);
      this.scheduleWsConnect(200);
    }
  }

  public start(
    cbOrFn: MicroAgentCallbacks | ((online: boolean) => void)
  ): void {
    this.callbacks =
      typeof cbOrFn === "function"
        ? { onStatusChange: (online) => cbOrFn(online) }
        : cbOrFn;
    this.stopped = false;
    this.scheduleProbe(100);
    this.scheduleWsConnect(220);
  }

  public stop(): void {
    this.stopped = true;
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.wsReconnectTimer !== null) {
      window.clearTimeout(this.wsReconnectTimer);
      this.wsReconnectTimer = null;
    }
    this.closeWs();
    if (this.online || this.wasapiReady) {
      this.online = false;
      this.wasapiReady = false;
      this.hasAnalyzer = false;
      this.callbacks?.onStatusChange(false, false);
    }
  }

  private emitStatus(online: boolean, wasapiReady: boolean): void {
    if (!online) {
      this.lastSentGainDb = null;
    }
    if (online !== this.online || wasapiReady !== this.wasapiReady) {
      this.online = online;
      this.wasapiReady = wasapiReady;
      this.callbacks?.onStatusChange(online, wasapiReady);
    }
  }

  public setGainCompensation(gainDb: number): void {
    const clamped = Number.isFinite(gainDb) ? Math.max(0, Math.min(36, gainDb)) : 0;
    if (!this.online) return;
    if (this.lastSentGainDb !== null && Math.abs(clamped - this.lastSentGainDb) < 0.05) {
      return;
    }
    this.lastSentGainDb = clamped;
    void fetch(`${this.baseUrl}/api/gain`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gainDb: Number(clamped.toFixed(2)) }),
    }).catch(() => {
      this.lastSentGainDb = null;
    });
  }

  private scheduleProbe(delayMs: number): void {
    if (this.stopped) return;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.probeHealth();
    }, delayMs);
  }

  private async probeHealth(): Promise<void> {
    if (this.stopped) return;
    const ctrl = new AbortController();
    const abortTimer = window.setTimeout(() => ctrl.abort(), 900);
    try {
      const resp = await fetch(`${this.baseUrl}/health`, {
        method: "GET",
        cache: "no-store",
        signal: ctrl.signal,
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      const ok = Boolean(data?.ok);
      const wasapi = Boolean(data?.wasapiReady);
      this.hasAnalyzer = Boolean(data?.hasAnalyzer);
      this.emitStatus(ok, wasapi);
      if (ok && wasapi && (!this.ws || this.ws.readyState === WebSocket.CLOSED)) {
        this.scheduleWsConnect(80);
      }
      this.scheduleProbe(ok ? 5000 : 4000);
    } catch {
      this.hasAnalyzer = false;
      this.emitStatus(false, false);
      this.scheduleProbe(4500);
    } finally {
      window.clearTimeout(abortTimer);
    }
  }

  private closeWs(): void {
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        // ignore close errors
      }
      this.ws = null;
    }
  }

  private scheduleWsConnect(delayMs: number): void {
    if (this.stopped || !this.callbacks?.onAudioFrame) return;
    if (this.wsReconnectTimer !== null) window.clearTimeout(this.wsReconnectTimer);
    this.wsReconnectTimer = window.setTimeout(() => {
      this.wsReconnectTimer = null;
      this.connectWs();
    }, delayMs);
  }

  private connectWs(): void {
    if (this.stopped || !this.callbacks?.onAudioFrame) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.closeWs();
    try {
      const ws = new WebSocket(httpToWsUrl(this.baseUrl));
      ws.binaryType = "arraybuffer";
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws || this.stopped) return;
        this.emitStatus(true, true);
      };

      ws.onmessage = (ev) => {
        if (this.ws !== ws || this.stopped) return;
        if (ev.data instanceof ArrayBuffer) {
          const frame = parseBinaryAudioFrame(ev.data);
          if (frame) {
            this.callbacks?.onAudioFrame?.(frame);
          }
        }
      };

      ws.onerror = () => {
        // handled cleanly in onclose
      };

      ws.onclose = () => {
        if (this.ws === ws) {
          this.ws = null;
        }
        if (!this.stopped) {
          this.scheduleWsConnect(this.online ? 1800 : 4500);
        }
      };
    } catch {
      this.scheduleWsConnect(4500);
    }
  }

  public async analyzeTrack(
    filePath: string,
    subsong: number,
    trackId: string
  ): Promise<OfflineAnalysis | null> {
    if (!filePath || !this.online) return null;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 18000);
    try {
      const resp = await fetch(`${this.baseUrl}/api/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: filePath,
          subsong: Math.max(0, Math.round(subsong || 0)),
          trackId: trackId || "",
        }),
        signal: ctrl.signal,
      });
      if (!resp.ok) return null;
      const d = await resp.json();
      if (!d || d.ok === false || !d.waveform) return null;
      const wf = d.waveform;
      return {
        trackId: String(d.trackId || trackId || ""),
        status: "ready",
        duration: Number(d.duration || 0),
        dynamicRange:
          typeof d.dynamicRange === "number" && Number.isFinite(d.dynamicRange)
            ? Math.round(d.dynamicRange)
            : null,
        integratedLufs:
          typeof d.integratedLufs === "number" && Number.isFinite(d.integratedLufs)
            ? Number(d.integratedLufs)
            : null,
        bpm:
          typeof d.bpm === "number" && Number.isFinite(d.bpm) && d.bpm > 0
            ? Number(d.bpm)
            : null,
        bpmConfidence: Number(d.bpmConfidence || 0),
        beats: Array.isArray(d.beats) ? d.beats.map(Number) : [],
        waveform: {
          low: Array.isArray(wf.low) ? wf.low.map(Number) : [],
          mid: Array.isArray(wf.mid) ? wf.mid.map(Number) : [],
          high: Array.isArray(wf.high) ? wf.high.map(Number) : [],
          rms: Array.isArray(wf.rms) ? wf.rms.map(Number) : [],
        },
      };
    } catch {
      return null;
    } finally {
      window.clearTimeout(timer);
    }
  }

  public async sendControl(
    action: "playPause" | "next" | "previous",
    hotkey?: string
  ): Promise<ControlResult> {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 900);
    try {
      const resp = await fetch(`${this.baseUrl}/api/control`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, hotkey: hotkey || "" }),
        signal: ctrl.signal,
      });
      if (!resp.ok) {
        return { ok: false, method: "offline", detail: `micro-agent HTTP ${resp.status}` };
      }
      const data = await resp.json();
      this.emitStatus(true, this.wasapiReady);
      return {
        ok: Boolean(data?.ok),
        method: (data?.method as ControlResult["method"]) || "micro_agent",
        detail: String(data?.detail || action),
      };
    } catch {
      this.hasAnalyzer = false;
      this.emitStatus(false, false);
      return { ok: false, method: "offline", detail: "micro-agent offline" };
    } finally {
      window.clearTimeout(timer);
    }
  }
}
