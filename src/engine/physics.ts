import { MultiPendulumChain, clamp } from './bezierWarp';
import type { Live2DParams, PhysicsConfig, PhysicsState } from './types';

/**
 * Physics3 Coupled Multi-Pendulum Engine (10 independent chains)
 * Tailored for the Plush Golden Puppy in Duck Hoodie:
 * - 2-link coupled floppy ears (R & L)
 * - Bouncy crown fur tuft (ahoge) & cheek fluff
 * - 2D Liquid Eye Jelly highlights (X & Y)
 * - High-frequency upper-lid lash micro-wiggle on blink
 * - Heavy knit sweater hem & hood collar inertia
 * - Plush arm gentle sway
 * - 2-link happy puppy tail wagging chain
 * - Organic auto-blink & chest breathing oscillator
 */
export class PhysicsEngine {
  private earRChain: MultiPendulumChain;
  private earLChain: MultiPendulumChain;
  private crownTuftChain: MultiPendulumChain;
  private cheekFluffChain: MultiPendulumChain;
  private eyeJellyXChain: MultiPendulumChain;
  private eyeJellyYChain: MultiPendulumChain;
  private lashWiggleChain: MultiPendulumChain;
  private sweaterHemChain: MultiPendulumChain;
  private drawstringRChain: MultiPendulumChain;
  private drawstringLChain: MultiPendulumChain;
  private armSwayChain: MultiPendulumChain;
  private tailChain: MultiPendulumChain;

  private prevEyeOpen = 1;
  private prevGazeX = 0;
  private prevGazeY = 0;
  private time = 0;

  // Auto-blink state machine
  private blinkTimer = 2.6;
  private blinkElapsed = -1;
  private blinkDuration = 0.17;
  private doubleBlinkQueued = false;

  public state: PhysicsState = {
    earMidR: 0,
    earTipR: 0,
    earMidL: 0,
    earTipL: 0,
    crownTuft: 0,
    cheekFluff: 0,
    eyeJellyX: 0,
    eyeJellyY: 0,
    lashWiggle: 0,
    sweaterHem: 0,
    hoodCollar: 0,
    drawstringR: 0,
    drawstringL: 0,
    armSwayR: 0,
    armSwayL: 0,
    tailBase: 0,
    tailTip: 0,
    breathPhase: 0.5,
    blinkFactor: 1,
  };

  constructor() {
    this.earRChain = new MultiPendulumChain([
      { length: 0.85, reaction: 1.35, damping: 4.4, stiffness: 46, scale: 1.0, maxAngle: 1.2 },
      { length: 0.95, reaction: 1.55, damping: 3.8, stiffness: 38, scale: 1.25, maxAngle: 1.4 },
    ]);
    this.earLChain = new MultiPendulumChain([
      { length: 0.88, reaction: 1.38, damping: 4.3, stiffness: 44, scale: 1.0, maxAngle: 1.2 },
      { length: 0.98, reaction: 1.58, damping: 3.7, stiffness: 36, scale: 1.25, maxAngle: 1.4 },
    ]);
    this.crownTuftChain = new MultiPendulumChain([
      { length: 0.55, reaction: 1.45, damping: 3.6, stiffness: 68, scale: 1.0, maxAngle: 1.1 },
    ]);
    this.cheekFluffChain = new MultiPendulumChain([
      { length: 0.65, reaction: 1.1, damping: 5.5, stiffness: 74, scale: 0.8, maxAngle: 0.8 },
    ]);
    this.eyeJellyXChain = new MultiPendulumChain([
      { length: 0.42, reaction: 1.65, damping: 3.8, stiffness: 96, scale: 1.0, maxAngle: 1.2 },
    ]);
    this.eyeJellyYChain = new MultiPendulumChain([
      { length: 0.42, reaction: 1.65, damping: 3.8, stiffness: 96, scale: 1.0, maxAngle: 1.2 },
    ]);
    this.lashWiggleChain = new MultiPendulumChain([
      { length: 0.35, reaction: 1.8, damping: 6.2, stiffness: 120, scale: 1.0, maxAngle: 0.9 },
    ]);
    this.sweaterHemChain = new MultiPendulumChain([
      { length: 1.45, reaction: 0.95, damping: 5.2, stiffness: 34, scale: 1.0, maxAngle: 0.9 },
    ]);
    this.drawstringRChain = new MultiPendulumChain([
      { length: 0.65, reaction: 1.45, damping: 3.1, stiffness: 52, scale: 1.0, maxAngle: 1.3 },
    ]);
    this.drawstringLChain = new MultiPendulumChain([
      { length: 0.68, reaction: 1.48, damping: 3.0, stiffness: 50, scale: 1.0, maxAngle: 1.3 },
    ]);
    this.armSwayChain = new MultiPendulumChain([
      { length: 1.1, reaction: 1.15, damping: 4.8, stiffness: 42, scale: 1.0, maxAngle: 1.0 },
    ]);
    this.tailChain = new MultiPendulumChain([
      { length: 0.72, reaction: 1.5, damping: 3.2, stiffness: 56, scale: 1.0, maxAngle: 1.4 },
      { length: 0.82, reaction: 1.65, damping: 2.9, stiffness: 44, scale: 1.3, maxAngle: 1.6 },
    ]);
  }

