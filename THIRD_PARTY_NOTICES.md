# Third-Party Notices & Attribution

This project (**Immersive Audio Telemetry HUD — Wallpaper Engine Port**) is licensed under the **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)**. See [LICENSE](./LICENSE) for the full license text.

---

## 1. Upstream Derivative Work Attribution

- **Project**: [`NereaFantasia/foo-webview-default-theme`](https://github.com/NereaFantasia/foo-webview-default-theme)
- **Copyright**: Copyright © NereaFantasia
- **License**: `AGPL-3.0-only`
- **Scope & Modifications (2026-12)**:
  - The **entire Paper Immersive View UI visual design, engineering drafting-sheet layout, typography hierarchy, color system, 3D terrain aesthetic, CRT vectorscope presentation, and core audio telemetry algorithms** originate from `NereaFantasia/foo-webview-default-theme` v0.4.0.
  - This repository is an **unofficial standalone port** adapting that UI and its algorithms (`terrainWebGL.ts`, `StereoFieldCard.tsx`, `BpmDurationRow.tsx`, `spectrumAxis.ts`, `dsp_wasapi.c`, `track_analyzer.c`) for **Steam Wallpaper Engine (`type: "web"`)**.
  - Modifications added for the Wallpaper Engine port include WE CEF sandboxing, native WE 64-band audio/SMTC fallback, direct `foo_beefweb` integration, pure Win32 C WASAPI Loopback DSP & `.cue` offline analyzer, volume compensation, and wallpaper customization controls.

---

## 2. Frontend Open-Source Dependencies (`wallpaper/package.json`)

| Package | License | Repository |
|---|---|---|
| `react`, `react-dom` | MIT | https://github.com/facebook/react |
| `@material/material-color-utilities` | Apache-2.0 | https://github.com/material-foundation/material-color-utilities |
| `vite`, `@vitejs/plugin-react` | MIT | https://github.com/vitejs/vite |
| `vite-plugin-singlefile` | MIT | https://github.com/richardtallent/vite-plugin-singlefile |
| `typescript` | Apache-2.0 | https://github.com/microsoft/TypeScript |

---

## 3. External Optional Ecosystem Tools (Not Bundled)

The following external tools are **not** bundled or redistributed in this repository; users install them independently from their official sources if desired:

- **foobar2000 `foo_beefweb`**: https://github.com/hyperblast/beefweb (MIT)
- **FFmpeg**: https://ffmpeg.org/ (LGPL / GPL, invoked optionally via local `PATH` pipe by `hud-media-keys.exe` for offline track analysis)
- **MinGW-w64 / GCC**: Used only at build time to compile `micro-agent/hud-media-keys.exe`
