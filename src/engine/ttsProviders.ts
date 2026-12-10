/**
 * Cloud TTS Provider Adapters
 * Supported providers:
 * - OpenAI:      POST {baseUrl}/audio/speech  (Bearer API Key -> binary MP3)
 * - Grok (xAI):  POST {baseUrl}/tts           (Bearer API Key -> binary MP3)
 * - Volcengine:  POST {baseUrl}/api/v3/text-to-speech/{voice_id}/streaming
 *                (X-Api-Key + model_id: doubao-seed-tts-3.0 / doubao-seed-tts-2.0 -> JSONL audio + alignment)
 * - MiniMax:     POST {baseUrl}/v1/t2a_v2     (Bearer API Key -> JSON hex MP3)
 */

import type { WordAlignment } from './viseme';

export type CloudProviderId = 'openai' | 'grok' | 'volcengine' | 'minimax';

export interface CloudVoiceOption {
  id: string;
  label: string;
}

export interface CloudModelOption {
  id: string;
  label: string;
}

export interface ProviderCredentials {
  baseUrl: string;
  apiKey: string;
  appId: string; // reserved for backward compatibility with stored settings
  model: string;
  voice: string;
}

export interface CloudProviderSpec {
  id: CloudProviderId;
  nameZh: string;
  nameEn: string;
  defaultConfig: ProviderCredentials;
  voices: CloudVoiceOption[];
  voicesByModel?: Record<string, CloudVoiceOption[]>;
  models?: CloudModelOption[];
  modelSelectMode?: 'select' | 'input';
  usesModelField: boolean;
  usesAppIdField?: boolean;
  hintZh: string;
  hintEn: string;
}

export interface SynthesizeResult {
  audio: ArrayBuffer;
  words?: WordAlignment[];
}

const VOLC_VOICES_3_0: CloudVoiceOption[] = [
  { id: 'multi_female_tuanzi_v3_uranus_bigtts', label: '团子 3.0 (通用·可爱)' },
  { id: 'multi_female_qiaopinv_v3_uranus_bigtts', label: '俏皮女声 3.0 (角色扮演)' },
  { id: 'multi_male_liangsangmengzai_v3_uranus_bigtts', label: '亮嗓萌仔 3.0 (角色扮演)' },
  { id: 'multi_female_mizai_v3_uranus_bigtts', label: '黑猫侦探社咪仔 3.0' },
  { id: 'multi_female_wenrouxiaoya_v3_uranus_bigtts', label: '温柔小雅 3.0 (通用)' },
  { id: 'multi_female_wenroushunv_v3_uranus_bigtts', label: '温柔淑女 3.0 (豆包同款)' },
  { id: 'multi_male_yangguangqingnian_v3_uranus_bigtts', label: '阳光青年 3.0 (通用)' },
  { id: 'multi_female_emosarah_v3_uranus_bigtts', label: 'Naomi 3.0 (English)' },
  { id: 'multi_male_jamie_v3_uranus_bigtts', label: 'Jamie 3.0 (English)' },
];

const VOLC_VOICES_2_0: CloudVoiceOption[] = [
  { id: 'zh_female_vv_uranus_bigtts', label: 'Vivi 2.0 (中英通用)' },
  { id: 'zh_female_xiaohe_uranus_bigtts', label: '小何 2.0 (软萌可爱)' },
  { id: 'zh_male_m191_uranus_bigtts', label: '云舟 2.0 (阳光自然)' },
  { id: 'zh_male_taocheng_uranus_bigtts', label: '小天 2.0 (活力男声)' },
  { id: 'zh_female_tianmeixiaoyuan_moon_bigtts', label: '甜美小源 2.0' },
  { id: 'zh_female_linjianvhai_moon_bigtts', label: '邻家女孩 2.0' },
];

