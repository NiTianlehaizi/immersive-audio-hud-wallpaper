# 将壁纸转换为 Wallpaper Engine 场景（Scene）格式的可行性评估

> 评估基线：`Immersive Audio Telemetry HUD (Paper)` **v4.1**（基于 `foo-webview-default-theme` v0.4.0 移植）  
> 参考官方文档：`docs.wallpaperengine.io`（Wallpaper Engine 2.7 SceneScript、`IEngine`、`usershortcut`、Custom Shaders、Media Integration）

---

## 1. 核心结论（TL;DR）

| 评估维度 | 结论 |
| --- | --- |
| **1:1 完整移植为 Scene 格式** | ❌ **技术上不可行**。SceneScript 沙箱无网络请求、无 WebSocket、无本地文件/像素读取、无 Canvas 2D 矢量绘图，且音频仅提供 64 段无相位频谱，至少 **60% 以上核心功能会永久丧失或严重退化**。 |
| **精简视觉版（Paper Lite Scene）** | 🟡 **部分可行，但工程性价比低**。需用 WE 专有 HLSL/GLSL 方言与 `effect.json` 从零重写地形与频谱着色器，砍掉歌词、结像示波、波形、元数据补全与桥接，开发量约 2–4 周。 |
| **是否能“免桥接原生控制播放”** | 🟠 **半真半假（需特别注意）**。WE 2.7 的 `engine.openUserShortcut` **并不是原生系统媒体控制 API**；它只允许触发**用户自己在 WE 右侧栏手动绑定的本地命令/程序**（例如 `foobar2000.exe /playpause`），作者无法预填，且不支持拖动进度（Seek）。 |
| **Scene 唯一显著收益** | 🟢 **资源占用更低**：省去独立的 CEF（Chromium）子进程，常驻内存可由约 `120–250 MB` 降至 `30–80 MB`，且理论上可导出至 Android 移动端。 |

**综合建议：强烈建议保留当前 Web 壁纸（`type: "web"`）作为主线方案**，不建议转为 Scene 格式。

---

## 2. 关键误区澄清：WE 2.7“控件/快捷方式”在 Scene 中到底能做什么？

查阅官方文档（`IEngine` 与 `User Shortcut Property`），Wallpaper Engine 2.7 对 Scene 的媒体与交互能力边界非常明确：

1. **媒体集成在 Scene 中依然严格只读**  
   SceneScript 的 `mediaPlaybackChanged`、`mediaPropertiesChanged`、`mediaThumbnailChanged`、`mediaTimelineChanged` 与 Web 版的 `wallpaperRegisterMedia*Listener` 底层完全一致，均来自 Windows SMTC，**没有任何 `playPause()`、`nextTrack()`、`sendMediaKey()` 或 `seek()` 接口**。
2. **`engine.openUserShortcut(propName)` 的真实机制**  
   - 仅限 Scene 壁纸在点击事件中调用（Web 壁纸不可用）。
   - 出于安全限制，**壁纸作者无法硬编码或预设要执行的命令**；用户必须在 Wallpaper Engine 右侧属性栏里，手动为“播放/暂停”“上一曲”“下一曲”三个 `usershortcut` 属性逐一选择本地程序或命令行：
     - 若仅控制 foobar2000，可手动绑定：`foobar2000.exe /playpause`、`foobar2000.exe /prev`、`foobar2000.exe /next`（无黑窗，体验较好，但不支持其他播放器）。
     - 若要控制任意播放器，仍需用户自己绑定外部发送媒体键的小工具（如 `nircmd.exe sendkeypress 0xB3` 或自写 `.vbs`），本质上是用“单次拉起进程”替代了“常驻桥接”，且每次点击可能伴随短暂进程创建开销。
   - **无法实现进度条拖动 Seek**，也无法在壁纸内弹出可视化快捷键配置面板。

---

## 3. 逐模块可行性对比矩阵（Web v4.1 vs Scene）

