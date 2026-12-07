# Changelog

All notable changes to **Immersive Audio Telemetry HUD (Paper) — Wallpaper Engine Port** are documented in this file.

## [1.0.1] - 2026-12-07

### Fixed (Native C Micro-Engine `v2.2`)
- **WASAPI Default Output Device Hot-Swap**: Periodically checks the active Windows default audio endpoint (`IMMDevice::GetId`) and automatically reconnects within ~300 ms when switching between headphones, speakers, USB DAC, or Bluetooth devices (also adds 32-bit integer PCM support).
- **Idle CPU Denormal Fix (~24% → ~0%)**: Flushes IEEE-754 subnormal states in BS.1770 biquad filters, adds a zero-signal silence fast path, and switches `/health` status reads to lock-free atomics so paused idle CPU drops to near zero.
- **Offline Whole-Track Analyzer Hardening**: Guards `snprintf` JSON appends against buffer truncation/underflow, validates all `realloc` calls, sanitizes non-finite PCM samples, redirects `ffmpeg` stderr to `NUL`, and caps DP beat-tracker onset history at 20 minutes to avoid stalls on long whole-track rips.
- **Lifecycle & Crash Diagnostics**: Adds a lightweight rotating log (`%LOCALAPPDATA%\ImmersiveHudCache\agent.log`, ≤ 256 KB) and `SetUnhandledExceptionFilter` crash handler.
- **Autostart Scripts (`install_autostart.bat` / `uninstall_autostart.bat`)**: Sets UTF-8 codepage (`chcp 65001`) and passes paths via environment variables to avoid encoding issues in Chinese directory names.

## [1.0.0] - 2026-12-06

### Highlights
- **Initial public release** for **Steam Wallpaper Engine (`type: "web"`)** and **GitHub** under **`AGPL-3.0-only`**, unofficially porting the Paper Immersive View from [`NereaFantasia/foo-webview-default-theme`](https://github.com/NereaFantasia/foo-webview-default-theme) v0.4.0.
- **Pure Zero-Python Architecture**:
  - Standalone single-file Web Wallpaper (`wallpaper/dist/`, zero `.exe`, zero external scripts) working out of the box with all Windows media players via Wallpaper Engine native audio & media integration.
  - Optional ① (All Players): 82 KB zero-dependency native Win32 C companion micro-engine (`micro-agent/hud-media-keys.exe`) providing 60.0 FPS WASAPI Loopback DSP (`IAUD v2`, 200-bar spectrum, 384-pt terrain, 1440-pt stereo PCM vectorscope, BS.1770-4 M/S-LUFS), global media keys/hotkeys, and native Windows `Fonts` directory picker for any media player.
  - Optional ② (foobar2000 Extras): Direct [`foo_beefweb`](https://github.com/hyperblast/beefweb) HTTP integration for bidirectional transport controls, waveform seek, embedded lyrics, CUE track size calculation, lossless specs, automatic software-volume compensation, and (paired with the micro-engine) headless `ffmpeg` whole-track & `.cue` offline analysis (TT-DR, I-LUFS, DP beat-tracker BPM & 640-bucket 3-band waveform with disk cache).

### Features & Visual Fidelity
- **3-Pass WebGL2 SDF 3D Terrain** with toggleable background spectrum display (`showterrain`).
- **1:1 CRT Phosphor Vectorscope** (`(L - R) * SQRT1_2`, 190ms persistence, 96px-normalized velocity weight, polar reticle, `Side²/Mid²` stereo width).
- **Cover Shape Customization**: switch freely between Circular Spinning Disc and Square Cover (`discmode`) in both the in-HUD panel and Wallpaper Engine sidebar.
- **60 fps BPM Metronome Pendulum**, 200-bar hybrid linear-log spectrum with peak hold, and 5-mode waveform seekbar.
- **3-Zone Categorized Custom Fonts + Independent Lyrics Scale**: independently pick local `C:\Windows\Fonts` files for Title/Main UI (`--font-sans`), Telemetry Monospace (`--font-mono`), and Bottom Lyrics (`--font-lyrics`), plus Global (`75%–140%`) and Lyrics (`75%–150%`) size sliders, persisted across reboots (`localStorage` + WE property diffing).
- **Material HCT Dynamic Cover Palette** (Dark/Light Paper themes + Flowing/Static/Off cover wash).
- **Automated GitHub Actions CI/Release** compiling both the pure Web Wallpaper zip and the transparent 82 KB native C micro-engine with `SHA256SUMS.txt`.
