/**
 * SPDX-License-Identifier: AGPL-3.0-only
 * Adapted from NereaFantasia/foo-webview-default-theme v0.4.0 (AGPL-3.0-only).
 * Modified 2026-12 for Steam Wallpaper Engine Web Wallpaper runtime.
 *
 * Verbatim port of foo-webview-default-theme v0.4.0 WebGL2 3-Pass SDF Terrain Renderer
 * (`terrainWorker-DVAA93QA.js` -> `M(gl, canvas)`):
 *   - Pass 1: Evaluate 384-point 4x-subdivided quadratic Bézier curves into R32F height texture
 *   - Pass 2: 7-step GPU log2 parallel prefix-min to build per-row 1D occlusion `uSkyline`
 *   - Pass 3: Instanced screen-space quads with analytical box-filtered 1-physical-pixel SDF coverage
 *             (`coverageAt`) + intra-row rival-segment deduplication (`outranked`), eliminating 2D
 *             joint overdraw and diagonal aliasing completely.
 */

export interface TerrainHistoryBuffer {
  rows: number;
  bands: number;
  head: number;
  count: number;
  version: number;
  data: Float32Array;
}

export interface TerrainDrawParams {
  width: number;
  height: number;
  horizon: number;
  farWidth: number;
  amplitude: number;
  alphaNear: number;
  alphaFar: number;
  pixelRatio: number;
  offset: number;
  curve: boolean;
  lineRgba: [number, number, number, number];
}

export interface WebGLTerrainRenderer {
  readonly kind: "webgl2";
  resize(width: number, height: number, pixelRatio: number): void;
  draw(history: TerrainHistoryBuffer, params: TerrainDrawParams): boolean;
  dispose(): void;
}

const GLSL_SHARED_GEOMETRY = `
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uHistory;
uniform sampler2D uSkyline;
uniform int uRows;
uniform int uPoints;
uniform int uHead;
uniform int uDrawn;
uniform int uCurve;
uniform float uOffset;
uniform vec2 uSize;
uniform float uHorizon;
uniform float uFarWidth;
uniform float uAmplitude;
uniform float uAlphaNear;
uniform float uAlphaFar;

const float OPEN = 1e9;
const float OCCLUSION_MARGIN = 0.01;

struct Row {
  float baseline;
  float left;
  float right;
  float step;
  float amplitude;
  float alpha;
  bool live;
};

Row rowAt(int k) {
  float position = float(k) + uOffset;
  float last = max(1.0, float(uRows - 1));
  float near = max(0.0, 1.0 - position / last);
  float width = uSize.x * (uFarWidth + (1.0 - uFarWidth) * near);
  Row r;
  r.baseline = uHorizon + (uSize.y - uHorizon) * near * near;
  r.left = (uSize.x - width) * 0.5;
  r.right = r.left + width;
  r.step = width / float(uPoints - 1);
  r.amplitude = uAmplitude * uSize.y * (0.5 + 0.5 * near);
  r.alpha = uAlphaFar + (uAlphaNear - uAlphaFar) * near;
  r.live = k < uDrawn && position <= float(uRows - 1);
  return r;
}

vec2 pointAt(Row r, int k, int j) {
  float value = texelFetch(uHistory, ivec2(j, (uHead + k) % uRows), 0).r;
  return vec2(r.left + float(j) * r.step, r.baseline - r.amplitude * value);
}

bool curved() {
  return uCurve == 1 && uPoints > 2;
}

int vertexCount() {
  return curved() ? 4 * (uPoints - 2) + 2 : uPoints;
}

vec2 vertexAt(Row r, int k, int v) {
  if (!curved()) return pointAt(r, k, v);
  if (v <= 0) return pointAt(r, k, 0);
  if (v >= vertexCount() - 1) return pointAt(r, k, uPoints - 1);
  int i = (v - 1) / 4 + 1;
  float t = float((v - 1) % 4 + 1) / 4.0;
  vec2 control = pointAt(r, k, i);
  vec2 before = pointAt(r, k, i - 1);
  vec2 start = i == 1 ? before : (before + control) * 0.5;
  vec2 end = (control + pointAt(r, k, i + 1)) * 0.5;
  float a = (1.0 - t) * (1.0 - t);
  float b = 2.0 * (1.0 - t) * t;
  float c = t * t;
  return a * start + b * control + c * end;
}

void locate(float u, out int v0, out float f) {
  float last = float(uPoints - 1);
  if (!curved()) {
    v0 = int(clamp(floor(u), 0.0, last - 1.0));
    f = u - float(v0);
  } else if (u <= 1.5) {
    float t = 2.0 - sqrt(max(0.0, 4.0 - 2.0 * u));
    v0 = int(clamp(floor(t * 4.0), 0.0, 3.0));
    float t0 = float(v0) / 4.0;
    float t1 = float(v0 + 1) / 4.0;
    float u0 = 2.0 * t0 - 0.5 * t0 * t0;
    float u1 = 2.0 * t1 - 0.5 * t1 * t1;
    f = (u - u0) / (u1 - u0);
  } else if (u <= last - 0.5) {
    int i = int(clamp(floor(u + 0.5), 2.0, last - 1.0));
    float t = (u - (float(i) - 0.5)) * 4.0;
    int sub = int(clamp(floor(t), 0.0, 3.0));
    v0 = (i - 1) * 4 + sub;
    f = t - float(sub);
  } else {
    v0 = vertexCount() - 2;
    f = (u - (last - 0.5)) / 0.5;
  }
}

float lineYAt(Row r, int k, float x) {
  float u = (x - r.left) / r.step;
  if (u < 0.0 || u > float(uPoints - 1)) return OPEN;
  int v0;
  float f;
  locate(u, v0, f);
  return mix(vertexAt(r, k, v0).y, vertexAt(r, k, v0 + 1).y, clamp(f, 0.0, 1.0));
}

float skyAt(int k, float x) {
  int last = textureSize(uSkyline, 0).x - 2;
  int column = int(clamp(floor(x), 0.0, float(last)));
  float fraction = clamp(x - float(column), 0.0, 1.0);
  float left = texelFetch(uSkyline, ivec2(column, k), 0).r;
  float right = texelFetch(uSkyline, ivec2(column + 1, k), 0).r;
  return mix(left, right, fraction);
}
`;