| 功能模块 | Web 版现状（v4.1） | 转为 Scene 的可行性 | 具体技术制约与退化表现 |
| --- | --- | --- | --- |
| **WebGL2 三通道 SDF 3D 地形**（120×384） | 完整移植原版 GLSL 300 ES 3-Pass 管线 | 🟡 **高成本重写** | WE 自定义 Shader 最多 8 个纹理槽（`g_Texture0..7`），不支持 WebGL2 `instanced` 绘制；需改写为多 Pass Ping-Pong Render Target + 全屏片元求值，且输入源锁死为 `g_AudioSpectrum64`（无法接入 32768 FFT）。 |
| **声像矢量示波器（结像）** | 190ms CRT 荧光余辉 + 束速反比 720 点丝絮 + 极坐标盘 | 🔴 **几乎不可行** | SceneScript **无时域 PCM 采样**（仅 16/32/64 段无相位频谱），且**无 Canvas 2D / `Path2D`**；在片元着色器中逐像素计算数千条微细丝絮线段性能灾难，只能降级为粗糙几何/粒子近似，无法还原原版 CRT 丝絮云团。 |
| **200 柱混合对数频谱 + 峰值点** | 20Hz–20kHz 混合轴 + Peak Hold | 🟡 **中等成本可做** | 可在片元着色器中基于 64 段频谱插值绘制，但 Peak Hold 需额外 Ping-Pong 纹理缓冲，分辨率受限于 64 段输入。 |
| **封面圆形旋转 + 外围零闪动刻度环** | GPU 旋转 + 无缝虚线矩阵旋转 | 🟢 **完全可行** | Scene 原生支持将图层绑定 `albumcover` 纹理并用遮罩裁切为圆形旋转，外环可拆成静态透明贴图旋转，实现轻松且极流畅。 |
| **封面动态 HCT 取色与柔化底晕** | Material Color Utilities `QuantizerCelebi` + HCT | 🟡 **精度降级** | SceneScript **不能读取封面像素**，无法运行 HCT 量化；只能改用 `MediaThumbnailEvent` 返回的 `primary/secondary/tertiaryColor`，部分封面对比度与色彩和谐度不如原版 HCT。 |
| **在线同步歌词（网易云 / LRCLIB）** | 原生零桥接自动拉取并逐行滚动 | ❌ **完全不可行** | SceneScript **彻底禁止网络请求**（无 `fetch` / `XHR` / `WebSocket`），歌词功能将 **100% 消失**。 |
| **在线元数据补全（`Date / Track / Label`）** | iTunes + MusicBrainz 自动补全 SMTC 缺失字段 | ❌ **完全不可行** | 同上，无网络能力；SMTC 缺失年份、音轨号、厂牌时只能永久显示 `—`。 |
| **本地桥接（foobar2000 + WASAPI + FFmpeg）** | 96kHz `32768` FFT、整曲三频波形、DR、I-LUFS、音频规格、`disc.png` 优先 | ❌ **完全不可行** | SceneScript 无 `WebSocket`、无 HTTP 客户端、无本地文件系统读取，无法与任何本地桥接服务通信。 |
| **三频波形进度条 + 点击 Seek** | 固定时间轴 320 槽位 / 整曲三频波形 + 5 样式切换 | 🔴 **严重降级** | 无整曲解码与矢量画布，只能退化为极简纯色进度条，且无法 Seek。 |
| **工程图纸 HUD 排版 + 响应式缩放** | CSS `--u` 高分屏原生坐标系 + 清晰字体渲染 | 🔴 **极高维护成本** | Scene 无 HTML/CSS 布局引擎，须手动管理数十上百个 `ITextLayer` 与精灵坐标；中英混排、长歌名省略、多分辨率适配、精简模式切换非常脆弱。 |
| **桌面播控按钮（播放/切歌）** | 桥接 `foo_cad_plus` IPC / `SendInput` 组合键 | 🟡 **有条件可行** | 仅能通过 `usershortcut` 由用户手动绑定 `foobar2000.exe /playpause` 等本地命令；换播放器需重新绑定，无法在壁纸内直接配置快捷键。 |
| **内存与进程占用** | CEF 独立进程（约 120–250 MB） | 🟢 **显著占优** | 直跑 WE 原生 DX11 渲染管线（约 30–80 MB），且支持移动版导出。 |