  reset(): void {
    this.earRChain.reset();
    this.earLChain.reset();
    this.crownTuftChain.reset();
    this.cheekFluffChain.reset();
    this.eyeJellyXChain.reset();
    this.eyeJellyYChain.reset();
    this.lashWiggleChain.reset();
    this.sweaterHemChain.reset();
    this.drawstringRChain.reset();
    this.drawstringLChain.reset();
    this.armSwayChain.reset();
    this.tailChain.reset();
  }

  step(dtRaw: number, params: Live2DParams, cfg: PhysicsConfig): PhysicsState {
    const dt = clamp(dtRaw, 0.001, 0.05);
    this.time += dt;

    // 1. Breath cycle
    if (cfg.autoBreath) {
      this.state.breathPhase = 0.5 + 0.5 * Math.sin(this.time * 1.95);
    } else {
      this.state.breathPhase = params.ParamBreath;
    }

    // 2. Organic auto-blink (2.2-5.0s randomized interval + occasional double blink)
    if (cfg.autoBlink) {
      if (this.blinkElapsed >= 0) {
        this.blinkElapsed += dt;
        const t = this.blinkElapsed / this.blinkDuration;
        if (t >= 1) {
          this.state.blinkFactor = 1;
          if (this.doubleBlinkQueued) {
            this.doubleBlinkQueued = false;
            this.blinkElapsed = 0;
            this.blinkDuration = 0.14;
          } else {
            this.blinkElapsed = -1;
            this.blinkTimer = 2.2 + Math.random() * 2.8;
          }
        } else {
          // Asymmetric fast close (38%), smooth open (62%)
          const closeCurve =
            t < 0.38
              ? Math.sin((t / 0.38) * Math.PI * 0.5)
              : Math.cos(((t - 0.38) / 0.62) * Math.PI * 0.5);
          this.state.blinkFactor = clamp(1 - closeCurve, 0, 1);
        }
      } else {
        this.state.blinkFactor = 1;
        this.blinkTimer -= dt;
        if (this.blinkTimer <= 0) {
          this.blinkElapsed = 0;
          this.blinkDuration = 0.15 + Math.random() * 0.05;
          this.doubleBlinkQueued = Math.random() < 0.18;
        }
      }
    } else {
      this.state.blinkFactor = 1;
    }

    if (!cfg.enabled) {
      this.state.earMidR = 0;
      this.state.earTipR = 0;
      this.state.earMidL = 0;
      this.state.earTipL = 0;
      this.state.crownTuft = 0;
      this.state.cheekFluff = 0;
      this.state.eyeJellyX = 0;
      this.state.eyeJellyY = 0;
      this.state.lashWiggle = 0;
      this.state.sweaterHem = 0;
      this.state.hoodCollar = 0;
      this.state.drawstringR = 0;
      this.state.drawstringL = 0;
      this.state.armSwayR = 0;
      this.state.armSwayL = 0;
      this.state.tailBase = 0;
      this.state.tailTip = 0;
      return this.state;
    }

    const g = clamp(cfg.gravity, 0.3, 2.5);
    const wind = cfg.wind * (1 + 0.35 * Math.sin(this.time * 2.3));

    const headRollDriver = params.ParamAngleZ / 18 + params.ParamAngleX / 36 + params.ParamBodyAngleZ / 20;
    const headPitchDriver = params.ParamAngleY / 22 + (this.state.breathPhase - 0.5) * 0.18;
    const bodyDriver = params.ParamBodyAngleZ / 14 + params.ParamBodyAngleX / 24;

    // 3. Floppy Ears (R & L) coupled 2-link pendulums
    const earScale = clamp(cfg.earBounce, 0, 2);
    const [earMidR, earTipR] = this.earRChain.step(
      dt,
      headRollDriver + params.ParamEarPerk * 0.35,
      wind + 0.08 * Math.sin(this.time * 1.4),
      g
    );
    const [earMidL, earTipL] = this.earLChain.step(
      dt,
      headRollDriver - params.ParamEarPerk * 0.35,
      wind - 0.08 * Math.cos(this.time * 1.3),
      g
    );
    this.state.earMidR = earMidR * earScale;
    this.state.earTipR = earTipR * earScale;
    this.state.earMidL = earMidL * earScale;
    this.state.earTipL = earTipL * earScale;

    // 4. Crown fur tuft & cheek fluff
    const [tuft] = this.crownTuftChain.step(dt, headRollDriver * 1.15 - headPitchDriver * 0.4, wind * 1.3, g);
    const [cheekFluff] = this.cheekFluffChain.step(dt, headRollDriver * 0.8 + params.ParamCheek * 0.4, wind * 0.4, g);
    this.state.crownTuft = tuft;
    this.state.cheekFluff = cheekFluff;

    // 5. 2D Eye Jelly highlights driven by gaze velocity & head motion
    const gazeVelX = clamp((params.ParamEyeBallX - this.prevGazeX) / dt, -15, 15);
    const gazeVelY = clamp((params.ParamEyeBallY - this.prevGazeY) / dt, -15, 15);
    this.prevGazeX = params.ParamEyeBallX;
    this.prevGazeY = params.ParamEyeBallY;

    const jellyScale = clamp(cfg.eyeJelly, 0, 2);
    const [jx] = this.eyeJellyXChain.step(
      dt,
      params.ParamEyeBallX * 0.55 + params.ParamAngleX / 35 + gazeVelX * 0.06,
      0,
      g
    );
    const [jy] = this.eyeJellyYChain.step(
      dt,
      params.ParamEyeBallY * 0.55 + params.ParamAngleY / 35 + gazeVelY * 0.06,
      0,
      g
    );
    this.state.eyeJellyX = jx * jellyScale;
    this.state.eyeJellyY = jy * jellyScale;

    // 6. Lash wiggle on blink transition
    const effectiveEyeOpen = Math.min(params.ParamEyeLOpen, params.ParamEyeROpen) * this.state.blinkFactor;
    const eyeDelta = effectiveEyeOpen - this.prevEyeOpen;
    this.prevEyeOpen = effectiveEyeOpen;
    const [lashWiggle] = this.lashWiggleChain.step(dt, effectiveEyeOpen + eyeDelta * 2.5, 0, g);
    this.state.lashWiggle = lashWiggle;

    // 7. Heavy knitted sweater hem, hood collar, hoodie drawstrings, and plush arms
    const [hem] = this.sweaterHemChain.step(dt, bodyDriver, wind * 0.55, g);
    const [dsR] = this.drawstringRChain.step(
      dt,
      bodyDriver * 1.25 + headRollDriver * 0.35,
      wind * 1.15 + 0.06 * Math.sin(this.time * 1.9),
      g
    );
    const [dsL] = this.drawstringLChain.step(
      dt,
      bodyDriver * 1.25 + headRollDriver * 0.35,
      wind * 1.15 - 0.06 * Math.cos(this.time * 1.75),
      g
    );
    const [armSway] = this.armSwayChain.step(dt, bodyDriver * 1.2 + params.ParamArmWave * 0.45, wind * 0.45, g);
    this.state.sweaterHem = hem;
    this.state.hoodCollar = hem * 0.55 + headRollDriver * 0.15;
    this.state.drawstringR = dsR;
    this.state.drawstringL = dsL;
    this.state.armSwayR = armSway;
    this.state.armSwayL = -armSway * 0.85;

    // 8. Happy Puppy Tail Wag (energetic periodic wag scaled by ParamTailWag + tailEnergy)
    const wagEnergy = clamp(params.ParamTailWag, 0, 1.5) * clamp(cfg.tailEnergy, 0, 2);
    const wagFreq = 4.2 + wagEnergy * 5.8;
    const wagImpulse = Math.sin(this.time * wagFreq) * (0.45 + wagEnergy * 2.4);
    const [tailBase, tailTip] = this.tailChain.step(dt, bodyDriver * 0.9, wagImpulse + wind * 0.6, g);
    this.state.tailBase = tailBase + Math.sin(this.time * wagFreq) * 0.35 * wagEnergy;
    this.state.tailTip = tailTip + Math.sin(this.time * wagFreq - 0.55) * 0.55 * wagEnergy;

    return this.state;
  }
}
