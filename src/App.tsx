import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  Camera,
  Eye,
  EyeOff,
  Grid3X3,
  Mic,
  Minus,
  Moon,
  Palette,
  Plus,
  RotateCcw,
  Shield,
  Sun,
  Video,
} from 'lucide-react';
import { clamp, lerp } from './engine/bezierWarp';
import { LocalFaceTracker } from './engine/faceTracker';
import { PhysicsEngine } from './engine/physics';
import { EXPRESSION_PRESETS, PARAM_DEFINITIONS, VOWEL_PRESETS } from './engine/presets';
import { getSpeechEngine, type MouthLipSyncSample } from './engine/speech';
import type { CloudProviderId } from './engine/ttsProviders';
import {
  CHARACTERS,
  DEFAULT_PARAMS,
  DEFAULT_PHYSICS_CONFIG,
  type CharacterId,
  type Live2DParams,
  type PartGroup,
  type PhysicsConfig,
  type RigManifest,
  type RigPart,
  type StageBackground,
  type ThemeMode,
  type TrackingMode,
  type TrackingTelemetry,
  type VowelKey,
} from './engine/types';
import { WebGL2Live2DRenderer, type ViewTransform } from './engine/webglRenderer';
import { LayerLightbox } from './components/LayerLightbox';
import { MobileStudioChrome, type MobileSheetTab } from './components/MobileStudioChrome';
import { SpeechPanel } from './components/SpeechPanel';
import { t, type Locale } from './i18n/translations';

declare global {
  interface Window {
    __studioDemo?: {
      setMockTracking: (opts: {
        active: boolean;
        privacyMode?: boolean;
        yaw?: number;
        pitch?: number;
        roll?: number;
        mouthOpen?: number;
        eyeOpen?: number;
        fps?: number;
      }) => void;
      setRenderView: (view: Partial<ViewTransform>) => void;
      setCursorTarget: (x: number, y: number) => void;
      setParams: (patch: Partial<Live2DParams>) => void;
      setMode: (m: TrackingMode) => void;
      setTheme: (th: ThemeMode) => void;
      setWireframe: (wf: boolean) => void;
      setMobileSheet: (sheet: MobileSheetTab) => void;
      selectExpression: (id: string) => void;
      selectVowel: (v: VowelKey) => void;
      setCharacter: (id: CharacterId) => void;
      setInspectorTab: (tab: 'params' | 'layers' | 'physics' | 'speech') => void;
      setSpeechProvider: (id: CloudProviderId) => void;
      startMockSpeech: (text: string) => Promise<void>;
      stopSpeech: () => void;
    };
  }
}

const BACKGROUNDS: StageBackground[] = ['studio', 'warm', 'grid', 'chroma'];

