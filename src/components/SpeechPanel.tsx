import React, { useState, useSyncExternalStore } from 'react';
import { Loader2, Square, Volume2 } from 'lucide-react';
import { getSpeechEngine } from '../engine/speech';
import { CLOUD_PROVIDERS, getProviderSpec, getProviderVoices } from '../engine/ttsProviders';
import type { CharacterId } from '../engine/types';
import { t, type Locale } from '../i18n/translations';

interface SpeechPanelProps {
  locale: Locale;
  activeCharacter: CharacterId;
}

const CUSTOM_VOICE_VALUE = '__custom__';

export const SpeechPanel: React.FC<SpeechPanelProps> = ({ locale, activeCharacter }) => {
  const engine = getSpeechEngine();
  const state = useSyncExternalStore(engine.subscribe, engine.getSnapshot);
  const [text, setText] = useState('');

  const { settings, status, error } = state;
  const spec = getProviderSpec(settings.provider);
  const creds = settings.providers[settings.provider];
  const busy = status === 'preparing' || status === 'speaking';
  const activeVoices = getProviderVoices(settings.provider, creds.model);

  const isPresetVoice = activeVoices.some((v) => v.id === creds.voice);
  const [customVoiceMode, setCustomVoiceMode] = useState(!isPresetVoice && creds.voice.length > 0);
  const showCustomInput = customVoiceMode || (!isPresetVoice && creds.voice.length > 0);

  const sampleText =
    activeCharacter === 'mengmeng'
      ? t(locale, 'speech.sampleMengmeng')
      : t(locale, 'speech.sampleXiaobenben');

  const handleSpeak = () => {
    if (!text.trim() || busy) return;
    void engine.speak(text);
  };

  const statusText = (() => {
    if (error) {
      if (error.code === 'config') {
        return spec.usesAppIdField
          ? t(locale, 'speech.configMissingVolc')
          : t(locale, 'speech.configMissing');
      }
      return error.message;
    }
    if (status === 'speaking') return t(locale, 'speech.speaking');
    if (status === 'preparing') return t(locale, 'speech.preparing');
    return t(locale, 'speech.idle');
  })();

  const statusColor = error
    ? '#ef4444'
    : status === 'speaking'
      ? 'var(--md-sys-color-primary)'
      : 'var(--md-sys-color-on-surface-variant)';

  return (
    <div className="speech-panel">
      {/* Text Input & Readout Card */}
      <div className="speech-input-card">
        <div className="speech-input-top">
          <Volume2
            size={16}
            style={{ color: 'var(--md-sys-color-primary)', flexShrink: 0, marginTop: 2 }}
          />
          <textarea
            className="speech-textarea"
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSpeak();
              }
            }}
            placeholder={t(locale, 'speech.placeholder')}
          />
        </div>

        <div className="speech-input-footer">
          <span className="speech-status-text" style={{ color: statusColor }} aria-live="polite">
            {statusText}
          </span>
          <button
            type="button"
            className={`speech-speak-btn ${busy ? 'busy' : ''}`}
            onClick={() => (busy ? engine.stop() : handleSpeak())}
            disabled={!busy && !text.trim()}
          >
            {status === 'preparing' ? (
              <Loader2 size={13} className="spin-icon" />
            ) : busy ? (
              <Square size={11} fill="currentColor" />
            ) : null}
            <span>{busy ? t(locale, 'speech.stop') : t(locale, 'speech.speak')}</span>
          </button>
        </div>
      </div>

      {/* Cloud Provider Pills */}
      <div className="speech-field-group">
        <div className="section-label">{t(locale, 'speech.provider')}</div>
        <div className="speech-provider-row">
          {CLOUD_PROVIDERS.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`speech-provider-pill ${settings.provider === p.id ? 'active' : ''}`}
              onClick={() => {
                setCustomVoiceMode(false);
                engine.setProvider(p.id);
              }}
            >
              {locale === 'zh-CN' ? p.nameZh : p.nameEn}
            </button>
          ))}
        </div>
      </div>

      {/* Provider Credentials & Voice Configuration */}
      <div className="speech-config-stack">
        <input
          type="url"
          className="speech-input"
          value={creds.baseUrl}
          onChange={(e) => engine.updateActiveProviderConfig({ baseUrl: e.target.value })}
          onBlur={() => {
            if (!creds.baseUrl.trim()) {
              engine.updateActiveProviderConfig({ baseUrl: spec.defaultConfig.baseUrl });
            }
          }}
          placeholder={spec.defaultConfig.baseUrl}
          aria-label={t(locale, 'speech.endpoint')}
        />

        {spec.usesAppIdField && (
          <input
            type="text"
            className="speech-input"
            value={creds.appId}
            onChange={(e) => engine.updateActiveProviderConfig({ appId: e.target.value })}
            placeholder={t(locale, 'speech.appId')}
            aria-label={t(locale, 'speech.appId')}
          />
        )}

        <input
          type="password"
          className="speech-input"
          value={creds.apiKey}
          onChange={(e) => engine.updateActiveProviderConfig({ apiKey: e.target.value })}
          placeholder={spec.usesAppIdField ? t(locale, 'speech.accessToken') : t(locale, 'speech.apiKey')}
          aria-label={spec.usesAppIdField ? t(locale, 'speech.accessToken') : t(locale, 'speech.apiKey')}
          autoComplete="off"
        />

        {spec.usesModelField && spec.modelSelectMode === 'select' && spec.models ? (
          <>
            <div className="section-label" style={{ marginTop: 2 }}>
              {t(locale, 'speech.model')}
            </div>
            <select
              className="speech-select"
              value={creds.model || spec.defaultConfig.model}
              onChange={(e) => {
                const nextModel = e.target.value;
                const nextVoices = getProviderVoices(settings.provider, nextModel);
                const voiceValid = nextVoices.some((v) => v.id === creds.voice);
                setCustomVoiceMode(false);
                engine.updateActiveProviderConfig({
                  model: nextModel,
                  ...(!voiceValid && nextVoices[0] ? { voice: nextVoices[0].id } : {}),
                });
              }}
              aria-label={t(locale, 'speech.model')}
            >
              {spec.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </>
        ) : spec.usesModelField ? (
          <>
            <input
              type="text"
              className="speech-input"
              list={`speech-models-${spec.id}`}
              value={creds.model}
              onChange={(e) => engine.updateActiveProviderConfig({ model: e.target.value })}
              placeholder={t(locale, 'speech.model')}
              aria-label={t(locale, 'speech.model')}
            />
            {spec.models && (
              <datalist id={`speech-models-${spec.id}`}>
                {spec.models.map((m) => (
                  <option key={m.id} value={m.id} />
                ))}
              </datalist>
            )}
          </>
        ) : null}

        <div className="section-label" style={{ marginTop: 2 }}>
          {t(locale, 'speech.voice')}
        </div>
        <select
          className="speech-select"
          value={showCustomInput ? CUSTOM_VOICE_VALUE : creds.voice}
          onChange={(e) => {
            const val = e.target.value;
            if (val === CUSTOM_VOICE_VALUE) {
              setCustomVoiceMode(true);
            } else {
              setCustomVoiceMode(false);
              engine.updateActiveProviderConfig({ voice: val });
            }
          }}
        >
          {activeVoices.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
          <option value={CUSTOM_VOICE_VALUE}>{t(locale, 'speech.voiceCustom')}</option>
        </select>

        {showCustomInput && (
          <input
            type="text"
            className="speech-input"
            value={creds.voice}
            onChange={(e) => engine.updateActiveProviderConfig({ voice: e.target.value })}
            placeholder={t(locale, 'speech.voiceIdPlaceholder')}
            aria-label={t(locale, 'speech.voiceIdPlaceholder')}
          />
        )}

        <p className="speech-hint">{locale === 'zh-CN' ? spec.hintZh : spec.hintEn}</p>
      </div>

      {/* Speech Rate Slider */}
      <div className="slider-row">
        <div className="slider-header">
          <span>{t(locale, 'speech.rate')}</span>
          <span className="slider-val">{settings.rate.toFixed(2)}×</span>
        </div>
        <input
          type="range"
          className="studio-range"
          min={0.6}
          max={1.6}
          step={0.05}
          value={settings.rate}
          onChange={(e) => engine.setRate(Number(e.target.value))}
          onDoubleClick={() => engine.setRate(1.0)}
        />
      </div>

      {/* Character Quick Sample Pill */}
      <button
        type="button"
        className="speech-sample-pill"
        onClick={() => setText(sampleText)}
      >
        {sampleText}
      </button>
    </div>
  );
};
