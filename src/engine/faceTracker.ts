import { FilesetResolver, FaceLandmarker } from '@mediapipe/tasks-vision';
import { clamp } from './bezierWarp';
import type { Live2DParams, TrackingTelemetry } from './types';

/**
 * Per-channel One-Euro Adaptive Low-Pass Filter
 * Eliminates idle micro-jitter while keeping fast head turns instantaneous.
 */
class OneEuroFilter {
  private xPrev: number | null = null;
  private dxPrev = 0;

  reset(): void {
    this.xPrev = null;
    this.dxPrev = 0;
  }

  private alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * Math.max(0.001, cutoff));
    return 1 / (1 + tau / Math.max(0.001, dt));
  }

  filter(x: number, dt: number, minCutoff: number, beta: number, dCutoff = 1.0): number {
    if (this.xPrev === null) {
      this.xPrev = x;
      this.dxPrev = 0;
      return x;
    }
    const safeDt = Math.max(0.004, Math.min(0.1, dt));
    const dx = (x - this.xPrev) / safeDt;
    const aD = this.alpha(dCutoff, safeDt);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;
    const cutoff = minCutoff + beta * Math.abs(dxHat);
    const aX = this.alpha(cutoff, safeDt);
    const xHat = aX * x + (1 - aX) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }
}

// MediaPipe FaceMesh landmark contour index loops for crisp Privacy Mode wireframe
const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152,
  148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109, 10,
];
const LEFT_EYE = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246, 33];
const RIGHT_EYE = [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398, 362];
const LEFT_BROW = [70, 63, 105, 66, 107];
const RIGHT_BROW = [336, 296, 334, 293, 300];
const LIPS_OUTER = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185, 61];
const NOSE_BRIDGE = [168, 6, 197, 195, 5, 4, 1, 19];

export interface TrackerOptions {
  smoothing: number; // 0..1
  headGain: number; // 0.5..2.0
  expressionGain: number; // 0.5..2.0
  privacyMode: boolean;
}

export class LocalFaceTracker {
  private landmarker: FaceLandmarker | null = null;
  private stream: MediaStream | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private overlayCanvas: HTMLCanvasElement | null = null;
  private filters = new Map<string, OneEuroFilter>();
  private lastVideoTime = -1;
  private lastDetectMs = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private currentFps = 0;

  // Neutral calibration offsets
  private calibrationOffset = { yaw: 0, pitch: 0, roll: 0 };
  private lastRawPose = { yaw: 0, pitch: 0, roll: 0 };

  // Optional Web Audio mic lip-sync
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private audioData: Uint8Array<ArrayBuffer> | null = null;
  private micStream: MediaStream | null = null;

  public telemetry: TrackingTelemetry = {
    active: false,
    loading: false,
    faceDetected: false,
    privacyMode: true,
    micActive: false,
    fps: 0,
    yaw: 0,
    pitch: 0,
    roll: 0,
    error: null,
  };

  private getFilter(key: string): OneEuroFilter {
    let f = this.filters.get(key);
    if (!f) {
      f = new OneEuroFilter();
      this.filters.set(key, f);
    }
    return f;
  }

  attachElements(video: HTMLVideoElement | null, canvas: HTMLCanvasElement | null): void {
    this.videoEl = video;
    this.overlayCanvas = canvas;
    if (this.videoEl && this.stream && this.videoEl.srcObject !== this.stream) {
      this.videoEl.srcObject = this.stream;
      this.videoEl.play().catch(() => {});
    }
  }

  calibrateNeutral(): void {
    this.calibrationOffset = { ...this.lastRawPose };
  }

  resetCalibration(): void {
    this.calibrationOffset = { yaw: 0, pitch: 0, roll: 0 };
  }

