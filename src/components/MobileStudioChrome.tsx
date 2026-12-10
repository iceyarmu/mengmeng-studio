import React, { useRef, useState } from 'react';
import {
  Camera,
  Eye,
  EyeOff,
  Grid3X3,
  Layers,
  Mic,
  Moon,
  Palette,
  RotateCcw,
  Shield,
  Sliders,
  Smile,
  Sun,
  Video,
  Volume2,
  Wind,
} from 'lucide-react';
import { SpeechPanel } from './SpeechPanel';
import { EXPRESSION_PRESETS, PARAM_DEFINITIONS, VOWEL_PRESETS } from '../engine/presets';
import {
  CHARACTERS,
  type CharacterId,
  type Live2DParams,
  type PartGroup,
  type PhysicsConfig,
  type RigPart,
  type ThemeMode,
  type TrackingMode,
  type TrackingTelemetry,
  type VowelKey,
} from '../engine/types';
import { t, type Locale } from '../i18n/translations';

export type MobileSheetTab = 'expr' | 'speech' | 'track' | 'params' | 'layers' | 'physics' | null;

interface MobileStudioChromeProps {
  activeCharacter: CharacterId;
  onSelectCharacter: (id: CharacterId) => void;
  speechSpeaking: boolean;
  locale: Locale;
  fps: number;
  mode: TrackingMode;
  onModeChange: (mode: TrackingMode) => void;
  wireframe: boolean;
  onToggleWireframe: () => void;
  onCycleBackground: () => void;
  onSnapshot: () => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onResetView: () => void;

  activeSheet: MobileSheetTab;
  onSheetChange: (tab: MobileSheetTab) => void;

  activeExpression: string;
  onSelectExpression: (id: string) => void;
  activeVowel: VowelKey;
  onSelectVowel: (v: VowelKey) => void;

  params: Live2DParams;
  onParamChange: (key: keyof Live2DParams, val: number) => void;
  onResetAllParams: () => void;

  parts: RigPart[];
  hiddenParts: Set<string>;
  onTogglePartVisible: (id: string) => void;
  onShowAllParts: () => void;
  onInspectPart: (part: RigPart) => void;

  physics: PhysicsConfig;
  onPhysicsChange: (patch: Partial<PhysicsConfig>) => void;

  telemetry: TrackingTelemetry;
  smoothing: number;
  headGain: number;
  expressionGain: number;
  onSmoothingChange: (v: number) => void;
  onHeadGainChange: (v: number) => void;
  onExpressionGainChange: (v: number) => void;
  onToggleTracking: () => void;
  onTogglePrivacy: () => void;
  onToggleMic: () => void;
  onCalibrateNeutral: () => void;

  videoRef: React.RefObject<HTMLVideoElement | null>;
  overlayRef: React.RefObject<HTMLCanvasElement | null>;
}

