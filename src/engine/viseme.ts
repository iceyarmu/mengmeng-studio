/**
 * Chinese + English Text → AIUEO Viseme Timeline for Real-Audio Hybrid LipSync
 *
 * - Chinese characters: dynamically loads local `pinyin-pro` to extract syllable finals
 *   and map vowels cleanly into A / I / U / E / O + nasal closure REST.
 * - English words: splits vowel digraphs & syllable nuclei with consonant closure gaps.
 * - Digits & punctuation: inserts natural pauses and fallback vowel shapes.
 * - Cloud audio duration scales this timeline 1:1 via `scaleTimeline()`, then fuses
 *   with Web Audio AnalyserNode RMS + FFT formant energy in `speech.ts`.
 */

export type Viseme = 'REST' | 'A' | 'I' | 'U' | 'E' | 'O';

export interface VisemeSegment {
  viseme: Viseme;
  startMs: number;
  durMs: number;
  charIndex: number;
}

export interface VisemeTimeline {
  segments: VisemeSegment[];
  totalMs: number;
}

export interface WordAlignment {
  word: string;
  startTime: number; // seconds
  endTime: number; // seconds
}

type PinyinFn = (text: string, options?: Record<string, unknown>) => string[];

let pinyinLoader: Promise<PinyinFn | null> | null = null;

function loadPinyin(): Promise<PinyinFn | null> {
  if (!pinyinLoader) {
    pinyinLoader = import('pinyin-pro')
      .then((mod) => (typeof mod.pinyin === 'function' ? (mod.pinyin as PinyinFn) : null))
      .catch(() => null);
  }
  return pinyinLoader;
}

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const LATIN_RE = /[A-Za-z]/;
const DIGIT_RE = /[0-9]/;

const PAUSE_LONG = '。！？.!?;；:：…—';
const PAUSE_SHORT = '，、,';

const PINYIN_INITIALS = [
  'zh', 'ch', 'sh',
  'b', 'p', 'm', 'f', 'd', 't', 'n', 'l',
  'g', 'k', 'h', 'j', 'q', 'x', 'r', 'z', 'c', 's',
];

const DIGIT_VISEMES: Record<string, Viseme[]> = {
  '0': ['I'],
  '1': ['I'],
  '2': ['E'],
  '3': ['A'],
  '4': ['I'],
  '5': ['U'],
  '6': ['I', 'U'],
  '7': ['I'],
  '8': ['A'],
  '9': ['I', 'O', 'U'],
};

const LATIN_DIGRAPHS: Record<string, Viseme[]> = {
  ee: ['I'],
  ea: ['I'],
  oo: ['U'],
  ou: ['O', 'U'],
  ai: ['A', 'I'],
  ay: ['A', 'I'],
  oa: ['O', 'A'],
  ie: ['I', 'E'],
  ei: ['E', 'I'],
  au: ['O'],
  aw: ['O'],
  ue: ['U', 'E'],
  ui: ['U', 'I'],
  oi: ['O', 'I'],
  oy: ['O', 'I'],
  eu: ['E', 'U'],
  ew: ['U'],
};

interface SyllableShape {
  visemes: Viseme[];
  closed: boolean;
}

class TimelineBuilder {
  public readonly segments: VisemeSegment[] = [];
  public t = 0;

  public push(viseme: Viseme, durMs: number, charIndex: number): void {
    if (durMs <= 0) return;
    const last = this.segments[this.segments.length - 1];
    if (last && last.viseme === viseme && Math.abs(last.startMs + last.durMs - this.t) < 0.5) {
      last.durMs += durMs;
    } else {
      this.segments.push({ viseme, startMs: this.t, durMs, charIndex });
    }
    this.t += durMs;
  }
}

function emitSyllable(
  b: TimelineBuilder,
  s: SyllableShape,
  charIndex: number,
  totalMs: number,
  closureMs: number
): void {
  const n = Math.max(1, s.visemes.length);
  const tail = s.closed ? closureMs : 0;
  const body = Math.max(40, totalMs - closureMs - tail);
  b.push('REST', closureMs, charIndex);
  const each = body / n;
  for (const v of s.visemes) b.push(v, each, charIndex);
  if (tail > 0) b.push('REST', tail, charIndex);
}

