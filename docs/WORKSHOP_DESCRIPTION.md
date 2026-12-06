# Steam Wallpaper Engine 创意工坊简介模板（v1.0.0）

> 本简介已填入真实项目链接（`NiTianlehaizi/immersive-audio-hud-wallpaper`）与 `foo_beefweb` 官方链接，直接复制下方 BBCode 正文粘贴到 Wallpaper Engine 创意工坊发布页即可。

---

## 中文简介（BBCode，直接粘贴至 Steam 创意工坊）

```bbcode
[h1]Hi-Fi 音频可视化面板 · 3D频谱 / 结像 / 歌词 [Paper] — v1.0.0[/h1]

[b]非官方 Wallpaper Engine 移植版[/b] — 本壁纸的[b]整体 UI 视觉设计、Paper 工程图纸美学、3D 频谱地形、CRT 结像与遥测排版[/b]均完整源自开源 foobar2000 主题 [url=https://github.com/NereaFantasia/foo-webview-default-theme]NereaFantasia/foo-webview-default-theme[/url]（Copyright © NereaFantasia）。本项目负责将其移植适配至 Steam Wallpaper Engine，提供零脚本纯净 Web 壁纸与全平台播放器支持。

[h2]✨ 核心特性[/h2]
[list]
[*][b]开箱即用（全平台播放器）[/b]：自动适配网易云音乐、QQ 音乐、Spotify、Apple Music、foobar2000、浏览器等任意播放器，支持自动补全缺失的发行年份/音轨/厂牌与在线同步歌词。
[*][b]WebGL2 3D 背景频谱地形[/b]：三通道距离场抗锯齿曲面频谱（可在设置中自由开启/关闭背景频谱地形）。
[*][b]1:1 CRT 荧光余辉声像结像[/b]：极坐标刻度盘 + 电子束速度加权荧光丝絮 + 相关性 / 立体声宽度 / 左右平衡读数。
[*][b]封面与外观深度自定义[/b]：自由切换 [b]圆形旋转唱片 / 方形封面[/b]、深浅纸面主题、封面 HCT 动态取色、流动/静态底晕、5 种波形样式、精简封面模式，以及隐藏顶部按钮（隐藏后双击左上角可恢复）。
[*][b]按位置分类自定义字体与字号[/b]：区分[b]① 歌名/歌手/主界面[/b]、[b]② 遥测数字/标尺等宽字[/b]、[b]③ 底部同步歌词[/b]三个位置分别浏览 [code]C:\Windows\Fonts[/code] 自选字体，支持全局与歌词独立字号倍率，所有设置永久保存、重启不丢失。
[/list]

[h2]🔧 可选进阶增强（不装也完全可用）[/h2]
[list]
[*][b]① 全平台通用（强烈推荐）：82 KB 开源原生 C 微引擎 (hud-media-keys.exe)[/b] — 可前往 [url=https://github.com/NiTianlehaizi/immersive-audio-hud-wallpaper/releases]GitHub Releases[/url] 自愿下载（由公开 C 源码云端自动编译，零 Python / 零黑窗），不装任何播放器插件即可让网易云、QQ 音乐、Spotify、浏览器、foobar2000 等[b]全平台解锁[/b]：60 FPS WASAPI 真波形频谱、3D 地形、1440 点真双声道结像、BS.1770 实时响度、全局媒体键/自定义快捷键播控与弹出 Windows Fonts 目录选字。
[*][b]② foobar2000 专属进阶：[url=https://github.com/hyperblast/beefweb]foo_beefweb[/url] 插件[/b] — foobar2000 用户安装该插件后自动直连，可额外解锁：波形进度条精准拖动 Seek、foobar2000 内嵌当前歌词、无损音频规格、软件音量自动补偿，以及搭配微引擎一键解锁[b]整曲 & .cue 分轨离线 TT-DR / I-LUFS / DP-BPM / 640 槽全曲三频波形[/b]。
[/list]

[h2]💡 音量小贴士[/h2]
使用非 foobar2000 播放器（如网易云/QQ音乐/Spotify/浏览器）时，建议将[b]播放器软件内音量保持在 100%[/b]，统一使用 Windows 系统总音量或声卡/耳机旋钮控制听感大小，以获得准确的响度与结像幅度。

[h2]📜 开源协议与版权声明 (AGPL-3.0-only)[/h2]
[list]
[*][b]本项目完整开源源码 & 可选微引擎下载[/b]：[url=https://github.com/NiTianlehaizi/immersive-audio-hud-wallpaper]https://github.com/NiTianlehaizi/immersive-audio-hud-wallpaper[/url]
[*][b]原作者与 UI 设计致谢[/b]：本壁纸的[b]整体 UI 视觉设计、排版与核心遥测算法[/b]均源自原作者 [url=https://github.com/NereaFantasia/foo-webview-default-theme]NereaFantasia/foo-webview-default-theme[/url]（Copyright © NereaFantasia），本项目为非官方 Wallpaper Engine 移植适配版，同样严格遵循 [b]GNU AGPL-3.0-only[/b] 协议开源。
[/list]
```