export const MobileStudioChrome: React.FC<MobileStudioChromeProps> = ({
  activeCharacter,
  onSelectCharacter,
  speechSpeaking,
  locale,
  fps,
  mode,
  onModeChange,
  wireframe,
  onToggleWireframe,
  onCycleBackground,
  onSnapshot,
  theme,
  onToggleTheme,
  onResetView,
  activeSheet,
  onSheetChange,
  activeExpression,
  onSelectExpression,
  activeVowel,
  onSelectVowel,
  params,
  onParamChange,
  onResetAllParams,
  parts,
  hiddenParts,
  onTogglePartVisible,
  onShowAllParts,
  onInspectPart,
  physics,
  onPhysicsChange,
  telemetry,
  smoothing,
  headGain,
  expressionGain,
  onSmoothingChange,
  onHeadGainChange,
  onExpressionGainChange,
  onToggleTracking,
  onTogglePrivacy,
  onToggleMic,
  onCalibrateNeutral,
  videoRef,
  overlayRef,
}) => {
  const [paramCat, setParamCat] = useState<'all' | 'head' | 'eyes' | 'mouth' | 'plush'>('all');
  const [layerCat, setLayerCat] = useState<'all' | PartGroup>('all');
  const dragStartY = useRef<number | null>(null);

  const showPiP = telemetry.active;
  const pipW = activeSheet === 'track' ? 116 : 96;
  const pipH = activeSheet === 'track' ? 72 : 60;

  const handleGrabStart: React.PointerEventHandler = (e) => {
    dragStartY.current = e.clientY;
  };
  const handleGrabMove: React.PointerEventHandler = (e) => {
    if (dragStartY.current !== null && e.clientY - dragStartY.current > 46) {
      dragStartY.current = null;
      onSheetChange(null);
    }
  };
  const handleGrabEnd: React.PointerEventHandler = () => {
    dragStartY.current = null;
  };

  const filteredParams =
    paramCat === 'all' ? PARAM_DEFINITIONS : PARAM_DEFINITIONS.filter((p) => p.category === paramCat);
  const filteredParts =
    layerCat === 'all' ? parts : parts.filter((p) => p.group === layerCat);

  const toggleTab = (tab: Exclude<MobileSheetTab, null>) => {
    onSheetChange(activeSheet === tab ? null : tab);
  };

  return (
    <>
      {/* Compact Safe-Area Top Glass Bar with Top-Left Character Switcher */}
      <header className="mobile-topbar glass-pill">
        <div className="mobile-title-wrap">
          <div className="mobile-char-switcher" role="tablist" aria-label="Character Switcher">
            {CHARACTERS.map((ch) => (
              <button
                key={ch.id}
                className={`mobile-char-btn ${activeCharacter === ch.id ? 'active' : ''}`}
                onClick={() => onSelectCharacter(ch.id)}
              >
                {ch.name}
              </button>
            ))}
          </div>
          <span className="mobile-fps-pill">{fps} FPS</span>
        </div>
        <div className="mobile-actions">
          <button
            className={`mobile-icon-btn ${wireframe ? 'active' : ''}`}
            onClick={onToggleWireframe}
            aria-label={t(locale, 'tool.wireframe')}
          >
            <Grid3X3 size={16} />
          </button>
          <button
            className="mobile-icon-btn"
            onClick={onCycleBackground}
            aria-label={t(locale, 'tool.background')}
          >
            <Palette size={16} />
          </button>
          <button
            className="mobile-icon-btn"
            onClick={onSnapshot}
            aria-label={t(locale, 'tool.snapshot')}
          >
            <Camera size={16} />
          </button>
          <button
            className="mobile-icon-btn"
            onClick={onToggleTheme}
            aria-label={t(locale, 'tool.theme')}
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </div>
      </header>

      {/* Always-Mounted Persistent Video + Landmarks PiP (Hidden 1x1 opacity:0 when idle!) */}
      <div
        className={`mobile-pip-shell ${showPiP ? '' : 'hidden-idle'}`}
        style={{ width: showPiP ? pipW : 1, height: showPiP ? pipH : 1 }}
      >
        <video
          ref={videoRef}
          className="tracker-video"
          muted
          playsInline
          style={{ opacity: telemetry.privacyMode ? 0 : 1 }}
        />
        <canvas ref={overlayRef} width={240} height={150} className="tracker-overlay" />
        {showPiP && (
          <div className="mobile-pip-hud">
            <span>{telemetry.fps} FPS</span>
            <span>
              {Math.round(telemetry.yaw)}°/{Math.round(telemetry.pitch)}°
            </span>
          </div>
        )}
      </div>

      {/* Floating Mode Switcher Pill (Visible when Sheet is closed) */}
      {!activeSheet && (
        <div className="mobile-mode-pill-wrap">
          <div className="mobile-mode-pill glass-pill">
            {(['cursor', 'demo', 'face', 'manual'] as TrackingMode[]).map((m) => (
              <button
                key={m}
                className={`mobile-mode-btn ${mode === m ? 'active' : ''}`}
                onClick={() => onModeChange(m)}
              >
                {m === 'cursor' ? t(locale, 'mode.cursorShort') : t(locale, `mode.${m}`)}
              </button>
            ))}
          </div>
          <button
            className="mobile-icon-btn glass-pill"
            onClick={onResetView}
            aria-label={t(locale, 'tool.resetView')}
          >
            <RotateCcw size={15} />
          </button>
        </div>
      )}

      {/* Non-Blocking Translucent Bottom Sheet (max-height: 42dvh, zero backdrop dim) */}
      {activeSheet && (
        <section className="mobile-sheet glass-panel" aria-label={activeSheet}>
          <div
            className="sheet-grab-bar"
            onPointerDown={handleGrabStart}
            onPointerMove={handleGrabMove}
            onPointerUp={handleGrabEnd}
          >
            <div className="sheet-grab-handle" />
          </div>

          <div className="mobile-sheet-body">
            {activeSheet === 'expr' && (
              <>
                <div className="section-label">{t(locale, 'section.expressions')}</div>
                <div className="expr-grid">
                  {EXPRESSION_PRESETS.map((ex) => (
                    <button
                      key={ex.id}
                      className={`expr-btn ${activeExpression === ex.id ? 'active' : ''}`}
                      onClick={() => onSelectExpression(ex.id)}
                    >
                      {t(locale, ex.labelKey)}
                    </button>
                  ))}
                </div>
                <div className="section-label">{t(locale, 'section.vowels')}</div>
                <div className="vowel-row">
                  {(Object.keys(VOWEL_PRESETS) as Array<Exclude<VowelKey, null>>).map((v) => (
                    <button
                      key={v}
                      className={`vowel-btn ${activeVowel === v ? 'active' : ''}`}
                      onClick={() => onSelectVowel(activeVowel === v ? null : v)}
                    >
                      {v}
                    </button>
                  ))}
                </div>
              </>
            )}

            {activeSheet === 'speech' && (
              <SpeechPanel locale={locale} activeCharacter={activeCharacter} />
            )}

            {activeSheet === 'track' && (
              <>
                <div className="section-label">
                  <span>{t(locale, 'section.tracking')}</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span className={`status-dot ${telemetry.faceDetected ? 'live' : ''}`} />
                    {telemetry.active
                      ? telemetry.faceDetected
                        ? `${t(locale, 'track.detected')} · ${telemetry.fps} FPS`
                        : t(locale, 'track.waiting')
                      : t(locale, 'track.idle')}
                  </span>
                </div>

                {telemetry.active && (
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 11,
                      fontVariantNumeric: 'tabular-nums',
                      color: 'var(--md-sys-color-on-surface-variant)',
                    }}
                  >
                    <span>YAW {telemetry.yaw.toFixed(1)}°</span>
                    <span>PITCH {telemetry.pitch.toFixed(1)}°</span>
                    <span>ROLL {telemetry.roll.toFixed(1)}°</span>
                  </div>
                )}

                {telemetry.error && (
                  <div style={{ fontSize: 11.5, color: '#ef4444' }}>{telemetry.error}</div>
                )}

                <button
                  className={`primary-action-btn ${telemetry.active ? 'danger' : ''}`}
                  onClick={onToggleTracking}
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
                    onClick={onTogglePrivacy}
                  >
                    <Shield size={13} />
                    {telemetry.privacyMode ? t(locale, 'track.privacy') : t(locale, 'track.camera')}
                  </button>
                  <button
                    className={`secondary-action-btn ${telemetry.micActive ? 'active' : ''}`}
                    onClick={onToggleMic}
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
                    onChange={(e) => onSmoothingChange(Number(e.target.value))}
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
                    onChange={(e) => onHeadGainChange(Number(e.target.value))}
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
                    onChange={(e) => onExpressionGainChange(Number(e.target.value))}
                  />
                </div>

                {telemetry.active && (
                  <button className="secondary-action-btn" onClick={onCalibrateNeutral}>
                    <RotateCcw size={13} />
                    {t(locale, 'track.calibrate')}
                  </button>
                )}
              </>
            )}

            {activeSheet === 'params' && (
              <>
                <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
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
                {filteredParams.map((def) => (
                  <div className="slider-row" key={def.key}>
                    <div className="slider-header">
                      <span>{t(locale, def.labelKey)}</span>
                      <span className="slider-val">{params[def.key].toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      className="studio-range"
                      min={def.min}
                      max={def.max}
                      step={def.step}
                      value={params[def.key]}
                      onChange={(e) => onParamChange(def.key, Number(e.target.value))}
                      onDoubleClick={() => onParamChange(def.key, def.defaultValue)}
                    />
                  </div>
                ))}
                <button className="secondary-action-btn" onClick={onResetAllParams}>
                  <RotateCcw size={13} />
                  {t(locale, 'physics.reset')}
                </button>
              </>
            )}

            {activeSheet === 'layers' && (
              <>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <div style={{ display: 'flex', gap: 5, overflowX: 'auto' }}>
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
                  {hiddenParts.size > 0 && (
                    <button className="filter-chip" onClick={onShowAllParts}>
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
                          onClick={() => onInspectPart(p)}
                        >
                          <img src={p.src} alt={p.label} loading="lazy" />
                        </button>
                        <div className="layer-meta" onClick={() => onInspectPart(p)}>
                          <div className="layer-name">{p.label}</div>
                          <div className="layer-sub">
                            z{p.zIndex} · {p.bounds.w}×{p.bounds.h}
                          </div>
                        </div>
                        <button
                          className="icon-btn"
                          onClick={() => onTogglePartVisible(p.id)}
                          aria-label={p.label}
                        >
                          {isHidden ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {activeSheet === 'physics' && (
              <>
                <div className="toggle-row">
                  <span>{t(locale, 'physics.enable')}</span>
                  <button
                    className={`switch-btn ${physics.enabled ? 'on' : ''}`}
                    onClick={() => onPhysicsChange({ enabled: !physics.enabled })}
                  >
                    <span className="switch-knob" />
                  </button>
                </div>
                <div className="toggle-row">
                  <span>{t(locale, 'physics.autoBlink')}</span>
                  <button
                    className={`switch-btn ${physics.autoBlink ? 'on' : ''}`}
                    onClick={() => onPhysicsChange({ autoBlink: !physics.autoBlink })}
                  >
                    <span className="switch-knob" />
                  </button>
                </div>
                <div className="toggle-row">
                  <span>{t(locale, 'physics.autoBreath')}</span>
                  <button
                    className={`switch-btn ${physics.autoBreath ? 'on' : ''}`}
                    onClick={() => onPhysicsChange({ autoBreath: !physics.autoBreath })}
                  >
                    <span className="switch-knob" />
                  </button>
                </div>
                {(
                  [
                    ['gravity', 'physics.gravity', 0.4, 2.0],
                    ['wind', 'physics.wind', -1.5, 1.5],
                    ['earBounce', 'physics.earBounce', 0, 1.8],
                    ['tailEnergy', 'physics.tailEnergy', 0, 1.8],
                    ['eyeJelly', 'physics.eyeJelly', 0, 1.8],
                  ] as const
                ).map(([k, label, min, max]) => (
                  <div className="slider-row" key={k}>
                    <div className="slider-header">
                      <span>{t(locale, label)}</span>
                      <span className="slider-val">{physics[k].toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      className="studio-range"
                      min={min}
                      max={max}
                      step={0.05}
                      value={physics[k]}
                      onChange={(e) => onPhysicsChange({ [k]: Number(e.target.value) })}
                    />
                  </div>
                ))}
              </>
            )}
          </div>
        </section>
      )}

      {/* 6-Tab MD3 Bottom Dock */}
      <nav className="mobile-dock glass-panel" aria-label="Studio Navigation">
        <button
          className={`mobile-dock-btn ${activeSheet === 'expr' ? 'active' : ''}`}
          onClick={() => toggleTab('expr')}
        >
          <Smile size={17} />
          <span>{t(locale, 'tab.expr')}</span>
        </button>
        <button
          className={`mobile-dock-btn ${activeSheet === 'speech' ? 'active' : ''}`}
          onClick={() => toggleTab('speech')}
        >
          <Volume2 size={17} />
          <span>{t(locale, 'tab.speech')}</span>
          {speechSpeaking && <span className="dock-live-dot" />}
        </button>
        <button
          className={`mobile-dock-btn ${activeSheet === 'track' ? 'active' : ''}`}
          onClick={() => toggleTab('track')}
        >
          <Video size={17} />
          <span>{t(locale, 'tab.track')}</span>
          {telemetry.active && <span className="dock-live-dot" />}
        </button>
        <button
          className={`mobile-dock-btn ${activeSheet === 'params' ? 'active' : ''}`}
          onClick={() => toggleTab('params')}
        >
          <Sliders size={17} />
          <span>{t(locale, 'tab.params')}</span>
        </button>
        <button
          className={`mobile-dock-btn ${activeSheet === 'layers' ? 'active' : ''}`}
          onClick={() => toggleTab('layers')}
        >
          <Layers size={17} />
          <span>{t(locale, 'tab.layers')}</span>
        </button>
        <button
          className={`mobile-dock-btn ${activeSheet === 'physics' ? 'active' : ''}`}
          onClick={() => toggleTab('physics')}
        >
          <Wind size={17} />
          <span>{t(locale, 'tab.physics')}</span>
        </button>
      </nav>
    </>
  );
};