export const CLOUD_PROVIDERS: CloudProviderSpec[] = [
  {
    id: 'openai',
    nameZh: 'OpenAI',
    nameEn: 'OpenAI',
    defaultConfig: {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      appId: '',
      model: 'gpt-4o-mini-tts',
      voice: 'coral',
    },
    models: [
      { id: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts' },
      { id: 'tts-1', label: 'tts-1' },
      { id: 'tts-1-hd', label: 'tts-1-hd' },
    ],
    modelSelectMode: 'input',
    voices: [
      { id: 'coral', label: 'coral (温暖活泼)' },
      { id: 'nova', label: 'nova (清脆明亮)' },
      { id: 'shimmer', label: 'shimmer (柔和甜美)' },
      { id: 'alloy', label: 'alloy (中性平衡)' },
      { id: 'sage', label: 'sage (温柔沉稳)' },
      { id: 'ash', label: 'ash (清晰自然)' },
      { id: 'ballad', label: 'ballad (抒情柔和)' },
      { id: 'echo', label: 'echo (温润男声)' },
      { id: 'fable', label: 'fable (故事旁白)' },
      { id: 'onyx', label: 'onyx (低沉磁性)' },
    ],
    usesModelField: true,
    hintZh: '调用 OpenAI /audio/speech 接口。密钥仅保存在本机浏览器。',
    hintEn: 'Calls OpenAI /audio/speech directly. Key stays in your browser only.',
  },
  {
    id: 'grok',
    nameZh: 'Grok',
    nameEn: 'Grok',
    defaultConfig: {
      baseUrl: 'https://api.x.ai/v1',
      apiKey: '',
      appId: '',
      model: '',
      voice: 'eve',
    },
    voices: [
      { id: 'eve', label: 'eve (元气活泼)' },
      { id: 'ara', label: 'ara (温暖亲切)' },
      { id: 'rex', label: 'rex (清晰自信)' },
      { id: 'sal', label: 'sal (柔和自然)' },
      { id: 'leo', label: 'leo (沉稳厚重)' },
    ],
    usesModelField: false,
    hintZh: '调用 xAI /v1/tts 接口，支持 [laugh] / [pause] 标签。密钥仅存本机。',
    hintEn: 'Calls xAI /v1/tts directly (supports [laugh]/[pause]). Key stays local.',
  },
  {
    id: 'volcengine',
    nameZh: '火山引擎',
    nameEn: 'Volcengine',
    defaultConfig: {
      baseUrl: 'https://voice.cn-beijing.volces.com',
      apiKey: '',
      appId: '',
      model: 'doubao-seed-tts-3.0',
      voice: 'multi_female_tuanzi_v3_uranus_bigtts',
    },
    models: [
      { id: 'doubao-seed-tts-3.0', label: 'doubao-seed-tts-3.0' },
      { id: 'doubao-seed-tts-2.0', label: 'doubao-seed-tts-2.0' },
    ],
    modelSelectMode: 'select',
    voices: VOLC_VOICES_3_0,
    voicesByModel: {
      'doubao-seed-tts-3.0': VOLC_VOICES_3_0,
      'doubao-seed-tts-2.0': VOLC_VOICES_2_0,
    },
    usesModelField: true,
    usesAppIdField: true,
    hintZh: '使用 X-Api-App-Key (App ID) + X-Api-Access-Key (Access Token) 浏览器直连豆包语音 HTTP 单向流式接口，凭据仅存本机。',
    hintEn: 'Connects directly from browser using X-Api-App-Key + X-Api-Access-Key. Credentials stay local only.',
  },
  {
    id: 'minimax',
    nameZh: 'MiniMax',
    nameEn: 'MiniMax',
    defaultConfig: {
      baseUrl: 'https://api.minimaxi.com',
      apiKey: '',
      appId: '',
      model: 'speech-2.8-hd',
      voice: 'female-tianmei',
    },
    models: [
      { id: 'speech-2.8-hd', label: 'speech-2.8-hd' },
      { id: 'speech-2.8-turbo', label: 'speech-2.8-turbo' },
      { id: 'speech-2.6-hd', label: 'speech-2.6-hd' },
      { id: 'speech-02-hd', label: 'speech-02-hd' },
    ],
    modelSelectMode: 'input',
    voices: [
      { id: 'female-tianmei', label: '甜美女性 (female-tianmei)' },
      { id: 'female-shaonv', label: '元气少女 (female-shaonv)' },
      { id: 'Chinese (Mandarin)_Cute_Spirit', label: '可爱精灵 (Cute_Spirit)' },
      { id: 'Chinese (Mandarin)_Sweet_Lady', label: '温柔淑女 (Sweet_Lady)' },
      { id: 'male-qn-qingse', label: '青涩青年 (male-qn-qingse)' },
      { id: 'Calm_Woman', label: 'Calm Woman (English)' },
    ],
    usesModelField: true,
    hintZh: '调用 MiniMax /v1/t2a_v2（海外账号可将地址改为 https://api.minimax.io）。密钥仅存本机。',
    hintEn: 'Calls MiniMax /v1/t2a_v2 (use https://api.minimax.io for global accounts). Local only.',
  },
];

export function getProviderSpec(id: CloudProviderId): CloudProviderSpec {
  return CLOUD_PROVIDERS.find((p) => p.id === id) ?? CLOUD_PROVIDERS[0];
}

export function getProviderVoices(id: CloudProviderId, model?: string): CloudVoiceOption[] {
  const spec = getProviderSpec(id);
  if (spec.voicesByModel && model && spec.voicesByModel[model]) {
    return spec.voicesByModel[model];
  }
  return spec.voices;
}

export function createDefaultProviderConfigs(): Record<CloudProviderId, ProviderCredentials> {
  return {
    openai: { ...getProviderSpec('openai').defaultConfig },
    grok: { ...getProviderSpec('grok').defaultConfig },
    volcengine: { ...getProviderSpec('volcengine').defaultConfig },
    minimax: { ...getProviderSpec('minimax').defaultConfig },
  };
}

/**
 * Decode a Hex-encoded audio string (MiniMax `data.audio`) into an ArrayBuffer
 */
export function hexToArrayBuffer(hex: string): ArrayBuffer {
  const clean = hex.trim();
  if (clean.length === 0 || clean.length % 2 !== 0) {
    throw new Error('Invalid hex audio payload');
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes.buffer;
}

function base64ToUint8Array(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const buf = Buffer.from(b64, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/**
 * Parse Volcengine Seed-TTS 3.0/2.0 HTTP streaming JSONL response:
 * - `event: "ready"`     -> session ready
 * - `event: "audio"`     -> base64 MP3 chunk in `audio`
 * - `event: "alignment"` -> word-level timestamps in `words[]` (`word`, `startTime`, `endTime`)
 * - `event: "final"`     -> stream complete (`reason: "TTS_STREAM_FINAL_REASON_CLOSED"`)
 * - `event: "error"`     -> structured error in `error.{type, code, message}`
 */
export function decodeVolcengineJsonlStream(rawText: string): SynthesizeResult {
  const chunks: Uint8Array[] = [];
  const words: WordAlignment[] = [];
  let totalBytes = 0;
  let lastError: string | null = null;

  const lines = rawText.split(/\r?\n/);
  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('data:')) {
      line = line.slice(5).trim();
    }
    if (!line || line === '[DONE]') continue;

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const evt = typeof obj.event === 'string' ? obj.event : '';
    if (evt === 'error' || (obj.error && typeof obj.error === 'object')) {
      const errObj = obj.error as Record<string, unknown> | undefined;
      const errCode = errObj?.code ?? obj.code ?? 'error';
      const errMsg = errObj?.message ?? obj.message ?? 'Volcengine TTS error';
      lastError = `${String(errCode)}: ${String(errMsg)}`;
      continue;
    }

    if (evt === 'audio' && typeof obj.audio === 'string' && obj.audio.length > 0) {
      const part = base64ToUint8Array(obj.audio);
      chunks.push(part);
      totalBytes += part.byteLength;
      continue;
    }

    if (evt === 'alignment' && Array.isArray(obj.words)) {
      for (const w of obj.words) {
        if (!w || typeof w !== 'object') continue;
        const rec = w as Record<string, unknown>;
        if (
          typeof rec.word === 'string' &&
          typeof rec.startTime === 'number' &&
          typeof rec.endTime === 'number'
        ) {
          words.push({
            word: rec.word,
            startTime: rec.startTime,
            endTime: rec.endTime,
          });
        }
      }
      continue;
    }

    // Fallback compatibility if a custom proxy returns `{ data: "<base64>" }`
    if (typeof obj.data === 'string' && obj.data.length > 0) {
      const part = base64ToUint8Array(obj.data);
      chunks.push(part);
      totalBytes += part.byteLength;
    }
  }

  if (totalBytes === 0) {
    throw new Error(lastError ?? '火山引擎未返回有效音频数据，请检查 API Key、模型与音色权限');
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return {
    audio: merged.buffer,
    words: words.length > 0 ? words : undefined,
  };
}

export class CloudTtsError extends Error {
  public readonly code: 'config' | 'network' | 'decode';
  constructor(code: 'config' | 'network' | 'decode', message: string) {
    super(message);
    this.name = 'CloudTtsError';
    this.code = code;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

/**
 * Synthesize speech audio (MP3 ArrayBuffer + optional word alignment) using the selected cloud provider
 */
export async function synthesizeCloudSpeech(
  provider: CloudProviderId,
  creds: ProviderCredentials,
  text: string,
  rate: number,
  signal?: AbortSignal
): Promise<SynthesizeResult> {
  const defaultBase = getProviderSpec(provider).defaultConfig.baseUrl;
  const base = (creds.baseUrl.trim() || defaultBase).replace(/\/+$/, '');
  const key = creds.apiKey.trim();
  const appId = creds.appId.trim();
  const model = creds.model.trim();
  const voice = creds.voice.trim();

  if (!key) throw new CloudTtsError('config', 'missing API key');
  if (provider === 'volcengine' && !appId) {
    throw new CloudTtsError('config', 'missing App ID');
  }

  if (provider === 'openai') {
    const endpoint = base.endsWith('/audio/speech') ? base : `${base}/audio/speech`;
    const res = await fetch(endpoint, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: model || 'gpt-4o-mini-tts',
        voice: voice || 'coral',
        input: text,
        response_format: 'mp3',
        speed: clamp(rate, 0.25, 4.0),
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new CloudTtsError('network', `OpenAI HTTP ${res.status}${detail ? `: ${detail.slice(0, 180)}` : ''}`);
    }
    return { audio: await res.arrayBuffer() };
  }

  if (provider === 'grok') {
    const endpoint = base.endsWith('/tts') ? base : `${base}/tts`;
    const res = await fetch(endpoint, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        text,
        voice_id: voice || 'eve',
        language: 'auto',
        speed: clamp(rate, 0.7, 1.5),
        format: 'mp3',
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new CloudTtsError('network', `Grok HTTP ${res.status}${detail ? `: ${detail.slice(0, 180)}` : ''}`);
    }
    return { audio: await res.arrayBuffer() };
  }

  if (provider === 'volcengine') {
    // Official Seed-TTS 3.0 / 2.0 HTTP streaming endpoint with CORS-whitelisted App ID + Access Token headers
    const modelId = model || 'doubao-seed-tts-3.0';
    const resourceId = modelId === 'doubao-seed-tts-2.0' ? 'seed-tts-2.0' : 'seed-tts-3.0';
    const fallbackVoice = getProviderVoices('volcengine', modelId)[0]?.id ?? 'multi_female_tuanzi_v3_uranus_bigtts';
    const voiceId = voice || fallbackVoice;
    const encodedVoice = encodeURIComponent(voiceId);
    const [urlNoQuery, existingQuery] = base.split('?');
    const cleanBase = urlNoQuery.replace(/\/+$/, '');
    const endpointPath = cleanBase.includes('/api/v3/text-to-speech/')
      ? cleanBase.replace('{voice_id}', encodedVoice)
      : `${cleanBase}/api/v3/text-to-speech/${encodedVoice}/streaming`;
    const endpoint = existingQuery ? `${endpointPath}?${existingQuery}` : endpointPath;

    const res = await fetch(endpoint, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Api-App-Key': appId,
        'X-Api-Access-Key': key,
        'X-Api-Resource-Id': resourceId,
        'X-Api-Request-Id': makeUuid(),
      },
      body: JSON.stringify({
        text,
        model_id: modelId,
        language_code: 'auto',
        output_format: {
          format: 'mp3',
          sample_rate: 24000,
          bit_rate: 64000,
        },
        voice_settings: {
          speed: clamp(rate, 0.5, 2.0),
          volume: 1.0,
          pitch: 0,
        },
        enable_subtitle: true,
        enable_inline_tag: true,
      }),
    });

    const rawText = await res.text().catch(() => '');
    if (!res.ok) {
      // Parse Volcengine structured `error` event if present
      let detail = rawText.slice(0, 200);
      try {
        const parsed = JSON.parse(rawText) as { error?: { code?: string; message?: string } };
        if (parsed.error?.message) {
          detail = `${parsed.error.code ?? res.status}: ${parsed.error.message}`;
        }
      } catch {
        // keep raw snippet
      }
      throw new CloudTtsError('network', `火山引擎 HTTP ${res.status}${detail ? ` - ${detail}` : ''}`);
    }

    try {
      return decodeVolcengineJsonlStream(rawText);
    } catch (err) {
      throw new CloudTtsError('decode', err instanceof Error ? err.message : String(err));
    }
  }

  // MiniMax T2A v2
  const [urlNoQuery, queryStr] = base.split('?');
  const cleanUrl = urlNoQuery.replace(/\/+$/, '');
  const endpointBase = cleanUrl.endsWith('/t2a_v2') ? cleanUrl : `${cleanUrl}/v1/t2a_v2`;
  const endpoint = queryStr ? `${endpointBase}?${queryStr}` : endpointBase;

  const res = await fetch(endpoint, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: model || 'speech-2.8-hd',
      text,
      stream: false,
      voice_setting: {
        voice_id: voice || 'female-tianmei',
        speed: clamp(rate, 0.5, 2.0),
        vol: 1.0,
        pitch: 0,
      },
      audio_setting: {
        sample_rate: 32000,
        bitrate: 128000,
        format: 'mp3',
        channel: 1,
      },
      language_boost: 'auto',
    }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new CloudTtsError('network', `MiniMax HTTP ${res.status}${detail ? `: ${detail.slice(0, 180)}` : ''}`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('audio/')) {
    return { audio: await res.arrayBuffer() };
  }

  const payload = (await res.json()) as {
    base_resp?: { status_code?: number; status_msg?: string };
    data?: { audio?: string };
  };
  const statusCode = payload.base_resp?.status_code ?? 0;
  if (statusCode !== 0) {
    throw new CloudTtsError(
      'network',
      `MiniMax ${statusCode}: ${payload.base_resp?.status_msg ?? 'API error'}`
    );
  }
  const hexAudio = payload.data?.audio;
  if (!hexAudio) {
    throw new CloudTtsError('decode', 'MiniMax 未返回音频数据');
  }
  try {
    return { audio: hexToArrayBuffer(hexAudio) };
  } catch (err) {
    throw new CloudTtsError('decode', err instanceof Error ? err.message : String(err));
  }
}
