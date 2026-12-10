/**
 * Cloud TTS Provider Adapters (100% browser-direct CORS verified)
 * Supported providers:
 * - OpenAI:      POST {baseUrl}/audio/speech  (Bearer API Key -> binary MP3)
 * - Grok (xAI):  POST {baseUrl}/tts           (Bearer API Key -> binary MP3)
 * - Volcengine:  POST {baseUrl}/api/v3/tts/unidirectional (X-Api-App-Key + X-Api-Access-Key + X-Api-Resource-Id -> NDJSON Base64 MP3)
 * - MiniMax:     POST {baseUrl}/v1/t2a_v2     (Bearer API Key -> JSON hex MP3)
 */

export type CloudProviderId = 'openai' | 'grok' | 'volcengine' | 'minimax';

export interface CloudVoiceOption {
  id: string;
  label: string;
}

export interface ProviderCredentials {
  baseUrl: string;
  apiKey: string; // OpenAI / Grok / MiniMax API Key; Volcengine Access Token
  appId: string; // Volcengine X-Api-App-Key
  model: string; // OpenAI / MiniMax model; Volcengine X-Api-Resource-Id (e.g. seed-tts-2.0)
  voice: string;
}

export interface CloudProviderSpec {
  id: CloudProviderId;
  nameZh: string;
  nameEn: string;
  defaultConfig: ProviderCredentials;
  voices: CloudVoiceOption[];
  models?: string[];
  usesModelField: boolean;
  usesAppIdField: boolean;
  hintZh: string;
  hintEn: string;
}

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
    models: ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd'],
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
    usesAppIdField: false,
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
    usesAppIdField: false,
    hintZh: '调用 xAI /v1/tts 接口，支持 [laugh] / [pause] 标签。密钥仅存本机。',
    hintEn: 'Calls xAI /v1/tts directly (supports [laugh]/[pause]). Key stays local.',
  },
  {
    id: 'volcengine',
    nameZh: '火山引擎',
    nameEn: 'Volcengine',
    defaultConfig: {
      baseUrl: 'https://openspeech.bytedance.com',
      apiKey: '',
      appId: '',
      model: 'seed-tts-2.0',
      voice: 'zh_female_tianmeixiaoyuan_moon_bigtts',
    },
    models: ['seed-tts-2.0', 'seed-tts-1.0', 'volc.service_type.10029'],
    voices: [
      { id: 'zh_female_tianmeixiaoyuan_moon_bigtts', label: '甜美小源 (豆包大模型)' },
      { id: 'zh_female_linjianvhai_moon_bigtts', label: '邻家女孩 (豆包大模型)' },
      { id: 'zh_female_shuangkuaisisi_moon_bigtts', label: '爽快思思 (豆包大模型)' },
      { id: 'zh_female_wanwanxiaohe_moon_bigtts', label: '湾湾小何 (软萌可爱)' },
      { id: 'zh_male_yangguangqingnian_moon_bigtts', label: '阳光青年 (豆包大模型)' },
      { id: 'zh_male_aojiaobazong_moon_bigtts', label: '傲娇霸总 (豆包大模型)' },
    ],
    usesModelField: true,
    usesAppIdField: true,
    hintZh: '调用豆包语音 v3 HTTP 接口（App ID + Access Token + Resource ID），凭据仅存本机。',
    hintEn: 'Calls Volcengine Doubao TTS v3 (App ID + Access Token + Resource ID). Local only.',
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
    models: ['speech-2.8-hd', 'speech-2.8-turbo', 'speech-2.6-hd', 'speech-02-hd'],
    voices: [
      { id: 'female-tianmei', label: '甜美女性 (female-tianmei)' },
      { id: 'female-shaonv', label: '元气少女 (female-shaonv)' },
      { id: 'Chinese (Mandarin)_Cute_Spirit', label: '可爱精灵 (Cute_Spirit)' },
      { id: 'Chinese (Mandarin)_Sweet_Lady', label: '温柔淑女 (Sweet_Lady)' },
      { id: 'male-qn-qingse', label: '青涩青年 (male-qn-qingse)' },
      { id: 'Calm_Woman', label: 'Calm Woman (English)' },
    ],
    usesModelField: true,
    usesAppIdField: false,
    hintZh: '调用 MiniMax /v1/t2a_v2（海外账号可将地址改为 https://api.minimax.io）。密钥仅存本机。',
    hintEn: 'Calls MiniMax /v1/t2a_v2 (use https://api.minimax.io for global accounts). Local only.',
  },
];

export function getProviderSpec(id: CloudProviderId): CloudProviderSpec {
  return CLOUD_PROVIDERS.find((p) => p.id === id) ?? CLOUD_PROVIDERS[0];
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

/**
 * Decode Base64 string into Uint8Array (browser & Node compatible)
 */
function base64ToUint8Array(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  // Node fallback for unit tests
  const buf = Buffer.from(b64, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/**
 * Parse Volcengine v3 Chunked NDJSON / SSE response stream and concatenate Base64 MP3 frames
 */
export function decodeVolcengineStreamText(rawText: string): ArrayBuffer {
  const chunks: Uint8Array[] = [];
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
    const code = typeof obj.code === 'number' ? obj.code : 0;
    if (code !== 0 && code !== 20000000) {
      lastError = `${code}: ${String(obj.message ?? 'Volcengine TTS error')}`;
    }
    if (typeof obj.data === 'string' && obj.data.length > 0) {
      const part = base64ToUint8Array(obj.data);
      chunks.push(part);
      totalBytes += part.byteLength;
    }
  }

  if (totalBytes === 0) {
    throw new Error(lastError ?? '火山引擎未返回有效音频数据，请检查 App ID / Access Token / Resource ID / 音色权限');
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged.buffer;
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
 * Synthesize speech audio (MP3 ArrayBuffer) using the selected cloud provider
 */
export async function synthesizeCloudSpeech(
  provider: CloudProviderId,
  creds: ProviderCredentials,
  text: string,
  rate: number,
  signal?: AbortSignal
): Promise<ArrayBuffer> {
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
    return res.arrayBuffer();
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
    return res.arrayBuffer();
  }

  if (provider === 'volcengine') {
    const endpoint = base.includes('/api/v3/tts/') ? base : `${base}/api/v3/tts/unidirectional`;
    // Convert speed ratio (0.6..1.6) to Volcengine speech_rate (-50..100, where 0 = 1.0x)
    const speechRate = Math.round(clamp((rate - 1) * 100, -50, 100));
    const res = await fetch(endpoint, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Api-App-Key': appId,
        'X-Api-Access-Key': key,
        'X-Api-Resource-Id': model || 'seed-tts-2.0',
        'X-Api-Request-Id': makeUuid(),
      },
      body: JSON.stringify({
        user: { uid: 'mengmeng-studio-user' },
        req_params: {
          text,
          speaker: voice || 'zh_female_tianmeixiaoyuan_moon_bigtts',
          audio_params: {
            format: 'mp3',
            sample_rate: 24000,
            speech_rate: speechRate,
          },
        },
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new CloudTtsError('network', `火山引擎 HTTP ${res.status}${detail ? `: ${detail.slice(0, 180)}` : ''}`);
    }
    const rawText = await res.text();
    try {
      return decodeVolcengineStreamText(rawText);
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
    return res.arrayBuffer();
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
    return hexToArrayBuffer(hexAudio);
  } catch (err) {
    throw new CloudTtsError('decode', err instanceof Error ? err.message : String(err));
  }
}
