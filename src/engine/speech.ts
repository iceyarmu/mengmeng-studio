/**
 * Cloud-Only Speech & Real-Audio Hybrid LipSync Engine
 *
 * Pipeline:
 *   Text ──▶ Cloud TTS Provider (OpenAI / Grok / Volcengine / MiniMax) ──▶ MP3 ArrayBuffer
 *        ──▶ AudioContext.decodeAudioData() ──▶ Actual Duration (ms)
 *        ──▶ Scale AIUEO Viseme Timeline 1:1 to Actual Duration
 *        ──▶ AnalyserNode (Time-domain RMS envelope + FFT F1/F2 formant band energy)
 *        ──▶ 60 FPS `sampleMouth(out, dt)` driving ParamMouthOpenY / Form / Funnel / TongueOut + gentle head nod
 */

import {
  CloudTtsError,
  createDefaultProviderConfigs,
  type CloudProviderId,
  type ProviderCredentials,
  synthesizeCloudSpeech,
} from './ttsProviders';
import {
  buildVisemeTimeline,
  buildVisemeTimelineFromWords,
  findSegmentAt,
  scaleTimeline,
  type Viseme,
  type VisemeTimeline,
} from './viseme';

export type SpeechStatus = 'idle' | 'preparing' | 'speaking' | 'error';
export type SpeechErrorCode = 'config' | 'network' | 'decode' | 'unsupported' | 'unknown';

export interface SpeechSettings {
  provider: CloudProviderId;
  rate: number; // 0.6..1.6
  providers: Record<CloudProviderId, ProviderCredentials>;
}

export interface SpeechErrorInfo {
  code: SpeechErrorCode;
  message: string;
}

export interface SpeechUiState {
  status: SpeechStatus;
  error: SpeechErrorInfo | null;
  settings: SpeechSettings;
}

export interface MouthLipSyncSample {
  open: number; // 0..1 -> ParamMouthOpenY
  form: number; // -1..1 -> ParamMouthForm
  funnel: number; // 0..1 -> ParamMouthFunnel
  tongue: number; // 0..1 -> ParamTongueOut
  headNod: number; // subtle speaking beat pitch (-2.5..2.5 deg)
}

const STORAGE_KEY = 'mengmeng-studio-cloud-speech-v1';
const RELEASE_MS = 220;

const VISEME_SHAPES: Record<Viseme, { open: number; form: number; funnel: number; tongue: number }> = {
  REST: { open: 0, form: 0.25, funnel: 0, tongue: 0 },
  A: { open: 0.94, form: 0.35, funnel: 0.1, tongue: 0.24 },
  I: { open: 0.36, form: 0.95, funnel: 0.0, tongue: 0.0 },
  U: { open: 0.38, form: -0.38, funnel: 0.92, tongue: 0.0 },
  E: { open: 0.6, form: 0.65, funnel: 0.1, tongue: 0.1 },
  O: { open: 0.8, form: -0.25, funnel: 0.82, tongue: 0.05 },
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function loadSettings(): SpeechSettings {
  const defaults = createDefaultProviderConfigs();
  const base: SpeechSettings = {
    provider: 'openai',
    rate: 1.0,
    providers: defaults,
  };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<SpeechSettings>;
    const validProvider: CloudProviderId =
      parsed.provider === 'openai' ||
      parsed.provider === 'grok' ||
      parsed.provider === 'volcengine' ||
      parsed.provider === 'minimax'
        ? parsed.provider
        : 'openai';
    const mergedProviders = createDefaultProviderConfigs();
    if (parsed.providers && typeof parsed.providers === 'object') {
      for (const id of ['openai', 'grok', 'volcengine', 'minimax'] as CloudProviderId[]) {
        if (parsed.providers[id]) {
          const merged = { ...mergedProviders[id], ...parsed.providers[id] };
          if (!merged.baseUrl.trim()) {
            merged.baseUrl = mergedProviders[id].baseUrl;
          }
          // Migrate legacy Volcengine openspeech/seed-tts-2.0 settings to new Seed-TTS 3.0 HTTP streaming defaults
          if (id === 'volcengine') {
            if (merged.baseUrl.includes('openspeech.bytedance.com')) {
              merged.baseUrl = mergedProviders.volcengine.baseUrl;
            }
            if (merged.model !== 'doubao-seed-tts-3.0' && merged.model !== 'doubao-seed-tts-2.0') {
              merged.model = mergedProviders.volcengine.model;
            }
            if (merged.model === 'doubao-seed-tts-3.0' && merged.voice.startsWith('zh_')) {
              merged.voice = mergedProviders.volcengine.voice;
            }
          }
          mergedProviders[id] = merged;
        }
      }
    }
    return {
      provider: validProvider,
      rate: typeof parsed.rate === 'number' ? clamp(parsed.rate, 0.6, 1.6) : 1.0,
      providers: mergedProviders,
    };
  } catch {
    return base;
  }
}