  async start(privacyMode: boolean): Promise<boolean> {
    if (this.telemetry.active || this.telemetry.loading) return true;
    this.telemetry = {
      ...this.telemetry,
      loading: true,
      privacyMode,
      error: null,
    };

    try {
      if (!this.landmarker) {
        const vision = await FilesetResolver.forVisionTasks('./mediapipe');
        this.landmarker = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: './mediapipe/face_landmarker.task',
            delegate: 'GPU',
          },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
        });
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('当前浏览器不支持摄像头接口');
      }

      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      });

      if (this.videoEl) {
        this.videoEl.srcObject = this.stream;
        await this.videoEl.play();
      }

      this.filters.clear();
      this.lastVideoTime = -1;
      this.lastDetectMs = performance.now();
      this.telemetry = {
        ...this.telemetry,
        active: true,
        loading: false,
        faceDetected: false,
        privacyMode,
        error: null,
      };
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '摄像头或本地面捕模型加载失败';
      this.stop();
      this.telemetry = {
        ...this.telemetry,
        active: false,
        loading: false,
        error: msg,
      };
      return false;
    }
  }

  stop(): void {
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
    this.stopMic();
    this.clearOverlay();
    this.telemetry = {
      ...this.telemetry,
      active: false,
      loading: false,
      faceDetected: false,
      fps: 0,
      yaw: 0,
      pitch: 0,
      roll: 0,
    };
  }

  async toggleMic(): Promise<boolean> {
    if (this.telemetry.micActive) {
      this.stopMic();
      return false;
    }
    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      this.audioCtx = new AudioContext();
      const source = this.audioCtx.createMediaStreamSource(this.micStream);
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 256;
      source.connect(this.analyser);
      this.audioData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
      this.telemetry = { ...this.telemetry, micActive: true };
      return true;
    } catch {
      this.stopMic();
      return false;
    }
  }

  stopMic(): void {
    if (this.micStream) {
      for (const t of this.micStream.getTracks()) t.stop();
      this.micStream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.analyser = null;
    this.audioData = null;
    this.telemetry = { ...this.telemetry, micActive: false };
  }

  getMicVolume(): number {
    if (!this.analyser || !this.audioData) return 0;
    this.analyser.getByteTimeDomainData(this.audioData);
    let sum = 0;
    for (let i = 0; i < this.audioData.length; i++) {
      const v = (this.audioData[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / this.audioData.length);
    return clamp((rms - 0.015) * 6.5, 0, 1);
  }

  private clearOverlay(): void {
    if (!this.overlayCanvas) return;
    const ctx = this.overlayCanvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);
  }

  /**
   * Draw dark cyan/green Privacy Mode landmark wireframe (used for both live tracking and mock QA demo)
   */
  drawLandmarks(
    landmarks: Array<{ x: number; y: number; z?: number }> | null,
    privacyMode: boolean
  ): void {
    const canvas = this.overlayCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    if (privacyMode) {
      const grad = ctx.createRadialGradient(w * 0.5, h * 0.45, w * 0.08, w * 0.5, h * 0.5, w * 0.72);
      grad.addColorStop(0, '#162238');
      grad.addColorStop(1, '#0a101c');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Subtle radar grid
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.08)';
      ctx.lineWidth = 1;
      for (let gx = 24; gx < w; gx += 24) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, h);
        ctx.stroke();
      }
      for (let gy = 24; gy < h; gy += 24) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(w, gy);
        ctx.stroke();
      }
    }

    if (!landmarks || landmarks.length < 468) return;

    const drawLoop = (indices: number[], color: string, lw: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.beginPath();
      for (let i = 0; i < indices.length; i++) {
        const pt = landmarks[indices[i]];
        if (!pt) continue;
        // Mirror horizontally to feel natural like a mirror
        const px = (1 - pt.x) * w;
        const py = pt.y * h;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    };

    drawLoop(FACE_OVAL, 'rgba(52, 211, 153, 0.78)', 1.5);
    drawLoop(LEFT_BROW, 'rgba(56, 189, 248, 0.85)', 1.4);
    drawLoop(RIGHT_BROW, 'rgba(56, 189, 248, 0.85)', 1.4);
    drawLoop(LEFT_EYE, 'rgba(110, 231, 183, 0.95)', 1.4);
    drawLoop(RIGHT_EYE, 'rgba(110, 231, 183, 0.95)', 1.4);
    drawLoop(LIPS_OUTER, 'rgba(45, 212, 191, 0.9)', 1.5);
    drawLoop(NOSE_BRIDGE, 'rgba(56, 189, 248, 0.55)', 1.1);

    // Highlight iris centers if available
    if (landmarks.length >= 478) {
      ctx.fillStyle = '#5eead4';
      for (const idx of [468, 473]) {
        const pt = landmarks[idx];
        ctx.beginPath();
        ctx.arc((1 - pt.x) * w, pt.y * h, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  /**
   * Draw procedural synthetic privacy wireframe for showcase/QA mock tracking mode
   */
  drawMockPrivacyWireframe(yawDeg: number, pitchDeg: number, rollDeg: number, mouthOpen: number, eyeOpen: number): void {
    const canvas = this.overlayCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const grad = ctx.createRadialGradient(w * 0.5, h * 0.45, w * 0.08, w * 0.5, h * 0.5, w * 0.72);
    grad.addColorStop(0, '#162238');
    grad.addColorStop(1, '#0a101c');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.translate(w * 0.5 + yawDeg * 0.65, h * 0.52 - pitchDeg * 0.55);
    ctx.rotate((rollDeg * Math.PI) / 180);

    const rx = w * 0.24;
    const ry = h * 0.34;
    // Face oval
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.82)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Eyes
    const ey = -ry * 0.14;
    const ex = rx * 0.44;
    const eyeH = Math.max(1.5, ry * 0.13 * eyeOpen);
    ctx.strokeStyle = 'rgba(110, 231, 183, 0.95)';
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.ellipse(s * ex, ey, rx * 0.2, eyeH, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#5eead4';
      ctx.beginPath();
      ctx.arc(s * ex + yawDeg * 0.12, ey, 2.2, 0, Math.PI * 2);
      ctx.fill();
      // Brows
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
      ctx.beginPath();
      ctx.moveTo(s * (ex - rx * 0.22), ey - ry * 0.2);
      ctx.quadraticCurveTo(s * ex, ey - ry * 0.28, s * (ex + rx * 0.22), ey - ry * 0.19);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(110, 231, 183, 0.95)';
    }

    // Nose bridge
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.6)';
    ctx.beginPath();
    ctx.moveTo(0, ey);
    ctx.lineTo(yawDeg * 0.15, ry * 0.14);
    ctx.stroke();

    // Mouth
    ctx.strokeStyle = 'rgba(45, 212, 191, 0.92)';
    ctx.beginPath();
    ctx.ellipse(0, ry * 0.44, rx * 0.3, Math.max(2, ry * 0.16 * mouthOpen), 0, 0, Math.PI * 2);
    ctx.stroke();

    // Scattered landmark dots
    ctx.fillStyle = 'rgba(110, 231, 183, 0.75)';
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * rx, Math.sin(a) * ry, 1.3, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  /**
   * Poll video frame and update Live2D parameters + telemetry
   */
  processFrame(options: TrackerOptions): Partial<Live2DParams> | null {
    this.telemetry.privacyMode = options.privacyMode;
    if (!this.telemetry.active || !this.landmarker || !this.videoEl) return null;
    if (this.videoEl.readyState < 2) return null;

    const now = performance.now();
    if (this.videoEl.currentTime === this.lastVideoTime) return null;
    this.lastVideoTime = this.videoEl.currentTime;

    const dt = clamp((now - this.lastDetectMs) / 1000, 0.008, 0.1);
    this.lastDetectMs = now;

    this.fpsAccum += dt;
    this.fpsFrames += 1;
    if (this.fpsAccum >= 0.45) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsAccum);
      this.fpsAccum = 0;
      this.fpsFrames = 0;
    }

    const res = this.landmarker.detectForVideo(this.videoEl, now);
    const hasFace = Boolean(res.faceLandmarks && res.faceLandmarks.length > 0);
    this.telemetry.faceDetected = hasFace;
    this.telemetry.fps = this.currentFps;

    if (!hasFace) {
      this.drawLandmarks(null, options.privacyMode);
      return null;
    }

    const landmarks = res.faceLandmarks[0];
    this.drawLandmarks(landmarks, options.privacyMode);

    // One-Euro parameters scaled by user smoothing slider
    const minCutoff = 0.55 + (1 - options.smoothing) * 2.4;
    const beta = 0.015 + (1 - options.smoothing) * 0.08;
    const filt = (k: string, v: number) => this.getFilter(k).filter(v, dt, minCutoff, beta);

    // Extract Euler angles from 4x4 facial transformation matrix
    let rawYaw = 0;
    let rawPitch = 0;
    let rawRoll = 0;
    if (res.facialTransformationMatrixes && res.facialTransformationMatrixes.length > 0) {
      const m = res.facialTransformationMatrixes[0].data;
      // Row-major / column-major safe extraction of rotation submatrix
      const r00 = m[0], r01 = m[4], r02 = m[8];
      const r10 = m[1], r11 = m[5], r12 = m[9];
      const r20 = m[2], r21 = m[6], r22 = m[10];
      rawPitch = (Math.asin(clamp(-r12, -1, 1)) * 180) / Math.PI;
      rawYaw = (Math.atan2(r02, r22) * 180) / Math.PI;
      rawRoll = (Math.atan2(r10, r11) * 180) / Math.PI;
      void r00; void r01; void r20; void r21;
    }
    this.lastRawPose = { yaw: rawYaw, pitch: rawPitch, roll: rawRoll };

    const yaw = filt('yaw', (rawYaw - this.calibrationOffset.yaw) * options.headGain);
    const pitch = filt('pitch', -(rawPitch - this.calibrationOffset.pitch) * options.headGain);
    const roll = filt('roll', -(rawRoll - this.calibrationOffset.roll) * options.headGain);

    this.telemetry.yaw = Number(yaw.toFixed(1));
    this.telemetry.pitch = Number(pitch.toFixed(1));
    this.telemetry.roll = Number(roll.toFixed(1));

    // ARKit 52 Blendshape mapping
    const bsMap = new Map<string, number>();
    const cats = res.faceBlendshapes?.[0]?.categories ?? [];
    for (const c of cats) bsMap.set(c.categoryName, c.score);
    const bs = (name: string) => bsMap.get(name) ?? 0;

    const eg = options.expressionGain;
    const eyeBlinkL = bs('eyeBlinkLeft');
    const eyeBlinkR = bs('eyeBlinkRight');
    const eyeOpenL = clamp(filt('eyeL', 1 - eyeBlinkL * 1.25 * eg), 0, 1.15);
    const eyeOpenR = clamp(filt('eyeR', 1 - eyeBlinkR * 1.25 * eg), 0, 1.15);

    const lookX = filt('gazeX', (bs('eyeLookOutLeft') - bs('eyeLookInLeft') + bs('eyeLookInRight') - bs('eyeLookOutRight')) * 0.8);
    const lookY = filt('gazeY', (bs('eyeLookUpLeft') + bs('eyeLookUpRight') - bs('eyeLookDownLeft') - bs('eyeLookDownRight')) * 0.7);

    const browUp = (bs('browInnerUp') + bs('browOuterUpLeft') * 0.5 + bs('browOuterUpRight') * 0.5) * eg;
    const browDownL = bs('browDownLeft') * eg;
    const browDownR = bs('browDownRight') * eg;
    const browLY = clamp(filt('browLY', browUp - browDownL), -1, 1);
    const browRY = clamp(filt('browRY', browUp - browDownR), -1, 1);

    const smile = ((bs('mouthSmileLeft') + bs('mouthSmileRight')) * 0.5) * eg;
    const frown = ((bs('mouthFrownLeft') + bs('mouthFrownRight')) * 0.5) * eg;
    const jawOpen = bs('jawOpen') * 1.45 * eg;
    const micVol = this.telemetry.micActive ? this.getMicVolume() : 0;
    const mouthOpen = clamp(filt('mouthOpen', Math.max(jawOpen, micVol)), 0, 1);
    const mouthFunnel = clamp(filt('mouthFunnel', (bs('mouthFunnel') + bs('mouthPucker') * 0.8) * eg), 0, 1);
    const mouthForm = clamp(filt('mouthForm', smile - frown), -1, 1);
    const cheekPuff = clamp(filt('cheek', bs('cheekPuff') * 1.5 * eg), 0, 1);
    const eyeSmile = clamp(filt('eyeSmile', ((bs('eyeSquintLeft') + bs('eyeSquintRight')) * 0.5 + smile * 0.5)), 0, 1);

    return {
      ParamAngleX: clamp(yaw, -28, 28),
      ParamAngleY: clamp(pitch, -22, 22),
      ParamAngleZ: clamp(roll, -22, 22),
      ParamBodyAngleX: clamp(yaw * 0.35, -12, 12),
      ParamBodyAngleY: clamp(pitch * 0.25, -10, 10),
      ParamBodyAngleZ: clamp(roll * 0.35, -12, 12),
      ParamEyeLOpen: eyeOpenL,
      ParamEyeROpen: eyeOpenR,
      ParamEyeLSmile: eyeSmile,
      ParamEyeRSmile: eyeSmile,
      ParamEyeBallX: clamp(lookX, -1, 1),
      ParamEyeBallY: clamp(lookY, -1, 1),
      ParamBrowLY: browLY,
      ParamBrowRY: browRY,
      ParamBrowLAngle: clamp(bs('browInnerUp') - browDownL, -1, 1),
      ParamBrowRAngle: clamp(bs('browInnerUp') - browDownR, -1, 1),
      ParamMouthOpenY: mouthOpen,
      ParamMouthForm: mouthForm,
      ParamMouthFunnel: mouthFunnel,
      ParamCheek: cheekPuff,
      ParamEarPerk: clamp(browUp * 0.8 + smile * 0.4 - frown * 0.6, -1, 1),
      ParamTailWag: clamp(0.2 + smile * 0.9, 0.1, 1),
    };
  }
}