export default function App() {
  const [activeCharId, setActiveCharId] = useState<CharacterId>('mengmeng');
  const [isMobile, setIsMobile] = useState<boolean>(() => window.innerWidth < 1024);
  const [locale, setLocale] = useState<Locale>('zh-CN');
  const [theme, setTheme] = useState<ThemeMode>('light');
  const [bg, setBg] = useState<StageBackground>('studio');
  const [mode, setMode] = useState<TrackingMode>('cursor');
  const [wireframe, setWireframe] = useState(false);

  const [manifest, setManifest] = useState<RigManifest | null>(null);
  const [fps, setFps] = useState(60);
  const [zoomUi, setZoomUi] = useState(1);

  const [activeExpression, setActiveExpression] = useState<string>('neutral');
  const [activeVowel, setActiveVowel] = useState<VowelKey>(null);
  const [inspectorTab, setInspectorTab] = useState<'params' | 'layers' | 'physics' | 'speech'>('params');
  const speechEngine = getSpeechEngine();
  const speechState = useSyncExternalStore(speechEngine.subscribe, speechEngine.getSnapshot);
  const [paramCat, setParamCat] = useState<'all' | 'head' | 'eyes' | 'mouth' | 'plush'>('all');
  const [layerCat, setLayerCat] = useState<'all' | PartGroup>('all');
  const [mobileSheet, setMobileSheet] = useState<MobileSheetTab>(null);

  const [paramsUi, setParamsUi] = useState<Live2DParams>({ ...DEFAULT_PARAMS });
  const [physicsCfg, setPhysicsCfg] = useState<PhysicsConfig>({ ...DEFAULT_PHYSICS_CONFIG });
  const [hiddenParts, setHiddenParts] = useState<Set<string>>(() => new Set());
  const [inspectedPart, setInspectedPart] = useState<RigPart | null>(null);

  // Face tracking settings & telemetry
  const [smoothing, setSmoothing] = useState(0.35);
  const [headGain, setHeadGain] = useState(1.15);
  const [expressionGain, setExpressionGain] = useState(1.15);
  const [telemetry, setTelemetry] = useState<TrackingTelemetry>({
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
  });

  // Mutable high-frequency animation refs
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<WebGL2Live2DRenderer | null>(null);
  const physicsEngineRef = useRef<PhysicsEngine>(new PhysicsEngine());
  const trackerRef = useRef<LocalFaceTracker>(new LocalFaceTracker());

  const currentParamsRef = useRef<Live2DParams>({ ...DEFAULT_PARAMS });
  const targetParamsRef = useRef<Live2DParams>({ ...DEFAULT_PARAMS });
  const renderParamsRef = useRef<Live2DParams>({ ...DEFAULT_PARAMS });
  const lipSyncSampleRef = useRef<MouthLipSyncSample>({
    open: 0,
    form: 0.25,
    funnel: 0,
    tongue: 0,
    headNod: 0,
  });
  const physicsCfgRef = useRef<PhysicsConfig>(physicsCfg);
  const modeRef = useRef<TrackingMode>(mode);
  const wireframeRef = useRef<boolean>(wireframe);
  const isMobileRef = useRef<boolean>(isMobile);
  const mobileSheetRef = useRef<MobileSheetTab>(mobileSheet);
  const trackerOptsRef = useRef({
    smoothing,
    headGain,
    expressionGain,
    privacyMode: telemetry.privacyMode,
  });

  // View transform + mobile sheet conservative auto-framing lift
  const userViewRef = useRef<ViewTransform>({ zoom: 1.0, panX: 0, panY: 0 });
  const sheetAutoOffsetRef = useRef<{ panY: number; zoomAdd: number }>({ panY: 0, zoomAdd: 0 });
  const cursorTargetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  // Mock tracking state for Playwright QA & showcase
  const mockTrackingRef = useRef<{
    active: boolean;
    privacyMode: boolean;
    yaw: number;
    pitch: number;
    roll: number;
    mouthOpen: number;
    eyeOpen: number;
    fps: number;
  }>({
    active: false,
    privacyMode: true,
    yaw: 0,
    pitch: 0,
    roll: 0,
    mouthOpen: 0.2,
    eyeOpen: 1,
    fps: 30,
  });

  // Multi-touch gesture tracking refs
  const touchStateRef = useRef<{
    mode: 'none' | 'single' | 'pinch';
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    startDist: number;
    startZoom: number;
    startMidX: number;
    startMidY: number;
    lastTapTime: number;
    lastTapX: number;
    lastTapY: number;
  }>({
    mode: 'none',
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
    startDist: 1,
    startZoom: 1,
    startMidX: 0,
    startMidY: 0,
    lastTapTime: 0,
    lastTapX: 0,
    lastTapY: 0,
  });

  // Keep refs synchronized with React state
  useEffect(() => {
    physicsCfgRef.current = physicsCfg;
  }, [physicsCfg]);
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  useEffect(() => {
    wireframeRef.current = wireframe;
  }, [wireframe]);
  useEffect(() => {
    isMobileRef.current = isMobile;
  }, [isMobile]);
  useEffect(() => {
    mobileSheetRef.current = mobileSheet;
  }, [mobileSheet]);
  useEffect(() => {
    trackerOptsRef.current = {
      smoothing,
      headGain,
      expressionGain,
      privacyMode: telemetry.privacyMode,
    };
  }, [smoothing, headGain, expressionGain, telemetry.privacyMode]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    const profile = CHARACTERS.find((c) => c.id === activeCharId) ?? CHARACTERS[0];
    document.title = profile.name;
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty(
      '--md-sys-color-primary',
      theme === 'dark' ? profile.accentDark : profile.accentLight
    );
    rootStyle.setProperty(
      '--md-sys-color-primary-container',
      theme === 'dark' ? profile.accentContainerDark : profile.accentContainerLight
    );
    rootStyle.setProperty(
      '--md-sys-color-on-primary-container',
      theme === 'dark' ? profile.accentOnContainerDark : profile.accentOnContainerLight
    );
  }, [theme, activeCharId]);

  const handleSelectCharacter = useCallback((id: CharacterId) => {
    setActiveCharId((prev) => {
      if (prev === id) return prev;
      const profile = CHARACTERS.find((c) => c.id === id);
      if (profile && rendererRef.current) {
        rendererRef.current.showAllParts();
        setHiddenParts(new Set());
        setInspectedPart(null);
        physicsEngineRef.current.reset();
        rendererRef.current
          .loadRig(profile.manifestUrl)
          .then((m) => setManifest(m))
          .catch((err) => console.error('Failed to switch character rig:', err));
      }
      return id;
    });
  }, []);

  // Responsive viewport listener
  useEffect(() => {
    const onResize = () => {
      const mob = window.innerWidth < 1024;
      setIsMobile(mob);
      if (rendererRef.current && canvasRef.current) {
        const rect = canvasRef.current.getBoundingClientRect();
        rendererRef.current.resize(rect.width, rect.height, Math.min(window.devicePixelRatio || 1, 2));
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Keep FaceTracker attached to currently mounted <video> & <canvas>
  useEffect(() => {
    trackerRef.current.attachElements(videoRef.current, overlayRef.current);
  }, [isMobile, mobileSheet]);

  const applyExpression = useCallback((id: string) => {
    const preset = EXPRESSION_PRESETS.find((e) => e.id === id);
    if (!preset) return;
    setActiveExpression(id);
    setActiveVowel(null);
    targetParamsRef.current = {
      ...targetParamsRef.current,
      ...preset.params,
    };
  }, []);

  const applyVowel = useCallback((v: VowelKey) => {
    setActiveVowel(v);
    if (!v) {
      targetParamsRef.current = {
        ...targetParamsRef.current,
        ParamMouthOpenY: 0,
        ParamMouthFunnel: 0,
        ParamTongueOut: 0,
      };
      return;
    }
    targetParamsRef.current = {
      ...targetParamsRef.current,
      ...VOWEL_PRESETS[v],
    };
  }, []);

  const handleParamChange = useCallback((key: keyof Live2DParams, val: number) => {
    setMode('manual');
    targetParamsRef.current[key] = val;
    currentParamsRef.current[key] = val;
    setParamsUi((prev) => ({ ...prev, [key]: val }));
  }, []);

  const handleResetAllParams = useCallback(() => {
    setActiveExpression('neutral');
    setActiveVowel(null);
    targetParamsRef.current = { ...DEFAULT_PARAMS };
    currentParamsRef.current = { ...DEFAULT_PARAMS };
    setParamsUi({ ...DEFAULT_PARAMS });
    physicsEngineRef.current.reset();
  }, []);

  const handleResetView = useCallback(() => {
    userViewRef.current = { zoom: 1.0, panX: 0, panY: 0 };
    setZoomUi(1.0);
  }, []);

  const handleZoomStep = useCallback((delta: number) => {
    const next = clamp(Number((userViewRef.current.zoom + delta).toFixed(2)), 0.45, 2.6);
    userViewRef.current.zoom = next;
    setZoomUi(next);
  }, []);

  const handleToggleTracking = useCallback(async () => {
    const tracker = trackerRef.current;
    if (tracker.telemetry.active || mockTrackingRef.current.active) {
      mockTrackingRef.current.active = false;
      tracker.stop();
      setTelemetry({ ...tracker.telemetry });
      if (modeRef.current === 'face') setMode('cursor');
      return;
    }
    setMode('face');
    setTelemetry((prev) => ({ ...prev, loading: true, error: null }));
    const ok = await tracker.start(trackerOptsRef.current.privacyMode);
    setTelemetry({ ...tracker.telemetry });
    if (!ok) {
      setMode('cursor');
    }
  }, []);

  const handleTogglePrivacy = useCallback(() => {
    setTelemetry((prev) => {
      const nextPrivacy = !prev.privacyMode;
      trackerRef.current.telemetry.privacyMode = nextPrivacy;
      trackerOptsRef.current.privacyMode = nextPrivacy;
      mockTrackingRef.current.privacyMode = nextPrivacy;
      return { ...prev, privacyMode: nextPrivacy };
    });
  }, []);

  const handleToggleMic = useCallback(async () => {
    await trackerRef.current.toggleMic();
    setTelemetry({ ...trackerRef.current.telemetry });
  }, []);

  const handleCalibrateNeutral = useCallback(() => {
    trackerRef.current.calibrateNeutral();
  }, []);

  const handleTogglePartVisible = useCallback((id: string) => {
    setHiddenParts((prev) => {
      const next = new Set(prev);
      const willHide = !next.has(id);
      if (willHide) next.add(id);
      else next.delete(id);
      rendererRef.current?.setPartHidden(id, willHide);
      return next;
    });
  }, []);

  const handleShowAllParts = useCallback(() => {
    rendererRef.current?.showAllParts();
    setHiddenParts(new Set());
  }, []);

  const handleSnapshot = useCallback(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    const url = renderer.captureSnapshot();
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeCharId}-live2d-${Date.now()}.png`;
    a.click();
  }, [activeCharId]);

  const handleCycleBackground = useCallback(() => {
    setBg((prev) => BACKGROUNDS[(BACKGROUNDS.indexOf(prev) + 1) % BACKGROUNDS.length]);
  }, []);

  const handleModeChange = useCallback(
    (nextMode: TrackingMode) => {
      setMode(nextMode);
      if (nextMode === 'face' && !trackerRef.current.telemetry.active && !mockTrackingRef.current.active) {
        if (isMobileRef.current) setMobileSheet('track');
      }
    },
    []
  );

  // Initialize WebGL2 renderer & main 60 FPS loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let disposed = false;
    let rafId = 0;

    const renderer = new WebGL2Live2DRenderer(canvas);
    rendererRef.current = renderer;
    const rect = canvas.getBoundingClientRect();
    renderer.resize(rect.width, rect.height, Math.min(window.devicePixelRatio || 1, 2));

    renderer
      .loadRig(CHARACTERS[0].manifestUrl)
      .then((m) => {
        if (!disposed) setManifest(m);
      })
      .catch((err) => {
        console.error('Failed to load rig:', err);
      });

    let lastTime = performance.now();
    let fpsAccum = 0;
    let fpsFrames = 0;
    let uiSyncAccum = 0;
    let demoTime = 0;
    let lastDetectedState = false;

    const frame = (now: number) => {
      if (disposed) return;
      const dt = clamp((now - lastTime) / 1000, 0.001, 0.05);
      lastTime = now;

      fpsAccum += dt;
      fpsFrames += 1;
      if (fpsAccum >= 0.45) {
        setFps(Math.round(fpsFrames / fpsAccum));
        fpsAccum = 0;
        fpsFrames = 0;
      }

      const activeMode = modeRef.current;
      const target = targetParamsRef.current;
      const cur = currentParamsRef.current;

      if (activeMode === 'cursor') {
        const cx = clamp(cursorTargetRef.current.x, -1, 1);
        const cy = clamp(cursorTargetRef.current.y, -1, 1);
        target.ParamAngleX = cx * 20;
        target.ParamAngleY = cy * 15;
        target.ParamAngleZ = cx * 7.5;
        target.ParamBodyAngleX = cx * 7.5;
        target.ParamBodyAngleY = cy * 5;
        target.ParamBodyAngleZ = cx * 4.5;
        target.ParamEyeBallX = cx * 0.85;
        target.ParamEyeBallY = cy * 0.75;
      } else if (activeMode === 'demo') {
        demoTime += dt;
        // Natural human/plush pose bounds: |AngleX| <= 20, |AngleY| <= 14, |AngleZ| <= 11
        target.ParamAngleX = Math.sin(demoTime * 0.85) * 18;
        target.ParamAngleY = Math.sin(demoTime * 1.15) * 11;
        target.ParamAngleZ = Math.sin(demoTime * 0.7 + 0.6) * 9.5;
        target.ParamBodyAngleX = Math.sin(demoTime * 0.85 - 0.3) * 7;
        target.ParamBodyAngleZ = Math.sin(demoTime * 0.7 - 0.25) * 6;
        target.ParamEyeBallX = Math.sin(demoTime * 1.35) * 0.75;
        target.ParamEyeBallY = Math.cos(demoTime * 0.95) * 0.45;
        target.ParamEarPerk = Math.sin(demoTime * 1.6) * 0.45;
        target.ParamTailWag = 0.55 + 0.35 * Math.sin(demoTime * 0.8);
        target.ParamArmWave = Math.sin(demoTime * 1.4) * 0.22;
      } else if (activeMode === 'face') {
        if (mockTrackingRef.current.active) {
          const mk = mockTrackingRef.current;
          target.ParamAngleX = clamp(mk.yaw, -24, 24);
          target.ParamAngleY = clamp(mk.pitch, -18, 18);
          target.ParamAngleZ = clamp(mk.roll, -18, 18);
          target.ParamBodyAngleX = clamp(mk.yaw * 0.35, -10, 10);
          target.ParamBodyAngleZ = clamp(mk.roll * 0.32, -10, 10);
          target.ParamMouthOpenY = clamp(mk.mouthOpen, 0, 1);
          target.ParamEyeLOpen = clamp(mk.eyeOpen, 0, 1.15);
          target.ParamEyeROpen = clamp(mk.eyeOpen, 0, 1.15);
          trackerRef.current.drawMockPrivacyWireframe(mk.yaw, mk.pitch, mk.roll, mk.mouthOpen, mk.eyeOpen);
        } else {
          const tracked = trackerRef.current.processFrame(trackerOptsRef.current);
          if (tracked) {
            Object.assign(target, tracked);
          }
          // CRITICAL: Always trigger UI telemetry sync IMMEDIATELY when faceDetected flips!
          const latest = trackerRef.current.telemetry;
          if (latest.faceDetected !== lastDetectedState) {
            lastDetectedState = latest.faceDetected;
            setTelemetry({ ...latest });
          }
        }
      }

      // Smooth interpolation toward target parameters
      const lerpFactor = activeMode === 'manual' ? 1.0 : clamp(dt * 11.5, 0.08, 0.45);
      (Object.keys(cur) as Array<keyof Live2DParams>).forEach((k) => {
        cur[k] = lerp(cur[k], target[k], lerpFactor);
      });

      // Overlay real-audio hybrid LipSync onto a scratch renderParams copy so user sliders/expressions stay clean
      const renderP = renderParamsRef.current;
      Object.assign(renderP, cur);
      const lipOut = lipSyncSampleRef.current;
      if (getSpeechEngine().sampleMouth(lipOut, dt)) {
        renderP.ParamMouthOpenY = lipOut.open;
        renderP.ParamMouthForm = lipOut.form;
        renderP.ParamMouthFunnel = lipOut.funnel;
        renderP.ParamTongueOut = lipOut.tongue;
        renderP.ParamAngleY = clamp(renderP.ParamAngleY + lipOut.headNod, -28, 28);
      }

      // Step Physics3 coupled pendulum chains
      const phys = physicsEngineRef.current.step(dt, renderP, physicsCfgRef.current);

      // Mobile smart conservative auto-framing lift when bottom sheet is open (never clips ears/tuft!)
      const activeMobSheet = isMobileRef.current ? mobileSheetRef.current : null;
      const targetPanYOffset = activeMobSheet
        ? activeMobSheet === 'expr' || activeMobSheet === 'params'
          ? 0.1
          : 0.08
        : 0;
      const targetZoomAdd = 0;
      sheetAutoOffsetRef.current.panY = lerp(sheetAutoOffsetRef.current.panY, targetPanYOffset, clamp(dt * 9, 0.05, 0.3));
      sheetAutoOffsetRef.current.zoomAdd = lerp(sheetAutoOffsetRef.current.zoomAdd, targetZoomAdd, clamp(dt * 9, 0.05, 0.3));

      const finalView: ViewTransform = {
        zoom: clamp(userViewRef.current.zoom + sheetAutoOffsetRef.current.zoomAdd, 0.45, 2.6),
        panX: userViewRef.current.panX,
        panY: userViewRef.current.panY + sheetAutoOffsetRef.current.panY,
      };

      renderer.render(renderP, phys, finalView, wireframeRef.current);

      // Throttled ~15 Hz UI state sync for sliders & telemetry numbers
      uiSyncAccum += dt;
      if (uiSyncAccum >= 0.066) {
        uiSyncAccum = 0;
        setParamsUi({ ...renderP });
        if (trackerRef.current.telemetry.active && !mockTrackingRef.current.active) {
          setTelemetry({ ...trackerRef.current.telemetry });
        }
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      trackerRef.current.stop();
      renderer.dispose();
    };
  }, []);

  // Desktop pointer cursor-follow (explicitly ignore touch pointers so custom touch gestures never conflict!)
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (modeRef.current !== 'cursor') return;
      const nx = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      const ny = 1 - (e.clientY / Math.max(1, window.innerHeight)) * 2;
      cursorTargetRef.current = { x: clamp(nx, -1, 1), y: clamp(ny, -1, 1) };
    };
    window.addEventListener('pointermove', onPointerMove);
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, []);

  // Expose inert window.__studioDemo bridge for Playwright QA & demo video recording
  useEffect(() => {
    window.__studioDemo = {
      setMockTracking: (opts) => {
        mockTrackingRef.current = {
          active: opts.active,
          privacyMode: opts.privacyMode ?? true,
          yaw: opts.yaw ?? 8.5,
          pitch: opts.pitch ?? -4.2,
          roll: opts.roll ?? 3.1,
          mouthOpen: opts.mouthOpen ?? 0.25,
          eyeOpen: opts.eyeOpen ?? 1.0,
          fps: opts.fps ?? 30,
        };
        if (opts.active) {
          setMode('face');
          setTelemetry({
            active: true,
            loading: false,
            faceDetected: true,
            privacyMode: mockTrackingRef.current.privacyMode,
            micActive: false,
            fps: mockTrackingRef.current.fps,
            yaw: mockTrackingRef.current.yaw,
            pitch: mockTrackingRef.current.pitch,
            roll: mockTrackingRef.current.roll,
            error: null,
          });
        } else {
          setTelemetry((prev) => ({
            ...prev,
            active: false,
            faceDetected: false,
            fps: 0,
          }));
        }
      },
      setRenderView: (v) => {
        userViewRef.current = { ...userViewRef.current, ...v };
        if (v.zoom !== undefined) setZoomUi(v.zoom);
      },
      setCursorTarget: (x, y) => {
        cursorTargetRef.current = { x, y };
      },
      setParams: (patch) => {
        setMode('manual');
        targetParamsRef.current = { ...targetParamsRef.current, ...patch };
        currentParamsRef.current = { ...currentParamsRef.current, ...patch };
        setParamsUi({ ...currentParamsRef.current });
      },
      setMode: (m) => setMode(m),
      setTheme: (th) => setTheme(th),
      setWireframe: (wf) => setWireframe(wf),
      setMobileSheet: (sheet) => setMobileSheet(sheet),
      selectExpression: (id) => applyExpression(id),
      selectVowel: (v) => applyVowel(v),
      setCharacter: (id) => handleSelectCharacter(id),
      setInspectorTab: (tab) => setInspectorTab(tab),
      setSpeechProvider: (id) => getSpeechEngine().setProvider(id),
      startMockSpeech: (txt) => getSpeechEngine().startMockLipSync(txt),
      stopSpeech: () => getSpeechEngine().stop(),
    };
    return () => {
      delete window.__studioDemo;
    };
  }, [applyExpression, applyVowel, handleSelectCharacter]);

  // Canvas wheel zoom & native multi-touch gestures (1-finger look-at/pan, 2-finger pinch-zoom+pan, double-tap reset)
  const handleCanvasWheel: React.WheelEventHandler<HTMLCanvasElement> = (e) => {
    const delta = e.deltaY < 0 ? 0.1 : -0.1;
    handleZoomStep(delta);
  };

  const handleTouchStart: React.TouchEventHandler<HTMLCanvasElement> = (e) => {
    const ts = touchStateRef.current;
    if (e.touches.length === 1) {
      const t0 = e.touches[0];
      const now = performance.now();
      if (
        now - ts.lastTapTime < 280 &&
        Math.hypot(t0.clientX - ts.lastTapX, t0.clientY - ts.lastTapY) < 24
      ) {
        handleResetView();
        ts.lastTapTime = 0;
        return;
      }
      ts.lastTapTime = now;
      ts.lastTapX = t0.clientX;
      ts.lastTapY = t0.clientY;

      ts.mode = 'single';
      ts.startX = t0.clientX;
      ts.startY = t0.clientY;
      ts.startPanX = userViewRef.current.panX;
      ts.startPanY = userViewRef.current.panY;

      if (modeRef.current === 'cursor') {
        const nx = (t0.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
        const ny = 1 - (t0.clientY / Math.max(1, window.innerHeight)) * 2;
        cursorTargetRef.current = { x: clamp(nx, -1, 1), y: clamp(ny, -1, 1) };
      }
    } else if (e.touches.length >= 2) {
      const [a, b] = [e.touches[0], e.touches[1]];
      ts.mode = 'pinch';
      ts.startDist = Math.max(10, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));
      ts.startZoom = userViewRef.current.zoom;
      ts.startMidX = (a.clientX + b.clientX) * 0.5;
      ts.startMidY = (a.clientY + b.clientY) * 0.5;
      ts.startPanX = userViewRef.current.panX;
      ts.startPanY = userViewRef.current.panY;
    }
  };

  const handleTouchMove: React.TouchEventHandler<HTMLCanvasElement> = (e) => {
    const ts = touchStateRef.current;
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);

    if (e.touches.length === 1 && ts.mode === 'single') {
      const t0 = e.touches[0];
      if (modeRef.current === 'cursor') {
        const nx = (t0.clientX / w) * 2 - 1;
        const ny = 1 - (t0.clientY / h) * 2;
        cursorTargetRef.current = { x: clamp(nx, -1, 1), y: clamp(ny, -1, 1) };
      } else {
        const dx = ((t0.clientX - ts.startX) / w) * 2;
        const dy = -((t0.clientY - ts.startY) / h) * 2;
        userViewRef.current.panX = clamp(ts.startPanX + dx, -0.9, 0.9);
        userViewRef.current.panY = clamp(ts.startPanY + dy, -0.9, 0.9);
      }
    } else if (e.touches.length >= 2 && ts.mode === 'pinch') {
      const [a, b] = [e.touches[0], e.touches[1]];
      const dist = Math.max(10, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));
      const midX = (a.clientX + b.clientX) * 0.5;
      const midY = (a.clientY + b.clientY) * 0.5;
      const nextZoom = clamp(ts.startZoom * (dist / ts.startDist), 0.45, 2.6);
      userViewRef.current.zoom = nextZoom;
      userViewRef.current.panX = clamp(ts.startPanX + ((midX - ts.startMidX) / w) * 2, -0.9, 0.9);
      userViewRef.current.panY = clamp(ts.startPanY - ((midY - ts.startMidY) / h) * 2, -0.9, 0.9);
      setZoomUi(Number(nextZoom.toFixed(2)));
    }
  };

  const handleTouchEnd: React.TouchEventHandler<HTMLCanvasElement> = () => {
    touchStateRef.current.mode = 'none';
  };

  const parts = manifest?.parts ?? [];
  const filteredParams =
    paramCat === 'all' ? PARAM_DEFINITIONS : PARAM_DEFINITIONS.filter((p) => p.category === paramCat);
  const filteredParts =
    layerCat === 'all' ? parts : parts.filter((p) => p.group === layerCat);

  return (
    <div className={`studio-root stage-bg-${bg}`}>
      {/* Full-Bleed Zero-SDK WebGL2 Live2D Canvas */}
      <canvas
        ref={canvasRef}
        className="webgl-canvas"
        onWheel={handleCanvasWheel}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      />

      {isMobile ? (
        <MobileStudioChrome
          activeCharacter={activeCharId}
          onSelectCharacter={handleSelectCharacter}
          speechSpeaking={speechState.status === 'speaking'}
          locale={locale}
          fps={fps}
          mode={mode}
          onModeChange={handleModeChange}
          wireframe={wireframe}
          onToggleWireframe={() => setWireframe((w) => !w)}
          onCycleBackground={handleCycleBackground}
          onSnapshot={handleSnapshot}
          theme={theme}
          onToggleTheme={() => setTheme((th) => (th === 'light' ? 'dark' : 'light'))}
          onResetView={handleResetView}
          activeSheet={mobileSheet}
          onSheetChange={setMobileSheet}
          activeExpression={activeExpression}
          onSelectExpression={applyExpression}
          activeVowel={activeVowel}
          onSelectVowel={applyVowel}
          params={paramsUi}
          onParamChange={handleParamChange}
          onResetAllParams={handleResetAllParams}
          parts={parts}
          hiddenParts={hiddenParts}
          onTogglePartVisible={handleTogglePartVisible}
          onShowAllParts={handleShowAllParts}
          onInspectPart={setInspectedPart}
          physics={physicsCfg}
          onPhysicsChange={(patch) => setPhysicsCfg((prev) => ({ ...prev, ...patch }))}
          telemetry={telemetry}
          smoothing={smoothing}
          headGain={headGain}
          expressionGain={expressionGain}
          onSmoothingChange={setSmoothing}
          onHeadGainChange={setHeadGain}
          onExpressionGainChange={setExpressionGain}
          onToggleTracking={handleToggleTracking}
          onTogglePrivacy={handleTogglePrivacy}
          onToggleMic={handleToggleMic}
          onCalibrateNeutral={handleCalibrateNeutral}
          videoRef={videoRef}
          overlayRef={overlayRef}
        />
      ) : (
        <>
          {/* Desktop Top Floating Toolbar — Top-Left Character Switcher (小笨笨 / 萌萌) */}
          <header className="desktop-topbar">
            <div className="character-switcher glass-pill" role="tablist" aria-label="Character Switcher">
              {CHARACTERS.map((ch) => (
                <button
                  key={ch.id}
                  className={`char-switch-btn ${activeCharId === ch.id ? 'active' : ''}`}
                  onClick={() => handleSelectCharacter(ch.id)}
                >
                  {ch.name}
                </button>
              ))}
            </div>

            <div className="segmented-control glass-pill" role="tablist">
              {(['cursor', 'demo', 'face', 'manual'] as TrackingMode[]).map((m) => (
                <button
                  key={m}
                  className={`seg-btn ${mode === m ? 'active' : ''}`}
                  onClick={() => handleModeChange(m)}
                >
                  {t(locale, `mode.${m}`)}
                </button>
              ))}
            </div>

            <div className="toolbar-actions glass-pill">
              <button
                className={`icon-btn ${wireframe ? 'active' : ''}`}
                onClick={() => setWireframe((w) => !w)}
                title={t(locale, 'tool.wireframe')}
              >
                <Grid3X3 size={16} />
              </button>
              <button
                className="icon-btn"
                onClick={handleCycleBackground}
                title={t(locale, 'tool.background')}
              >
                <Palette size={16} />
              </button>
              <button className="icon-btn" onClick={handleSnapshot} title={t(locale, 'tool.snapshot')}>
                <Camera size={16} />
              </button>
              <button
                className="icon-btn"
                onClick={() => setTheme((th) => (th === 'light' ? 'dark' : 'light'))}
                title={t(locale, 'tool.theme')}
              >
                {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
              </button>
              <button
                className="lang-btn"
                onClick={() => setLocale((l) => (l === 'zh-CN' ? 'en' : 'zh-CN'))}
              >
                {t(locale, 'tool.lang')}
              </button>
            </div>
          </header>

          {/* Desktop Left Floating Column: Expressions + AIUEO + Local Privacy Face Tracking */}
          <aside className="desktop-left-dock">
            <section className="dock-card glass-panel">
              <div className="section-label">{t(locale, 'section.expressions')}</div>
              <div className="expr-grid">
                {EXPRESSION_PRESETS.map((ex) => (
                  <button
                    key={ex.id}
                    className={`expr-btn ${activeExpression === ex.id ? 'active' : ''}`}
                    onClick={() => applyExpression(ex.id)}
                  >
                    {t(locale, ex.labelKey)}
                  </button>
                ))}
              </div>
              <div className="section-label" style={{ marginTop: 4 }}>
                {t(locale, 'section.vowels')}
              </div>
              <div className="vowel-row">
                {(Object.keys(VOWEL_PRESETS) as Array<Exclude<VowelKey, null>>).map((v) => (
                  <button
                    key={v}
                    className={`vowel-btn ${activeVowel === v ? 'active' : ''}`}
                    onClick={() => applyVowel(activeVowel === v ? null : v)}
                  >
                    {v}
                  </button>
                ))}
              </div>
            </section>

            <section className="dock-card glass-panel">
              <div className="section-label">
                <span>{t(locale, 'section.tracking')}</span>
                <span style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
                  {telemetry.active ? `${telemetry.fps} FPS` : t(locale, 'track.idle')}
                </span>
              </div>

              <div className="tracker-preview-box">
                <video
                  ref={videoRef}
                  className="tracker-video"
                  muted
                  playsInline
                  style={{ opacity: telemetry.active && !telemetry.privacyMode ? 1 : 0 }}
                />
                <canvas ref={overlayRef} width={320} height={200} className="tracker-overlay" />
                <div className="tracker-status-pill">
                  <span className={`status-dot ${telemetry.faceDetected ? 'live' : ''}`} />
                  <span>
                    {telemetry.active
                      ? telemetry.faceDetected
                        ? t(locale, 'track.detected')
                        : t(locale, 'track.waiting')
                      : t(locale, 'track.idle')}
                  </span>
                </div>
                {telemetry.active && (
                  <div className="tracker-telemetry-bar">
                    <span>YAW {telemetry.yaw.toFixed(1)}°</span>
                    <span>PITCH {telemetry.pitch.toFixed(1)}°</span>
                    <span>ROLL {telemetry.roll.toFixed(1)}°</span>
                  </div>
                )}
              </div>

              {telemetry.error && (
                <div style={{ fontSize: 11.5, color: '#ef4444' }}>{telemetry.error}</div>
              )}

              <button
                className={`primary-action-btn ${telemetry.active ? 'danger' : ''}`}
                onClick={handleToggleTracking}
                disabled={telemetry.loading}
              >
                <Video size={15} />
                {telemetry.loading
                  ? t(locale, 'track.loading')
                  : telemetry.active
                    ? t(locale, 'track.stop')
                    : t(locale, 'track.start')}
              </button>

              <div className="action-row-2">
                <button
                  className={`secondary-action-btn ${telemetry.privacyMode ? 'active' : ''}`}
                  onClick={handleTogglePrivacy}
                >
                  <Shield size={13} />
                  {telemetry.privacyMode ? t(locale, 'track.privacy') : t(locale, 'track.camera')}
                </button>
                <button
                  className={`secondary-action-btn ${telemetry.micActive ? 'active' : ''}`}
                  onClick={handleToggleMic}
                >
                  <Mic size={13} />
                  {t(locale, 'track.mic')}
                </button>
              </div>

              <div className="slider-row">
                <div className="slider-header">
                  <span>{t(locale, 'track.smoothing')}</span>
                  <span className="slider-val">{smoothing.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  className="studio-range"
                  min={0}
                  max={0.95}
                  step={0.05}
                  value={smoothing}
                  onChange={(e) => setSmoothing(Number(e.target.value))}
                  onDoubleClick={() => setSmoothing(0.35)}
                />
              </div>
              <div className="slider-row">
                <div className="slider-header">
                  <span>{t(locale, 'track.headGain')}</span>
                  <span className="slider-val">{headGain.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  className="studio-range"
                  min={0.5}
                  max={2}
                  step={0.05}
                  value={headGain}
                  onChange={(e) => setHeadGain(Number(e.target.value))}
                  onDoubleClick={() => setHeadGain(1.15)}
                />
              </div>
              <div className="slider-row">
                <div className="slider-header">
                  <span>{t(locale, 'track.exprGain')}</span>
                  <span className="slider-val">{expressionGain.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  className="studio-range"
                  min={0.5}
                  max={2}
                  step={0.05}
                  value={expressionGain}
                  onChange={(e) => setExpressionGain(Number(e.target.value))}
                  onDoubleClick={() => setExpressionGain(1.15)}
                />
              </div>

              {telemetry.active && (
                <button className="secondary-action-btn" onClick={handleCalibrateNeutral}>
                  <RotateCcw size={13} />
                  {t(locale, 'track.calibrate')}
                </button>
              )}
            </section>
          </aside>

          {/* Desktop Right Floating Inspector: Params / Layers / Physics / Speech */}
          <aside className="desktop-right-dock glass-panel">
            <div className="inspector-tabs">
              {(['params', 'layers', 'physics', 'speech'] as const).map((tab) => (
                <button
                  key={tab}
                  className={`inspector-tab-btn ${inspectorTab === tab ? 'active' : ''}`}
                  onClick={() => setInspectorTab(tab)}
                >
                  {t(locale, `tab.${tab}`)}
                </button>
              ))}
            </div>

            {inspectorTab === 'params' && (
              <>
                <div className="chip-scroll">
                  {(['all', 'head', 'eyes', 'mouth', 'plush'] as const).map((cat) => (
                    <button
                      key={cat}
                      className={`filter-chip ${paramCat === cat ? 'active' : ''}`}
                      onClick={() => setParamCat(cat)}
                    >
                      {t(locale, `cat.${cat}`)}
                    </button>
                  ))}
                </div>
                <div className="inspector-scroll">
                  <div style={{ fontSize: 11, color: 'var(--md-sys-color-on-surface-variant)' }}>
                    {t(locale, 'hint.doubleClick')}
                  </div>
                  {filteredParams.map((def) => (
                    <div className="slider-row" key={def.key}>
                      <div className="slider-header">
                        <span>{t(locale, def.labelKey)}</span>
                        <span className="slider-val">{paramsUi[def.key].toFixed(2)}</span>
                      </div>
                      <input
                        type="range"
                        className="studio-range"
                        min={def.min}
                        max={def.max}
                        step={def.step}
                        value={paramsUi[def.key]}
                        onChange={(e) => handleParamChange(def.key, Number(e.target.value))}
                        onDoubleClick={() => handleParamChange(def.key, def.defaultValue)}
                      />
                    </div>
                  ))}
                  <button
                    className="secondary-action-btn"
                    style={{ marginTop: 6 }}
                    onClick={handleResetAllParams}
                  >
                    <RotateCcw size={13} />
                    {t(locale, 'physics.reset')}
                  </button>
                </div>
              </>
            )}

            {inspectorTab === 'layers' && (
              <>
                <div className="chip-scroll">
                  {(['all', 'body', 'head', 'face', 'accessory', 'hair'] as const).map((cat) => (
                    <button
                      key={cat}
                      className={`filter-chip ${layerCat === cat ? 'active' : ''}`}
                      onClick={() => setLayerCat(cat)}
                    >
                      {t(locale, `cat.${cat}`)}
                    </button>
                  ))}
                </div>
                <div className="inspector-scroll">
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      fontSize: 11,
                      color: 'var(--md-sys-color-on-surface-variant)',
                    }}
                  >
                    <span>{t(locale, 'layer.inspect')}</span>
                    {hiddenParts.size > 0 && (
                      <button className="filter-chip" onClick={handleShowAllParts}>
                        {t(locale, 'layer.showAll')}
                      </button>
                    )}
                  </div>
                  <div className="layers-list">
                    {[...filteredParts].reverse().map((p) => {
                      const isHidden = hiddenParts.has(p.id);
                      return (
                        <div key={p.id} className="layer-item" style={{ opacity: isHidden ? 0.5 : 1 }}>
                          <button
                            className={`layer-thumb-btn ${theme === 'dark' ? 'checker-dark' : 'checker-light'}`}
                            onClick={() => setInspectedPart(p)}
                          >
                            <img src={p.src} alt={p.label} loading="lazy" />
                          </button>
                          <div className="layer-meta" onClick={() => setInspectedPart(p)}>
                            <div className="layer-name">{p.label}</div>
                            <div className="layer-sub">
                              z{p.zIndex} · {p.bounds.w}×{p.bounds.h} · {p.meshCols}×{p.meshRows}
                            </div>
                          </div>
                          <button
                            className="icon-btn"
                            onClick={() => handleTogglePartVisible(p.id)}
                            aria-label={p.label}
                          >
                            {isHidden ? <EyeOff size={15} /> : <Eye size={15} />}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            {inspectorTab === 'physics' && (
              <div className="inspector-scroll">
                <div className="toggle-row">
                  <span>{t(locale, 'physics.enable')}</span>
                  <button
                    className={`switch-btn ${physicsCfg.enabled ? 'on' : ''}`}
                    onClick={() => setPhysicsCfg((p) => ({ ...p, enabled: !p.enabled }))}
                  >
                    <span className="switch-knob" />
                  </button>
                </div>
                <div className="toggle-row">
                  <span>{t(locale, 'physics.autoBlink')}</span>
                  <button
                    className={`switch-btn ${physicsCfg.autoBlink ? 'on' : ''}`}
                    onClick={() => setPhysicsCfg((p) => ({ ...p, autoBlink: !p.autoBlink }))}
                  >
                    <span className="switch-knob" />
                  </button>
                </div>
                <div className="toggle-row">
                  <span>{t(locale, 'physics.autoBreath')}</span>
                  <button
                    className={`switch-btn ${physicsCfg.autoBreath ? 'on' : ''}`}
                    onClick={() => setPhysicsCfg((p) => ({ ...p, autoBreath: !p.autoBreath }))}
                  >
                    <span className="switch-knob" />
                  </button>
                </div>

                {(
                  [
                    ['gravity', 'physics.gravity', 0.4, 2.0, 1.0],
                    ['wind', 'physics.wind', -1.5, 1.5, 0.0],
                    ['earBounce', 'physics.earBounce', 0, 1.8, 1.0],
                    ['tailEnergy', 'physics.tailEnergy', 0, 1.8, 1.0],
                    ['eyeJelly', 'physics.eyeJelly', 0, 1.8, 1.0],
                  ] as const
                ).map(([k, label, min, max, defVal]) => (
                  <div className="slider-row" key={k}>
                    <div className="slider-header">
                      <span>{t(locale, label)}</span>
                      <span className="slider-val">{physicsCfg[k].toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      className="studio-range"
                      min={min}
                      max={max}
                      step={0.05}
                      value={physicsCfg[k]}
                      onChange={(e) =>
                        setPhysicsCfg((prev) => ({ ...prev, [k]: Number(e.target.value) }))
                      }
                      onDoubleClick={() => setPhysicsCfg((prev) => ({ ...prev, [k]: defVal }))}
                    />
                  </div>
                ))}
              </div>
            )}

            {inspectorTab === 'speech' && (
              <div className="inspector-scroll">
                <SpeechPanel locale={locale} activeCharacter={activeCharId} />
              </div>
            )}
          </aside>

          {/* Desktop Bottom Floating Zoom & FPS Capsule */}
          <div className="desktop-bottom-pill glass-pill">
            <button className="icon-btn" onClick={() => handleZoomStep(-0.15)} aria-label="Zoom out">
              <Minus size={14} />
            </button>
            <span className="fps-badge">{Math.round(zoomUi * 100)}%</span>
            <button className="icon-btn" onClick={() => handleZoomStep(0.15)} aria-label="Zoom in">
              <Plus size={14} />
            </button>
            <button
              className="icon-btn"
              onClick={handleResetView}
              title={t(locale, 'tool.resetView')}
            >
              <RotateCcw size={14} />
            </button>
            <span className="fps-badge" style={{ borderLeft: '1px solid var(--md-sys-color-outline)', paddingLeft: 10 }}>
              {fps} FPS · {parts.length}
            </span>
          </div>
        </>
      )}

      {/* Single-Layer High-Res Inspection Lightbox */}
      <LayerLightbox
        part={inspectedPart}
        locale={locale}
        onClose={() => setInspectedPart(null)}
      />
    </div>
  );
}
