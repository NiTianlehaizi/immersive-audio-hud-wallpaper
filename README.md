# Hi-Fi 音频可视化面板 · 3D频谱 / 结像 / 歌词 [Paper] (`v1.0.0`)

[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg)](./LICENSE)
[![Platform: Windows / Wallpaper Engine](https://img.shields.io/badge/Wallpaper%20Engine-Web%20Wallpaper-blueviolet.svg)](https://store.steampowered.com/app/431960/Wallpaper_Engine/)

将 [`NereaFantasia/foo-webview-default-theme`](https://github.com/NereaFantasia/foo-webview-default-theme)（v0.4.0，AGPL-3.0-only）的 **Paper（工程图纸）沉浸视图** 完整移植为 **Steam Wallpaper Engine Web 动态壁纸**（非官方独立移植版 / Unofficial Port）。

本项目采用 **零 Python、零外部脚本** 架构：
- **壁纸本体（`wallpaper/dist/`）** 仅为纯净单文件 Web 壁纸（`index.html` + `project.json` + `preview.jpg`，无 `.exe`、无脚本），订阅/导入即可支持网易云音乐、QQ 音乐、Spotify、Apple Music、浏览器、foobar2000 等全平台播放器；
- **可选增强 ①（全平台通用）**：可自愿从 [GitHub Releases](https://github.com/NiTianlehaizi/immersive-audio-hud-wallpaper/releases) 下载开源编译的 **82 KB 纯 Win32 C 原生微引擎**（`hud-media-keys.exe`），让**所有播放器**直接解锁 60.0 FPS WASAPI Loopback 真波形频谱、3D 地形、1440 点 CRT 声场结像、真实 BS.1770 响度、全局媒体键/热键播控与 Windows `Fonts` 目录选字；
- **可选增强 ②（foobar2000 专属）**：foobar2000 安装社区插件 [`foo_beefweb`](https://github.com/hyperblast/beefweb) 后，即可进一步解锁播控、波形 Seek、内嵌歌词、无损音频规格、软件音量自动补偿，并与微引擎联动开启整曲 & `.cue` 分轨离线 TT-DR / I-LUFS / DP-BPM / 640 槽三频波形。

> **原作者与视觉设计归属声明**：本壁纸的 **整体 UI 视觉设计、Paper 工程图纸排版与美学体系、WebGL2 3D 地形、CRT 声场结像、频谱/波形/DR/LUFS 遥测视觉及核心音频算法** 均完整源自 [`NereaFantasia/foo-webview-default-theme`](https://github.com/NereaFantasia/foo-webview-default-theme)（Copyright © NereaFantasia，v0.4.0，AGPL-3.0-only）。本项目仅作为面向 **Steam Wallpaper Engine** 的**非官方独立移植与适配版本**（补齐 WE 原生运行适配、WASAPI 原生 C 微引擎、`foo_beefweb` 直连及壁纸自定义项），同样严格遵循 **`AGPL-3.0-only`** 开源发布。完整协议与致谢见 [LICENSE](./LICENSE) 与 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。
>
> **架构评估参考**：关于“为何采用 Web 壁纸而非场景（`type: "scene"`）格式”的技术对比，见 [docs/scene_feasibility.md](./docs/scene_feasibility.md)。

---

## 1. 核心特性（v1.0.0）

### 1.1 视觉与交互（Paper 工程图纸沉浸视图）
- **三通道 WebGL2 距离场（SDF）背景 3D 频谱地形**（[terrainWebGL.ts](./wallpaper/src/components/terrainWebGL.ts)）：Pass 1 `R32F` 四细分二次 Bézier 高度图 → Pass 2 7 步 GPU 前缀最小 `uSkyline` 遮挡 → Pass 3 实例化 1 物理像素盒式滤波 SDF 抗锯齿线段；支持在设置中一键开关 **背景频谱地形**（关闭后零 GPU 占用）。
- **1:1 CRT 荧光余辉声像矢量示波器（结像）**（[StereoFieldCard.tsx](./wallpaper/src/components/StereoFieldCard.tsx)）：完整复刻 `(L - R) * SQRT1_2` / `(L + R) * SQRT1_2` 坐标、190ms 窗口、40ms 半衰期 × 96px 归一化电子束速度加权、SVG 极坐标刻度盘与 `W = Side² / Mid²` 立体声宽度。
- **200 柱混合线性-对数频谱 + 5 模式波形进度条 + 60fps BPM 节拍钟摆**：还原原版 `20Hz–20kHz` 频谱峰值保持、全频/A 计权/中高频/三频叠加/三频分道波形、TT-DR 与 BS.1770-4 LUFS 仪表盘。
- **丰富的外观自定义（重启永久保存）**：
  - **封面显示形状**：支持自由切换 **圆形旋转唱片** / **方形封面**（暂停时唱片平滑停驻在当前角度）；
  - **背景频谱与工程网格**：独立开关背景 3D 频谱地形、工程网格与指南针、同步歌词胶囊、精简封面模式、顶部悬浮控制栏（隐藏后双击左上角隐形区域可恢复）；
  - **主题与色彩**：原版 Material HCT 封面动态取色（深色纸面 / 浅色纸面 + 流动/静态/关闭底晕）；
  - **字体与字号（按位置分类自定义）**：区分 **① 歌名/歌手/主界面**、**② 遥测数字/标尺等宽字**、**③ 底部同步歌词** 三个独立字体槽，均可直接浏览 `C:\Windows\Fonts` 自选本地 `.ttf/.otf/.ttc/.woff2`，并支持全局字号倍率（`75%–140%`）与底部歌词独立字号倍率（`75%–150%`）。
- **歌词优先级与元数据补全**：连接 foobar2000 时优先显示内嵌歌词，缺失时自动回退网易云音乐 / LRCLIB 同步歌词；原生模式自动通过 iTunes Search + MusicBrainz 补齐 `Date / Track / Label`。

### 1.2 四种组合运行模式对比

| 功能项 | 纯 WE 原生（开箱即用） | 仅开 82 KB 微引擎（全平台最高实时精度） | 仅连 `foo_beefweb`（fb2k 零后台） | 微引擎 + `foo_beefweb`（fb2k 满血原版） |
|---|---|---|---|---|
| 适用播放器 | 全平台播放器 | **全平台播放器**（网易云/QQ/Spotify/浏览器/fb2k） | foobar2000 | foobar2000 |
| 播控按钮（播放/切歌） | 只读 SMTC | **完整支持**（全局媒体键/自定义热键） | **完整支持** | **完整支持** |
| 实时频谱 & 3D 地形 & 结像 & 响度 | WE 64 频段校准估算 | **100% 原版**（60 FPS WASAPI + 1440 点真 PCM） | WE 64 频段校准估算 | **100% 原版**（+ fb2k 音量自动补偿） |
| 整曲波形 / TT-DR / I-LUFS / DP-BPM | 边播边绘 / 实时估算 | 边播边绘 / 实时估算（SMTC 无本地路径） | 边播边绘（有 DR/BPM 标签则直读） | **100% 原版整曲 & `.cue` 离线解析**（缓存 16 ms） |
| Seek 拖动 / 无损规格 / 内嵌歌词 | 在线歌词 + 元数据补全 | 在线歌词 + 元数据补全 + Fonts 选字 | **完整支持** | **完整支持** + Fonts 选字 |

---

## 2. 快速上手

### 方式 A：通过 Steam 创意工坊使用（推荐）
1. 在 Steam Wallpaper Engine 创意工坊订阅并应用 **「Hi-Fi 音频可视化面板 · 3D频谱 / 结像 / 歌词 [Paper]」**；
2. 播放任意播放器音乐即可直接生效，右侧属性栏与壁纸左上角「设置」均可自定义封面形状、背景频谱地形、字体字号、明暗主题等。

### 方式 B：从源码构建 / 本地导入
1. 构建单文件壁纸并自动同步至 Steam Wallpaper Engine 目录：
   ```powershell
   pnpm --dir ".\wallpaper" install
   pnpm --dir ".\wallpaper" build
   .\install_to_wallpaper_engine.bat
   ```
2. **（可选 ① — 全平台通用）启用 82 KB 原生 C 微引擎**：从 [GitHub Releases](https://github.com/NiTianlehaizi/immersive-audio-hud-wallpaper/releases) 下载（或运行 `micro-agent\build.bat` 自行编译）`hud-media-keys.exe`，双击即可静默运行，运行 [micro-agent/install_autostart.bat](./micro-agent/install_autostart.bat) 可设为开机自启（随时可用 `uninstall_autostart.bat` 卸载）。不装任何播放器插件即可让网易云/QQ音乐/Spotify/浏览器/fb2k 全部获得 60 FPS WASAPI 频谱、1440 点真结像与全局播控。
3. **（可选 ② — foobar2000 专属）直连 `foo_beefweb` 插件**：给 foobar2000 安装 [`foo_beefweb`](https://github.com/hyperblast/beefweb) 插件（若在普通浏览器预览，可运行 [tools/setup_beefweb_cors.bat](./tools/setup_beefweb_cors.bat) 配置 CORS），可进一步解锁波形 Seek、无损规格、内嵌歌词、音量自动补偿以及与微引擎联动的整曲/CUE 离线分析。

> **跨平台音量最佳实践**：Windows WASAPI Loopback 采在播放器软件音量之后、系统主音量/DAC 硬件音量之前。foobar2000 已自动反向补偿软件音量衰减；使用网易云、QQ 音乐、Spotify 或浏览器时，建议保持**播放器软件内音量为 100%**，统一通过 **Windows 系统总音量或声卡/耳机旋钮** 控音，以获得准确的 Loudness、结像高度与频谱 dBFS。

---

## 3. 目录结构

```text
.
├── LICENSE                                    # GNU AGPL-3.0-only 官方协议全文
├── THIRD_PARTY_NOTICES.md                     # 上游署名、修改声明与第三方依赖清单
├── CHANGELOG.md                               # 版本更新日志
├── README.md                                  # 项目主文档（本文档）
├── install_to_wallpaper_engine.bat            # 自动检测 Steam 路径并同步壁纸产物
├── .github/workflows/release.yml              # GitHub Actions 自动构建壁纸包 + 编译微引擎
├── docs/
│   ├── WORKSHOP_DESCRIPTION.md                # Steam 创意工坊中英双语简介模板
│   └── scene_feasibility.md                   # WE 场景（Scene）格式可行性评估
├── tools/
│   └── setup_beefweb_cors.bat                 # 一键为 foobar2000 foo_beefweb 写入 CORS 配置
├── micro-agent/                               # 可选 82 KB 纯 Win32 C 原生音频微引擎源码
│   ├── hud_media_keys.c                       # 多线程 HTTP + RFC 6455 WS 60fps 服务端 / 播控 / Fonts 选字
│   ├── dsp_wasapi.h / dsp_wasapi.c            # WASAPI Loopback COM 采集 / 双 FFT / 1440 点结像 / LUFS / 增益补偿
│   ├── track_analyzer.h / track_analyzer.c    # .cue 解析 / 无黑窗 ffmpeg 管道 / 原版 TT-DR, I-LUFS, DP-BPM, 640 槽波形
│   ├── build.bat                              # MinGW-w64 零警告编译脚本
│   ├── install_autostart.bat / uninstall_autostart.bat
└── wallpaper/                                 # Wallpaper Engine Web 壁纸前端工程 (React 19 + TS + Vite)
    ├── package.json / tsconfig.json / vite.config.ts
    ├── public/
    │   ├── project.json                       # WE 元数据、中文/英文说明与全部自定义属性
    │   └── preview.jpg                        # 预览图
    └── src/
        ├── main.tsx / App.tsx
        ├── we/wallpaperEngineApi.ts           # WE 音频 / 媒体集成 / 属性增量同步 / localStorage 永久持久化
        ├── providers/                         # ProviderHub / BeefwebDirectProvider / MicroAgentClient / Native / Demo
        ├── theme/hctColor.ts                  # Material Color Utilities HCT 取色引擎
        ├── utils/                             # iaudParser / customFontLoader / lyricsFetcher / realtimeBpm / spectrumAxis / format
        ├── styles/paper.css                   # Paper 工程图纸样式与 --u / --fu 坐标系
        └── components/                        # TerrainBackdrop / terrainWebGL / StereoFieldCard / SpectrumAnalyzer / WaveformSeekbar / ...
```

---

## 4. 微引擎本机接口协议（`127.0.0.1:28766`）

- `GET /health`：返回 `version`、`wasapiReady`、`active`、`sampleRate`、`channels`、`hasAnalyzer`、`wsClients`、`compGainDb`。
- `WS /ws`：RFC 6455 二进制推送，活跃时 **60.0 FPS**，每帧 **`13,896` 字节**（`IAUD v2`：40 字节头部 + `200` 频谱 + `384` 地形 + `1440×2` 立体声 PCM）。
- `POST /api/analyze`：`{"path": "...", "subsong": 0, "trackId": "..."}` → 整曲/CUE 原版 TT-DR、I-LUFS、DP-BPM & `beats[]`、640 槽三频波形（缓存至 `%LOCALAPPDATA%\ImmersiveHudCache\`）。
- `POST /api/gain`：`{"gainDb": 4.43}` → 动态设置 WASAPI 反向音量补偿（`0..36 dB`）。
- `POST /api/control`：`{"action": "playPause"|"next"|"previous", "hotkey"?: "..."}` → 全局媒体键/热键。
- `POST /api/pick-font`：打开预定位至 `C:\Windows\Fonts` 的 Win32 文件选择对话框。
- `POST /api/shutdown`（或命令行 `--stop` / `--port <N>`）：优雅停止服务。

---

## 5. 开发与发布命令

```powershell
# 1. 构建 Wallpaper Engine 单文件产物 (wallpaper/dist/)
pnpm --dir ".\wallpaper" install
pnpm --dir ".\wallpaper" build

# 2. 本地编译 82 KB 纯 Win32 C 微引擎 (需 MinGW-w64 gcc)
.\micro-agent\build.bat

# 3. 同步产物到 Steam Wallpaper Engine 目录
.\install_to_wallpaper_engine.bat

# 4. 浏览器本地开发预览（http://localhost:5173）
pnpm --dir ".\wallpaper" dev
```