function toSpeechError(err: unknown): SpeechErrorInfo {
  if (err instanceof CloudTtsError) return { code: err.code, message: err.message };
  if (err instanceof Error) return { code: 'unknown', message: err.message };
  return { code: 'unknown', message: String(err) };
}

export class SpeechEngine {
  private settings: SpeechSettings;
  private status: SpeechStatus = 'idle';
  private error: SpeechErrorInfo | null = null;
  private readonly listeners = new Set<() => void>();
  private snapshot: SpeechUiState;

  private token = 0;
  private abortCtrl: AbortController | null = null;

  private timeline: VisemeTimeline | null = null;
  private startedAt = 0;
  private endAt = 0;
  private speaking = false;
  private mockSpeaking = false;

  private ctx: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private timeData: Uint8Array<ArrayBuffer> | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;

  private smoothAmp = 0;
  private smoothSpread = 0;
  private readonly state: MouthLipSyncSample = {
    open: 0,
    form: 0.25,
    funnel: 0,
    tongue: 0,
    headNod: 0,
  };

  constructor() {
    this.settings = loadSettings();
    this.snapshot = this.buildSnapshot();
  }

  public readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public readonly getSnapshot = (): SpeechUiState => this.snapshot;

  public isSpeaking(): boolean {
    return this.speaking;
  }

