import type {
  DataSourceMode,
  FontMode,
  WallpaperSettings,
  WashMode,
  WaveformMode,
} from "../providers/types";
import { extractFileBasename } from "../utils/customFontLoader";

export interface WeMediaPropertiesEvent {
  title?: string;
  artist?: string;
  subTitle?: string;
  albumTitle?: string;
  albumArtist?: string;
  genres?: string;
  contentType?: string;
}

export interface WeMediaThumbnailEvent {
  thumbnail?: string;
  primaryColor?: string;
  secondaryColor?: string;
  tertiaryColor?: string;
  textColor?: string;
  highContrastColor?: string;
}

export interface WeMediaPlaybackEvent {
  state: number;
}

export interface WeMediaTimelineEvent {
  position: number;
  duration: number;
}

export interface WeMediaStatusEvent {
  enabled: boolean;
}

declare global {
  interface Window {
    wallpaperPropertyListener?: {
      applyUserProperties?: (properties: Record<string, { value: unknown }>) => void;
      applyGeneralProperties?: (properties: Record<string, unknown>) => void;
      setPaused?: (isPaused: boolean) => void;
    };
    wallpaperRegisterAudioListener?: (callback: (audioArray: number[]) => void) => void;
    wallpaperRegisterMediaStatusListener?: (callback: (event: WeMediaStatusEvent) => void) => void;
    wallpaperRegisterMediaPropertiesListener?: (callback: (event: WeMediaPropertiesEvent) => void) => void;
    wallpaperRegisterMediaThumbnailListener?: (callback: (event: WeMediaThumbnailEvent) => void) => void;
    wallpaperRegisterMediaPlaybackListener?: (callback: (event: WeMediaPlaybackEvent) => void) => void;
    wallpaperRegisterMediaTimelineListener?: (callback: (event: WeMediaTimelineEvent) => void) => void;
    wallpaperMediaIntegration?: {
      PLAYBACK_STOPPED: number;
      PLAYBACK_PLAYING: number;
      PLAYBACK_PAUSED: number;
    };
  }
}