---

## 4. 三条演进路线决策建议

### 路线 A：保持 Web 壁纸为主线（✅ 强烈推荐）
- **适用人群**：追求与 `foo-webview-default-theme` 视觉 1:1 还原、需要在线同步歌词与元数据补全、或偶尔希望接入 foobar2000 母带级遥测的用户。
- **当前优势**：
  - **纯原生模式（不开桥接）**已具备完整的 WebGL2 SDF 地形、CRT 丝絮结像、圆形旋转封面、HCT 取色、60Hz 地形与固定时间轴波形、在线歌词与 `Date/Track/Label` 自动补全；
  - 唯一缺失仅为“点击壁纸按钮发系统按键”（受 CEF 沙箱限制）。

### 路线 B：新建独立的“Paper Lite（Scene 精简版）”分支（仅特定诉求时考虑）
- **适用场景**：**极度在意省下 ~150MB 内存**，或**只用 foobar2000 且执意不跑任何常驻后台进程、愿意手动在 WE 属性栏绑定 3 条 `foobar2000.exe /playpause /prev /next` 快捷方式**。
- **需要接受的永久阉割**：无在线歌词、无 `Date/Track/Label` 自动补全、无真实 CRT 结像丝絮、无三频波形/DR/LUFS/音频规格、无 `disc.png` 优先检索、无壁纸内设置面板。
- **预估工作量**：独立工程（与现 React/TypeScript 代码几乎零复用），包含 Scene 工程搭建、多 Pass 地形/频谱 HLSL 重写与 `ITextLayer` 坐标装配，约需全新重做。

### 路线 C：Web 壁纸 + 极简“零 DSP 纯播控微代理”（折中解，最贴合“讨厌重桥接但想点按切歌”）
- **思路**：保留当前 100% 完整的 Web 壁纸，不启动 Python + WASAPI + FFmpeg 重桥接，而是将播控剥离为一个 **单文件极简托盘/无窗小程序**（仅监听本机 `POST /api/control`，调用 Win32 `SendInput` 或 `foobar2000.exe /playpause`，内存 `< 5 MB`、空闲 `0% CPU`）。
- **收益**：既完全保留 WebGL2 地形、CRT 结像、在线歌词与自动元数据补全，又摆脱了重型 Python 虚拟环境与音频采集桥接。

---

## 5. 实机工坊案例拆包验证：工坊 `2974757317`（Hope麻匪音乐卡片场景壁纸）

为验证上述评估，已对本机已订阅的典型音乐类 Scene 壁纸 `431960\2974757317` 的 `scene.pkg`（53 个图层对象 + 全部 SceneScript 与 Shader）进行只读拆包核验，结果与本文第 3 节完全吻合：

| 检查项 | 工坊 `2974757317` 实测实现 | 说明 |
| --- | --- | --- |
| **封面 / 旋转头像 / 歌名 / 歌手** | ✅ 完整支持（`mediaPropertiesChanged` 仅读 `title` / `artist`，`mediaThumbnailChanged` 读 `primaryColor` / `secondaryColor`） | 这部分正是 Scene 最擅长的能力（对应路线 B）。 |
| **频谱可视化** | ⚠️ 仅使用 `Simple_Audio_Bars.frag`（`g_AudioSpectrum64Left/Right` 64 段单层平面频谱条） | 无 120×384 3D 距离场梯田地形，无 Peak Hold。 |
| **点击交互按钮** | ⚠️ `cursorClick` 仅切换壁纸内部图层（暗色遮罩 `shared.b`、黑客粒子 `shared.c`、底部滑动视觉条） | **`openUserShortcut` 出现次数 = 0**，**完全没有播放/暂停/切歌控制功能**。 |
| **进度条 / 波形 / 结像 / 歌词 / 元数据补全 / 桥接** | ❌ 全部为 **0**（`mediaTimelineChanged = 0`、`fetch/WebSocket = 0`、无示波器、无歌词、无 DR/LUFS） | 正好印证 Scene 沙箱无法承载遥测 HUD 的深度数据与联网能力。 |