const VS_FULLSCREEN = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const FS_HEIGHT_INIT = `#version 300 es
${GLSL_SHARED_GEOMETRY}
out float outHeight;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float y = OPEN;
  if (p.y >= 1) {
    Row r = rowAt(p.y - 1);
    if (r.live) y = lineYAt(r, p.y - 1, float(p.x));
  }
  outHeight = y;
}
`;

const FS_SKYLINE_SCAN = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uPrevious;
uniform int uStride;
out float outHeight;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float y = texelFetch(uPrevious, p, 0).r;
  if (p.y >= uStride) y = min(y, texelFetch(uPrevious, ivec2(p.x, p.y - uStride), 0).r);
  outHeight = y;
}
`;

const GLSL_SDF_COVERAGE = `
uniform float uPixelRatio;
uniform vec2 uCanvas;

const float REACH = 1.0;

struct Segment {
  vec2 a;
  vec2 b;
  bool buttStart;
  bool buttEnd;
  bool present;
};

Segment segmentAt(Row r, int k, int s) {
  int count = vertexCount();
  Segment segment;
  segment.present = true;
  segment.buttStart = true;
  segment.buttEnd = true;
  if (s < count - 1) {
    segment.a = vertexAt(r, k, s);
    segment.b = vertexAt(r, k, s + 1);
    segment.buttStart = s == 0;
    segment.buttEnd = s == count - 2;
  } else if (s == count - 1) {
    segment.a = vec2(r.left, pointAt(r, k, 0).y);
    segment.b = vec2(r.left, r.baseline);
    segment.present = segment.b.y > segment.a.y;
  } else if (s == count) {
    segment.a = vec2(r.right, pointAt(r, k, uPoints - 1).y);
    segment.b = vec2(r.right, r.baseline);
    segment.present = segment.b.y > segment.a.y;
  } else {
    segment.a = vec2(r.left, r.baseline);
    segment.b = vec2(r.right, r.baseline);
  }
  return segment;
}