export function pinyinToVisemes(syllable: string): SyllableShape {
  let s = syllable.toLowerCase().replace(/ü/g, 'v').replace(/[^a-z]/g, '');
  const out: Viseme[] = [];

  if (s.startsWith('yu')) {
    out.push('U');
    s = s.slice(2);
  } else if (s.startsWith('y')) {
    out.push('I');
    s = s.slice(1);
  } else if (s.startsWith('w')) {
    out.push('U');
    s = s.slice(1);
  } else {
    for (const ini of PINYIN_INITIALS) {
      if (s.startsWith(ini)) {
        s = s.slice(ini.length);
        break;
      }
    }
  }

  let closed = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === 'a') out.push('A');
    else if (c === 'o') out.push('O');
    else if (c === 'e') out.push('E');
    else if (c === 'i') out.push('I');
    else if (c === 'u' || c === 'v') out.push('U');
    else if (c === 'n' || c === 'g' || c === 'r') closed = true;
  }

  const deduped = out.filter((v, i) => i === 0 || v !== out[i - 1]);
  return { visemes: deduped.length > 0 ? deduped : ['E'], closed };
}

function fallbackVisemes(ch: string): SyllableShape {
  const order: Viseme[] = ['A', 'I', 'U', 'E', 'O'];
  const code = ch.codePointAt(0) ?? 0;
  return { visemes: [order[code % 5]], closed: false };
}

function safePinyin(fn: PinyinFn, ch: string): string | null {
  try {
    const r = fn(ch, { toneType: 'none', type: 'array' });
    const s = Array.isArray(r) && r.length > 0 ? r[0] : null;
    return typeof s === 'string' && /[a-z]/i.test(s) ? s : null;
  } catch {
    return null;
  }
}

function isVowelLetter(c: string, indexInWord: number): boolean {
  if (c === 'a' || c === 'e' || c === 'i' || c === 'o' || c === 'u') return true;
  return c === 'y' && indexInWord > 0;
}

function vowelGroupToVisemes(group: string): Viseme[] {
  const g = group.toLowerCase();
  const digraph = LATIN_DIGRAPHS[g];
  if (digraph) return digraph;
  const out: Viseme[] = [];
  for (const c of g) {
    const v: Viseme | null =
      c === 'a'
        ? 'A'
        : c === 'e'
          ? 'E'
          : c === 'i' || c === 'y'
            ? 'I'
            : c === 'o'
              ? 'O'
              : c === 'u'
                ? 'U'
                : null;
    if (v && out[out.length - 1] !== v) out.push(v);
  }
  return out.length > 0 ? out : ['E'];
}

function emitLatinWord(
  b: TimelineBuilder,
  word: string,
  startIndex: number,
  rate: number
): void {
  const w = word.toLowerCase();
  const units: Array<{ cons: string; vowel: string }> = [];
  let i = 0;
  while (i < w.length) {
    let cons = '';
    while (i < w.length && !isVowelLetter(w[i], i)) {
      cons += w[i];
      i++;
    }
    let vowel = '';
    while (i < w.length && isVowelLetter(w[i], i)) {
      vowel += w[i];
      i++;
    }
    if (!cons && !vowel) break;
    units.push({ cons, vowel });
  }
  if (units.length === 0) return;

  const stride = Math.max(1, Math.floor(w.length / units.length));
  units.forEach((u, k) => {
    const idx = startIndex + Math.min(w.length - 1, k * stride);
    const visemes = u.vowel ? vowelGroupToVisemes(u.vowel) : (['E'] as Viseme[]);
    const total =
      ((u.cons ? 55 : 0) + (u.vowel ? 110 * Math.max(1, visemes.length) : 60)) / rate;
    emitSyllable(b, { visemes, closed: false }, idx, total, u.cons ? 48 / rate : 10 / rate);
  });
  b.push('REST', 30 / rate, startIndex + w.length - 1);
}

/**
 * Derive an AIUEO Viseme timeline from Chinese/English text.
 */
