import React, { useEffect, useRef, useState } from "react";
import type {
  CustomHotkeys,
  DataSourceMode,
  WallpaperSettings,
  WashMode,
  WaveformMode,
} from "../providers/types";
import {
  clearUploadedFontFromDb,
  extractFileBasename,
  saveUploadedFontToDb,
  type FontSlot,
} from "../utils/customFontLoader";
import { saveLocalHotkeys } from "../we/wallpaperEngineApi";

interface Props {
  settings: WallpaperSettings;
  activeSource: "beefweb" | "native" | "demo";
  beefwebConnected: boolean;
  microAgentConnected: boolean;
  minimalMode: boolean;
  onUpdateSettings: (patch: Partial<WallpaperSettings>) => void;
  onToggleMinimal: () => void;
  onTestControl: (action: "playPause" | "prev" | "next") => void;
  onNotify?: (msg: string) => void;
}

type HotkeySlot = keyof CustomHotkeys;
type ModifierName = "Ctrl" | "Alt" | "Shift";

const MODIFIER_KEYS = new Set(["Control", "Alt", "Shift", "Meta"]);
const ALL_MODS: ModifierName[] = ["Ctrl", "Alt", "Shift"];
const MAIN_KEY_CHOICES: { value: string; label: string }[] = [
  { value: "Space", label: "Space" },
  { value: "Left", label: "←" },
  { value: "Right", label: "→" },
  { value: "Up", label: "↑" },
  { value: "Down", label: "↓" },
  { value: "P", label: "P" },
  { value: "N", label: "N" },
  { value: "B", label: "B" },
  { value: "F7", label: "F7" },
  { value: "F8", label: "F8" },
  { value: "F9", label: "F9" },
  { value: "F10", label: "F10" },
  { value: "MediaPlayPause", label: "媒体播放" },
  { value: "MediaPrev", label: "媒体上曲" },
  { value: "MediaNext", label: "媒体下曲" },
];

const DATA_SOURCE_OPTIONS: { value: DataSourceMode; label: string }[] = [
  { value: "auto", label: "自动融合" },
  { value: "beefweb", label: "直连fb2k" },
  { value: "native", label: "仅原生" },
  { value: "demo", label: "演示" },
];

const THEME_OPTIONS: { value: "dark" | "light"; label: string }[] = [
  { value: "dark", label: "深色纸面" },
  { value: "light", label: "浅色纸面" },
];

const WASH_OPTIONS: { value: WashMode; label: string }[] = [
  { value: "flow", label: "流动" },
  { value: "static", label: "静态" },
  { value: "off", label: "关闭" },
];

const WAVEFORM_OPTIONS: { value: WaveformMode; label: string }[] = [
  { value: "rms", label: "全频" },
  { value: "weighted", label: "A计权" },
  { value: "midHigh", label: "中高频" },
  { value: "layers", label: "三频叠加" },
  { value: "lanes", label: "三频分道" },
];

function normalizeMainKey(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  if (e.code === "Space" || e.key === " ") return "Space";
  if (e.key === "ArrowLeft") return "Left";
  if (e.key === "ArrowRight") return "Right";
  if (e.key === "ArrowUp") return "Up";
  if (e.key === "ArrowDown") return "Down";
  if (e.key === "MediaPlayPause") return "MediaPlayPause";
  if (e.key === "MediaTrackNext") return "MediaNext";
  if (e.key === "MediaTrackPrevious") return "MediaPrev";
  if (/^F\d{1,2}$/i.test(e.key)) return e.key.toUpperCase();
  if (/^[a-zA-Z0-9]$/.test(e.key)) return e.key.toUpperCase();
  return null;
}

function formatLiveModifiers(e: KeyboardEvent): ModifierName[] {
  const mods: ModifierName[] = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  return mods;
}

function parseComboParts(combo: string): { mods: Set<ModifierName>; mainKey: string } {
  const mods = new Set<ModifierName>();
  let mainKey = "";
  for (const raw of combo.split("+").map((p) => p.trim()).filter(Boolean)) {
    const low = raw.toLowerCase();
    if (low === "ctrl" || low === "control") mods.add("Ctrl");
    else if (low === "alt") mods.add("Alt");
    else if (low === "shift") mods.add("Shift");
    else mainKey = raw;
  }
  return { mods, mainKey };
}

