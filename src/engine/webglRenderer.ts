import {
  clamp,
  createZeroLattice,
  evalBezier1D,
  evalBezierSurfaceOffset,
  lerp,
  smoothstep,
} from './bezierWarp';
import type { Live2DParams, PhysicsState, RigManifest, RigPart } from './types';

interface LoadedPart {
  part: RigPart;
  texture: WebGLTexture;
  vertexCount: number;
  indexCount: number;
  lineIndexCount: number;
  basePos: Float32Array; // x, y in canvas space
  uvs: Float32Array; // u, v
  deformedPos: Float32Array;
  vbo: WebGLBuffer;
  uvVbo: WebGLBuffer;
  ebo: WebGLBuffer;
  wireEbo: WebGLBuffer;
}

export interface ViewTransform {
  zoom: number;
  panX: number; // normalized [-1..1]
  panY: number; // normalized [-1..1]
}

const VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_uv;

uniform vec2 u_canvasSize;
uniform vec2 u_viewportSize;
uniform float u_zoom;
uniform vec2 u_pan;

out vec2 v_uv;

void main() {
  v_uv = a_uv;
  // Fit canonical 864x1152 model cleanly into viewport while preserving exact aspect ratio
  float modelAspect = u_canvasSize.x / u_canvasSize.y;
  float viewAspect = u_viewportSize.x / max(1.0, u_viewportSize.y);

  // Convert canvas pixel coords (0..W, 0..H) to centered [-1..1] (Y up)
  float nx = (a_pos.x / u_canvasSize.x) * 2.0 - 1.0;
  float ny = 1.0 - (a_pos.y / u_canvasSize.y) * 2.0;

  float scaleX = 1.0;
  float scaleY = 1.0;
  if (viewAspect > modelAspect) {
    scaleX = modelAspect / viewAspect;
  } else {
    scaleY = viewAspect / modelAspect;
  }

  float baseFit = 0.94 * u_zoom;
  vec2 clip = vec2(
    nx * scaleX * baseFit + u_pan.x,
    ny * scaleY * baseFit + u_pan.y
  );
  gl_Position = vec4(clip, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 v_uv;

uniform sampler2D u_tex;
uniform float u_alpha;
uniform int u_mode; // 0: normal, 1: stencil-write, 2: wireframe, 3: cast-shadow
uniform vec4 u_tint;

out vec4 outColor;

void main() {
  if (u_mode == 2) {
    outColor = vec4(0.18, 0.78, 0.92, 0.42);
    return;
  }

  vec4 tex = texture(u_tex, v_uv);
  if (u_mode == 1) {
    if (tex.a < 0.08) discard;
  }

  if (u_mode == 3) {
    // Dynamic soft forehead / plush cast shadow
    float a = tex.a * u_alpha;
    if (a < 0.005) discard;
    outColor = vec4(u_tint.rgb * a, a);
    return;
  }

  float a = tex.a * u_alpha;
  if (a < 0.004) discard;
  // Premultiplied alpha output for crisp, halo-free compositing
  vec3 rgb = tex.rgb * u_tint.rgb;
  outColor = vec4(rgb * a, a);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Failed to create WebGL2 shader');
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compile error: ${info}`);
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Failed to create WebGL2 program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    throw new Error(`Program link error: ${info}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load part image: ${src}`));
    img.src = src;
  });
}

export class WebGL2Live2DRenderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private manifest: RigManifest | null = null;
  private parts: LoadedPart[] = [];
  private partMap = new Map<string, LoadedPart>();
  private hiddenParts = new Set<string>();
  private loadSeq = 0;

  // Uniform locations
  private uCanvasSize: WebGLUniformLocation | null;
  private uViewportSize: WebGLUniformLocation | null;
  private uZoom: WebGLUniformLocation | null;
  private uPan: WebGLUniformLocation | null;
  private uTex: WebGLUniformLocation | null;
  private uAlpha: WebGLUniformLocation | null;
  private uMode: WebGLUniformLocation | null;
  private uTint: WebGLUniformLocation | null;

  // Reusable FFD lattices (zero per-frame allocations)
  private ffdX = createZeroLattice();
  private ffdY = createZeroLattice();

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      stencil: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
    });
    if (!gl) {
      throw new Error('WebGL2 context unavailable');
    }
    this.gl = gl;
    this.program = createProgram(gl);
    gl.useProgram(this.program);

    this.uCanvasSize = gl.getUniformLocation(this.program, 'u_canvasSize');
    this.uViewportSize = gl.getUniformLocation(this.program, 'u_viewportSize');
    this.uZoom = gl.getUniformLocation(this.program, 'u_zoom');
    this.uPan = gl.getUniformLocation(this.program, 'u_pan');
    this.uTex = gl.getUniformLocation(this.program, 'u_tex');
    this.uAlpha = gl.getUniformLocation(this.program, 'u_alpha');
    this.uMode = gl.getUniformLocation(this.program, 'u_mode');
    this.uTint = gl.getUniformLocation(this.program, 'u_tint');

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  async loadRig(manifestUrl = './model/rig.json'): Promise<RigManifest> {
    const seq = ++this.loadSeq;
    const ver = typeof __BUILD_VERSION__ !== 'undefined' ? __BUILD_VERSION__ : '1';
    const withVer = (u: string) => (u.includes('?') ? `${u}&v=${ver}` : `${u}?v=${ver}`);

    const resp = await fetch(withVer(manifestUrl), { cache: 'no-cache' });
    if (!resp.ok) throw new Error(`Failed to fetch rig manifest: ${resp.status}`);
    const rawManifest: RigManifest = await resp.json();
    const manifest: RigManifest = {
      ...rawManifest,
      parts: rawManifest.parts.map((p) => ({ ...p, src: withVer(p.src) })),
    };

    const sortedParts = [...manifest.parts].sort((a, b) => a.zIndex - b.zIndex);
    const images = await Promise.all(sortedParts.map((p) => loadImage(p.src)));

    if (seq !== this.loadSeq) {
      return this.manifest ?? manifest;
    }

    this.manifest = manifest;
    this.disposeParts();
    const gl = this.gl;

    for (let i = 0; i < sortedParts.length; i++) {
      const part = sortedParts[i];
      const img = images[i];
      const tex = gl.createTexture();
      if (!tex) throw new Error('Texture allocation failed');
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);

      const cols = Math.max(2, part.meshCols);
      const rows = Math.max(2, part.meshRows);
      const vertexCount = (cols + 1) * (rows + 1);
      const basePos = new Float32Array(vertexCount * 2);
      const uvs = new Float32Array(vertexCount * 2);
      const deformedPos = new Float32Array(vertexCount * 2);

      let vi = 0;
      for (let r = 0; r <= rows; r++) {
        const v = r / rows;
        const py = part.bounds.y + v * part.bounds.h;
        for (let c = 0; c <= cols; c++) {
          const u = c / cols;
          const px = part.bounds.x + u * part.bounds.w;
          basePos[vi] = px;
          basePos[vi + 1] = py;
          deformedPos[vi] = px;
          deformedPos[vi + 1] = py;
          uvs[vi] = u;
          uvs[vi + 1] = v;
          vi += 2;
        }
      }

      const indices: number[] = [];
      const wireIndices: number[] = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i0 = r * (cols + 1) + c;
          const i1 = i0 + 1;
          const i2 = i0 + (cols + 1);
          const i3 = i2 + 1;
          indices.push(i0, i2, i1, i1, i2, i3);
          wireIndices.push(i0, i1, i0, i2, i1, i2);
          if (c === cols - 1) wireIndices.push(i1, i3);
          if (r === rows - 1) wireIndices.push(i2, i3);
        }
      }

      const vbo = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, deformedPos, gl.DYNAMIC_DRAW);

      const uvVbo = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, uvVbo);
      gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);

      const ebo = gl.createBuffer()!;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);

      const wireEbo = gl.createBuffer()!;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireEbo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(wireIndices), gl.STATIC_DRAW);

      const loaded: LoadedPart = {
        part,
        texture: tex,
        vertexCount,
        indexCount: indices.length,
        lineIndexCount: wireIndices.length,
        basePos,
        uvs,
        deformedPos,
        vbo,
        uvVbo,
        ebo,
        wireEbo,
      };
      this.parts.push(loaded);
      this.partMap.set(part.id, loaded);
    }

    return manifest;
  }

  setPartHidden(id: string, hidden: boolean): void {
    if (hidden) this.hiddenParts.add(id);
    else this.hiddenParts.delete(id);
  }

  showAllParts(): void {
    this.hiddenParts.clear();
  }

  getHiddenParts(): Set<string> {
    return new Set(this.hiddenParts);
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    const w = Math.max(1, Math.round(cssWidth * dpr));
    const h = Math.max(1, Math.round(cssHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, w, h);
  }

  /**
   * Unified Body Forward Kinematics helper used by BOTH body_inner vertices AND the neck/head anchor!
   * Guarantees zero head-neck detachment even at maximum BodyAngleZ / AngleX.
   */
  private evalBodyPoint(
    x: number,
    y: number,
    params: Live2DParams,
    phys: PhysicsState
  ): [number, number] {
    const anchors = this.manifest!.anchors;
    const [bpx, bpy] = anchors.bodyPivot;
    const dx = x - bpx;
    const dy = y - bpy;

    // Feet grounded at y ~= 1015, upper torso smoothly carries body rotation + sway
    const groundWeight = smoothstep(1000, 740, y);
    const upperWeight = smoothstep(820, 480, y);

    const bodyZRad = ((params.ParamBodyAngleZ * 0.95) * Math.PI) / 180 * groundWeight;
    const cosZ = Math.cos(bodyZRad);
    const sinZ = Math.sin(bodyZRad);

    let rx = bpx + dx * cosZ - dy * sinZ;
    let ry = bpy + dx * sinZ + dy * cosZ;

    // Body 2.5D Yaw/Pitch perspective shift + gentle chest breathing expansion
    const breathDelta = (phys.breathPhase - 0.5) * 2;
    rx += params.ParamBodyAngleX * 1.45 * upperWeight;
    ry += params.ParamBodyAngleY * 0.85 * upperWeight - breathDelta * 4.5 * upperWeight;

    // Subtle chest expansion on inhale
    const chestWeight = smoothstep(790, 580, y) * (1 - smoothstep(490, 420, y));
    rx += (x - bpx) * breathDelta * 0.014 * chestWeight;

    return [rx, ry];
  }

  /**
   * 3-Tier Smooth Neck Bend (0% -> 45% -> 100% of head AngleX/Y/Z from neckPivot up to headPivot)
   */
  private applyNeckDeform(
    pt: [number, number],
    origY: number,
    params: Live2DParams,
    phys: PhysicsState
  ): [number, number] {
    const anchors = this.manifest!.anchors;
    const [npx, npy] = anchors.neckPivot;
    const [, hpy] = anchors.headPivot;

    if (origY >= npy + 12) return pt;

    const [liveNeckX, liveNeckY] = this.evalBodyPoint(npx, npy, params, phys);
    // Normalized progress along neck cylinder [0 at collar base .. 1 at head pivot]
    const t = clamp((npy + 12 - origY) / Math.max(20, npy + 12 - hpy), 0, 1);
    // 3-tier cubic easing: 0% -> ~45% -> 100%
    const bendW = t < 0.5 ? 0.9 * t : 0.45 + 0.55 * smoothstep(0.5, 1.0, t);

    const headZRad = ((params.ParamAngleZ * 0.65) * Math.PI) / 180 * bendW;
    const c = Math.cos(headZRad);
    const s = Math.sin(headZRad);
    const lx = pt[0] - liveNeckX;
    const ly = pt[1] - liveNeckY;

    const nx = liveNeckX + lx * c - ly * s + params.ParamAngleX * 0.62 * bendW;
    const ny = liveNeckY + lx * s + ly * c - params.ParamAngleY * 0.48 * bendW;
    return [nx, ny];
  }

  /**
   * Head 2.5D Transform anchored STRICTLY to liveHeadPivot.
   * ZERO linear diagonal shear (tiltShearY omitted intentionally so eyes never skew into parallelograms!).
   */
  private applyHeadTransform(
    x: number,
    y: number,
    liveHeadPivot: [number, number],
    params: Live2DParams,
    parallaxX: number,
    parallaxY: number,
    depthScale = 1.0
  ): [number, number] {
    const [hpx, hpy] = this.manifest!.anchors.headPivot;
    const yawNorm = clamp(params.ParamAngleX / 30, -1, 1);
    const pitchNorm = clamp(params.ParamAngleY / 30, -1, 1);
    const rollRad = (params.ParamAngleZ * Math.PI) / 180;

    let lx = x - hpx;
    let ly = y - hpy;

    // Symmetric 2.5D horizontal foreshortening (cos(yaw)) — NO tiltShearY!
    const yawRad = yawNorm * 0.42;
    const foreX = Math.cos(yawRad * 0.68);
    lx *= lerp(1, foreX, 0.45 * depthScale);

    // Gentle vertical perspective arc (purely symmetric with respect to center X)
    const pitchRad = pitchNorm * 0.36;
    const foreY = Math.cos(pitchRad * 0.55);
    ly *= lerp(1, foreY, 0.35 * depthScale);

    // 2.5D depth parallax translation
    lx += yawNorm * 24 * parallaxX;
    ly -= pitchNorm * 19 * parallaxY;

    // Gentle spherical crown/chin arc on yaw (symmetric quadratic curve, zero diagonal shear)
    const normDistX = clamp(lx / 160, -1, 1);
    ly += pitchNorm * (1 - normDistX * normDistX) * 5.0 * parallaxY;

    // Pure roll around liveHeadPivot
    const c = Math.cos(rollRad);
    const s = Math.sin(rollRad);
    const rx = liveHeadPivot[0] + lx * c - ly * s;
    const ry = liveHeadPivot[1] + lx * s + ly * c;
    return [rx, ry];
  }

  private deformPart(
    lp: LoadedPart,
    params: Live2DParams,
    phys: PhysicsState,
    liveHeadPivot: [number, number]
  ): { alpha: number; visible: boolean } {
    const { part, basePos, uvs, deformedPos, vertexCount } = lp;
    const anchors = this.manifest!.anchors;
    const role = part.role ?? part.id;

    const effEyeLOpen = clamp(params.ParamEyeLOpen * phys.blinkFactor, 0, 1.25);
    const effEyeROpen = clamp(params.ParamEyeROpen * phys.blinkFactor, 0, 1.25);
    const mouthOpen = clamp(params.ParamMouthOpenY, 0, 1);
    const funnel = clamp(params.ParamMouthFunnel, 0, 1);
    const mouthForm = clamp(params.ParamMouthForm, -1, 1);

    let alpha = 1.0;
    let visible = !this.hiddenParts.has(part.id);

    // Visibility & cross-fade alpha logic
    if (role === 'blush_R' || role === 'blush_L') {
      alpha = clamp(params.ParamCheek * 0.92, 0, 1);
      if (alpha < 0.02) visible = false;
    } else if (role === 'eye_R_starry') {
      alpha = clamp(params.ParamEyeStarry * smoothstep(0.15, 0.45, effEyeROpen), 0, 1);
      if (alpha < 0.02) visible = false;
    } else if (role === 'eye_L_starry') {
      alpha = clamp(params.ParamEyeStarry * smoothstep(0.15, 0.45, effEyeLOpen), 0, 1);
      if (alpha < 0.02) visible = false;
    } else if (role === 'eye_R_closed') {
      alpha = 1 - smoothstep(0.08, 0.28, effEyeROpen);
      if (alpha < 0.02) visible = false;
    } else if (role === 'eye_L_closed') {
      alpha = 1 - smoothstep(0.08, 0.28, effEyeLOpen);
      if (alpha < 0.02) visible = false;
    } else if (
      role === 'eye_R_sclera' ||
      role === 'eye_R_iris' ||
      role === 'eye_R_hl_main' ||
      role === 'eye_R_hl_sub' ||
      role === 'eye_R_upper' ||
      role === 'eye_R_lower'
    ) {
      alpha = smoothstep(0.04, 0.22, effEyeROpen);
      if (alpha < 0.02) visible = false;
    } else if (
      role === 'eye_L_sclera' ||
      role === 'eye_L_iris' ||
      role === 'eye_L_hl_main' ||
      role === 'eye_L_hl_sub' ||
      role === 'eye_L_upper' ||
      role === 'eye_L_lower'
    ) {
      alpha = smoothstep(0.04, 0.22, effEyeLOpen);
      if (alpha < 0.02) visible = false;
    } else if (role === 'mouth_closed') {
      alpha = (1 - smoothstep(0.05, 0.22, mouthOpen)) * (1 - smoothstep(0.35, 0.72, funnel)) * 0.88;
      if (alpha < 0.02) visible = false;
    } else if (role === 'mouth_pout') {
      alpha = smoothstep(0.32, 0.75, funnel) * (0.55 + mouthOpen * 0.45);
      if (alpha < 0.02) visible = false;
    } else if (
      role === 'mouth_cavity' ||
      role === 'mouth_tongue' ||
      role === 'mouth_teeth' ||
      role === 'mouth_lip_open'
    ) {
      const openFade = smoothstep(0.06, 0.22, mouthOpen);
      const poutFade = 1 - smoothstep(0.58, 0.92, funnel);
      alpha = openFade * poutFade;
      if (role === 'mouth_tongue') {
        alpha *= clamp(0.45 + params.ParamTongueOut * 0.55 + mouthOpen * 0.4, 0, 1);
      }
      if (alpha < 0.02) visible = false;
    }

    if (!visible) return { alpha: 0, visible: false };

    // Pre-populate 4x4 Bézier FFD lattice for face_base cheek puff + jaw drop
    if (role === 'face_base') {
      this.ffdX.fill(0);
      this.ffdY.fill(0);
      const puff = params.ParamCheek * 11.5;
      const jawDrop = mouthOpen * 6.5;
      // Middle-lower side control points expand outward on cheek puff
      this.ffdX[8] = -puff;
      this.ffdX[11] = puff;
      this.ffdX[12] = -puff * 0.5;
      this.ffdX[15] = puff * 0.5;
      this.ffdY[13] = jawDrop;
      this.ffdY[14] = jawDrop;
    }

    for (let vIdx = 0; vIdx < vertexCount; vIdx++) {
      const i = vIdx * 2;
      let x = basePos[i];
      let y = basePos[i + 1];
      const u = uvs[i];
      const v = uvs[i + 1];

      if (role === 'body_inner') {
        let pt = this.evalBodyPoint(x, y, params, phys);
        pt = this.applyNeckDeform(pt, y, params, phys);
        x = pt[0];
        y = pt[1];
      } else if (role === 'neck_shadow') {
        let pt = this.evalBodyPoint(x, y, params, phys);
        pt = this.applyNeckDeform(pt, y, params, phys);
        x = pt[0] + params.ParamAngleX * 0.65;
        y = pt[1] - params.ParamAngleY * 0.55 + 4;
      } else if (role === 'sweater') {
        const pt = this.evalBodyPoint(x, y, params, phys);
        // Heavy knit hem pendulum sway + subtle breathing inflation
        const hemWeight = smoothstep(0.25, 1.0, v);
        const breath = (phys.breathPhase - 0.5) * 2;
        x = pt[0] + phys.sweaterHem * 11 * hemWeight + (u - 0.5) * breath * 5.5;
        y = pt[1] - breath * 2.5 * (1 - v * 0.5);
      } else if (role === 'hood_collar') {
        const pt = this.evalBodyPoint(x, y, params, phys);
        const breath = (phys.breathPhase - 0.5) * 2;
        x = pt[0] + phys.hoodCollar * 6 + params.ParamAngleX * 0.14;
        y = pt[1] - breath * 3.8 - params.ParamAngleY * 0.1;
      } else if (role === 'duck_patch' || role === 'duck_beak') {
        const pt = this.evalBodyPoint(x, y, params, phys);
        const breath = (phys.breathPhase - 0.5) * 2;
        // Raised plush emblem 2.5D relief parallax + lively beak breathing squish
        x = pt[0] + params.ParamBodyAngleX * 0.65 + phys.sweaterHem * 4.5;
        y = pt[1] - breath * 3.4;
        if (role === 'duck_beak') {
          const cy = anchors.duckCenter[1] + 30;
          y = cy + (y - cy) * (1 + breath * 0.045);
        }
      } else if (role === 'belly_patch') {
        // Soft plush bear belly patch expands gently on inhale
        const pt = this.evalBodyPoint(x, y, params, phys);
        const breath = (phys.breathPhase - 0.5) * 2;
        x = pt[0] + params.ParamBodyAngleX * 0.45 + (u - 0.5) * breath * 6.5;
        y = pt[1] - breath * 3.2 + (v - 0.5) * breath * 3.5;
      } else if (role === 'drawstring_R' || role === 'drawstring_L') {
        // Hoodie white drawstring anchored at collar eyelet (v=0), swings organically at knotted tip (v=1)
        const swing = role === 'drawstring_R' ? phys.drawstringR : phys.drawstringL;
        const tipW = v * v;
        const breath = (phys.breathPhase - 0.5) * 2;
        const pt = this.evalBodyPoint(x, y, params, phys);
        x = pt[0] + swing * 18 * tipW + params.ParamBodyAngleX * 0.6 * (0.4 + 0.6 * v);
        y = pt[1] - breath * 3.5 + Math.abs(swing) * 2.2 * tipW;
      } else if (role === 'arm_R' || role === 'arm_L') {
        const isR = role === 'arm_R';
        const [spx, spy] = isR ? anchors.shoulderR : anchors.shoulderL;
        const wave = params.ParamArmWave * (isR ? -0.42 : 0.42);
        const sway = (isR ? phys.armSwayR : phys.armSwayL) * 0.16;
        const breathLift = (phys.breathPhase - 0.5) * (isR ? -0.05 : 0.05);
        const rot = wave + sway + breathLift;
        const c = Math.cos(rot);
        const s = Math.sin(rot);
        const lx = x - spx;
        const ly = y - spy;
        const rx = spx + lx * c - ly * s;
        const ry = spy + lx * s + ly * c;
        const pt = this.evalBodyPoint(rx, ry, params, phys);
        x = pt[0];
        y = pt[1];
      } else if (role === 'tail') {
        const [tpx, tpy] = anchors.tailPivot;
        // Distance from tail root along tail length
        const dRoot = clamp(Math.hypot(x - tpx, y - tpy) / 170, 0, 1);
        const ang = phys.tailBase * 0.42 * smoothstep(0, 0.55, dRoot) + phys.tailTip * 0.52 * smoothstep(0.35, 1.0, dRoot);
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        const lx = x - tpx;
        const ly = y - tpy;
        const rx = tpx + lx * c - ly * s;
        const ry = tpy + lx * s + ly * c;
        const pt = this.evalBodyPoint(rx, ry, params, phys);
        x = pt[0] - params.ParamBodyAngleX * 0.8;
        y = pt[1];
      } else if (role === 'ear_R' || role === 'ear_L') {
        const isR = role === 'ear_R';
        const [epx, epy] = isR ? anchors.earR : anchors.earL;
        const mid = isR ? phys.earMidR : phys.earMidL;
        const tip = isR ? phys.earTipR : phys.earTipL;
        // Auto-detect upright round bear ears (pivot near bottom of ear bounds) vs floppy dog ears (pivot near top)
        const earMidY = part.bounds.y + part.bounds.h * 0.5;
        const isUprightEar = epy > earMidY;
        const wFactor = isUprightEar ? 1 - v : v;
        const perkRot = params.ParamEarPerk * (isR ? (isUprightEar ? -0.18 : 0.26) : (isUprightEar ? 0.18 : -0.26));
        const swingAngle =
          perkRot * smoothstep(0.05, 0.9, wFactor) +
          mid * (isUprightEar ? 0.15 : 0.24) * smoothstep(0.08, 0.65, wFactor) +
          tip * (isUprightEar ? 0.22 : 0.34) * smoothstep(0.45, 1.0, wFactor);
        const c = Math.cos(swingAngle);
        const s = Math.sin(swingAngle);
        const lx = x - epx;
        const ly = y - epy;
        const ex = epx + lx * c - ly * s + tip * (isUprightEar ? 7 : 11) * wFactor * wFactor;
        const ey = epy + lx * s + ly * c - params.ParamEarPerk * (isUprightEar ? 5 : 8) * smoothstep(0.2, 1.0, wFactor);
        // Negative X parallax so ears tuck naturally behind head on yaw
        const pt = this.applyHeadTransform(ex, ey, liveHeadPivot, params, -0.32, 0.35, 0.9);
        x = pt[0];
        y = pt[1];
      } else if (role === 'eye_patch_R' || role === 'eye_patch_L') {
        const isR = role === 'eye_patch_R';
        const eyeSmile = isR ? params.ParamEyeRSmile : params.ParamEyeLSmile;
        const pt = this.applyHeadTransform(x, y - eyeSmile * 2.0 * v, liveHeadPivot, params, 0.88, 0.84, 1.0);
        x = pt[0];
        y = pt[1];
      } else if (role === 'face_base') {
        const off = evalBezierSurfaceOffset(u, v, this.ffdX, this.ffdY);
        const pt = this.applyHeadTransform(x + off.x, y + off.y, liveHeadPivot, params, 0.42, 0.45, 1.0);
        x = pt[0];
        y = pt[1];
      } else if (role === 'blush_R' || role === 'blush_L') {
        const puffX = (role === 'blush_R' ? -1 : 1) * params.ParamCheek * 4;
        const pt = this.applyHeadTransform(x + puffX, y, liveHeadPivot, params, 0.85, 0.78, 1.0);
        x = pt[0];
        y = pt[1];
      } else if (role === 'crown_tuft') {
        const sway = phys.crownTuft * 16 * (1 - v) * (1 - v);
        const pt = this.applyHeadTransform(x + sway, y - Math.abs(phys.crownTuft) * 3 * (1 - v), liveHeadPivot, params, 0.28, 0.2, 0.9);
        x = pt[0];
        y = pt[1];
      } else if (role.startsWith('eye_')) {
        const isR = role.startsWith('eye_R');
        const [ecx, ecy] = isR ? anchors.eyeR : anchors.eyeL;
        const eyeOpen = isR ? effEyeROpen : effEyeLOpen;
        const eyeSmile = isR ? params.ParamEyeRSmile : params.ParamEyeLSmile;

        let ex = x;
        let ey = y;

        if (role.endsWith('_sclera')) {
          // Vertical lid close around eye center + synchronized smile lift (-4.2px) on bottom edge
          const dy = y - ecy;
          const openScale = clamp(eyeOpen, 0.04, 1.18);
          ey = ecy + dy * openScale;
          if (v > 0.5) {
            const smileCurve = Math.sin(u * Math.PI);
            ey -= eyeSmile * 4.2 * smileCurve * ((v - 0.5) * 2);
          }
        } else if (role.endsWith('_iris')) {
          // Gaze tracking + liquid eye jelly micro-motion
          const gx = params.ParamEyeBallX * 5.8 + phys.eyeJellyX * 1.4;
          const gy = -params.ParamEyeBallY * 4.8 + phys.eyeJellyY * 1.4;
          // Gentle squish on wide-eyed/starry excitement
          const s = 1 + (clamp(eyeOpen, 0.8, 1.2) - 1) * 0.25;
          ex = ecx + (x - ecx) * s + gx;
          ey = ecy + (y - ecy) * s + gy;
        } else if (role.endsWith('_hl_main') || role.endsWith('_hl_sub')) {
          const isMain = role.endsWith('_hl_main');
          const jellyMult = isMain ? 3.2 : 4.6;
          ex += params.ParamEyeBallX * 5.4 + phys.eyeJellyX * jellyMult;
          ey += -params.ParamEyeBallY * 4.4 + phys.eyeJellyY * jellyMult;
        } else if (role.endsWith('_starry')) {
          ex += params.ParamEyeBallX * 4.5 + phys.eyeJellyX * 2.5;
          ey += -params.ParamEyeBallY * 3.8 + phys.eyeJellyY * 2.5;
        } else if (role.endsWith('_upper')) {
          // 1D Cubic Bézier path deformer for upper eyelid + outer lash micro-wiggle
          const closeDrop = (1 - clamp(eyeOpen, 0, 1.15)) * 18.5;
          const smileArch = -eyeSmile * 3.5;
          const wiggle = phys.lashWiggle * 1.8 * (isR ? 1 - u : u);
          const bezY = evalBezier1D(u, closeDrop * 0.65, closeDrop + smileArch, closeDrop + smileArch, closeDrop * 0.65);
          ey += bezY + wiggle;
        } else if (role.endsWith('_lower')) {
          // Synchronized lower lid smile lift (-4.2px)
          const smileCurve = Math.sin(u * Math.PI);
          ey -= eyeSmile * 4.2 * smileCurve;
        } else if (role.endsWith('_closed')) {
          // Happy upward arc enhancement when smiling
          const smileCurve = Math.sin(u * Math.PI);
          ey -= eyeSmile * 3.2 * smileCurve;
        }

        const pt = this.applyHeadTransform(ex, ey, liveHeadPivot, params, 0.92, 0.88, 1.0);
        x = pt[0];
        y = pt[1];
      } else if (role === 'brow_R' || role === 'brow_L') {
        const isR = role === 'brow_R';
        const by = isR ? params.ParamBrowRY : params.ParamBrowLY;
        const ba = isR ? params.ParamBrowRAngle : params.ParamBrowLAngle;
        const bf = isR ? params.ParamBrowRForm : params.ParamBrowLForm;
        // 3-control-point 1D Bézier brow deformer (Y, Angle, Form)
        const innerShift = -by * 13 + ba * 7.5;
        const midShift = -by * 13 - bf * 5.5;
        const outerShift = -by * 13 - ba * 7.5;
        const dispY = isR
          ? evalBezier1D(u, outerShift, midShift, midShift, innerShift)
          : evalBezier1D(u, innerShift, midShift, midShift, outerShift);
        const pt = this.applyHeadTransform(x, y + dispY, liveHeadPivot, params, 0.94, 0.9, 1.0);
        x = pt[0];
        y = pt[1];
      } else if (role === 'muzzle') {
        // High-parallax protruding plush snout (+1.14) with subtle jaw stretch when talking
        const jawY = mouthOpen * 6.5 * smoothstep(0.45, 1.0, v);
        const cheekSpread = params.ParamCheek * 4.0 * (u - 0.5) * 2;
        const pt = this.applyHeadTransform(x + cheekSpread, y + jawY, liveHeadPivot, params, 1.14, 1.08, 1.05);
        x = pt[0];
        y = pt[1];
      } else if (role === 'nose') {
        // Highest positive X parallax (+1.35) + cute puppy nose twitch!
        const twitchY = -params.ParamNoseTwitch * 4.2;
        const twitchScale = 1 + params.ParamNoseTwitch * 0.06;
        const [ncx, ncy] = anchors.nose;
        const nx = ncx + (x - ncx) * twitchScale;
        const ny = ncy + (y - ncy) * (1 - params.ParamNoseTwitch * 0.05) + twitchY;
        const pt = this.applyHeadTransform(nx, ny, liveHeadPivot, params, 1.35, 1.24, 1.08);
        x = pt[0];
        y = pt[1];
      } else if (role.startsWith('mouth_')) {
        const [mcx, mcy] = anchors.mouth;
        let mx = x;
        let my = y;
        const widthScale = clamp(1 + mouthForm * 0.22 - funnel * 0.32, 0.62, 1.3);
        const openScale = clamp(0.18 + mouthOpen * 1.05, 0.15, 1.35);

        if (role === 'mouth_cavity' || role === 'mouth_lip_open') {
          mx = mcx + (x - mcx) * widthScale;
          my = mcy + (y - mcy) * openScale;
          // Smile corners lift gently via 1D Bézier
          const cornerCurve = evalBezier1D(u, -mouthForm * 5.5, mouthForm * 2.5, mouthForm * 2.5, -mouthForm * 5.5);
          my += cornerCurve * (1 - v * 0.5);
        } else if (role === 'mouth_tongue') {
          mx = mcx + (x - mcx) * (0.85 + widthScale * 0.15);
          const tongueExtend = params.ParamTongueOut * 8.5;
          my = mcy + (y - mcy) * clamp(0.4 + mouthOpen * 0.8, 0.35, 1.25) + tongueExtend * v;
        } else if (role === 'mouth_teeth') {
          mx = mcx + (x - mcx) * widthScale;
          my = mcy + (y - mcy) * clamp(0.65 + mouthOpen * 0.35, 0.6, 1.1);
        } else if (role === 'mouth_pout') {
          const pScale = 0.72 + mouthOpen * 0.42;
          mx = mcx + (x - mcx) * pScale;
          my = mcy + (y - mcy) * pScale;
        } else if (role === 'mouth_closed') {
          mx = mcx + (x - mcx) * (1 + mouthForm * 0.16);
          const cornerCurve = evalBezier1D(u, -mouthForm * 6.5, mouthForm * 1.5, mouthForm * 1.5, -mouthForm * 6.5);
          my += cornerCurve;
        }

        const pt = this.applyHeadTransform(mx, my, liveHeadPivot, params, 1.22, 1.14, 1.06);
        x = pt[0];
        y = pt[1];
      }

      deformedPos[i] = x;
      deformedPos[i + 1] = y;
    }

    return { alpha, visible: true };
  }

  private drawMesh(
    lp: LoadedPart,
    mode: number,
    alpha: number,
    tint: [number, number, number, number] = [1, 1, 1, 1],
    uploadVerts = true
  ): void {
    const gl = this.gl;

    gl.bindBuffer(gl.ARRAY_BUFFER, lp.vbo);
    if (uploadVerts) {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, lp.deformedPos);
    }
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, lp.uvVbo);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, lp.texture);
    gl.uniform1i(this.uTex, 0);
    gl.uniform1f(this.uAlpha, alpha);
    gl.uniform1i(this.uMode, mode);
    gl.uniform4f(this.uTint, tint[0], tint[1], tint[2], tint[3]);

    if (mode === 2) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lp.wireEbo);
      gl.drawElements(gl.LINES, lp.lineIndexCount, gl.UNSIGNED_SHORT, 0);
    } else {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lp.ebo);
      gl.drawElements(gl.TRIANGLES, lp.indexCount, gl.UNSIGNED_SHORT, 0);
    }
  }

  render(
    params: Live2DParams,
    phys: PhysicsState,
    view: ViewTransform,
    wireframe = false
  ): void {
    const gl = this.gl;
    if (!this.manifest || this.parts.length === 0) return;

    gl.useProgram(this.program);
    gl.clearColor(0, 0, 0, 0);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    gl.uniform2f(this.uCanvasSize, this.manifest.canvasWidth, this.manifest.canvasHeight);
    gl.uniform2f(this.uViewportSize, this.canvas.width, this.canvas.height);
    gl.uniform1f(this.uZoom, view.zoom);
    gl.uniform2f(this.uPan, view.panX, view.panY);

    // Compute unified liveHeadPivot via Body -> Neck -> Head Forward Kinematics!
    const [hpx, hpy] = this.manifest.anchors.headPivot;
    const bodyHeadPt = this.evalBodyPoint(hpx, hpy, params, phys);
    const liveHeadPivot = this.applyNeckDeform(bodyHeadPt, hpy, params, phys);

    // Track computed visibility/alpha for secondary anime/plush passes (透眉, 透眼, shadow)
    const renderedState = new Map<string, { alpha: number; visible: boolean }>();

    for (const lp of this.parts) {
      const state = this.deformPart(lp, params, phys, liveHeadPivot);
      renderedState.set(lp.part.id, state);
      if (!state.visible) continue;

      const sw = lp.part.stencilWrite;
      const st = lp.part.stencilTest;

      if (sw) {
        gl.enable(gl.STENCIL_TEST);
        gl.stencilFunc(gl.ALWAYS, sw, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        gl.stencilMask(0xff);
        this.drawMesh(lp, 1, state.alpha);
        gl.disable(gl.STENCIL_TEST);
      } else if (st) {
        gl.enable(gl.STENCIL_TEST);
        gl.stencilFunc(gl.EQUAL, st, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        gl.stencilMask(0x00);
        this.drawMesh(lp, 0, state.alpha);
        gl.disable(gl.STENCIL_TEST);
      } else {
        gl.disable(gl.STENCIL_TEST);
        this.drawMesh(lp, 0, state.alpha);
      }

      // Immediately after face_base (Stencil 5), project soft dynamic crown fluff shadow onto forehead (u_mode == 3)
      if (lp.part.id === 'face_base') {
        const tuft = this.partMap.get('crown_tuft');
        if (tuft && !this.hiddenParts.has('crown_tuft')) {
          const tuftState = this.deformPart(tuft, params, phys, liveHeadPivot);
          if (tuftState.visible) {
            // Shift tuft downward slightly onto forehead for soft shadow projection
            for (let k = 0; k < tuft.deformedPos.length; k += 2) {
              tuft.deformedPos[k] += params.ParamAngleX * 0.25;
              tuft.deformedPos[k + 1] += 10 - params.ParamAngleY * 0.2;
            }
            gl.enable(gl.STENCIL_TEST);
            gl.stencilFunc(gl.EQUAL, 5, 0xff);
            gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
            gl.stencilMask(0x00);
            this.drawMesh(tuft, 3, 0.22, [0.46, 0.34, 0.22, 1.0], true);
            gl.disable(gl.STENCIL_TEST);
          }
        }
      }
    }

    // Authentic anime/VTuber readability overlays:
    // 1. 透眉 (Translucent brows over fluff/head) at ~68% alpha
    for (const id of ['brow_R', 'brow_L']) {
      const lp = this.partMap.get(id);
      const st = renderedState.get(id);
      if (lp && st?.visible) {
        this.drawMesh(lp, 0, st.alpha * 0.68, [1, 1, 1, 1], false);
      }
    }
    // 2. 透眼 (Subtle translucent upper lashes over bangs/fluff) at ~28% alpha
    for (const id of ['eye_R_lashes_upper', 'eye_L_lashes_upper']) {
      const lp = this.partMap.get(id);
      const st = renderedState.get(id);
      if (lp && st?.visible) {
        this.drawMesh(lp, 0, st.alpha * 0.28, [1, 1, 1, 1], false);
      }
    }

    // Optional ArtMesh Wireframe Overlay
    if (wireframe) {
      gl.disable(gl.STENCIL_TEST);
      for (const lp of this.parts) {
        const st = renderedState.get(lp.part.id);
        if (!st?.visible) continue;
        this.drawMesh(lp, 2, 0.45, [1, 1, 1, 1], false);
      }
    }
  }

  captureSnapshot(): string {
    return this.canvas.toDataURL('image/png');
  }

  private disposeParts(): void {
    const gl = this.gl;
    for (const lp of this.parts) {
      gl.deleteTexture(lp.texture);
      gl.deleteBuffer(lp.vbo);
      gl.deleteBuffer(lp.uvVbo);
      gl.deleteBuffer(lp.ebo);
      gl.deleteBuffer(lp.wireEbo);
    }
    this.parts = [];
    this.partMap.clear();
  }

  dispose(): void {
    this.disposeParts();
    this.gl.deleteProgram(this.program);
  }
}
