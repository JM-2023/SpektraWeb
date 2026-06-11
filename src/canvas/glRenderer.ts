// glRenderer.ts — the canvas, in WebGL2 (the Mac's `Canvas/Renderer.swift`
// + `canvasFragment` and `layer2` in Shaders.metal, folded into one pass).
//
// The host hands over Display P3 RGBA16. The shader samples through the geometry
// map, grades in Display P3, and converts to the drawing buffer’s color space. The geometry map is `geometryMap` from the Metal
// shader, transliterated; `src/shared/geometry.ts::shaderMap` is the same
// function in TypeScript and `geometry.test.ts` pins it to the model's
// `sourcePoint`, so the canvas, the export and the navigator agree (trap 33).
//
// The same program renders the *output* (geometry + Layer 2, no viewport) to
// an offscreen target for the navigator and the histogram, so those surfaces
// show exactly the canvas's frame.

import gamutShader from './gamut.glsl?raw';
import type {GamutData} from './gamut';
import { lutShader } from '../lut/shader';
import type { TableAsset } from '../lut/cube';
import { type Adjustments, CURVE_TABLE_SIZE, SRGB_MID_GREY, curveTables, layer2Uniforms } from '@shared/adjustments';
import { type Geometry, type GeometryUniform, GEOMETRY_DEFAULT, uniform } from '@shared/geometry';

const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform highp usampler2DArray uImage;
uniform highp ivec2 uImageSize;
uniform highp int uTileColumns;
uniform bool uDisplayP3;
uniform sampler2D uOriginal;
uniform sampler2D uMark;
uniform bool uHasMark;
uniform sampler2D uCurves;
uniform bool uHasImage;
uniform bool uHasOriginal;

// viewport: output uv = (fragPx - offset) / size
uniform vec2 uViewport;      // device px
uniform vec2 uOffset;        // device px, top-left of the output
uniform vec2 uOutSize;       // device px of the output on screen
uniform bool uOffscreen;     // render the output itself (navigator, histogram)
uniform float uSurround;

// geometry (display) — GeometryUniform
uniform vec2 gCentre;
uniform vec2 gHalf;
uniform vec2 gCosSin;
uniform vec2 gPixelRatio;
uniform int gTurns;
uniform int gFlips;
uniform bool gActive;
uniform vec2 oCentre;
uniform vec2 oHalf;
uniform vec2 oCosSin;
uniform vec2 oPixelRatio;
uniform int oTurns;
uniform int oFlips;
uniform bool oActive;

// crop being edited: dim outside it
uniform bool uEditingCrop;
uniform vec2 cCentre;
uniform vec2 cHalf;
uniform vec2 cCosSin;

uniform int uCompare;        // 0 off, 1 split, 2 original only
uniform float uSplit;

// layer 2
uniform bool lEnabled;
uniform vec3 lWb;
uniform float lExposure;
uniform float lContrast;
uniform float lBrightness;
uniform float lSaturation;
uniform float lVibrance;
uniform bool lHslActive;
uniform vec3 lHslBands[8];
uniform bool lMixerActive;
uniform vec3 lMixerRows[3];
uniform float lHighlights;
uniform float lShadows;
uniform float lBlack;
uniform float lWhite;
uniform vec3 lCbMaster;
uniform vec3 lCbShadows;
uniform vec3 lCbMidtones;
uniform vec3 lCbHighlights;
uniform vec4 lCbLum;
uniform float lVignetteAmount;
uniform float lVignetteMid;
uniform float lMidGrey;
uniform bool lCurves;

${lutShader}

vec2 mapFrame(vec2 uv, bool gActive, int gFlips, int gTurns, vec2 gHalf, vec2 gCentre, vec2 gCosSin, vec2 gPixelRatio) {
  if (!gActive) return uv;
  vec2 u = uv;
  if ((gFlips & 1) != 0) u.x = 1.0 - u.x;
  if ((gFlips & 2) != 0) u.y = 1.0 - u.y;
  if (gTurns == 1) u = vec2(u.y, 1.0 - u.x);
  else if (gTurns == 2) u = vec2(1.0 - u.x, 1.0 - u.y);
  else if (gTurns == 3) u = vec2(1.0 - u.y, u.x);
  float px = (u.x - 0.5) * 2.0 * gHalf.x;
  float py = (u.y - 0.5) * 2.0 * gHalf.y * gPixelRatio.y;
  float rx = px * gCosSin.x - py * gCosSin.y;
  float ry = px * gCosSin.y + py * gCosSin.x;
  return vec2(gCentre.x + rx, gCentre.y + ry * gPixelRatio.x);
}

