export type CharacterId = 'xiaobenben' | 'mengmeng';

export interface CharacterProfile {
  id: CharacterId;
  name: string;
  manifestUrl: string;
  accentLight: string;
  accentDark: string;
  accentContainerLight: string;
  accentContainerDark: string;
  accentOnContainerLight: string;
  accentOnContainerDark: string;
}

export const CHARACTERS: CharacterProfile[] = [
  {
    id: 'mengmeng',
    name: '萌萌',
    manifestUrl: './models/mengmeng/rig.json',
    accentLight: '#0284c7',
    accentDark: '#38bdf8',
    accentContainerLight: 'rgba(14, 165, 233, 0.16)',
    accentContainerDark: 'rgba(56, 189, 248, 0.22)',
    accentOnContainerLight: '#075985',
    accentOnContainerDark: '#bae6fd',
  },
  {
    id: 'xiaobenben',
    name: '小笨笨',
    manifestUrl: './model/rig.json',
    accentLight: '#d97706',
    accentDark: '#f59e0b',
    accentContainerLight: 'rgba(245, 158, 11, 0.16)',
    accentContainerDark: 'rgba(245, 158, 11, 0.22)',
    accentOnContainerLight: '#92400e',
    accentOnContainerDark: '#fde68a',
  },
];

export type PartGroup = 'body' | 'accessory' | 'head' | 'face' | 'hair';

export interface RigBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RigPart {
  id: string;
  label: string;
  group: PartGroup;
  src: string;
  zIndex: number;
  bounds: RigBounds;
  pivot: [number, number]; // normalized [0..1] in canvas space
  meshCols: number;
  meshRows: number;
  visible?: boolean;
  stencilWrite?: number; // 1: eye_R, 2: eye_L, 3: mouth, 4: body_inner, 5: face_base
  stencilTest?: number;
  role?: string;
}

export interface RigAnchors {
  canvasW: number;
  canvasH: number;
  neckPivot: [number, number];
  headPivot: [number, number];
  bodyPivot: [number, number];
  eyeR: [number, number];
  eyeL: [number, number];
  nose: [number, number];
  mouth: [number, number];
  muzzle: [number, number];
  earR: [number, number];
  earL: [number, number];
  shoulderR: [number, number];
  shoulderL: [number, number];
  tailPivot: [number, number];
  duckCenter: [number, number];
}

export interface RigManifest {
  version: string;
  name: string;
  canvasWidth: number;
  canvasHeight: number;
  anchors: RigAnchors;
  parts: RigPart[];
}

export interface Live2DParams {
  // Head & Body
  ParamAngleX: number; // -30..30
  ParamAngleY: number; // -30..30
  ParamAngleZ: number; // -30..30
  ParamBodyAngleX: number; // -15..15
  ParamBodyAngleY: number; // -15..15
  ParamBodyAngleZ: number; // -15..15
  ParamBreath: number; // 0..1

  // Eyes
  ParamEyeLOpen: number; // 0..1.2
  ParamEyeROpen: number; // 0..1.2
  ParamEyeLSmile: number; // 0..1
  ParamEyeRSmile: number; // 0..1
  ParamEyeBallX: number; // -1..1
  ParamEyeBallY: number; // -1..1
  ParamEyeStarry: number; // 0..1

  // Brows
  ParamBrowLY: number; // -1..1
  ParamBrowRY: number; // -1..1
  ParamBrowLAngle: number; // -1..1
  ParamBrowRAngle: number; // -1..1
  ParamBrowLForm: number; // -1..1
  ParamBrowRForm: number; // -1..1

  // Mouth (AIUEO + VBridger)
  ParamMouthOpenY: number; // 0..1
  ParamMouthForm: number; // -1..1 (frown..smile)
  ParamMouthFunnel: number; // 0..1 (O/U pout)
  ParamMouthShrug: number; // 0..1
  ParamTongueOut: number; // 0..1

  // Cheeks & Specials
  ParamCheek: number; // 0..1 (blush + puff)
  ParamEarPerk: number; // -1..1 (droop..perk)
  ParamTailWag: number; // 0..1 (tail wag energy)
  ParamArmWave: number; // -1..1 (arm raise/wave)
  ParamNoseTwitch: number; // 0..1
}

export const DEFAULT_PARAMS: Live2DParams = {
  ParamAngleX: 0,
  ParamAngleY: 0,
  ParamAngleZ: 0,
  ParamBodyAngleX: 0,
  ParamBodyAngleY: 0,
  ParamBodyAngleZ: 0,
  ParamBreath: 0.5,

  ParamEyeLOpen: 1,
  ParamEyeROpen: 1,
  ParamEyeLSmile: 0,
  ParamEyeRSmile: 0,
  ParamEyeBallX: 0,
  ParamEyeBallY: 0,
  ParamEyeStarry: 0,

  ParamBrowLY: 0,
  ParamBrowRY: 0,
  ParamBrowLAngle: 0,
  ParamBrowRAngle: 0,
  ParamBrowLForm: 0,
  ParamBrowRForm: 0,

  ParamMouthOpenY: 0,
  ParamMouthForm: 0.25,
  ParamMouthFunnel: 0,
  ParamMouthShrug: 0,
  ParamTongueOut: 0,

  ParamCheek: 0,
  ParamEarPerk: 0,
  ParamTailWag: 0.25,
  ParamArmWave: 0,
  ParamNoseTwitch: 0,
};

export interface PhysicsState {
  earMidR: number;
  earTipR: number;
  earMidL: number;
  earTipL: number;
  crownTuft: number;
  cheekFluff: number;
  eyeJellyX: number;
  eyeJellyY: number;
  lashWiggle: number;
  sweaterHem: number;
  hoodCollar: number;
  drawstringR: number;
  drawstringL: number;
  armSwayR: number;
  armSwayL: number;
  tailBase: number;
  tailTip: number;
  breathPhase: number;
  blinkFactor: number;
}

export interface PhysicsConfig {
  enabled: boolean;
  gravity: number;
  wind: number;
  earBounce: number;
  tailEnergy: number;
  eyeJelly: number;
  autoBlink: boolean;
  autoBreath: boolean;
}

export const DEFAULT_PHYSICS_CONFIG: PhysicsConfig = {
  enabled: true,
  gravity: 1.0,
  wind: 0.0,
  earBounce: 1.0,
  tailEnergy: 1.0,
  eyeJelly: 1.0,
  autoBlink: true,
  autoBreath: true,
};

export type TrackingMode = 'cursor' | 'demo' | 'face' | 'manual';
export type StageBackground = 'studio' | 'warm' | 'grid' | 'chroma';
export type ThemeMode = 'light' | 'dark';
export type VowelKey = 'A' | 'I' | 'U' | 'E' | 'O' | null;

export interface TrackingTelemetry {
  active: boolean;
  loading: boolean;
  faceDetected: boolean;
  privacyMode: boolean;
  micActive: boolean;
  fps: number;
  yaw: number;
  pitch: number;
  roll: number;
  error: string | null;
}

export interface ExpressionPreset {
  id: string;
  labelKey: string;
  params: Partial<Live2DParams>;
}

export interface ParamDefinition {
  key: keyof Live2DParams;
  labelKey: string;
  category: 'head' | 'eyes' | 'mouth' | 'plush';
  min: number;
  max: number;
  step: number;
  defaultValue: number;
}