---

## English Description (BBCode)

```bbcode
[h1]Paper Hi-Fi Audio Visualizer · 3D Spectrum / Vectorscope / Lyrics — v1.0.0[/h1]

An unofficial [b]Steam Wallpaper Engine (Web)[/b] port of the Paper Immersive View. The [b]entire UI visual design, Paper drafting-sheet layout, 3D SDF terrain aesthetic, CRT vectorscope, and core telemetry visuals[/b] originate from [url=https://github.com/NereaFantasia/foo-webview-default-theme]NereaFantasia/foo-webview-default-theme[/url] (Copyright © NereaFantasia).
100% pure Web Wallpaper (zero bundled executables or scripts) — works out of the box with any Windows media player!

[h2]✨ Key Features[/h2]
[list]
[*][b]Plug & Play for All Players[/b]: Works with Spotify, Apple Music, foobar2000, NetEase, browsers, etc. via Wallpaper Engine native audio & media integration, with automatic synced lyrics and metadata enrichment.
[*][b]WebGL2 3-Pass SDF Background 3D Terrain[/b]: Toggleable anti-aliased 3D spectrum ridges.
[*][b]CRT Phosphor Stereo Vectorscope[/b]: Polar reticle, beam-velocity weighted phosphor traces, Correlation, Stereo Width, and L/R Balance.
[*][b]Rich Customization (Persists Across Reboots)[/b]: Switch between [b]Circular Spinning Disc / Square Cover[/b], Dark/Light Paper themes, Material HCT dynamic cover palette, 5 waveform modes, Minimal Cover mode, custom local fonts ([code]C:\Windows\Fonts[/code]) & font scaling.
[/list]

[h2]🔧 Optional Enhancements (Not Required)[/h2]
[list]
[*][b]① All Players (Recommended): 82 KB Open-Source Native C Micro-Engine ([url=https://github.com/NiTianlehaizi/immersive-audio-hud-wallpaper/releases]GitHub Releases[/url])[/b] — Zero-Python companion unlocking 60 FPS WASAPI Loopback DSP (8192/32768-FFT spectrum, 3D terrain, 1440-pt true stereo PCM vectorscope, BS.1770 LUFS), global media keys/hotkeys, and native Windows Fonts picker for Spotify, Apple Music, NetEase, browsers, and foobar2000.
[*][b]② foobar2000 Extras ([url=https://github.com/hyperblast/beefweb]foo_beefweb[/url])[/b] — Additionally unlocks waveform seek, embedded lyrics, lossless file specs, automatic software-volume compensation, and (with the micro-engine) whole-track & .cue offline TT-DR / I-LUFS / DP-BPM / 640-bucket 3-band waveform.
[/list]

[h2]📜 License & Attribution (AGPL-3.0-only)[/h2]
[list]
[*][b]Full Corresponding Source Code & Releases[/b]: [url=https://github.com/NiTianlehaizi/immersive-audio-hud-wallpaper]https://github.com/NiTianlehaizi/immersive-audio-hud-wallpaper[/url]
[*][b]Original Author & UI Credit[/b]: The [b]entire UI visual design, layout, and core telemetry algorithms[/b] are created by [url=https://github.com/NereaFantasia/foo-webview-default-theme]NereaFantasia/foo-webview-default-theme[/url] (Copyright © NereaFantasia). This project is an unofficial Wallpaper Engine port licensed under [b]GNU AGPL-3.0-only[/b].
[/list]
```