bool insideCrop(vec2 suv) {
  float dx = suv.x - cCentre.x;
  float dy = (suv.y - cCentre.y) * gPixelRatio.y;
  float lx =  dx * cCosSin.x + dy * cCosSin.y;
  float ly = -dx * cCosSin.y + dy * cCosSin.x;
  return abs(lx) <= cHalf.x && abs(ly) <= cHalf.y * gPixelRatio.y;
}

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

float tonePosition(float l, float m0) {
  float m = clamp(m0, 0.0, 1.0);
  if (m <= 0.0 || m >= 1.0) m = 0.5;
  return (l <= m) ? 0.5 * l / m : 0.5 + 0.5 * (l - m) / (1.0 - m);
}

float curve(float x, int row) {
  float n = ${CURVE_TABLE_SIZE}.0;
  float u = (clamp(x, 0.0, 1.0) * (n - 1.0) + 0.5) / n;
  return texture(uCurves, vec2(u, (float(row) + 0.5) / 5.0)).r;
}

vec3 gradeHsl(vec3 c) {
  float l = luma(c);
  vec3 d = c - l;
  vec2 p = vec2(d.r - 0.5 * (d.g + d.b), 0.8660254 * (d.g - d.b));
  float chroma = length(p);
  if (chroma < 1e-6) return c;
  float hue = degrees(atan(p.y, p.x));
  if (hue < 0.0) hue += 360.0;
  const float centres[9] = float[9](0.,30.,60.,120.,180.,240.,270.,300.,360.);
  int i = 0;
  while (i < 7 && hue >= centres[i + 1]) i++;
  float t = smoothstep(centres[i], centres[i+1], hue);
  vec3 band = mix(lHslBands[i], lHslBands[(i+1) % 8], t);
  float cs = cos(band.x), sn = sin(band.x);
  vec2 rotated = vec2(p.x * cs - p.y * sn, p.x * sn + p.y * cs) * max(1.0 + band.y, 0.0);
  float q = rotated.y / 0.8660254;
  float sum = -2.0 * 0.2126 * rotated.x - (0.7152 - 0.0722) * q;
  vec3 rgb = l + vec3(rotated.x + 0.5 * sum, 0.5 * (sum + q), 0.5 * (sum - q));
  return rgb * (1.0 + 0.5 * band.z * smoothstep(0.0, 0.2, chroma));
}