export function weColorToHex(weColor: string, fallback = "#d49ef5"): string {
  const parts = String(weColor || "")
    .trim()
    .split(/\s+/)
    .map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return fallback;
  const toHex = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(parts[0])}${toHex(parts[1])}${toHex(parts[2])}`;
}

export const isWallpaperEngineEnvironment = (): boolean =>
  typeof window !== "undefined" &&
  (typeof window.wallpaperRegisterAudioListener === "function" ||
    typeof window.wallpaperRegisterMediaPropertiesListener === "function");

export interface WeRuntimeState {
  settings: WallpaperSettings;
  mediaEnabled: boolean;
  mediaProps: WeMediaPropertiesEvent | null;
  mediaThumbnail: WeMediaThumbnailEvent | null;
  mediaPlayback: number; // 0 stopped, 1 playing, 2 paused
  mediaTimeline: WeMediaTimelineEvent | null;
}

const SETTINGS_STORAGE_KEY = "immersive_hud_settings_v2";
const WE_PROPS_STORAGE_KEY = "immersive_hud_we_props_v2";

export function loadSavedHotkeys() {
  try {
    const raw = localStorage.getItem("immersive_hud_hotkeys");
    if (raw) {
      const p = JSON.parse(raw);
      return {
        playPause: typeof p.playPause === "string" ? p.playPause : "",
        previous: typeof p.previous === "string" ? p.previous : "",
        next: typeof p.next === "string" ? p.next : "",
      };
    }
  } catch {
    // ignore
  }
  return { playPause: "", previous: "", next: "" };
}

export function saveLocalHotkeys(hotkeys: WallpaperSettings["hotkeys"]): void {
  try {
    localStorage.setItem("immersive_hud_hotkeys", JSON.stringify(hotkeys));
  } catch {
    // ignore
  }
}

const defaultSettings: WallpaperSettings = {
  dataSource: "auto",
  beefwebUrl: "http://127.0.0.1:8880",
  microAgentUrl: "http://127.0.0.1:28766",
  uiScale: 1.0,
  fontMode: "default",
  customFontPath: "",
  customFontName: "",
  customMonoFontPath: "",
  customMonoFontName: "",
  customLyricsFontPath: "",
  customLyricsFontName: "",
  fontScale: 1.0,
  lyricsFontScale: 1.0,
  theme: "dark",
  dynamicColor: true,
  washMode: "flow",
  fallbackAccentHex: "#d49ef5",
  showTerrain: true,
  showCompass: true,
  showLyrics: true,
  showTopChrome: true,
  minimalMode: false,
  discMode: true,
  waveformMode: "layers",
  audioSensitivity: 1.1,
  hotkeys: loadSavedHotkeys(),
  fpsLimit: 60,
  paused: false,
};

function loadPersistedSettings(): { settings: WallpaperSettings; hasSaved: boolean } {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { settings: { ...defaultSettings }, hasSaved: false };
    const p = JSON.parse(raw);
    const merged: WallpaperSettings = { ...defaultSettings };
    if (p.dataSource === "auto" || p.dataSource === "beefweb" || p.dataSource === "native" || p.dataSource === "demo") {
      merged.dataSource = p.dataSource;
    } else if (p.dataSource === "bridge") {
      merged.dataSource = "auto";
    }
    if (typeof p.beefwebUrl === "string" && p.beefwebUrl.trim()) merged.beefwebUrl = p.beefwebUrl.trim();
    if (typeof p.microAgentUrl === "string" && p.microAgentUrl.trim()) merged.microAgentUrl = p.microAgentUrl.trim();
    if (typeof p.uiScale === "number" && Number.isFinite(p.uiScale)) {
      merged.uiScale = Math.max(0.65, Math.min(1.5, p.uiScale));
    }
    if (p.fontMode === "default" || p.fontMode === "custom") merged.fontMode = p.fontMode;
    if (typeof p.customFontPath === "string") merged.customFontPath = p.customFontPath;
    if (typeof p.customFontName === "string") merged.customFontName = p.customFontName;
    if (typeof p.customMonoFontPath === "string") merged.customMonoFontPath = p.customMonoFontPath;
    if (typeof p.customMonoFontName === "string") merged.customMonoFontName = p.customMonoFontName;
    if (typeof p.customLyricsFontPath === "string") merged.customLyricsFontPath = p.customLyricsFontPath;
    if (typeof p.customLyricsFontName === "string") merged.customLyricsFontName = p.customLyricsFontName;
    if (typeof p.fontScale === "number" && Number.isFinite(p.fontScale)) {
      merged.fontScale = Math.max(0.75, Math.min(1.4, p.fontScale));
    }
    if (typeof p.lyricsFontScale === "number" && Number.isFinite(p.lyricsFontScale)) {
      merged.lyricsFontScale = Math.max(0.75, Math.min(1.5, p.lyricsFontScale));
    }
    if (p.theme === "dark" || p.theme === "light") merged.theme = p.theme;
    if (typeof p.dynamicColor === "boolean") merged.dynamicColor = p.dynamicColor;
    if (p.washMode === "flow" || p.washMode === "static" || p.washMode === "off") merged.washMode = p.washMode;
    if (typeof p.fallbackAccentHex === "string" && p.fallbackAccentHex.startsWith("#")) {
      merged.fallbackAccentHex = p.fallbackAccentHex;
    }
    if (typeof p.showTerrain === "boolean") merged.showTerrain = p.showTerrain;
    if (typeof p.showCompass === "boolean") merged.showCompass = p.showCompass;
    if (typeof p.showLyrics === "boolean") merged.showLyrics = p.showLyrics;
    if (typeof p.showTopChrome === "boolean") merged.showTopChrome = p.showTopChrome;
    if (typeof p.minimalMode === "boolean") merged.minimalMode = p.minimalMode;
    if (typeof p.discMode === "boolean") merged.discMode = p.discMode;
    if (p.waveformMode === "rms" || p.waveformMode === "weighted" || p.waveformMode === "midHigh" || p.waveformMode === "layers" || p.waveformMode === "lanes") {
      merged.waveformMode = p.waveformMode;
    }
    if (typeof p.audioSensitivity === "number" && Number.isFinite(p.audioSensitivity)) {
      merged.audioSensitivity = Math.max(0.2, Math.min(5, p.audioSensitivity));
    }
    if (p.hotkeys && typeof p.hotkeys === "object") {
      merged.hotkeys = {
        playPause: typeof p.hotkeys.playPause === "string" ? p.hotkeys.playPause : merged.hotkeys.playPause,
        previous: typeof p.hotkeys.previous === "string" ? p.hotkeys.previous : merged.hotkeys.previous,
        next: typeof p.hotkeys.next === "string" ? p.hotkeys.next : merged.hotkeys.next,
      };
    }
    return { settings: merged, hasSaved: true };
  } catch {
    return { settings: { ...defaultSettings }, hasSaved: false };
  }
}

function savePersistedSettings(s: WallpaperSettings): void {
  try {
    const { paused: _p, fpsLimit: _f, ...persistable } = s;
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(persistable));
    saveLocalHotkeys(s.hotkeys);
  } catch {
    // ignore storage errors
  }
}

function loadLastWeProps(): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(WE_PROPS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore
  }
  return {};
}

function saveLastWeProps(map: Record<string, unknown>): void {
  try {
    localStorage.setItem(WE_PROPS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

const initialLoad = loadPersistedSettings();
let hasPersistedSettings = initialLoad.hasSaved;
const lastWePropsSnapshot: Record<string, unknown> = loadLastWeProps();

const state: WeRuntimeState = {
  settings: initialLoad.settings,
  mediaEnabled: false,
  mediaProps: null,
  mediaThumbnail: null,
  mediaPlayback: 0,
  mediaTimeline: null,
};

type SettingsSubscriber = (settings: WallpaperSettings) => void;
type MediaSubscriber = (snapshot: WeRuntimeState) => void;
type AudioSubscriber = (audioArray: number[]) => void;

const settingsSubs = new Set<SettingsSubscriber>();
const mediaSubs = new Set<MediaSubscriber>();
const audioSubs = new Set<AudioSubscriber>();

function notifySettings() {
  const snap = { ...state.settings };
  settingsSubs.forEach((fn) => fn(snap));
}

function notifyMedia() {
  mediaSubs.forEach((fn) => fn(state));
}

export function getWeRuntimeState(): WeRuntimeState {
  return state;
}

/**
 * Update settings from the in-HUD control panel AND permanently persist to localStorage
 * so toggles like "显示顶部按钮" survive Wallpaper Engine restarts & Windows reboots!
 */
export function updateLocalSettings(patch: Partial<WallpaperSettings>): void {
  state.settings = { ...state.settings, ...patch };
  hasPersistedSettings = true;
  savePersistedSettings(state.settings);
  notifySettings();
}

export function subscribeSettings(fn: SettingsSubscriber): () => void {
  settingsSubs.add(fn);
  fn({ ...state.settings });
  return () => settingsSubs.delete(fn);
}

export function subscribeWeMedia(fn: MediaSubscriber): () => void {
  mediaSubs.add(fn);
  fn(state);
  return () => mediaSubs.delete(fn);
}

export function subscribeWeAudio(fn: AudioSubscriber): () => void {
  audioSubs.add(fn);
  return () => audioSubs.delete(fn);
}

/**
 * Register ALL Wallpaper Engine listeners synchronously at top-level module evaluation.
 *
 * Persistence invariant:
 * On every boot/reload, Wallpaper Engine replays all project.json properties via `applyUserProperties`.
 * We diff each incoming WE property against `lastWePropsSnapshot`:
 *  - If unchanged from last WE snapshot AND user has saved in-HUD settings -> keep the user's persisted in-HUD choice!
 *  - If changed in WE's right-hand sidebar (or first boot) -> apply WE's new value AND persist it!
 */
(function registerWallpaperEngineHooksImmediately() {
  if (typeof window === "undefined") return;

  window.wallpaperPropertyListener = {
    applyUserProperties(props) {
      if (!props) return;
      const next = { ...state.settings };
      let changedAny = false;

      const shouldApplyWeProp = (key: string): boolean => {
        if (!(key in props) || props[key]?.value === undefined) return false;
        const incoming = props[key].value;
        const hadPrev = Object.prototype.hasOwnProperty.call(lastWePropsSnapshot, key);
        const sameAsLastWe = hadPrev && lastWePropsSnapshot[key] === incoming;
        lastWePropsSnapshot[key] = incoming;
        // If WE simply replayed the same default/previous value at boot while user already saved custom HUD settings, skip!
        if (hasPersistedSettings && sameAsLastWe) return false;
        return true;
      };

      if (shouldApplyWeProp("datasource") && props.datasource?.value) {
        const ds = String(props.datasource.value);
        next.dataSource = (ds === "beefweb" || ds === "native" || ds === "demo" ? ds : "auto") as DataSourceMode;
        changedAny = true;
      }
      if (shouldApplyWeProp("beefweburl")) {
        next.beefwebUrl = String(props.beefweburl.value).trim() || defaultSettings.beefwebUrl;
        changedAny = true;
      }
      if (shouldApplyWeProp("microagenturl")) {
        next.microAgentUrl = String(props.microagenturl.value).trim() || defaultSettings.microAgentUrl;
        changedAny = true;
      }
      if (shouldApplyWeProp("uiscale")) {
        const s = Number(props.uiscale.value);
        if (Number.isFinite(s)) {
          next.uiScale = Math.max(0.65, Math.min(1.5, s));
          changedAny = true;
        }
      }
      if (shouldApplyWeProp("fontmode")) {
        const fm = String(props.fontmode.value);
        next.fontMode = fm === "custom" ? "custom" : ("default" as FontMode);
        changedAny = true;
      }
      if (shouldApplyWeProp("customfontfile")) {
        const fp = String(props.customfontfile.value || "").trim();
        next.customFontPath = fp;
        if (fp) {
          next.fontMode = "custom";
          next.customFontName = extractFileBasename(fp);
        } else {
          next.customFontName = "";
        }
        changedAny = true;
      }
      if (shouldApplyWeProp("custommonofontfile")) {
        const fp = String(props.custommonofontfile.value || "").trim();
        next.customMonoFontPath = fp;
        if (fp) {
          next.fontMode = "custom";
          next.customMonoFontName = extractFileBasename(fp);
        } else {
          next.customMonoFontName = "";
        }
        changedAny = true;
      }
      if (shouldApplyWeProp("customlyricsfontfile")) {
        const fp = String(props.customlyricsfontfile.value || "").trim();
        next.customLyricsFontPath = fp;
        if (fp) {
          next.fontMode = "custom";
          next.customLyricsFontName = extractFileBasename(fp);
        } else {
          next.customLyricsFontName = "";
        }
        changedAny = true;
      }
      if (shouldApplyWeProp("fontscale")) {
        const fs = Number(props.fontscale.value);
        if (Number.isFinite(fs)) {
          next.fontScale = Math.max(0.75, Math.min(1.4, fs));
          changedAny = true;
        }
      }
      if (shouldApplyWeProp("lyricsfontscale")) {
        const lfs = Number(props.lyricsfontscale.value);
        if (Number.isFinite(lfs)) {
          next.lyricsFontScale = Math.max(0.75, Math.min(1.5, lfs));
          changedAny = true;
        }
      }
      if (shouldApplyWeProp("theme")) {
        next.theme = String(props.theme.value) === "light" ? "light" : "dark";
        changedAny = true;
      }
      if (shouldApplyWeProp("dynamiccolor")) {
        next.dynamicColor = Boolean(props.dynamiccolor.value);
        changedAny = true;
      }
      if (shouldApplyWeProp("washmode")) {
        const wm = String(props.washmode.value);
        if (wm === "flow" || wm === "static" || wm === "off") {
          next.washMode = wm as WashMode;
          changedAny = true;
        }
      }
      if (shouldApplyWeProp("schemecolor") && props.schemecolor?.value) {
        next.fallbackAccentHex = weColorToHex(String(props.schemecolor.value));
        changedAny = true;
      }
      if (shouldApplyWeProp("showterrain")) {
        next.showTerrain = Boolean(props.showterrain.value);
        changedAny = true;
      }
      if (shouldApplyWeProp("showcompass")) {
        next.showCompass = Boolean(props.showcompass.value);
        changedAny = true;
      }
      if (shouldApplyWeProp("showlyrics")) {
        next.showLyrics = Boolean(props.showlyrics.value);
        changedAny = true;
      }
      if (shouldApplyWeProp("showtopchrome")) {
        next.showTopChrome = Boolean(props.showtopchrome.value);
        changedAny = true;
      }
      if (shouldApplyWeProp("minimalmode")) {
        next.minimalMode = Boolean(props.minimalmode.value);
        changedAny = true;
      }
      if (shouldApplyWeProp("discmode")) {
        const raw = props.discmode.value;
        next.discMode = typeof raw === "string" ? raw !== "square" && raw !== "false" : Boolean(raw);
        changedAny = true;
      }
      if (shouldApplyWeProp("waveformmode")) {
        const wm = String(props.waveformmode.value);
        if (wm === "rms" || wm === "weighted" || wm === "midHigh" || wm === "layers" || wm === "lanes") {
          next.waveformMode = wm as WaveformMode;
          changedAny = true;
        }
      }
      if (shouldApplyWeProp("audiosensitivity")) {
        const v = Number(props.audiosensitivity.value);
        if (Number.isFinite(v)) {
          next.audioSensitivity = Math.max(0.2, Math.min(5, v));
          changedAny = true;
        }
      }
      if (shouldApplyWeProp("hotkeyplaypause")) {
        const v = String(props.hotkeyplaypause.value).trim();
        if (v) {
          next.hotkeys = { ...next.hotkeys, playPause: v };
          changedAny = true;
        }
      }
      if (shouldApplyWeProp("hotkeyprev")) {
        const v = String(props.hotkeyprev.value).trim();
        if (v) {
          next.hotkeys = { ...next.hotkeys, previous: v };
          changedAny = true;
        }
      }
      if (shouldApplyWeProp("hotkeynext")) {
        const v = String(props.hotkeynext.value).trim();
        if (v) {
          next.hotkeys = { ...next.hotkeys, next: v };
          changedAny = true;
        }
      }

      saveLastWeProps(lastWePropsSnapshot);
      if (changedAny) {
        state.settings = next;
        hasPersistedSettings = true;
        savePersistedSettings(next);
        notifySettings();
      }
    },
    applyGeneralProperties(props) {
      if (props && typeof props.fps === "number" && props.fps > 0) {
        state.settings = { ...state.settings, fpsLimit: props.fps };
        notifySettings();
      }
    },
    setPaused(isPaused) {
      state.settings = { ...state.settings, paused: Boolean(isPaused) };
      notifySettings();
    },
  };

  if (typeof window.wallpaperRegisterAudioListener === "function") {
    window.wallpaperRegisterAudioListener((audioArray) => {
      if (!audioArray || audioArray.length < 128) return;
      audioSubs.forEach((fn) => fn(audioArray));
    });
  }

  if (typeof window.wallpaperRegisterMediaStatusListener === "function") {
    window.wallpaperRegisterMediaStatusListener((e) => {
      state.mediaEnabled = Boolean(e?.enabled);
      notifyMedia();
    });
  }

  if (typeof window.wallpaperRegisterMediaPropertiesListener === "function") {
    window.wallpaperRegisterMediaPropertiesListener((e) => {
      state.mediaProps = e || null;
      notifyMedia();
    });
  }

  if (typeof window.wallpaperRegisterMediaThumbnailListener === "function") {
    window.wallpaperRegisterMediaThumbnailListener((e) => {
      state.mediaThumbnail = e || null;
      notifyMedia();
    });
  }

  if (typeof window.wallpaperRegisterMediaPlaybackListener === "function") {
    window.wallpaperRegisterMediaPlaybackListener((e) => {
      const api = window.wallpaperMediaIntegration;
      const st = e?.state ?? 0;
      if (api) {
        state.mediaPlayback =
          st === api.PLAYBACK_PLAYING ? 1 : st === api.PLAYBACK_PAUSED ? 2 : 0;
      } else {
        state.mediaPlayback = st;
      }
      notifyMedia();
    });
  }

  if (typeof window.wallpaperRegisterMediaTimelineListener === "function") {
    window.wallpaperRegisterMediaTimelineListener((e) => {
      state.mediaTimeline = e || null;
      notifyMedia();
    });
  }
})();