float coverageAt(Row r, int k, int s, vec2 p) {
  Segment segment = segmentAt(r, k, s);
  if (!segment.present) return 0.0;
  vec2 a = segment.a * uPixelRatio;
  vec2 b = segment.b * uPixelRatio;
  float len = length(b - a);
  if (len <= 1e-5) return 0.0;
  vec2 dir = (b - a) / len;
  vec2 rel = p - a;
  float t = dot(rel, dir);
  float side = abs(dot(rel, vec2(-dir.y, dir.x)));
  float d = side;
  float along = 1.0;
  if (segment.buttStart) along *= clamp(0.5 + t, 0.0, 1.0);
  else if (t < 0.0) d = length(vec2(t, side));
  if (segment.buttEnd) along *= clamp(0.5 + len - t, 0.0, 1.0);
  else if (t > len) d = length(vec2(t - len, side));
  float hairline = max(abs(dir.x), abs(dir.y));
  float coverage = clamp(REACH - d, 0.0, 1.0) * along * hairline;
  if (coverage <= 0.0) return 0.0;
  vec2 nearest = (a + dir * clamp(t, 0.0, len)) / uPixelRatio;
  return skyAt(k, nearest.x) - nearest.y > 0.0 ? coverage : 0.0;
}
`;

const VS_SEGMENT_QUAD = `#version 300 es
${GLSL_SHARED_GEOMETRY}
${GLSL_SDF_COVERAGE}
uniform int uSegments;
in vec2 corner;
flat out int vRow;
flat out int vSegment;

bool hidden(int k, float x0, float x1, float top) {
  int last = textureSize(uSkyline, 0).x - 2;
  int first = int(clamp(floor(x0 - OCCLUSION_MARGIN), 0.0, float(last)));
  int stop = int(clamp(floor(x1 + OCCLUSION_MARGIN), 0.0, float(last))) + 1;
  if (stop - first > 8) return false;
  float lowest = -OPEN;
  for (int column = first; column <= stop; column++) {
    lowest = max(lowest, texelFetch(uSkyline, ivec2(column, k), 0).r);
  }
  return lowest <= top - OCCLUSION_MARGIN;
}

