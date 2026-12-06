import { argbFromHex } from "@material/material-color-utilities";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BpmDurationRow } from "./components/BpmDurationRow";
import { CoverTransportColumn } from "./components/CoverTransportColumn";
import { CoverWashBackdrop } from "./components/CoverWashBackdrop";
import { LoudnessFileInfoRow } from "./components/LoudnessFileInfoRow";
import { LyricsCapsule } from "./components/LyricsCapsule";
import { OrbitDialCanvas } from "./components/OrbitDialCanvas";
import { PaperGridCanvas } from "./components/PaperGridCanvas";
import { SpectrumAnalyzer } from "./components/SpectrumAnalyzer";
import { StereoFieldCard } from "./components/StereoFieldCard";
import { TerrainBackdrop } from "./components/TerrainBackdrop";
import { TopControls } from "./components/TopControls";
import { WaveformSeekbar } from "./components/WaveformSeekbar";
import { ProviderHub, type HubState } from "./providers/ProviderHub";
import {
  createEmptyAudioFrame,
  EMPTY_ANALYSIS,
  EMPTY_LYRICS,
  EMPTY_PLAYBACK,
  EMPTY_TRACK,
  type PlaybackState,
  type RealtimeAudioFrame,
  type WallpaperSettings,
} from "./providers/types";
import {
  buildPaperPalette,
  extractCoverColors,
  type ExtractedCoverColors,
} from "./theme/hctColor";
import {
  applyCustomFontSource,
  CUSTOM_FONT_FAMILIES,
  loadUploadedFontFromDb,
  type FontSlot,
} from "./utils/customFontLoader";
import { formatQualityLine } from "./utils/format";
import {
  getWeRuntimeState,
  subscribeSettings,
  updateLocalSettings,
} from "./we/wallpaperEngineApi";

const BASE_W = 1920;
const BASE_H = 1080;

const DEFAULT_SANS_STACK =
  '"Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif';
const DEFAULT_MONO_STACK =
  '"JetBrains Mono", "Cascadia Mono", "Consolas", "SFMono-Regular", monospace';

function computeStageMetrics(vw: number, vh: number, uiScale: number) {
  const baseScale = Math.min(vw / BASE_W, vh / BASE_H);
  const scale = Math.max(0.42, baseScale * Math.max(0.65, Math.min(1.5, uiScale)));
  return {
    scale,
    origin: {
      x: (vw - BASE_W * scale) * 0.5,
      y: (vh - BASE_H * scale) * 0.5,
    },
  };
}

function computeLivePos(pb: PlaybackState): number {
  if (pb.state !== "playing") return pb.position;
  const elapsed = Math.max(0, (performance.now() - pb.syncedAtMs) / 1000);
  const next = pb.position + elapsed;
  return pb.duration > 0 ? Math.min(pb.duration, next) : next;
}