vec3 layer2(vec3 c, vec2 suv) {
  if (!lEnabled) return c;
  c *= lWb;
  if (lExposure != 1.0) c = pow(pow(max(c, 0.0), vec3(2.2)) * lExposure, vec3(1.0 / 2.2));
  if (lContrast != 0.0) { float k = 1.0 + lContrast * 1.2; c = (c - lMidGrey) * k + lMidGrey; }
  if (lBrightness != 0.0) c = pow(max(c, 0.0), vec3(1.0 / (1.0 + lBrightness * 0.8)));
  float l = tonePosition(luma(c), lMidGrey);
  if (lShadows != 0.0) { float w = (1.0 - l); w = w * w; c += lShadows * 0.25 * w * (1.0 - c); }
  if (lHighlights != 0.0) { float w = l * l; c += lHighlights * 0.25 * w * (lHighlights > 0.0 ? (1.0 - c) : c); }
  c = (c - lBlack) / max(1.0 - lBlack - lWhite, 0.05);
  l = luma(c);
  c = l + (c - l) * lSaturation;
  if (lVibrance != 0.0) {
    float mx = max(max(c.r, c.g), c.b), mn = min(min(c.r, c.g), c.b);
    float sat = mx > 1e-4 ? clamp((mx - mn) / mx, 0.0, 1.0) : 0.0;
    l = luma(c);
    c = l + (c - l) * max(1.0 + lVibrance * (1.0 - sat), 0.0);
  }
  if (lHslActive) c = gradeHsl(c);
  if (lMixerActive) c = vec3(dot(lMixerRows[0], c), dot(lMixerRows[1], c), dot(lMixerRows[2], c));
  if (lVibrance != 0.0 || lHslActive || lMixerActive) l = luma(c);
  float ls = clamp(tonePosition(l, lMidGrey), 0.0, 1.0);
  float wS = (1.0 - ls) * (1.0 - ls);
  float wH = ls * ls;
  float wM = max(1.0 - wS - wH, 0.0);
  c += lCbMaster + lCbShadows * wS + lCbMidtones * wM + lCbHighlights * wH;
  c *= 1.0 + lCbLum.x + lCbLum.y * wS + lCbLum.z * wM + lCbLum.w * wH;
  if (lCurves) {
    c = clamp(c, 0.0, 1.0);
    float ly = luma(c);
    float ly2 = curve(ly, 1);
    c *= (ly > 1e-4) ? (ly2 / ly) : 1.0;
    c = clamp(c, 0.0, 1.0);
    c = vec3(curve(c.r, 0), curve(c.g, 0), curve(c.b, 0));
    c = vec3(curve(c.r, 2), curve(c.g, 3), curve(c.b, 4));
  }
  if (lVignetteAmount != 0.0) {
    vec2 p = suv - 0.5;
    float d = length(p * 2.0);
    float fall = smoothstep(lVignetteMid * 1.2, 1.5, d);
    c *= 1.0 + lVignetteAmount * fall * 0.9;
  }
  if (lLutActive) c = applyLut(c);
  return clamp(c, 0.0, 1.0);
}