void main() {
  int k = gl_InstanceID / uSegments;
  int s = gl_InstanceID - k * uSegments;
  Row r = rowAt(k);
  Segment segment = segmentAt(r, k, s);
  bool skip = !r.live || !segment.present;
  if (!skip && s < vertexCount() - 1) {
    skip = hidden(k, segment.a.x, segment.b.x, min(segment.a.y, segment.b.y));
  }
  if (skip) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 a = segment.a * uPixelRatio;
  vec2 b = segment.b * uPixelRatio;
  float segLen = length(b - a);
  if (segLen <= 1e-5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 dir = (b - a) / segLen;
  vec2 n = vec2(-dir.y, dir.x);
  vec2 end = corner.x > 0.5 ? b + dir * REACH : a - dir * REACH;
  vec2 position = end + n * corner.y * REACH;
  vRow = k;
  vSegment = s;
  vec2 clip = position / uCanvas * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}
`;

const FS_SEGMENT_QUAD = `#version 300 es
${GLSL_SHARED_GEOMETRY}
${GLSL_SDF_COVERAGE}
uniform vec4 uColor;
flat in int vRow;
flat in int vSegment;
out vec4 outColor;

const int MAX_RIVALS = 16;

bool outranked(Row r, int k, int s, int j, float own, vec2 p) {
  if (j == s) return false;
  float other = coverageAt(r, k, j, p);
  return other > own || (other == own && j < s);
}

void main() {
  int k = vRow;
  int s = vSegment;
  Row r = rowAt(k);
  vec2 p = vec2(gl_FragCoord.x, uCanvas.y - gl_FragCoord.y);
  float own = coverageAt(r, k, s, p);
  if (own <= 0.0) discard;
  vec2 c = p / uPixelRatio;
  float reach = REACH / uPixelRatio;
  int first;
  int last;
  float unused;
  locate((c.x - reach - r.left) / r.step, first, unused);
  locate((c.x + reach - r.left) / r.step, last, unused);
  for (int j = first; j <= last && j < first + MAX_RIVALS; j++) {
    if (outranked(r, k, s, j, own, p)) discard;
  }
  int count = vertexCount();
  if (abs(c.x - r.left) <= reach && outranked(r, k, s, count - 1, own, p)) discard;
  if (abs(c.x - r.right) <= reach && outranked(r, k, s, count, own, p)) discard;
  if (abs(c.y - r.baseline) <= reach && outranked(r, k, s, count + 1, own, p)) discard;
  float value = own * r.alpha * uColor.a;
  outColor = vec4(uColor.rgb * value, value);
}
`;

const QUAD_CORNERS = new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]);

interface CompiledProgram {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function linkProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): CompiledProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  if (!vs || !fs || !prog) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    if (prog) gl.deleteProgram(prog);
    return null;
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.detachShader(prog, vs);
  gl.detachShader(prog, fs);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  const count = Number(gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS));
  for (let i = 0; i < count; i++) {
    const info = gl.getActiveUniform(prog, i);
    if (info) {
      uniforms[info.name] = gl.getUniformLocation(prog, info.name);
    }
  }
  return { program: prog, uniforms };
}

function createNearestTex(gl: WebGL2RenderingContext): WebGLTexture | null {
  const tex = gl.createTexture();
  if (!tex) return null;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

export function createWebGL2TerrainRenderer(canvas: HTMLCanvasElement): WebGLTerrainRenderer | null {
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    });
  } catch {
    return null;
  }
  if (!gl || !gl.getExtension("EXT_color_buffer_float")) {
    return null;
  }

  const progInit = linkProgram(gl, VS_FULLSCREEN, FS_HEIGHT_INIT);
  const progScan = linkProgram(gl, VS_FULLSCREEN, FS_SKYLINE_SCAN);
  const progDraw = linkProgram(gl, VS_SEGMENT_QUAD, FS_SEGMENT_QUAD);
  const texHistory = createNearestTex(gl);
  const texSky0 = createNearestTex(gl);
  const texSky1 = createNearestTex(gl);
  const fbo0 = gl.createFramebuffer();
  const fbo1 = gl.createFramebuffer();
  const vbo = gl.createBuffer();
  const vaoQuad = gl.createVertexArray();
  const vaoFullscreen = gl.createVertexArray();
  const cornerLoc = progDraw ? gl.getAttribLocation(progDraw.program, "corner") : -1;

  let disposed = false;

  const cleanup = () => {
    if (disposed || !gl) return;
    disposed = true;
    gl.deleteTexture(texHistory);
    gl.deleteTexture(texSky0);
    gl.deleteTexture(texSky1);
    gl.deleteFramebuffer(fbo0);
    gl.deleteFramebuffer(fbo1);
    gl.deleteBuffer(vbo);
    gl.deleteVertexArray(vaoQuad);
    gl.deleteVertexArray(vaoFullscreen);
    if (progInit) gl.deleteProgram(progInit.program);
    if (progScan) gl.deleteProgram(progScan.program);
    if (progDraw) gl.deleteProgram(progDraw.program);
  };

  if (
    !progInit ||
    !progScan ||
    !progDraw ||
    !texHistory ||
    !texSky0 ||
    !texSky1 ||
    !fbo0 ||
    !fbo1 ||
    !vbo ||
    !vaoQuad ||
    !vaoFullscreen ||
    cornerLoc < 0
  ) {
    cleanup();
    return null;
  }

  const skyTex = [texSky0, texSky1];
  const skyFbo = [fbo0, fbo1];

  gl.bindVertexArray(vaoQuad);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, QUAD_CORNERS, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(cornerLoc);
  gl.vertexAttribPointer(cornerLoc, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);

  let uploadedVer = -1;
  let uploadedRows = 0;
  let uploadedBands = 0;
  let skyCols = 0;
  let skyRows = 0;

  const syncHistoryTexture = (h: TerrainHistoryBuffer) => {
    if (!gl) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texHistory);
    if (uploadedVer === h.version && uploadedRows === h.rows && uploadedBands === h.bands) {
      return;
    }
    if (uploadedRows === h.rows && uploadedBands === h.bands) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, h.bands, h.rows, gl.RED, gl.FLOAT, h.data);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, h.bands, h.rows, 0, gl.RED, gl.FLOAT, h.data);
    }
    uploadedVer = h.version;
    uploadedRows = h.rows;
    uploadedBands = h.bands;
  };

  const ensureSkylineFbos = (cols: number, rows: number) => {
    if (!gl || (skyCols === cols && skyRows === rows)) return;
    gl.activeTexture(gl.TEXTURE1);
    for (let i = 0; i < 2; i++) {
      gl.bindTexture(gl.TEXTURE_2D, skyTex[i]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, cols, rows, 0, gl.RED, gl.FLOAT, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, skyFbo[i]);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, skyTex[i], 0);
    }
    skyCols = cols;
    skyRows = rows;
  };

  return {
    kind: "webgl2",
    resize(width: number, height: number, pixelRatio: number) {
      canvas.width = Math.max(1, Math.round(width * pixelRatio));
      canvas.height = Math.max(1, Math.round(height * pixelRatio));
    },
    draw(history: TerrainHistoryBuffer, p: TerrainDrawParams): boolean {
      if (disposed || !gl || gl.isContextLost()) return false;

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (history.count === 0) return true;

      syncHistoryTexture(history);

      const rows = history.rows;
      const points = Math.max(2, history.bands);
      const cols = Math.max(2, Math.ceil(p.width) + 2);
      ensureSkylineFbos(cols, rows);

      const curved = p.curve && points > 2;
      const segments = (curved ? 4 * (points - 2) + 2 : points) - 1 + 3;
      const drawn = Math.min(rows, history.count);

      const setCommonUniforms = (u: Record<string, WebGLUniformLocation | null>) => {
        if (!gl) return;
        gl.uniform1i(u.uHistory ?? null, 0);
        gl.uniform1i(u.uSkyline ?? null, 1);
        gl.uniform1i(u.uRows ?? null, rows);
        gl.uniform1i(u.uPoints ?? null, points);
        gl.uniform1i(u.uHead ?? null, history.head);
        gl.uniform1i(u.uDrawn ?? null, drawn);
        gl.uniform1i(u.uCurve ?? null, curved ? 1 : 0);
        gl.uniform1f(u.uOffset ?? null, Math.min(1, Math.max(0, p.offset)));
        gl.uniform2f(u.uSize ?? null, p.width, p.height);
        gl.uniform1f(u.uHorizon ?? null, p.horizon);
        gl.uniform1f(u.uFarWidth ?? null, p.farWidth);
        gl.uniform1f(u.uAmplitude ?? null, p.amplitude);
        gl.uniform1f(u.uAlphaNear ?? null, p.alphaNear);
        gl.uniform1f(u.uAlphaFar ?? null, p.alphaFar);
      };

      // Pass 1: Evaluate curve heights per column & row
      gl.disable(gl.BLEND);
      gl.bindVertexArray(vaoFullscreen);
      gl.viewport(0, 0, cols, rows);
      gl.bindFramebuffer(gl.FRAMEBUFFER, skyFbo[0]);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, skyTex[1]);
      gl.useProgram(progInit.program);
      setCommonUniforms(progInit.uniforms);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Pass 2: Parallel prefix-min skyline across rows
      let ping = 0;
      gl.useProgram(progScan.program);
      gl.uniform1i(progScan.uniforms.uPrevious ?? null, 1);
      for (let stride = 1; stride < rows; stride *= 2) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, skyFbo[1 - ping]);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, skyTex[ping]);
        gl.uniform1i(progScan.uniforms.uStride ?? null, stride);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        ping = 1 - ping;
      }

      // Pass 3: Instanced SDF anti-aliased segment quads
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, skyTex[ping]);
      gl.enable(gl.BLEND);
      gl.bindVertexArray(vaoQuad);
      gl.useProgram(progDraw.program);
      setCommonUniforms(progDraw.uniforms);
      const [cr, cg, cb, ca] = p.lineRgba;
      gl.uniform1i(progDraw.uniforms.uSegments ?? null, segments);
      gl.uniform1f(progDraw.uniforms.uPixelRatio ?? null, p.pixelRatio);
      gl.uniform2f(progDraw.uniforms.uCanvas ?? null, canvas.width, canvas.height);
      gl.uniform4f(progDraw.uniforms.uColor ?? null, cr, cg, cb, ca);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, drawn * segments);
      gl.bindVertexArray(null);
      return true;
    },
    dispose: cleanup,
  };
}