export const App: React.FC = () => {
  const [settings, setSettings] = useState<WallpaperSettings>(() => getWeRuntimeState().settings);
  const [toastMsg, setToastMsg] = useState<string>("");
  const toastTimerRef = useRef<number | null>(null);

  const [viewport, setViewport] = useState(() => ({
    w: window.innerWidth,
    h: window.innerHeight,
  }));

  const [extracted, setExtracted] = useState<ExtractedCoverColors>(() => {
    const fb = argbFromHex(settings.fallbackAccentHex || "#d49ef5");
    return { accentArgb: fb, dominantArgb: fb, isGray: false };
  });

  const [hubState, setHubState] = useState<HubState>({
    activeSource: "demo",
    beefwebConnected: false,
    microAgentConnected: false,
    playback: EMPTY_PLAYBACK,
    track: EMPTY_TRACK,
    analysis: EMPTY_ANALYSIS,
    lyrics: EMPTY_LYRICS,
  });

  const audioRef = useRef<RealtimeAudioFrame>(createEmptyAudioFrame(200, 160, 256));
  const hubRef = useRef<ProviderHub | null>(null);
  const [livePos, setLivePos] = useState(0);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(""), 3200);
  }, []);

  // Track viewport size for native 2K/4K `--u` coordinate scaling
  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Subscribe to Wallpaper Engine properties
  useEffect(() => subscribeSettings(setSettings), []);

  // Initialize & configure Zero-Python ProviderHub (foo_beefweb + Native Micro-Engine + WE Native)
  useEffect(() => {
    const hub = new ProviderHub(settings.beefwebUrl, settings.microAgentUrl);
    hubRef.current = hub;
    hub.setAudioHandler((frame) => {
      audioRef.current = frame;
    });
    const unsub = hub.subscribe((st) => {
      setHubState(st);
      // Always interpolate from syncedAtMs so periodic analysis/lyrics updates NEVER snap livePos backward!
      setLivePos(computeLivePos(st.playback));
    });
    hub.configure(
      settings.dataSource,
      settings.audioSensitivity,
      settings.beefwebUrl,
      settings.microAgentUrl
    );
    hub.start();
    return () => {
      unsub();
      hub.stop();
      hubRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    hubRef.current?.configure(
      settings.dataSource,
      settings.audioSensitivity,
      settings.beefwebUrl,
      settings.microAgentUrl
    );
  }, [
    settings.dataSource,
    settings.audioSensitivity,
    settings.beefwebUrl,
    settings.microAgentUrl,
  ]);

  // Smooth playback clock interpolation (keyed on primitive timeline fields so 260ms analysis ticks never reset it)
  const pbState = hubState.playback.state;
  const pbPos = hubState.playback.position;
  const pbDur = hubState.playback.duration;
  const pbSyncedAt = hubState.playback.syncedAtMs;

  useEffect(() => {
    if (pbState !== "playing" || settings.paused) {
      setLivePos(pbPos);
      return;
    }
    const tick = () => {
      const elapsed = Math.max(0, (performance.now() - pbSyncedAt) / 1000);
      const next = pbPos + elapsed;
      setLivePos(pbDur > 0 ? Math.min(pbDur, next) : next);
    };
    tick();
    const timer = window.setInterval(tick, 80);
    return () => window.clearInterval(timer);
  }, [pbState, pbPos, pbDur, pbSyncedAt, settings.paused]);

  // Exact Material Color Utilities (QuantizerCelebi + Score) cover extraction
  useEffect(() => {
    let cancelled = false;
    if (!settings.dynamicColor || !hubState.track.coverUrl) {
      const fb = argbFromHex(settings.fallbackAccentHex || "#d49ef5");
      setExtracted({ accentArgb: fb, dominantArgb: fb, isGray: false });
      return;
    }
    extractCoverColors(hubState.track.coverUrl, settings.fallbackAccentHex).then((res) => {
      if (!cancelled) setExtracted(res);
    });
    return () => {
      cancelled = true;
    };
  }, [hubState.track.coverUrl, settings.dynamicColor, settings.fallbackAccentHex]);

  const palette = useMemo(
    () => buildPaperPalette(extracted, settings.theme),
    [extracted, settings.theme]
  );

  const stageMetrics = useMemo(
    () => computeStageMetrics(viewport.w, viewport.h, settings.uiScale),
    [viewport.w, viewport.h, settings.uiScale]
  );

  const [loadedFonts, setLoadedFonts] = useState<Record<FontSlot, boolean>>({
    sans: false,
    mono: false,
    lyrics: false,
  });

  // Independently load user-selected fonts for each zone:
  //   - `sans`   : Title / Artist / Album / Main UI (`--font-sans`)
  //   - `mono`   : Telemetry numbers / DR / LUFS / BPM / Rulers (`--font-mono`)
  //   - `lyrics` : Bottom synced lyrics capsule (`--font-lyrics`, falls back to `--font-sans`)
  useEffect(() => {
    let cancelled = false;
    const loadSlot = async (slot: FontSlot, path: string): Promise<boolean> => {
      if (settings.fontMode !== "custom") {
        await applyCustomFontSource(slot, { kind: "none" });
        return false;
      }
      if (path) {
        const ok = await applyCustomFontSource(slot, { kind: "path", path });
        if (ok) return true;
      }
      const saved = await loadUploadedFontFromDb(slot);
      if (saved && saved.buffer) {
        return applyCustomFontSource(slot, { kind: "buffer", buffer: saved.buffer });
      }
      await applyCustomFontSource(slot, { kind: "none" });
      return false;
    };

    (async () => {
      const [sans, mono, lyrics] = await Promise.all([
        loadSlot("sans", settings.customFontPath),
        loadSlot("mono", settings.customMonoFontPath),
        loadSlot("lyrics", settings.customLyricsFontPath),
      ]);
      if (!cancelled) setLoadedFonts({ sans, mono, lyrics });
    })();
    return () => {
      cancelled = true;
    };
  }, [
    settings.fontMode,
    settings.customFontPath,
    settings.customFontName,
    settings.customMonoFontPath,
    settings.customMonoFontName,
    settings.customLyricsFontPath,
    settings.customLyricsFontName,
  ]);

  const fontStacks = useMemo(() => {
    const isCustom = settings.fontMode === "custom";
    const sans =
      isCustom && loadedFonts.sans
        ? `"${CUSTOM_FONT_FAMILIES.sans}", ${DEFAULT_SANS_STACK}`
        : DEFAULT_SANS_STACK;
    const mono =
      isCustom && loadedFonts.mono
        ? `"${CUSTOM_FONT_FAMILIES.mono}", ${DEFAULT_MONO_STACK}`
        : DEFAULT_MONO_STACK;
    const lyrics =
      isCustom && loadedFonts.lyrics
        ? `"${CUSTOM_FONT_FAMILIES.lyrics}", ${sans}`
        : sans;
    return { sans, mono, lyrics };
  }, [settings.fontMode, loadedFonts]);

  const cssVars = useMemo(
    () =>
      ({
        "--u": `${stageMetrics.scale}px`,
        "--fu": `${(stageMetrics.scale * Math.max(0.75, Math.min(1.4, settings.fontScale || 1))).toFixed(4)}px`,
        "--fu-lyrics": `${(
          stageMetrics.scale *
          Math.max(0.75, Math.min(1.4, settings.fontScale || 1)) *
          Math.max(0.75, Math.min(1.5, settings.lyricsFontScale || 1))
        ).toFixed(4)}px`,
        "--stage-x": `${stageMetrics.origin.x}px`,
        "--stage-y": `${stageMetrics.origin.y}px`,
        "--font-sans": fontStacks.sans,
        "--font-mono": fontStacks.mono,
        "--font-lyrics": fontStacks.lyrics,
        "--paper-ink": palette.ink,
        "--paper-hot": palette.hot,
        "--paper-tint": palette.tint,
        "--paper-pad": palette.pad,
        "--paper-panel": palette.panel,
        "--paper-grid": palette.grid,
        "--paper-ring": palette.ring,
        "--paper-cross": palette.cross,
        "--paper-text1": palette.text1,
        "--paper-text2": palette.text2,
        "--paper-text3": palette.text3,
        "--paper-wave-idle": palette.waveIdle,
        "--paper-wave-low": palette.waveLow,
        "--paper-wave-mid": palette.waveMid,
        "--paper-wave-high": palette.waveHigh,
      }) as React.CSSProperties,
    [palette, stageMetrics, fontStacks, settings.fontScale, settings.lyricsFontScale]
  );

  const handleControl = useCallback(
    async (action: "playPause" | "prev" | "next", showSuccessToast = false) => {
      const hub = hubRef.current;
      if (!hub) return;
      const hotkey =
        action === "playPause"
          ? settings.hotkeys.playPause
          : action === "prev"
            ? settings.hotkeys.previous
            : settings.hotkeys.next;
      const res =
        action === "playPause"
          ? await hub.playPause(hotkey)
          : action === "prev"
            ? await hub.previousTrack(hotkey)
            : await hub.nextTrack(hotkey);

      if (!res.ok) {
        const hkHint = hotkey ? `（已配置快捷键 ${hotkey}）` : "";
        showToast(
          `未检测到播控通道${hkHint}：启用 foobar2000 foo_beefweb 直连，或运行 82KB 原生微引擎 hud-media-keys.exe`
        );
      } else if (showSuccessToast) {
        const methodName =
          res.method === "beefweb"
            ? res.detail
            : res.method === "micro_agent"
              ? `原生微引擎 ${res.detail}`
              : res.method === "hotkey"
                ? `全局快捷键 ${res.detail}`
                : res.method === "media_key"
                  ? `系统媒体键 ${res.detail}`
                  : res.detail;
        showToast(`已触发：${methodName}`);
      }
    },
    [settings.hotkeys, showToast]
  );

  const { track, playback, analysis, lyrics } = hubState;
  const duration = playback.duration || track.duration || analysis.duration || 0;
  const qualityText = formatQualityLine(track.tech);

  const minimalMode = settings.minimalMode;

  return (
    <div
      className={`paper-root ${settings.theme === "dark" ? "theme-dark" : "theme-light"} ${minimalMode ? "minimal-mode" : ""}`}
      style={cssVars}
    >
      {/* Exact Original Blurred Album Cover Wash Layer (zero artificial hue shifts) */}
      <CoverWashBackdrop
        coverUrl={track.coverUrl}
        washMode={settings.washMode}
        theme={settings.theme}
        paused={settings.paused}
      />

      {/* Native Fullscreen Drafting Grid + Static Solid Rings */}
      <PaperGridCanvas
        palette={palette}
        showCompass={settings.showCompass}
        stageScale={stageMetrics.scale}
        stageOrigin={stageMetrics.origin}
      />

      {/* Exact Original Continuously Rotating Compass Rings & Spokes (rotates even when paused!) */}
      <OrbitDialCanvas
        palette={palette}
        theme={settings.theme}
        showCompass={settings.showCompass}
        stageScale={stageMetrics.scale}
        stageOrigin={stageMetrics.origin}
        positionSeconds={livePos}
        isPlaying={playback.state === "playing"}
        paused={settings.paused}
        fpsLimit={settings.fpsLimit}
      />

      {/* Exact v0.4.0 384-Band Curved Skyline + Horizontal Baseline 3D Terrain */}
      <TerrainBackdrop
        audioRef={audioRef}
        palette={palette}
        theme={settings.theme}
        enabled={settings.showTerrain}
        paused={settings.paused}
        isPlaybackPaused={playback.state !== "playing"}
        fpsLimit={settings.fpsLimit}
      />

      {/* Top Corner Chinese Chrome & Controls (persisted across reboots; double-click top-left corner to restore if hidden!) */}
      {settings.showTopChrome ? (
        <TopControls
          settings={settings}
          activeSource={hubState.activeSource}
          beefwebConnected={hubState.beefwebConnected}
          microAgentConnected={hubState.microAgentConnected}
          minimalMode={minimalMode}
          onUpdateSettings={updateLocalSettings}
          onToggleMinimal={() => updateLocalSettings({ minimalMode: !minimalMode })}
          onTestControl={(action) => void handleControl(action, true)}
          onNotify={showToast}
        />
      ) : (
        <div
          className="top-chrome-restore-zone"
          onDoubleClick={() => {
            updateLocalSettings({ showTopChrome: true });
            showToast("已恢复显示顶部控制栏");
          }}
          title="双击左上角恢复顶部按钮"
        />
      )}

      {/* Exact Original Fullscreen 1920x1080 Coordinate Stage rendered in Native Physical Pixels (`--u`) */}
      <main className="paper-stage">
        <CoverTransportColumn
          track={track}
          playback={playback}
          discMode={settings.discMode}
          paused={settings.paused}
          onPlayPause={() => void handleControl("playPause")}
          onPrev={() => void handleControl("prev")}
          onNext={() => void handleControl("next")}
        />

        {!minimalMode && (
          <>
            {/* Right Header Slot (left: 760u, top: 82u, width: 1020u) */}
            <header className="track-header">
              <div className="track-from-row">
                <i className="from-square" aria-hidden="true" />
                <span className="from-label">From: {track.album || "—"}</span>
                <span className="from-rule" aria-hidden="true" />
              </div>

              <h1 className="track-title" title={track.title || "等待播放…"}>
                {track.title || "等待音频播放…"}
              </h1>

              <div className="track-sub-row">
                <div className="track-artist-block">
                  <span className="telemetry-key">By</span>
                  <span className="track-artist">{track.artist || "—"}</span>
                </div>
                <div className="track-quality-block">
                  <span className="telemetry-key">Quality</span>
                  <span className="track-quality-val">{qualityText}</span>
                </div>
              </div>
            </header>

            {/* Translucent Telemetry Sheet Pad (left: 688u, top: 270u, width: 1124u, height: 686u) */}
            <section className="telemetry-sheet">
              <div className="top-telemetry-row">
                <StereoFieldCard
                  audioRef={audioRef}
                  palette={palette}
                  paused={settings.paused}
                  isPlaybackPaused={playback.state !== "playing"}
                  fpsLimit={settings.fpsLimit}
                />
                <BpmDurationRow
                  analysis={analysis}
                  genre={track.genre}
                  position={livePos}
                  duration={duration}
                  isPlaying={playback.state === "playing"}
                  paused={settings.paused}
                />
              </div>

              <SpectrumAnalyzer
                audioRef={audioRef}
                palette={palette}
                paused={settings.paused}
                fpsLimit={settings.fpsLimit}
              />

              <WaveformSeekbar
                analysis={analysis}
                position={livePos}
                duration={duration}
                canSeek={playback.canSeek}
                mode={settings.waveformMode}
                palette={palette}
                onSeek={(sec) => {
                  void hubRef.current?.seek(sec).then((res) => {
                    if (!res.ok) {
                      showToast("波形拖拽跳转需连接 foobar2000 foo_beefweb 插件");
                    }
                  });
                }}
                onChangeMode={(wm) => updateLocalSettings({ waveformMode: wm })}
              />

              <LoudnessFileInfoRow
                audioRef={audioRef}
                analysis={analysis}
                tech={track.tech}
                paused={settings.paused}
              />
            </section>

            {/* Synced Lyrics Capsule directly under telemetry pad */}
            <LyricsCapsule
              lyrics={lyrics}
              position={livePos}
              visible={settings.showLyrics}
            />
          </>
        )}
      </main>

      {toastMsg && (
        <div className="hud-toast" role="status">
          {toastMsg}
        </div>
      )}
    </div>
  );
};
