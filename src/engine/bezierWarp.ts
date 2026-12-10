/**
 * Core Zero-SDK Live2D Mathematical Deformers & Physics3 Coupled Pendulum Chains
 * - 4x4 Cubic Bézier Surface FFD (16 control points via Bernstein polynomials)
 * - 1D Cubic Bézier Path Deformer (4 control points)
 * - MultiPendulumChain (coupled damped spring-pendulum ODE solver)
 */

export interface Vec2 {
  x: number;
  y: number;
}

// Cubic Bernstein basis polynomials B_0..3(t)
export function bernstein3(t: number): [number, number, number, number] {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return [mt2 * mt, 3 * mt2 * t, 3 * mt * t2, t2 * t];
}

/**
 * 1D Cubic Bézier displacement curve evaluated at u in [0, 1]
 */
export function evalBezier1D(
  u: number,
  p0: number,
  p1: number,
  p2: number,
  p3: number
): number {
  const [b0, b1, b2, b3] = bernstein3(Math.max(0, Math.min(1, u)));
  return b0 * p0 + b1 * p1 + b2 * p2 + b3 * p3;
}

/**
 * 1D Cubic Bézier 2D path deformer
 */
export function evalBezierPath2D(
  u: number,
  p0: Vec2,
  p1: Vec2,
  p2: Vec2,
  p3: Vec2
): Vec2 {
  const [b0, b1, b2, b3] = bernstein3(Math.max(0, Math.min(1, u)));
  return {
    x: b0 * p0.x + b1 * p1.x + b2 * p2.x + b3 * p3.x,
    y: b0 * p0.y + b1 * p1.y + b2 * p2.y + b3 * p3.y,
  };
}

/**
 * 4x4 Cubic Bézier Surface Free-Form Deformation (FFD)
 * gridX / gridY are flat length-16 arrays of displacement offsets (row-major j*4 + i).
 */
export function evalBezierSurfaceOffset(
  u: number,
  v: number,
  gridX: Float32Array | number[],
  gridY: Float32Array | number[]
): Vec2 {
  const bu = bernstein3(Math.max(0, Math.min(1, u)));
  const bv = bernstein3(Math.max(0, Math.min(1, v)));
  let dx = 0;
  let dy = 0;
  for (let j = 0; j < 4; j++) {
    const wv = bv[j];
    const row = j * 4;
    for (let i = 0; i < 4; i++) {
      const w = wv * bu[i];
      dx += w * gridX[row + i];
      dy += w * gridY[row + i];
    }
  }
  return { x: dx, y: dy };
}

/**
 * Create a neutral 4x4 FFD offset lattice (16 zeroes)
 */
export function createZeroLattice(): Float32Array {
  return new Float32Array(16);
}

export interface PendulumLinkConfig {
  length: number;
  reaction: number;
  damping: number;
  stiffness: number;
  scale: number;
  maxAngle?: number;
}

interface PendulumLinkState {
  angle: number;
  velocity: number;
  prevAngle: number;
}

/**
 * Live2D Physics3-inspired Multi-Pendulum Coupled Spring Chain
 * Each child link inherits parent angular velocity and acceleration with configurable coupling.
 */
export class MultiPendulumChain {
  private configs: PendulumLinkConfig[];
  private states: PendulumLinkState[];
  private prevInput = 0;
  private prevInputVel = 0;

  constructor(configs: PendulumLinkConfig[]) {
    this.configs = configs;
    this.states = configs.map(() => ({ angle: 0, velocity: 0, prevAngle: 0 }));
  }

  reset(): void {
    this.prevInput = 0;
    this.prevInputVel = 0;
    for (const s of this.states) {
      s.angle = 0;
      s.velocity = 0;
      s.prevAngle = 0;
    }
  }

  /**
   * Step the coupled pendulum chain with sub-stepping for unconditional stability.
   * @param dt Delta time in seconds (clamped to [0.001, 0.05])
   * @param driverPos Driving position/angle signal (e.g. head X/Z motion)
   * @param externalForce Wind / periodic wagging impulse
   * @param gravityScale Multiplier for restoring stiffness
   */
  step(
    dt: number,
    driverPos: number,
    externalForce = 0,
    gravityScale = 1.0
  ): number[] {
    const safeDt = Math.max(0.001, Math.min(0.05, dt));
    const driverVel = (driverPos - this.prevInput) / safeDt;
    const driverAcc = Math.max(-40, Math.min(40, (driverVel - this.prevInputVel) / safeDt));
    this.prevInput = driverPos;
    this.prevInputVel = driverVel;

    const subSteps = 2;
    const h = safeDt / subSteps;

    for (let step = 0; step < subSteps; step++) {
      let parentAngle = driverPos;
      let parentVel = driverVel;
      let parentAcc = driverAcc;

      for (let i = 0; i < this.states.length; i++) {
        const cfg = this.configs[i];
        const st = this.states[i];

        const invLen = 1 / Math.max(0.15, cfg.length);
        // Inertial whip coupling from parent acceleration + velocity drag + spring restoring force
        const inertialForce = (-parentAcc * 0.085 - parentVel * 0.22) * cfg.reaction * invLen;
        const targetAngle = parentAngle * 0.14 + externalForce * 0.15;
        const springForce = -cfg.stiffness * gravityScale * (st.angle - targetAngle) * invLen;
        const dampingForce = -cfg.damping * st.velocity;

        const acc = inertialForce + springForce + dampingForce;
        st.prevAngle = st.angle;
        st.velocity += acc * h;
        st.angle += st.velocity * h;

        const limit = cfg.maxAngle ?? 1.6;
        if (st.angle > limit) {
          st.angle = limit;
          if (st.velocity > 0) st.velocity *= -0.25;
        } else if (st.angle < -limit) {
          st.angle = -limit;
          if (st.velocity < 0) st.velocity *= -0.25;
        }

        // Propagate child coupling
        parentAcc = acc;
        parentVel = st.velocity;
        parentAngle = st.angle;
      }
    }

    return this.states.map((st, idx) => st.angle * this.configs[idx].scale);
  }

  getOutputs(): number[] {
    return this.states.map((st, idx) => st.angle * this.configs[idx].scale);
  }
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}