export async function buildVisemeTimeline(text: string, rate = 1): Promise<VisemeTimeline> {
  const safeRate = Math.min(2.5, Math.max(0.5, rate));
  // Strip inline stage tags like [pause], [laugh], <whisper> when building mouth shapes
  const cleanText = text.replace(/\[[^\]]+\]/g, '，').replace(/<[^>]+>/g, '');
  const pinyin = await loadPinyin();
  const b = new TimelineBuilder();

  let utf16 = 0;
  let latinBuf = '';
  let latinStart = 0;

  const flushLatin = (): void => {
    if (!latinBuf) return;
    emitLatinWord(b, latinBuf, latinStart, safeRate);
    latinBuf = '';
  };

  for (const ch of Array.from(cleanText)) {
    const idx = utf16;
    utf16 += ch.length;

    if (LATIN_RE.test(ch)) {
      if (!latinBuf) latinStart = idx;
      latinBuf += ch;
      continue;
    }
    flushLatin();

    if (CJK_RE.test(ch)) {
      const syllable = pinyin ? safePinyin(pinyin, ch) : null;
      emitSyllable(
        b,
        syllable ? pinyinToVisemes(syllable) : fallbackVisemes(ch),
        idx,
        200 / safeRate,
        38 / safeRate
      );
    } else if (DIGIT_RE.test(ch)) {
      emitSyllable(
        b,
        { visemes: DIGIT_VISEMES[ch] ?? ['E'], closed: false },
        idx,
        190 / safeRate,
        38 / safeRate
      );
    } else if (ch === '\n') {
      b.push('REST', 300 / safeRate, idx);
    } else if (PAUSE_LONG.includes(ch)) {
      b.push('REST', 280 / safeRate, idx);
    } else if (PAUSE_SHORT.includes(ch)) {
      b.push('REST', 135 / safeRate, idx);
    }
  }
  flushLatin();

  return { segments: b.segments, totalMs: b.t };
}

export function scaleTimeline(tl: VisemeTimeline, factor: number): VisemeTimeline {
  if (!Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) < 0.005) return tl;
  return {
    totalMs: tl.totalMs * factor,
    segments: tl.segments.map((s) => ({
      ...s,
      startMs: s.startMs * factor,
      durMs: s.durMs * factor,
    })),
  };
}

export function findSegmentAt(tl: VisemeTimeline, ms: number): VisemeSegment | null {
  const segs = tl.segments;
  if (segs.length === 0) return null;
  let lo = 0;
  let hi = segs.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].startMs <= ms) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans >= 0 ? segs[ans] : segs[0];
}

/**
 * Build an exact millisecond-accurate AIUEO Viseme timeline directly from server-returned
 * word-level alignment timestamps (e.g. Volcengine Seed-TTS 3.0 `alignment` event).
 */
export async function buildVisemeTimelineFromWords(
  words: WordAlignment[]
): Promise<VisemeTimeline> {
  const valid = words
    .filter((w) => typeof w.word === 'string' && Number.isFinite(w.startTime) && Number.isFinite(w.endTime) && w.endTime > w.startTime)
    .sort((a, b) => a.startTime - b.startTime);

  if (valid.length === 0) {
    return { segments: [], totalMs: 0 };
  }

  const segments: VisemeSegment[] = [];
  let cursorMs = 0;
  let charCursor = 0;

  for (const item of valid) {
    const startMs = Math.max(cursorMs, item.startTime * 1000);
    const endMs = Math.max(startMs + 20, item.endTime * 1000);
    const durMs = endMs - startMs;

    if (startMs > cursorMs + 5) {
      segments.push({
        viseme: 'REST',
        startMs: cursorMs,
        durMs: startMs - cursorMs,
        charIndex: charCursor,
      });
    }

    const sub = await buildVisemeTimeline(item.word, 1);
    const nonRest = sub.segments.filter((s) => s.viseme !== 'REST');
    if (nonRest.length === 0) {
      segments.push({ viseme: 'REST', startMs, durMs, charIndex: charCursor });
    } else {
      const subTotal = sub.totalMs > 0 ? sub.totalMs : durMs;
      const scale = durMs / subTotal;
      for (const s of sub.segments) {
        segments.push({
          viseme: s.viseme,
          startMs: startMs + s.startMs * scale,
          durMs: Math.max(8, s.durMs * scale),
          charIndex: charCursor + s.charIndex,
        });
      }
    }

    cursorMs = endMs;
    charCursor += item.word.length;
  }

  return { segments, totalMs: cursorMs };
}