function buildComboString(mods: Set<ModifierName>, mainKey: string): string {
  if (!mainKey) return "";
  const ordered = ALL_MODS.filter((m) => mods.has(m));
  return [...ordered, mainKey].join("+");
}

/**
 * Wallpaper Engine OSR-resilient TopControls:
 *  - Instant left-button `onPointerDown` trigger with dedupe (immune to Windows SysListView32 micro-drag click drops!)
 *  - Dual entry points: top-left `⚙ 设置` capsule AND top-right status capsule both toggle the HUD panel
 *  - 100% pure-DOM segmented buttons (zero native `<select>` elements that fail in CEF off-screen rendering)
 *  - Pure-mouse Hotkey Composer (`[Ctrl][Alt][Shift]` + main key grid) + optional physical keyboard recorder + live Test button
 */
export const TopControls: React.FC<Props> = ({
  settings,
  activeSource,
  beefwebConnected,
  microAgentConnected,
  minimalMode,
  onUpdateSettings,
  onToggleMinimal,
  onTestControl,
  onNotify,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [recordingSlot, setRecordingSlot] = useState<HotkeySlot | null>(null);
  const [editingSlot, setEditingSlot] = useState<HotkeySlot | null>(null);
  const [activeFontSlot, setActiveFontSlot] = useState<FontSlot>("sans");
  const [livePreview, setLivePreview] = useState<string>("");

  const chromeRef = useRef<HTMLDivElement | null>(null);
  const fontFileInputRef = useRef<HTMLInputElement | null>(null);
  const lastToggleAtRef = useRef<number>(0);

  const toggleMenu = (e?: React.SyntheticEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    const now = performance.now();
    if (now - lastToggleAtRef.current < 160) return;
    lastToggleAtRef.current = now;
    setMenuOpen((v) => !v);
    setRecordingSlot(null);
    setEditingSlot(null);
  };

  // Close popover when clicking outside top-chrome
  useEffect(() => {
    if (!menuOpen) return;
    const onOutsideDown = (e: PointerEvent) => {
      if (!chromeRef.current) return;
      if (!chromeRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setRecordingSlot(null);
        setEditingSlot(null);
      }
    };
    window.addEventListener("pointerdown", onOutsideDown, true);
    return () => window.removeEventListener("pointerdown", onOutsideDown, true);
  }, [menuOpen]);

  const commitHotkey = (slot: HotkeySlot, combo: string) => {
    const nextHotkeys = { ...settings.hotkeys, [slot]: combo };
    onUpdateSettings({ hotkeys: nextHotkeys });
    saveLocalHotkeys(nextHotkeys);
  };

  const FONT_SLOT_LABELS: Record<FontSlot, string> = {
    sans: "歌名/主界面",
    mono: "数字/标尺",
    lyrics: "底部歌词",
  };

  const getSlotFontName = (slot: FontSlot): string =>
    slot === "sans"
      ? settings.customFontName
      : slot === "mono"
        ? settings.customMonoFontName
        : settings.customLyricsFontName;

  const updateSlotFont = (slot: FontSlot, path: string, name: string) => {
    const patch: Partial<WallpaperSettings> =
      slot === "sans"
        ? { customFontPath: path, customFontName: name }
        : slot === "mono"
          ? { customMonoFontPath: path, customMonoFontName: name }
          : { customLyricsFontPath: path, customLyricsFontName: name };
    const nextSans = slot === "sans" ? name || path : settings.customFontName || settings.customFontPath;
    const nextMono = slot === "mono" ? name || path : settings.customMonoFontName || settings.customMonoFontPath;
    const nextLyrics = slot === "lyrics" ? name || path : settings.customLyricsFontName || settings.customLyricsFontPath;
    patch.fontMode = nextSans || nextMono || nextLyrics ? "custom" : "default";
    onUpdateSettings(patch);
  };

  const handleUseDefaultFont = (slot: FontSlot) => {
    void clearUploadedFontFromDb(slot);
    updateSlotFont(slot, "", "");
  };

  const handlePickFontFile = async (slot: FontSlot) => {
    setActiveFontSlot(slot);
    // 1. If native Win32 micro-engine is running, open real Windows C:\Windows\Fonts dialog directly!
    if (microAgentConnected) {
      try {
        const base = settings.microAgentUrl.trim().replace(/\/+$/, "") || "http://127.0.0.1:28766";
        const resp = await fetch(`${base}/api/pick-font`, { method: "POST" });
        if (resp.ok) {
          const data = await resp.json();
          if (data?.ok && typeof data.path === "string" && data.path.trim()) {
            const name = extractFileBasename(data.path);
            updateSlotFont(slot, data.path, name);
            onNotify?.(`已设置「${FONT_SLOT_LABELS[slot]}」字体：${name}`);
            return;
          }
          if (data?.cancelled) return;
        }
      } catch {
        // Fall through to standard file input
      }
    }
    // 2. Fallback: native browser `<input type="file">` (works in browser / WE Preview Window)
    fontFileInputRef.current?.click();
  };

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const slot = activeFontSlot;
    try {
      const buf = await file.arrayBuffer();
      await saveUploadedFontToDb(file.name, buf, slot);
      updateSlotFont(slot, "", file.name);
      onNotify?.(`已永久保存「${FONT_SLOT_LABELS[slot]}」字体：${file.name}`);
    } catch {
      onNotify?.("字体文件读取失败，请选用 .ttf / .otf / .woff2 字体");
    }
  };

  // Optional physical keyboard capture (works when desktop icons hidden or in WE Preview Window)
  useEffect(() => {
    if (!recordingSlot) return;

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingSlot(null);
        setLivePreview("");
        return;
      }
      const mods = formatLiveModifiers(e);
      const mainKey = normalizeMainKey(e);
      if (!mainKey) {
        setLivePreview(mods.length ? `${mods.join("+")}+…` : "请按下按键…");
        return;
      }
      const combo = [...mods, mainKey].join("+");
      commitHotkey(recordingSlot, combo);
      setRecordingSlot(null);
      setLivePreview("");
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const mods = formatLiveModifiers(e);
      setLivePreview(mods.length ? `${mods.join("+")}+…` : "");
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordingSlot, settings.hotkeys]);

  const anyControlOnline = beefwebConnected || microAgentConnected;

  const sourceLabel =
    activeSource === "beefweb"
      ? beefwebConnected
        ? microAgentConnected
          ? "fb2k · 微引擎"
          : "fb2k · beefweb"
        : "beefweb · 等待"
      : activeSource === "native"
        ? microAgentConnected
          ? "原生 · 微引擎"
          : beefwebConnected
            ? "原生 · beefweb"
            : "壁纸引擎原生"
        : microAgentConnected
          ? "演示 · 微引擎"
          : "演示信号";

  const hotkeyRows: { slot: HotkeySlot; label: string; action: "playPause" | "prev" | "next"; defaultMain: string }[] = [
    { slot: "playPause", label: "播放/暂停", action: "playPause", defaultMain: "Space" },
    { slot: "previous", label: "上一曲", action: "prev", defaultMain: "Left" },
    { slot: "next", label: "下一曲", action: "next", defaultMain: "Right" },
  ];

  const handlePrimaryPointerDown = (fn: () => void) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    fn();
  };

  return (
    <div className="top-chrome" ref={chromeRef}>
      <div className="top-chrome-left">
        <button
          type="button"
          className={`chrome-pill settings-trigger-pill ${menuOpen ? "active" : ""}`}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            toggleMenu(e);
          }}
          onClick={(e) => toggleMenu(e)}
          title="打开 HUD 配置与快捷键面板"
          aria-label="HUD 控制面板"
          aria-expanded={menuOpen}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7">
            <line x1="4" y1="7" x2="20" y2="7" />
            <circle cx="9" cy="7" r="2" fill="currentColor" />
            <line x1="4" y1="17" x2="20" y2="17" />
            <circle cx="15" cy="17" r="2" fill="currentColor" />
          </svg>
          <span>设置</span>
        </button>

        <button
          type="button"
          className="chrome-pill icon-pill"
          onPointerDown={handlePrimaryPointerDown(() =>
            onUpdateSettings({ theme: settings.theme === "dark" ? "light" : "dark" })
          )}
          title={`切换至${settings.theme === "dark" ? "浅色" : "深色"}纸面`}
          aria-label="切换纸面主题"
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7">
            <rect x="4" y="5" width="4" height="14" rx="1" />
            <rect x="10" y="5" width="4" height="14" rx="1" />
            <rect x="16" y="5" width="4" height="14" rx="1" transform="rotate(-8 18 12)" />
          </svg>
        </button>

        {menuOpen && (
          <div
            className="settings-popover"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pop-head-row">
              <div className="pop-title">HUD 控制面板</div>
              <button
                type="button"
                className="pop-close-btn"
                onPointerDown={handlePrimaryPointerDown(() => {
                  setMenuOpen(false);
                  setRecordingSlot(null);
                  setEditingSlot(null);
                })}
                title="关闭面板"
              >
                ×
              </button>
            </div>

            {/* Multi-Channel Control Diagnostic Card (No Python required!) */}
            <div className={`bridge-diag-card ${anyControlOnline ? "online" : "offline"}`}>
              <div className="bridge-diag-title">
                <i className="status-dot" />
                <span>
                  {anyControlOnline
                    ? "桌面播控通道已就绪"
                    : "当前仅原生只读（免 Python 播控未启用）"}
                </span>
              </div>
              <div className="channel-pills-row">
                <span className={`channel-badge ${beefwebConnected ? "live" : ""}`}>
                  <i />
                  foo_beefweb 直连
                </span>
                <span className={`channel-badge ${microAgentConnected ? "live" : ""}`}>
                  <i />
                  原生微引擎 (WASAPI)
                </span>
              </div>
              {!anyControlOnline && (
                <div className="bridge-diag-hint">
                  零脚本最优方案：① foobar2000 装 <code>foo_beefweb</code>（支持直连播控/Seek）；② 双击 <code>hud-media-keys.exe</code>（82KB 原生 C 微引擎：WASAPI 实时声场/频谱 + 整曲/CUE 离线 DR/BPM/三频波形 + 播控与字体选择）
                </div>
              )}
            </div>

            {/* Pure-DOM Segmented Controls (Zero native <select> for 100% WE OSR CEF compatibility) */}
            <div className="pop-group">
              <span className="pop-label">数据源</span>
              <div className="seg-group">
                {DATA_SOURCE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`seg-btn ${settings.dataSource === opt.value ? "active" : ""}`}
                    onPointerDown={handlePrimaryPointerDown(() =>
                      onUpdateSettings({ dataSource: opt.value })
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="pop-row">
              <span className="pop-label">界面缩放 ({Math.round(settings.uiScale * 100)}%)</span>
              <input
                type="range"
                min={0.7}
                max={1.35}
                step={0.05}
                value={settings.uiScale}
                onChange={(e) => onUpdateSettings({ uiScale: Number(e.target.value) })}
              />
            </div>

            <div className="pop-group">
              <span className="pop-label">纸面主题 & 底晕</span>
              <div className="pop-dual-segs">
                <div className="seg-group">
                  {THEME_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`seg-btn ${settings.theme === opt.value ? "active" : ""}`}
                      onPointerDown={handlePrimaryPointerDown(() =>
                        onUpdateSettings({ theme: opt.value })
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <div className="seg-group">
                  {WASH_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`seg-btn ${settings.washMode === opt.value ? "active" : ""}`}
                      onPointerDown={handlePrimaryPointerDown(() =>
                        onUpdateSettings({ washMode: opt.value })
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="pop-group">
              <span className="pop-label">波形模式</span>
              <div className="seg-group seg-wrap">
                {WAVEFORM_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`seg-btn ${settings.waveformMode === opt.value ? "active" : ""}`}
                    onPointerDown={handlePrimaryPointerDown(() =>
                      onUpdateSettings({ waveformMode: opt.value })
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="pop-group">
              <span className="pop-label">字体与字号（按区域分类）</span>
              <input
                ref={fontFileInputRef}
                type="file"
                accept=".ttf,.otf,.woff,.woff2,.ttc"
                style={{ display: "none" }}
                onChange={(e) => void handleFileInputChange(e)}
              />
              <div className="seg-group">
                {(["sans", "mono", "lyrics"] as FontSlot[]).map((slot) => (
                  <button
                    key={slot}
                    type="button"
                    className={`seg-btn ${activeFontSlot === slot ? "active" : ""}`}
                    onPointerDown={handlePrimaryPointerDown(() => setActiveFontSlot(slot))}
                  >
                    {FONT_SLOT_LABELS[slot]}
                  </button>
                ))}
              </div>
              <div className="seg-group">
                <button
                  type="button"
                  className={`seg-btn ${!getSlotFontName(activeFontSlot) ? "active" : ""}`}
                  onPointerDown={handlePrimaryPointerDown(() => handleUseDefaultFont(activeFontSlot))}
                >
                  默认字体
                </button>
                <button
                  type="button"
                  className={`seg-btn ${getSlotFontName(activeFontSlot) ? "active" : ""}`}
                  onClick={() => void handlePickFontFile(activeFontSlot)}
                  title={`为「${FONT_SLOT_LABELS[activeFontSlot]}」从 C:\\Windows\\Fonts 或本地目录选择字体文件`}
                >
                  {getSlotFontName(activeFontSlot)
                    ? `自选: ${getSlotFontName(activeFontSlot)}`
                    : "从 Fonts 目录自选…"}
                </button>
              </div>
              <div className="pop-row">
                <span className="pop-label">全局字号 ({Math.round((settings.fontScale || 1) * 100)}%)</span>
                <input
                  type="range"
                  min={0.75}
                  max={1.4}
                  step={0.05}
                  value={settings.fontScale || 1}
                  onChange={(e) => onUpdateSettings({ fontScale: Number(e.target.value) })}
                />
              </div>
              <div className="pop-row">
                <span className="pop-label">歌词字号 ({Math.round((settings.lyricsFontScale || 1) * 100)}%)</span>
                <input
                  type="range"
                  min={0.75}
                  max={1.5}
                  step={0.05}
                  value={settings.lyricsFontScale || 1}
                  onChange={(e) => onUpdateSettings({ lyricsFontScale: Number(e.target.value) })}
                />
              </div>
              <div className="bridge-diag-hint">
                歌名/主界面、遥测数字/标尺、底部歌词均可独立选字；亦可在 WE 右侧属性栏分类选择 <code>C:\Windows\Fonts</code>
              </div>
            </div>

            <div className="pop-toggles-grid">
              {[
                {
                  key: "discMode" as const,
                  label: settings.discMode ? "封面：圆形唱片" : "封面：方形封面",
                  val: settings.discMode,
                },
                { key: "dynamicColor" as const, label: "封面 HCT 取色", val: settings.dynamicColor },
                { key: "showTerrain" as const, label: "背景频谱地形", val: settings.showTerrain },
                { key: "showCompass" as const, label: "网格与指南针", val: settings.showCompass },
                { key: "showLyrics" as const, label: "同步歌词胶囊", val: settings.showLyrics },
                { key: "minimalMode" as const, label: "精简封面模式", val: settings.minimalMode },
                { key: "showTopChrome" as const, label: "显示顶部按钮", val: settings.showTopChrome },
              ].map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={`toggle-chip ${item.val ? "on" : ""}`}
                  onPointerDown={handlePrimaryPointerDown(() =>
                    onUpdateSettings({ [item.key]: !item.val })
                  )}
                >
                  <i className="toggle-dot" />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>

            <div className="pop-divider" />
            <div className="pop-title">播控快捷键（纯鼠标点选拼装 / 支持测试）</div>

            {hotkeyRows.map(({ slot, label, action, defaultMain }) => {
              const isRec = recordingSlot === slot;
              const isEdit = editingSlot === slot;
              const val = settings.hotkeys[slot];
              const parsed = parseComboParts(val);

              return (
                <div key={slot} className="hotkey-block">
                  <div className="pop-row hotkey-row">
                    <span>{label}</span>
                    <div className="hotkey-actions">
                      <button
                        type="button"
                        className={`hotkey-btn ${isEdit ? "editing" : ""} ${isRec ? "recording" : ""}`}
                        onPointerDown={handlePrimaryPointerDown(() => {
                          setRecordingSlot(null);
                          setEditingSlot(isEdit ? null : slot);
                        })}
                        title="点击展开纯鼠标组合键拼装器"
                      >
                        {isRec ? livePreview || "请按键盘…" : val || "自动 (IPC/媒体键)"}
                      </button>
                      <button
                        type="button"
                        className="hotkey-mini-btn"
                        onPointerDown={handlePrimaryPointerDown(() => onTestControl(action))}
                        title={`立即测试触发「${label}」`}
                      >
                        测
                      </button>
                      {val && (
                        <button
                          type="button"
                          className="hotkey-clear"
                          onPointerDown={handlePrimaryPointerDown(() => {
                            commitHotkey(slot, "");
                            setEditingSlot(null);
                          })}
                          title="恢复自动 (IPC/媒体键)"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  </div>

                  {isEdit && (
                    <div className="hotkey-composer">
                      <div className="composer-row">
                        <span className="composer-tag">修饰键</span>
                        <div className="composer-mods">
                          {ALL_MODS.map((mod) => {
                            const active = parsed.mods.has(mod);
                            return (
                              <button
                                key={mod}
                                type="button"
                                className={`mod-pill ${active ? "active" : ""}`}
                                onPointerDown={handlePrimaryPointerDown(() => {
                                  const nextMods = new Set(parsed.mods);
                                  if (active) nextMods.delete(mod);
                                  else nextMods.add(mod);
                                  const main = parsed.mainKey || defaultMain;
                                  commitHotkey(slot, buildComboString(nextMods, main));
                                })}
                              >
                                {mod}
                              </button>
                            );
                          })}
                          <button
                            type="button"
                            className={`mod-pill rec-pill ${isRec ? "active" : ""}`}
                            onPointerDown={handlePrimaryPointerDown(() => {
                              setLivePreview("");
                              setRecordingSlot(isRec ? null : slot);
                            })}
                            title="用实体键盘直接录入（隐藏桌面图标或在窗口预览时可用）"
                          >
                            {isRec ? "按键中…" : "键盘录"}
                          </button>
                        </div>
                      </div>
                      <div className="composer-keys">
                        {MAIN_KEY_CHOICES.map((k) => {
                          const selected = parsed.mainKey.toLowerCase() === k.value.toLowerCase();
                          return (
                            <button
                              key={k.value}
                              type="button"
                              className={`key-pill ${selected ? "active" : ""}`}
                              onPointerDown={handlePrimaryPointerDown(() => {
                                commitHotkey(slot, buildComboString(parsed.mods, k.value));
                              })}
                            >
                              {k.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="top-chrome-right">
        <button
          type="button"
          className="chrome-pill icon-pill"
          onPointerDown={handlePrimaryPointerDown(onToggleMinimal)}
          title={minimalMode ? "展开完整遥测仪表板" : "精简封面模式"}
          aria-label="切换精简模式"
        >
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
          </svg>
        </button>

        <button
          type="button"
          className={`chrome-pill status-pill clickable-pill ${anyControlOnline ? "online" : ""} ${menuOpen ? "active" : ""}`}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            toggleMenu(e);
          }}
          onClick={(e) => toggleMenu(e)}
          title="点击打开 HUD 配置与桥接状态面板"
        >
          <i className="status-dot" />
          {sourceLabel}
        </button>
      </div>
    </div>
  );
};