  private persist(): void {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // ignore storage errors in private mode
    }
  }

  private buildSnapshot(): SpeechUiState {
    return {
      status: this.status,
      error: this.error,
      settings: {
        provider: this.settings.provider,
        rate: this.settings.rate,
        providers: {
          openai: { ...this.settings.providers.openai },
          grok: { ...this.settings.providers.grok },
          volcengine: { ...this.settings.providers.volcengine },
          minimax: { ...this.settings.providers.minimax },
        },
      },
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const l of this.listeners) l();
  }

  private setStatus(status: SpeechStatus, error: SpeechErrorInfo | null): void {
    this.status = status;
    this.error = error;
    this.emit();
  }

  public setProvider(provider: CloudProviderId): void {
    if (this.settings.provider === provider) return;
    this.settings = { ...this.settings, provider };
    this.persist();
    if (this.error?.code === 'config') {
      this.error = null;
    }
    this.emit();
  }

  public setRate(rate: number): void {
    this.settings = { ...this.settings, rate: clamp(rate, 0.6, 1.6) };
    this.persist();
    this.emit();
  }

  public updateActiveProviderConfig(patch: Partial<ProviderCredentials>): void {
    const id = this.settings.provider;
    this.settings = {
      ...this.settings,
      providers: {
        ...this.settings.providers,
        [id]: {
          ...this.settings.providers[id],
          ...patch,
        },
      },
    };
    this.persist();
    if (this.error?.code === 'config') {
      this.error = null;
    }
    this.emit();
  }

  public async speak(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;

    this.stop();
    const token = ++this.token;
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    this.setStatus('preparing', null);

    try {
      const providerId = this.settings.provider;
      const creds = this.settings.providers[providerId];
      const rate = this.settings.rate;

      // Kick off fallback Viseme timeline building in parallel with cloud TTS synthesis
      const [synthResult, baseTimeline] = await Promise.all([
        synthesizeCloudSpeech(providerId, creds, trimmed, rate, ctrl.signal),
        buildVisemeTimeline(trimmed, rate),
      ]);
      if (token !== this.token) return;

      const AudioCtxCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtxCtor) {
        throw new CloudTtsError('decode', 'Web AudioContext unavailable');
      }

      const ctx = new AudioCtxCtor();
      let decoded: AudioBuffer;
      try {
        decoded = await ctx.decodeAudioData(synthResult.audio.slice(0));
      } catch {
        void ctx.close().catch(() => undefined);
        throw new CloudTtsError('decode', '音频解码失败，请检查返回格式或音色配置');
      }
      if (token !== this.token) {
        void ctx.close().catch(() => undefined);
        return;
      }

      // Prefer exact server-returned word alignment timestamps (e.g. Volcengine Seed-TTS 3.0) when available!
      const actualMs = decoded.duration * 1000;
      if (synthResult.words && synthResult.words.length > 0) {
        const aligned = await buildVisemeTimelineFromWords(synthResult.words);
        if (token !== this.token) {
          void ctx.close().catch(() => undefined);
          return;
        }
        this.timeline = aligned.segments.length > 0 ? aligned : baseTimeline;
      } else {
        this.timeline =
          baseTimeline.totalMs > 0
            ? scaleTimeline(baseTimeline, actualMs / baseTimeline.totalMs)
            : baseTimeline;
      }

      const source = ctx.createBufferSource();
      source.buffer = decoded;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.45;
      source.connect(analyser);
      analyser.connect(ctx.destination);

      this.ctx = ctx;
      this.source = source;
      this.analyser = analyser;
      this.timeData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      this.freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      this.smoothAmp = 0;
      this.smoothSpread = 0;

      source.onended = () => {
        if (token !== this.token) return;
        this.finish();
      };

      await ctx.resume().catch(() => undefined);
      if (token !== this.token) return;

      source.start();
      this.startedAt = performance.now();
      this.speaking = true;
      this.mockSpeaking = false;
      this.setStatus('speaking', null);
    } catch (err) {
      if (token !== this.token) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      this.teardownAudio();
      this.endAt = performance.now();
      this.setStatus('error', toSpeechError(err));
    }
  }

  /**
   * Mock LipSync playback for automated visual QA without requiring live API keys
   */
  public async startMockLipSync(text: string): Promise<void> {
    this.stop();
    const token = ++this.token;
    const tl = await buildVisemeTimeline(text, this.settings.rate);
    if (token !== this.token) return;
    this.timeline = tl;
    this.startedAt = performance.now();
    this.speaking = true;
    this.mockSpeaking = true;
    this.setStatus('speaking', null);
  }

  public stop(): void {
    this.token += 1;
    if (this.abortCtrl) {
      this.abortCtrl.abort();
      this.abortCtrl = null;
    }
    this.teardownAudio();
    this.endAt = performance.now();
    if (this.status !== 'idle') {
      this.setStatus('idle', null);
    }
  }

  private finish(): void {
    this.token += 1;
    this.teardownAudio();
    this.endAt = performance.now();
    this.setStatus('idle', null);
  }

  private teardownAudio(): void {
    if (this.source) {
      try {
        this.source.onended = null;
        this.source.stop();
      } catch {
        // ignore if already stopped
      }
      this.source = null;
    }
    this.analyser = null;
    this.timeData = null;
    this.freqData = null;
    if (this.ctx) {
      void this.ctx.close().catch(() => undefined);
      this.ctx = null;
    }
    this.speaking = false;
    this.mockSpeaking = false;
    this.smoothAmp = 0;
    this.smoothSpread = 0;
  }

  /**
   * Read real-time RMS volume + FFT F1/F2 spectral centroid spread from Web Audio AnalyserNode
   */
  private analyzeAudio(): { amp: number; spreadBias: number } {
    if (!this.analyser || !this.timeData || !this.freqData || !this.ctx) {
      return { amp: 0, spreadBias: 0 };
    }
    this.analyser.getByteTimeDomainData(this.timeData);
    let sumSq = 0;
    for (let i = 0; i < this.timeData.length; i++) {
      const n = (this.timeData[i] - 128) / 128;
      sumSq += n * n;
    }
    const rms = Math.sqrt(sumSq / this.timeData.length);
    const rawAmp = clamp((rms - 0.014) * 6.8, 0, 1);
    this.smoothAmp += (rawAmp - this.smoothAmp) * 0.42;

    // FFT band energy for subtle F1 (250-900 Hz, open/round) vs F2 (1200-3400 Hz, spread I/E)
    this.analyser.getByteFrequencyData(this.freqData);
    const binHz = this.ctx.sampleRate / this.analyser.fftSize;
    const f1Lo = Math.max(1, Math.floor(250 / binHz));
    const f1Hi = Math.min(this.freqData.length - 1, Math.ceil(900 / binHz));
    const f2Lo = Math.max(f1Hi + 1, Math.floor(1200 / binHz));
    const f2Hi = Math.min(this.freqData.length - 1, Math.ceil(3400 / binHz));

    let lowE = 0;
    for (let i = f1Lo; i <= f1Hi; i++) lowE += this.freqData[i];
    lowE /= Math.max(1, f1Hi - f1Lo + 1);

    let highE = 0;
    for (let i = f2Lo; i <= f2Hi; i++) highE += this.freqData[i];
    highE /= Math.max(1, f2Hi - f2Lo + 1);

    // Positive => spread (I/E); Negative => rounded (U/O)
    const rawSpread = clamp((highE - lowE * 0.72) / 110, -0.45, 0.45);
    this.smoothSpread += (rawSpread - this.smoothSpread) * 0.28;

    return { amp: this.smoothAmp, spreadBias: this.smoothSpread };
  }

  /**
   * Called every render frame (60 FPS).
   * Returns true while speaking or within the 220ms smooth release window.
   */
  public sampleMouth(out: MouthLipSyncSample, dtSec: number): boolean {
    const now = performance.now();
    if (!this.speaking) {
      if (!this.timeline || now > this.endAt + RELEASE_MS) {
        this.timeline = null;
        return false;
      }
    }
    if (!this.timeline) return false;

    let tOpen = 0;
    let tForm = VISEME_SHAPES.REST.form;
    let tFunnel = 0;
    let tTongue = 0;
    let tNod = 0;

    if (this.speaking) {
      const elapsed = now - this.startedAt;
      const total = this.timeline.totalMs;
      if (this.mockSpeaking && total > 0 && elapsed > total) {
        this.finish();
      } else {
        const clampedMs = total > 0 ? Math.min(elapsed, total) : elapsed;
        const seg = findSegmentAt(this.timeline, clampedMs);
        if (seg) {
          const target = VISEME_SHAPES[seg.viseme];
          tOpen = target.open;
          tForm = target.form;
          tFunnel = target.funnel;
          tTongue = target.tongue;
        }

        if (this.analyser) {
          const { amp, spreadBias } = this.analyzeAudio();
          // Real audio envelope dominates silence & emphasis while Viseme preserves crisp AIUEO vowel shapes
          if (amp < 0.04) {
            tOpen *= amp / 0.04;
            tFunnel *= 0.35;
          } else {
            // Even if timeline hits brief REST during sustained vocalization, audio keeps mouth alive
            const audioFloor = amp * 0.62;
            tOpen = clamp(Math.max(tOpen * (0.42 + 0.78 * amp), audioFloor), 0, 1);
            tForm = clamp(tForm + spreadBias * 0.35, -1, 1);
            if (spreadBias < -0.15) {
              tFunnel = clamp(tFunnel + (-spreadBias - 0.15) * 0.55, 0, 1);
            }
          }
          tNod = (amp - 0.25) * 2.2;
        } else if (this.mockSpeaking) {
          // Gentle synthetic syllable modulation in QA mock mode
          const beat = 0.65 + 0.35 * Math.sin(elapsed * 0.018);
          tOpen = clamp(tOpen * beat, 0, 1);
          tNod = (tOpen - 0.3) * 1.8;
        }
      }
    }

    const k = this.speaking ? 28 : 16;
    const alpha = 1 - Math.exp(-k * Math.max(0.001, dtSec));
    const s = this.state;
    s.open += (tOpen - s.open) * alpha;
    s.form += (tForm - s.form) * alpha;
    s.funnel += (tFunnel - s.funnel) * alpha;
    s.tongue += (tTongue - s.tongue) * alpha;
    s.headNod += (tNod - s.headNod) * (1 - Math.exp(-9 * Math.max(0.001, dtSec)));

    out.open = s.open;
    out.form = s.form;
    out.funnel = s.funnel;
    out.tongue = s.tongue;
    out.headNod = s.headNod;
    return true;
  }
}

let singleton: SpeechEngine | null = null;

export function getSpeechEngine(): SpeechEngine {
  if (!singleton) singleton = new SpeechEngine();
  return singleton;
}