// An integer texture preserves all sixteen bits on WebGL 2, including devices
// without EXT_texture_norm16. Interpolation is performed in encoded P3.
vec3 printPixel(highp ivec2 pixel) {
  highp ivec2 tileSize = textureSize(uImage, 0).xy;
  highp ivec2 tile = pixel / tileSize;
  return vec3(texelFetch(uImage, ivec3(pixel % tileSize, tile.y * uTileColumns + tile.x), 0).rgb);
}
vec3 samplePrint(vec2 uv) {
  highp ivec2 size = uImageSize;
  vec2 p = clamp(uv * vec2(size) - 0.5, vec2(0.0), vec2(size - 1));
  highp ivec2 a = ivec2(floor(p)), b = min(a + 1, size - 1);
  vec2 w = fract(p);
  vec3 top = mix(printPixel(a), printPixel(ivec2(b.x,a.y)), w.x);
  vec3 bottom = mix(printPixel(ivec2(a.x,b.y)), printPixel(b), w.x);
  return mix(top,bottom,w.y) / 65535.0;
}
vec3 linearRGB(vec3 v) {
  return mix(v / 12.92, pow((v + 0.055) / 1.055, vec3(2.4)), greaterThan(v, vec3(0.04045)));
}
vec3 encodedRGB(vec3 v) {
  v = clamp(v, 0.0, 1.0);
  return mix(12.92 * v, 1.055 * pow(v, vec3(1.0 / 2.4)) - 0.055, greaterThan(v,vec3(0.0031308)));
}
${gamutShader}
vec3 p3ToScreen(vec3 v) {
  return encodedRGB(mat3(1.224940,-0.042057,-0.019638, -0.224940,1.042057,-0.078636, 0.,0.,1.098274) * linearRGB(v));
}
vec3 srgbToP3(vec3 v) {
  return encodedRGB(mat3(0.822462,0.033194,0.017083, 0.177538,0.966806,0.072397, 0.,0.,0.910520) * linearRGB(v));
}
void main() {
  vec2 ouv;
  if (uOffscreen) {
    ouv = vUv;
  } else {
    vec2 px = vUv * uViewport;
    ouv = (px - uOffset) / uOutSize;
    if (ouv.x < 0.0 || ouv.y < 0.0 || ouv.x > 1.0 || ouv.y > 1.0) {
      outColor = vec4(vec3(uSurround), 1.0);
      return;
    }
  }
  vec2 suv = mapFrame(ouv, gActive, gFlips, gTurns, gHalf, gCentre, gCosSin, gPixelRatio);
  if (suv.x < 0.0 || suv.y < 0.0 || suv.x > 1.0 || suv.y > 1.0) {
    outColor = vec4(vec3(uSurround), 1.0);
    return;
  }
  bool before = uCompare == 2 || (uCompare == 1 && ouv.x < uSplit);
  vec3 c;
  if (before && uHasOriginal) {
    c = texture(uOriginal, mapFrame(suv, oActive, oFlips, oTurns, oHalf, oCentre, oCosSin, oPixelRatio)).rgb;
    if (uDisplayP3) c = srgbToP3(c);
  } else if (uHasImage) {
    c = layer2(samplePrint(suv), suv);
    if (uHasMark) {
      vec4 mark = texture(uMark, ouv);
      c = mix(c, mark.rgb, mark.a);
    }

    if (uProofActive) {
      vec3 inTarget = uProofMatrix * linearRGB(c);
      vec3 proof = clamp(compressProof(inTarget), 0.0, 1.0);
      c = encodedRGB(inverse(uProofMatrix) * proof);
    }
    if (!uDisplayP3) c = p3ToScreen(c);
  } else {
    c = vec3(uSurround);
  }
  if (uEditingCrop && !insideCrop(suv)) c *= 0.4;
  outColor = vec4(c, 1.0);
}`;

export interface DrawState {
  /** Device px of the canvas. */
  viewport: { width: number; height: number };
  /** Device px: where the output's top-left is and how big it is on screen. */
  offset: { x: number; y: number };
  outSize: { width: number; height: number };
  /** The geometry used to map output → source (identity-crop while cropping). */
  display: Geometry;
  /** The crop being edited (dims outside), or null. */
  editingCrop: Geometry | null;
  originalCut?: Geometry;
  originalSize?: { width: number; height: number };
  /** The source's size in pixels (the native frame's; the texture may be smaller). */
  sourceSize: { width: number; height: number };
  adjustments: Adjustments;
  compare: 0 | 1 | 2;
  split: number;
  surround: number;
}

export class GLRenderer {
  readonly gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vertices: WebGLBuffer;
  private vao: WebGLVertexArrayObject;
  private loc = new Map<string, WebGLUniformLocation | null>();
  private image: WebGLTexture;
  private original: WebGLTexture;
  private mark: WebGLTexture;
  private hasMark = false;
  private gamut: GamutData | null = null;
  private proofTex: WebGLTexture;
  private curves: WebGLTexture;
  private lut: WebGLTexture;
  private lutKey = '';
  private hasImage = false;
  private imageSize = {width: 1, height: 1};
  private tileColumns = 1;
  private hasOriginal = false;
  private curvesKey = '';
  private fbo: WebGLFramebuffer | null = null;
  private fboTex: WebGLTexture | null = null;
  private fboSize = { width: 0, height: 0 };
  readonly maxTexture: number;

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: true }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 is not available in this webview');
    this.gl = gl;
    if ('drawingBufferColorSpace' in gl) gl.drawingBufferColorSpace = 'display-p3';
    this.maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.program = this.link();
    this.vertices = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertices);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const a = gl.getAttribLocation(this.program, 'aPos');
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    this.image = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.image);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA16UI, 1, 1, 1, 0, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, new Uint16Array(4));
    this.original = this.texture(gl.LINEAR);
    this.mark = this.texture(gl.LINEAR);
    this.curves = this.texture(gl.LINEAR);
    this.proofTex = this.texture(gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.R32F,1,1,0,gl.RED,gl.FLOAT,new Float32Array(1));
    this.lut = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, this.lut);
    gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.texImage3D(gl.TEXTURE_3D,0,gl.RGB32F,1,1,1,0,gl.RGB,gl.FLOAT,new Float32Array(3));
  }

  setGamut(data:GamutData|null) {
    if(this.gamut===data)return;
    this.gamut=data;
    if(!data)return;
    const gl=this.gl, t=data.setup;
    gl.useProgram(this.program);
    gl.uniform1fv(this.u('uProofK[0]'),t.k);
    gl.uniform1fv(this.u('uProofToXYZ[0]'),t.m_to_xyz);
    gl.uniform1fv(this.u('uProofFromXYZ[0]'),t.m_to_rgb);
    const m=t.matrix;
    gl.uniformMatrix3fv(this.u('uProofMatrix'),false,[m[0]!,m[3]!,m[6]!,m[1]!,m[4]!,m[7]!,m[2]!,m[5]!,m[8]!]);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D,this.proofTex);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.R32F,t.cmax_cols,t.cmax_rows,0,gl.RED,gl.FLOAT,data.table);
  }

  dispose() {
    const gl = this.gl;
    for (const texture of [this.image, this.original, this.mark, this.curves, this.lut, this.proofTex, this.fboTex]) gl.deleteTexture(texture);
    gl.deleteFramebuffer(this.fbo);
    gl.deleteBuffer(this.vertices);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }

  private link(): WebGLProgram {
    const gl = this.gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram()!;
    const stages = [sh(gl.VERTEX_SHADER, VERT), sh(gl.FRAGMENT_SHADER, FRAG)];
    for (const stage of stages) gl.attachShader(p, stage);
    gl.linkProgram(p);
    for (const stage of stages) { gl.detachShader(p, stage); gl.deleteShader(stage); }
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('program: ' + gl.getProgramInfoLog(p));
    return p;
  }

  private texture(filter: number): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  private u(name: string) {
    if (!this.loc.has(name)) this.loc.set(name, this.gl.getUniformLocation(this.program, name));
    return this.loc.get(name)!;
  }

  /** Upload rgba8 (top row first). A frame larger than the GPU allows is refused. */
  private upload(tex: WebGLTexture, img: { width: number; height: number; data: Uint8Array } | null): boolean {
    if (!img) return false;
    if (img.width > this.maxTexture || img.height > this.maxTexture) return false;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, img.width, img.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, img.data);
    return true;
  }

  setImage(img: { width: number; height: number; data: Uint8Array; geometryBaked?: boolean } | null) {
    this.hasImage = !!img;
    if (!img) return;
    const gl = this.gl;
    const data = img.data.byteOffset % 2 ? img.data.slice() : img.data;
    const words = new Uint16Array(data.buffer, data.byteOffset, data.byteLength / 2);
    this.imageSize = {width: img.width, height: img.height};
    const target = gl.TEXTURE_2D_ARRAY;
    gl.bindTexture(target, this.image);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const columns = Math.ceil(img.width / this.maxTexture), rows = Math.ceil(img.height / this.maxTexture);
    this.tileColumns = columns;
    const tileW = Math.ceil(img.width / columns), tileH = Math.ceil(img.height / rows);
    if (columns * rows === 1) {
      gl.texImage3D(target, 0, gl.RGBA16UI, tileW, tileH, 1, 0, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, words);
      return;
    }
    // Upload directly from the full-resolution row stride; the shader samples
    // adjoining slices across tile boundaries, including fractional zoom.
    gl.texImage3D(target, 0, gl.RGBA16UI, tileW, tileH, columns * rows, 0, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, null);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, img.width);
    try {
      for (let row=0; row<rows; row++) for (let col=0; col<columns; col++) {
        const x = col*tileW, y = row*tileH;
        gl.texSubImage3D(target, 0, 0, 0, row*columns+col, Math.min(tileW,img.width-x),
          Math.min(tileH,img.height-y), 1, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, words, (y*img.width+x)*4);
      }
    } finally { gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0); }
  }
  setOriginal(img: { width: number; height: number; data: Uint8Array } | null) {
    this.hasOriginal = this.upload(this.original, img);
  }

  setMark(img:ImageData|null) {
    this.hasMark = this.upload(this.mark,img && {width:img.width,height:img.height,data:new Uint8Array(img.data.buffer,img.data.byteOffset,img.data.byteLength)});
  }

  private setCurves(a: Adjustments) {
    const key = JSON.stringify(a.curves);
    if (key === this.curvesKey) return;
    this.curvesKey = key;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.curves);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, CURVE_TABLE_SIZE, 5, 0, gl.RED, gl.FLOAT, curveTables(a.curves));
  }

  private bindLUT(asset: TableAsset | undefined, intensity: number) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_3D,this.lut);
    gl.uniform1i(this.u('lLut'),3);
    gl.uniform1i(this.u('lLutActive'),asset ? 1 : 0);
    if (!asset) return;
    if (asset.id !== this.lutKey) {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
      gl.texImage3D(gl.TEXTURE_3D,0,gl.RGB32F,asset.size,asset.size,asset.size,0,gl.RGB,gl.FLOAT,asset.values);
      this.lutKey = asset.id;
    }
    gl.uniform1i(this.u('lLutSpace'),asset.encoding === 'displayP3' ? 0 : asset.encoding === 'srgb' ? 1 : 2);
    gl.uniform1f(this.u('lLutIntensity'),intensity / 100);
    gl.uniform3f(this.u('lDomainMin'),...asset.min);
    gl.uniform3f(this.u('lDomainMax'),...asset.max);
  }

  private setGeometry(prefix: 'g' | 'o', u: GeometryUniform) {
    const gl = this.gl;
    gl.uniform2f(this.u(prefix + 'Centre'), u.centre[0], u.centre[1]);
    gl.uniform2f(this.u(prefix + 'Half'), u.halfExtent[0], u.halfExtent[1]);
    gl.uniform2f(this.u(prefix + 'CosSin'), u.cosSin[0], u.cosSin[1]);
    gl.uniform2f(this.u(prefix + 'PixelRatio'), u.pixelRatio[0], u.pixelRatio[1]);
    gl.uniform1i(this.u(prefix + 'Turns'), u.quarterTurns);
    gl.uniform1i(this.u(prefix + 'Flips'), u.flips);
    gl.uniform1i(this.u(prefix + 'Active'), u.active ? 1 : 0);
  }

  private bind(s: DrawState, offscreen: boolean, p3 = false, proof = false) {
    const gl = this.gl;
    gl.useProgram(this.program);
    this.setCurves(s.adjustments);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.image);
    gl.uniform2i(this.u('uImageSize'), this.imageSize.width, this.imageSize.height);
    gl.uniform1i(this.u('uTileColumns'), this.tileColumns);
    gl.uniform1i(this.u('uImage'), 0);
    gl.uniform1i(this.u('uDisplayP3'), p3 || (!offscreen && gl.drawingBufferColorSpace === 'display-p3') ? 1 : 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.original);
    gl.uniform1i(this.u('uOriginal'), 1);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D,this.proofTex);
    gl.uniform1i(this.u('uProofCmax'),5);
    gl.uniform1i(this.u('uProofActive'),Number(!!this.gamut && (!offscreen || proof)));
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D,this.mark);
    gl.uniform1i(this.u('uMark'),4);
    gl.uniform1i(this.u('uHasMark'),Number(this.hasMark && !s.editingCrop));
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.curves);
    gl.uniform1i(this.u('uCurves'), 2);
    gl.uniform1i(this.u('uHasImage'), this.hasImage ? 1 : 0);
    gl.uniform1i(this.u('uHasOriginal'), this.hasOriginal ? 1 : 0);
    gl.uniform2f(this.u('uViewport'), s.viewport.width, s.viewport.height);
    gl.uniform2f(this.u('uOffset'), s.offset.x, s.offset.y);
    gl.uniform2f(this.u('uOutSize'), s.outSize.width, s.outSize.height);
    gl.uniform1i(this.u('uOffscreen'), offscreen ? 1 : 0);
    gl.uniform1f(this.u('uSurround'), s.surround);
    this.setGeometry('o', uniform(s.originalCut ?? GEOMETRY_DEFAULT, s.originalSize ?? s.sourceSize));
    this.setGeometry('g', uniform(s.display, s.sourceSize));
    const crop = s.editingCrop ? uniform(s.editingCrop, s.sourceSize) : uniform(GEOMETRY_DEFAULT, s.sourceSize);
    gl.uniform1i(this.u('uEditingCrop'), s.editingCrop && !offscreen ? 1 : 0);
    gl.uniform2f(this.u('cCentre'), crop.centre[0], crop.centre[1]);
    gl.uniform2f(this.u('cHalf'), crop.halfExtent[0], crop.halfExtent[1]);
    gl.uniform2f(this.u('cCosSin'), crop.cosSin[0], crop.cosSin[1]);
    gl.uniform1i(this.u('uCompare'), offscreen ? 0 : s.compare);
    gl.uniform1f(this.u('uSplit'), s.split);
    const l = layer2Uniforms(s.adjustments, SRGB_MID_GREY);
    this.bindLUT(l.lut,l.lutIntensity);
    gl.uniform1i(this.u('lEnabled'), l.enabled ? 1 : 0);
    gl.uniform3f(this.u('lWb'), ...l.wbGain);
    gl.uniform1f(this.u('lExposure'), l.exposureGain);
    gl.uniform1f(this.u('lContrast'), l.contrast);
    gl.uniform1f(this.u('lBrightness'), l.brightness);
    gl.uniform1f(this.u('lSaturation'), l.saturation);
    gl.uniform1f(this.u('lVibrance'), l.vibrance);
    gl.uniform1i(this.u('lHslActive'), Number(!!l.bands));
    if (l.bands) gl.uniform3fv(this.u('lHslBands[0]'), l.bands);
    gl.uniform1i(this.u('lMixerActive'), Number(!!l.mixer));
    if (l.mixer) gl.uniform3fv(this.u('lMixerRows[0]'), l.mixer);
    gl.uniform1f(this.u('lHighlights'), l.highlights);
    gl.uniform1f(this.u('lShadows'), l.shadows);
    gl.uniform1f(this.u('lBlack'), l.blackPoint);
    gl.uniform1f(this.u('lWhite'), l.whitePoint);
    gl.uniform3f(this.u('lCbMaster'), ...l.cbMaster);
    gl.uniform3f(this.u('lCbShadows'), ...l.cbShadows);
    gl.uniform3f(this.u('lCbMidtones'), ...l.cbMidtones);
    gl.uniform3f(this.u('lCbHighlights'), ...l.cbHighlights);
    gl.uniform4f(this.u('lCbLum'), ...l.cbLum);
    gl.uniform1f(this.u('lVignetteAmount'), l.vignetteAmount);
    gl.uniform1f(this.u('lVignetteMid'), l.vignetteMidpoint);
    gl.uniform1f(this.u('lMidGrey'), l.midGrey);
    gl.uniform1i(this.u('lCurves'), l.curvesActive ? 1 : 0);
  }

  draw(s: DrawState) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, s.viewport.width, s.viewport.height);
    this.bind(s, false);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  /**
   * The output (geometry + Layer 2, no viewport, no compare) at `width` ×
   * `height`, read back as rgba8 top row first: the navigator's and the
   * histogram's picture.
   */
  renderOutput(s: DrawState, width: number, height: number, p3 = false, proof = false): Uint8Array | null {
    if (!this.hasImage) return null;
    const gl = this.gl;
    if (!this.fbo || this.fboSize.width !== width || this.fboSize.height !== height) {
      if (this.fbo) gl.deleteFramebuffer(this.fbo);
      if (this.fboTex) gl.deleteTexture(this.fboTex);
      this.fboTex = this.texture(gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      this.fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.fboTex, 0);
      this.fboSize = { width, height };
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, width, height);
    this.bind({ ...s, viewport: { width, height } }, true, p3, proof);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    const out = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    // GL's rows are bottom-up; the vertex shader's uv is top-down, so row 0
    // of the framebuffer is the output's *bottom*. Flip into top-first.
    const row = width * 4;
    const flipped = new Uint8Array(out.length);
    for (let y = 0; y < height; y++) flipped.set(out.subarray((height - 1 - y) * row, (height - y) * row), y * row);
    return flipped;
  }
}
