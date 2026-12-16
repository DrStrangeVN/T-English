/**
 * Cross-Platform Dual-Voice Speech Synthesis, VieNeu Local TTS Bridge (Direct 48kHz & Async HA Coordinator),
 * Native macOS HTTP Proxy, Desktop Vocab HUD Bridge, Speech Recognition & Haptic Feedback.
 */
import { DEFAULT_TTS_CONFIG, type EnglishAccent, type TtsConfig } from '../storage/db';

export interface VieneuVoice {
  id: string;
  name: string;
  lang?: string;
  gender?: string;
  description?: string;
  availableOn?: string[];
}

export interface SpeechRuntimeState {
  status: 'idle' | 'loading' | 'playing';
  text: string;
  lang: 'en-US' | 'en-GB' | 'en-AU' | 'vi-VN';
  engineUsed: 'system' | 'vieneu';
}

let activeTtsConfig: TtsConfig = { ...DEFAULT_TTS_CONFIG };
let activeAudio: HTMLAudioElement | null = null;
let activeAudioUrl: string | null = null;
let activeSpeechAbort: AbortController | null = null;
let speechRequestSeq = 0;
let cachedEnglishVoices: Array<{ name: string; lang: string }> = [];
let voicesChangeBound = false;
const voiceChangeListeners = new Set<(voices: Array<{ name: string; lang: string }>) => void>();
let runtimeState: SpeechRuntimeState = {
  status: 'idle',
  text: '',
  lang: 'en-US',
  engineUsed: 'system',
};
const speechListeners = new Set<(state: SpeechRuntimeState) => void>();

// 80-entry LRU audio cache for instant replay & prefetch in Shadowing, Flashcards & Vocab Notifications
const audioBlobCache = new Map<string, Blob>();
const MAX_AUDIO_CACHE = 80;
const audioServerSpeed = new WeakMap<Blob, number>();
const prefetchInFlight = new Set<string>();

function emitSpeechState(next: Partial<SpeechRuntimeState>): void {
  runtimeState = { ...runtimeState, ...next };
  speechListeners.forEach((fn) => {
    try {
      fn(runtimeState);
    } catch {
      // ignore listener errors
    }
  });
}

export function subscribeSpeechState(listener: (state: SpeechRuntimeState) => void): () => void {
  speechListeners.add(listener);
  listener(runtimeState);
  return () => {
    speechListeners.delete(listener);
  };
}

export function getSpeechRuntimeState(): SpeechRuntimeState {
  return runtimeState;
}

export function configureSpeechEngine(config: TtsConfig): void {
  activeTtsConfig = { ...DEFAULT_TTS_CONFIG, ...config };
}

export function getSpeechEngineConfig(): TtsConfig {
  return activeTtsConfig;
}

export function clearSpeechCache(): void {
  audioBlobCache.clear();
  prefetchInFlight.clear();
}

export function getSpeechCacheSize(): number {
  return audioBlobCache.size;
}

export function pcm16ToWavBytes(pcmBuffer: ArrayBuffer, sampleRate = 48_000): Uint8Array {
  const pcm = new Uint8Array(pcmBuffer);
  const dataBytes = pcm.byteLength;
  const out = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(out);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);
  new Uint8Array(out, 44).set(pcm);
  return new Uint8Array(out);
}

/**
 * Repairs streaming RIFF WAV headers whose size fields are set to 0xFFFFFFFF
 * (produced by VieNeu apps.openai_speech streaming responses) so WebKit/Safari plays them cleanly.
 */
export function repairStreamingWavHeader(buf: ArrayBuffer): ArrayBuffer {
  if (buf.byteLength < 44) return buf;
  const bytes = new Uint8Array(buf);
  const isRiff =
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  if (!isRiff) return buf;
  const view = new DataView(buf);
  const riffSize = view.getUint32(4, true);
  const dataSize = view.getUint32(40, true);
  if (riffSize !== 0xffffffff && dataSize !== 0xffffffff && riffSize > 0 && dataSize > 0) {
    return buf;
  }
  const copy = new Uint8Array(buf.byteLength);
  copy.set(bytes);
  const copyView = new DataView(copy.buffer);
  copyView.setUint32(4, Math.max(0, buf.byteLength - 8), true);
  copyView.setUint32(40, Math.max(0, buf.byteLength - 44), true);
  return copy.buffer;
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

export function hasNativeMacBridge(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    webkit?: { messageHandlers?: { tenglish?: { postMessage: (msg: unknown) => void } } };
  };
  return Boolean(win.webkit?.messageHandlers?.tenglish);
}

export interface NativeHttpResult {
  ok: boolean;
  status: number;
  contentType: string;
  sampleRate: number;
  vieneuIgnored?: string;
  buffer: ArrayBuffer;
  text: string;
  error?: string;
}

export async function nativeHttpRequest(params: {
  url: string;
  method?: 'GET' | 'POST';
  token?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  eventChannel?: 'vieneu' | 'http';
}): Promise<NativeHttpResult> {
  const {
    url,
    method = 'GET',
    token = '',
    headers: extraHeaders = {},
    body,
    timeoutMs = 20_000,
    eventChannel = 'vieneu',
  } = params;

  const actionName = eventChannel === 'vieneu' ? 'vieneuRequest' : 'nativeHttpRequest';
  const eventName = eventChannel === 'vieneu' ? 'tenglish-vieneu-response' : 'tenglish-http-response';

  if (hasNativeMacBridge() && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const requestId = `nh-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return new Promise<NativeHttpResult>((resolve) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        window.removeEventListener(eventName, onResp);
        resolve({
          ok: false,
          status: 0,
          contentType: 'text/plain',
          sampleRate: 48_000,
          buffer: new ArrayBuffer(0),
          text: '',
          error: 'Hết thời gian chờ kết nối mạng nội bộ',
        });
      }, timeoutMs);

      const onResp = (ev: Event) => {
        const detail = (ev as CustomEvent<{
          requestId: string;
          ok: boolean;
          status: number;
          contentType?: string;
          sampleRate?: number;
          vieneuIgnored?: string;
          bodyBase64?: string;
          error?: string;
        }>).detail;
        if (!detail || detail.requestId !== requestId || settled) return;
        settled = true;
        window.clearTimeout(timer);
        window.removeEventListener(eventName, onResp);

        const buffer = detail.bodyBase64 ? base64ToArrayBuffer(detail.bodyBase64) : new ArrayBuffer(0);
        let text = '';
        if (
          !detail.ok ||
          detail.status === 202 ||
          detail.contentType?.includes('json') ||
          detail.contentType?.includes('text')
        ) {
          try {
            text = new TextDecoder().decode(buffer);
          } catch {
            text = '';
          }
        }
        resolve({
          ok: Boolean(detail.ok),
          status: detail.status ?? 0,
          contentType: detail.contentType ?? 'application/octet-stream',
          sampleRate: detail.sampleRate ?? 48_000,
          vieneuIgnored: detail.vieneuIgnored,
          buffer,
          text,
          error: detail.error,
        });
      };

      window.addEventListener(eventName, onResp);
      const win = window as unknown as {
        webkit: { messageHandlers: { tenglish: { postMessage: (msg: unknown) => void } } };
      };
      win.webkit.messageHandlers.tenglish.postMessage({
        action: actionName,
        requestId,
        url,
        method,
        token: token.trim(),
        headers: extraHeaders,
        body,
        timeoutMs,
      });
    });
  }

  const controller = new AbortController();
  const timer =
    typeof globalThis.setTimeout === 'function'
      ? globalThis.setTimeout(() => controller.abort(), timeoutMs)
      : 0;

  try {
    const headers: Record<string, string> = { ...extraHeaders };
    if (token.trim()) {
      headers['X-VieNeu-Studio-Token'] = token.trim();
      if (!headers['Authorization']) {
        headers['Authorization'] = `Bearer ${token.trim()}`;
      }
    }
    if (body && method === 'POST' && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(url, {
      method,
      headers,
      body,
      signal: controller.signal,
    });

    const headersObj = res.headers;
    const getHeader = (k: string): string | null => {
      if (!headersObj) return null;
      if (typeof (headersObj as Headers).get === 'function') {
        return (headersObj as Headers).get(k);
      }
      const record = headersObj as unknown as Record<string, string>;
      return record[k] ?? record[k.toLowerCase()] ?? null;
    };

    const contentType = getHeader('content-type') || 'application/octet-stream';
    const srHeader = getHeader('X-Sample-Rate') || getHeader('x-sample-rate');
    const sampleRate = srHeader ? Number(srHeader) || 48_000 : 48_000;

    let text = '';
    let buffer: ArrayBuffer = new ArrayBuffer(0);

    if (typeof res.arrayBuffer === 'function') {
      buffer = await res.arrayBuffer();
      if (!res.ok || res.status === 202 || contentType.includes('json') || contentType.includes('text')) {
        try {
          text = new TextDecoder().decode(buffer);
        } catch {
          text = '';
        }
      }
    } else if (typeof res.text === 'function') {
      text = await res.text();
      buffer = new TextEncoder().encode(text).buffer;
    } else if (typeof res.json === 'function') {
      const j = await res.json();
      text = typeof j === 'string' ? j : JSON.stringify(j);
      buffer = new TextEncoder().encode(text).buffer;
    }

    return {
      ok: res.ok,
      status: res.status,
      contentType,
      sampleRate,
      vieneuIgnored: getHeader('X-VieNeu-Ignored') ?? undefined,
      buffer,
      text,
      error: res.ok ? undefined : `HTTP ${res.status}`,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: 0,
      contentType: 'text/plain',
      sampleRate: 48_000,
      buffer: new ArrayBuffer(0),
      text: '',
      error: isAbort
        ? eventChannel === 'vieneu'
          ? 'Hết thời gian kết nối tới VieNeu TTS'
          : 'Hết thời gian chờ kết nối mạng nội bộ'
        : 'Không thể kết nối hoặc bị chặn CORS từ trình duyệt (hãy chạy trên app macOS)',
    };
  } finally {
    if (timer) globalThis.clearTimeout(timer);
  }
}

export interface NativeHttpStreamResult {
  ok: boolean;
  status: number;
  text: string;
  aborted?: boolean;
  error?: string;
}

export function cancelNativeHttpStream(requestId: string): void {
  if (!requestId || !hasNativeMacBridge() || typeof window === 'undefined') return;
  try {
    const win = window as unknown as {
      webkit?: { messageHandlers?: { tenglish?: { postMessage: (msg: unknown) => void } } };
    };
    win.webkit?.messageHandlers?.tenglish?.postMessage({
      action: 'cancelNativeHttpStream',
      requestId,
    });
  } catch {
    // ignore
  }
}

export async function nativeHttpStreamRequest(params: {
  url: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onChunk: (chunk: string) => void;
}): Promise<NativeHttpStreamResult> {
  const { url, method = 'POST', headers: extraHeaders = {}, body, timeoutMs = 45_000, signal, onChunk } = params;

  if (signal?.aborted) {
    return { ok: false, status: 0, text: '', aborted: true, error: 'Đã hủy yêu cầu' };
  }

  if (hasNativeMacBridge() && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const requestId = `nhs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return new Promise<NativeHttpStreamResult>((resolve) => {
      let settled = false;
      let accumulated = '';
      let lastStatus = 0;
      let startedOk = true;

      const finish = (res: NativeHttpStreamResult) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        window.removeEventListener('tenglish-http-stream', onStreamEvent);
        signal?.removeEventListener('abort', onAbort);
        resolve(res);
      };

      const onAbort = () => {
        cancelNativeHttpStream(requestId);
        finish({ ok: false, status: lastStatus, text: accumulated, aborted: true, error: 'Đã dừng phản hồi AI' });
      };

      const timer = window.setTimeout(() => {
        cancelNativeHttpStream(requestId);
        finish({ ok: false, status: lastStatus, text: accumulated, error: 'Hết thời gian chờ stream AI' });
      }, timeoutMs);

      const onStreamEvent = (ev: Event) => {
        const detail = (ev as CustomEvent<{
          requestId?: string;
          type?: 'start' | 'chunk' | 'done';
          ok?: boolean;
          status?: number;
          text?: string;
          error?: string;
        }>).detail;
        if (!detail || detail.requestId !== requestId || settled) return;
        if (detail.type === 'start') {
          lastStatus = detail.status ?? 0;
          startedOk = Boolean(detail.ok);
        } else if (detail.type === 'chunk' && typeof detail.text === 'string' && detail.text.length > 0) {
          accumulated += detail.text;
          if (startedOk) onChunk(detail.text);
        } else if (detail.type === 'done') {
          const finalStatus = detail.status ?? lastStatus;
          finish({
            ok: Boolean(detail.ok),
            status: finalStatus,
            text: accumulated,
            error: detail.ok ? undefined : detail.error || `HTTP ${finalStatus}`,
          });
        }
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      window.addEventListener('tenglish-http-stream', onStreamEvent);
      try {
        const win = window as unknown as {
          webkit: { messageHandlers: { tenglish: { postMessage: (msg: unknown) => void } } };
        };
        win.webkit.messageHandlers.tenglish.postMessage({
          action: 'nativeHttpStreamRequest',
          requestId,
          url,
          method,
          headers: extraHeaders,
          body,
          timeoutMs,
        });
      } catch {
        finish({ ok: false, status: 0, text: '', error: 'Không thể khởi tạo native stream' });
      }
    });
  }

  // Browser ReadableStream fallback
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer =
    typeof globalThis.setTimeout === 'function'
      ? globalThis.setTimeout(() => controller.abort(), timeoutMs)
      : 0;

  let accumulated = '';
  try {
    const reqHeaders: Record<string, string> = { ...extraHeaders };
    if (body && method === 'POST' && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    const res = await fetch(url, {
      method,
      headers: reqHeaders,
      body,
      signal: controller.signal,
    });
    if (!res.ok) {
      const errText = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
      return { ok: false, status: res.status, text: errText, error: `HTTP ${res.status}` };
    }
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const piece = decoder.decode(value, { stream: true });
        if (piece) {
          accumulated += piece;
          onChunk(piece);
        }
      }
      const flushTail = decoder.decode();
      if (flushTail) {
        accumulated += flushTail;
        onChunk(flushTail);
      }
      return { ok: true, status: res.status, text: accumulated };
    }
    const fullText = typeof res.text === 'function' ? await res.text() : '';
    if (fullText) {
      accumulated = fullText;
      onChunk(fullText);
    }
    return { ok: true, status: res.status, text: accumulated };
  } catch (err) {
    const isAbort = (err instanceof Error && err.name === 'AbortError') || Boolean(signal?.aborted);
    return {
      ok: false,
      status: 0,
      text: accumulated,
      aborted: isAbort,
      error: isAbort ? 'Đã dừng phản hồi AI' : 'Lỗi mạng hoặc CORS khi stream AI',
    };
  } finally {
    signal?.removeEventListener('abort', onExternalAbort);
    if (timer) globalThis.clearTimeout(timer);
  }
}

async function requestLocalVieneuDaemon(action: 'startLocalVieneu' | 'checkLocalVieneuStatus', port = 8766): Promise<{
  ok: boolean;
  running: boolean;
  message: string;
}> {
  if (!hasNativeMacBridge() || typeof window === 'undefined') {
    return {
      ok: false,
      running: false,
      message: 'Chỉ hỗ trợ bật tự động tiến trình VieNeu Direct trên ứng dụng macOS T-English.app.',
    };
  }
  const requestId = `vd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  return new Promise((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      window.removeEventListener('tenglish-vieneu-daemon', onResp);
      resolve({ ok: false, running: false, message: 'Không nhận phản hồi từ tiến trình macOS host.' });
    }, 6000);

    const onResp = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        requestId: string;
        ok: boolean;
        running: boolean;
        message?: string;
      }>).detail;
      if (!detail || detail.requestId !== requestId || settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener('tenglish-vieneu-daemon', onResp);
      resolve({
        ok: Boolean(detail.ok),
        running: Boolean(detail.running),
        message: detail.message || (detail.ok ? 'Đã bật VieNeu Direct Engine' : 'Không thể bật'),
      });
    };

    window.addEventListener('tenglish-vieneu-daemon', onResp);
    const win = window as unknown as {
      webkit: { messageHandlers: { tenglish: { postMessage: (msg: unknown) => void } } };
    };
    win.webkit.messageHandlers.tenglish.postMessage({
      action,
      requestId,
      port,
    });
  });
}

export function startLocalVieneuDaemon(port = 8766) {
  return requestLocalVieneuDaemon('startLocalVieneu', port);
}

export function checkLocalVieneuStatus() {
  return requestLocalVieneuDaemon('checkLocalVieneuStatus');
}

export async function stopLocalVieneuDaemon(): Promise<{ ok: boolean; message: string }> {
  if (!hasNativeMacBridge() || typeof window === 'undefined') {
    return { ok: false, message: 'Chỉ hỗ trợ trên ứng dụng macOS.' };
  }
  const requestId = `vds-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  return new Promise((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      window.removeEventListener('tenglish-vieneu-daemon', onResp);
      resolve({ ok: false, message: 'Hết thời gian chờ phản hồi tắt VieNeu Direct Engine.' });
    }, 4000);
    const onResp = (ev: Event) => {
      const detail = (ev as CustomEvent<{ requestId: string; ok: boolean; message?: string }>).detail;
      if (!detail || detail.requestId !== requestId || settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener('tenglish-vieneu-daemon', onResp);
      resolve({ ok: Boolean(detail.ok), message: detail.message || 'Đã tắt VieNeu Direct Engine.' });
    };
    window.addEventListener('tenglish-vieneu-daemon', onResp);
    const win = window as unknown as {
      webkit: { messageHandlers: { tenglish: { postMessage: (msg: unknown) => void } } };
    };
    win.webkit.messageHandlers.tenglish.postMessage({ action: 'stopLocalVieneu', requestId });
  });
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export async function checkVieneuHealth(
  vieneuUrl: string,
  token = '',
  timeoutMs = 8_000
): Promise<{
  ok: boolean;
  status: number;
  message: string;
  mode?: 'direct' | 'coordinator';
  sampleRate?: number;
}> {
  const base = normalizeBaseUrl(vieneuUrl);
  if (!base) {
    return { ok: false, status: 0, message: 'Chưa nhập địa chỉ VieNeu server.' };
  }
  const resp = await nativeHttpRequest({
    url: `${base}/health`,
    method: 'GET',
    token,
    timeoutMs,
    eventChannel: 'vieneu',
  });
  if (resp.ok) {
    let mode: 'direct' | 'coordinator' = 'direct';
    let sampleRate = 48_000;
    let readyWorkers = 0;
    try {
      const info = JSON.parse(resp.text) as {
        status?: string;
        sample_rate?: number;
        workers?: Record<string, { ready?: boolean }>;
        coordinator?: string;
      };
      if (typeof info.sample_rate === 'number') sampleRate = info.sample_rate;
      if (info.workers || info.coordinator) {
        mode = 'coordinator';
        readyWorkers = Object.values(info.workers ?? {}).filter((w) => w?.ready).length;
        if (readyWorkers === 0) {
          return {
            ok: false,
            status: resp.status,
            mode,
            sampleRate,
            message:
              'Coordinator (8765) đang mở nhưng chưa có Worker online (Tailscale tắt?). Hãy bấm "Bật VieNeu Direct 8766" để chạy thẳng trên máy!',
          };
        }
      }
    } catch {
      // plain text / minimal health json is fine
    }
    return {
      ok: true,
      status: resp.status,
      mode,
      sampleRate,
      message:
        mode === 'coordinator'
          ? `VieNeu HA Coordinator sẵn sàng (${readyWorkers} worker online · ${sampleRate / 1000}kHz).`
          : `VieNeu Direct Engine sẵn sàng (${sampleRate / 1000}kHz).`,
    };
  }
  if (resp.status === 401 || resp.status === 403) {
    return {
      ok: false,
      status: resp.status,
      message: 'Mã truy cập VieNeu Studio chưa đúng hoặc bị thiếu (HTTP 401).',
    };
  }
  return {
    ok: false,
    status: resp.status,
    message: resp.error || `Không thể kết nối tới ${base}`,
  };
}

export async function waitForVieneuHealth(url: string, token = '', signal?: AbortSignal): Promise<Awaited<ReturnType<typeof checkVieneuHealth>>> {
  const deadline = Date.now() + 15_000;
  while (!signal?.aborted && Date.now() < deadline) {
    const started = Date.now();
    const health = await checkVieneuHealth(url, token, Math.min(800, deadline - started));
    if (signal?.aborted) break;
    if (health.ok) return health;
    const delay = Math.min(Math.max(0, 800 - (Date.now() - started)), deadline - Date.now());
    if (delay > 0) await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, delay);
      signal?.addEventListener('abort', done, { once: true });
    });
  }
  return { ok: false, status: 0, message: signal?.aborted ? 'Đã dừng chờ VieNeu Direct.' : 'VieNeu Direct chưa sẵn sàng sau 15 giây.' };
}

export async function fetchVieneuVoices(
  vieneuUrl: string,
  token = ''
): Promise<{ ok: boolean; status: number; voices: VieneuVoice[]; error?: string }> {
  const base = normalizeBaseUrl(vieneuUrl);
  if (!base) {
    return { ok: false, status: 0, voices: [], error: 'Chưa nhập địa chỉ VieNeu server.' };
  }
  const resp = await nativeHttpRequest({
    url: `${base}/v1/voices`,
    method: 'GET',
    token,
    timeoutMs: 10_000,
    eventChannel: 'vieneu',
  });
  if (!resp.ok) {
    return {
      ok: false,
      status: resp.status,
      voices: [],
      error:
        resp.status === 401 || resp.status === 403
          ? 'Mã truy cập VieNeu Studio chưa đúng hoặc bị thiếu (HTTP 401).'
          : resp.error || `HTTP ${resp.status}`,
    };
  }

  try {
    const parsed = JSON.parse(resp.text) as
      | { data?: unknown[]; voices?: unknown[] }
      | unknown[];
    const rawList = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.data)
        ? parsed.data
        : Array.isArray(parsed.voices)
          ? parsed.voices
          : [];
    const voices: VieneuVoice[] = rawList
      .map((item) => {
        if (typeof item === 'string') return { id: item, name: item };
        if (item && typeof item === 'object') {
          const obj = item as {
            id?: string;
            voice_id?: string;
            name?: string;
            description?: string;
            lang?: string;
            gender?: string;
            available_on?: string[];
          };
          const id = obj.id || obj.voice_id || obj.name || '';
          if (!id) return null;
          return {
            id,
            name: obj.name || id,
            lang: obj.lang,
            gender: obj.gender,
            description: obj.description,
            availableOn: obj.available_on,
          };
        }
        return null;
      })
      .filter((v): v is VieneuVoice => v !== null);

    return { ok: true, status: resp.status, voices };
  } catch {
    return { ok: false, status: resp.status, voices: [], error: 'Dữ liệu /v1/voices không hợp lệ' };
  }
}

function isRiffWav(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 12) return false;
  const v = new Uint8Array(buf, 0, 4);
  return v[0] === 0x52 && v[1] === 0x49 && v[2] === 0x46 && v[3] === 0x46;
}

function looksLikeJsonBuffer(buf: ArrayBuffer, contentType: string): boolean {
  if (contentType.includes('json') || contentType.includes('text')) return true;
  if (buf.byteLength === 0) return false;
  const first = new Uint8Array(buf, 0, 1)[0];
  return first === 0x7b || first === 0x5b; // '{' or '['
}

function makeTaskId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `teng-${Date.now().toString(36)}-${rand}`;
}

function sleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onDone = (completed: boolean) => {
      globalThis.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(completed);
    };
    const onAbort = () => onDone(false);
    const timer = globalThis.setTimeout(() => onDone(true), ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function decodeAudioResultToBlob(resp: NativeHttpResult): Blob | null {
  if (!resp.ok || resp.buffer.byteLength === 0) return null;
  if (looksLikeJsonBuffer(resp.buffer, resp.contentType)) return null;

  if (isRiffWav(resp.buffer)) {
    const fixed = repairStreamingWavHeader(resp.buffer);
    return new Blob([fixed], { type: 'audio/wav' });
  }
  if (
    resp.contentType.includes('mpeg') ||
    resp.contentType.includes('mp3') ||
    resp.contentType.includes('ogg') ||
    resp.contentType.includes('flac')
  ) {
    return new Blob([resp.buffer], { type: resp.contentType });
  }
  const wavBytes = pcm16ToWavBytes(resp.buffer, resp.sampleRate || 48_000);
  const wavCopy = new Uint8Array(wavBytes.byteLength);
  wavCopy.set(wavBytes);
  return new Blob([wavCopy.buffer], { type: 'audio/wav' });
}

/**
 * Synthesizes audio via VieNeu-TTS v3 Turbo.
 * Supports BOTH:
 * 1) Direct Streaming API (`apps.openai_speech` on 8766/8000 -> HTTP 200 WAV/PCM, 48kHz)
 * 2) Async HA Coordinator API (`service.coordinator` on 8765 -> HTTP 202 + X-Task-Id -> poll /jobs/{id} -> GET /jobs/{id}/audio)
 */
interface VieneuSynthResult {
  blob: Blob | null;
  errorReason?: string;
}

async function synthesizeVieneuAudioInternal(
  text: string,
  config: TtsConfig = activeTtsConfig,
  speedOverride?: number,
  signal?: AbortSignal
): Promise<VieneuSynthResult> {
  if (signal?.aborted) return { blob: null };
  const cleanText = text.trim();
  const base = normalizeBaseUrl(config.vieneuUrl);
  if (!cleanText || !base) return { blob: null };

  // HA applies 0.75..1.5 on the server; retain that factor to avoid doubling tempo on replay.
  const requestedSpeed = speedOverride ?? config.speed ?? 1.0;
  const serverSpeed = Math.min(1.5, Math.max(0.75, requestedSpeed));
  const mode = config.vieneuMode || 'auto';
  const cacheKey = `${base}|${mode}|${config.voiceId}|${serverSpeed.toFixed(2)}|${cleanText}`;
  const cached = audioBlobCache.get(cacheKey);
  if (cached) {
    audioBlobCache.delete(cacheKey);
    audioBlobCache.set(cacheKey, cached);
    return { blob: cached };
  }

  const payload: Record<string, unknown> = {
    model: 'vieneu-v3-turbo',
    input: cleanText,
    response_format: 'wav',
    sample_rate: 48_000,
    speed: serverSpeed,
  };
  if (config.voiceId.trim()) {
    payload.voice = config.voiceId.trim();
  }

  const taskId = makeTaskId();
  const resp = await nativeHttpRequest({
    url: `${base}/v1/audio/speech`,
    method: 'POST',
    token: config.vieneuToken,
    headers: {
      'X-Task-Id': taskId,
      'X-VieNeu-Worker': 'auto',
      'X-VieNeu-Mode': mode,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    timeoutMs: 22_000,
    eventChannel: 'vieneu',
  });

  if (signal?.aborted) {
    return { blob: null };
  }
  if (!resp.ok || resp.buffer.byteLength === 0) {
    const errorReason =
      resp.status === 401 || resp.status === 403
        ? `VieNeu yêu cầu mã truy cập hợp lệ (HTTP ${resp.status}) — đang phát tạm bằng giọng hệ thống.`
        : resp.status > 0
          ? `VieNeu endpoint phản hồi lỗi (HTTP ${resp.status}) — đang phát tạm bằng giọng hệ thống.`
          : 'Không thể kết nối tới VieNeu endpoint — đang phát tạm bằng giọng hệ thống.';
    return { blob: null, errorReason };
  }

  let blob: Blob | null = null;
  const isAsyncJobResponse = resp.status === 202 || looksLikeJsonBuffer(resp.buffer, resp.contentType);

  // Honor explicit TtsConfig.vieneuMode ('direct' refuses coordinator polling; 'coordinator' / 'auto' polls /jobs/{id})
  if (isAsyncJobResponse) {
    if (mode === 'direct') {
      return {
        blob: null,
        errorReason: 'VieNeu endpoint trả về tác vụ bất đồng bộ nhưng đang chọn chế độ Direct — đang phát tạm bằng giọng hệ thống.',
      };
    }
    let jobId = taskId;
    try {
      const parsed = JSON.parse(resp.text || new TextDecoder().decode(resp.buffer)) as {
        id?: string;
        state?: string;
      };
      if (parsed.id) jobId = parsed.id;
      if (parsed.state === 'failed' || parsed.state === 'interrupted' || parsed.state === 'rejected') {
        return { blob: null, errorReason: 'VieNeu Coordinator từ chối hoặc lỗi tác vụ — đang phát tạm bằng giọng hệ thống.' };
      }
    } catch {
      return { blob: null, errorReason: 'Phản hồi JSON từ VieNeu Coordinator không hợp lệ — đang phát tạm bằng giọng hệ thống.' };
    }

    // Poll GET /jobs/{id} until completed (up to 18s), cancelling immediately on stopSpeaking/new request
    for (let attempt = 0; attempt < 45; attempt += 1) {
      if (signal?.aborted) return { blob: null };
      if (attempt > 0) {
        const waited = await sleep(400, signal);
        if (!waited || signal?.aborted) return { blob: null };
      }
      const statusResp = await nativeHttpRequest({
        url: `${base}/jobs/${encodeURIComponent(jobId)}`,
        method: 'GET',
        token: config.vieneuToken,
        timeoutMs: 8_000,
        eventChannel: 'vieneu',
      });
      if (signal?.aborted) return { blob: null };
      if (!statusResp.ok) {
        return { blob: null, errorReason: `Lỗi truy vấn trạng thái VieNeu Coordinator (HTTP ${statusResp.status || 0}) — đang phát tạm bằng giọng hệ thống.` };
      }
      try {
        const job = JSON.parse(statusResp.text || new TextDecoder().decode(statusResp.buffer)) as {
          state?: string;
        };
        if (job.state === 'completed') {
          if (signal?.aborted) return { blob: null };
          const audioResp = await nativeHttpRequest({
            url: `${base}/jobs/${encodeURIComponent(jobId)}/audio`,
            method: 'GET',
            token: config.vieneuToken,
            timeoutMs: 20_000,
            eventChannel: 'vieneu',
          });
          if (signal?.aborted) return { blob: null };
          blob = decodeAudioResultToBlob(audioResp);
          break;
        }
        if (job.state === 'failed' || job.state === 'interrupted' || job.state === 'expired') {
          return { blob: null, errorReason: 'Tác vụ VieNeu Coordinator thất bại — đang phát tạm bằng giọng hệ thống.' };
        }
      } catch {
        return { blob: null, errorReason: 'Phản hồi trạng thái VieNeu Coordinator không hợp lệ — đang phát tạm bằng giọng hệ thống.' };
      }
    }
  } else {
    // Direct OpenAI-compatible WAV/PCM stream
    blob = decodeAudioResultToBlob(resp);
  }

  if (!blob) {
    return { blob: null, errorReason: 'Không thể giải mã dữ liệu âm thanh từ VieNeu endpoint — đang phát tạm bằng giọng hệ thống.' };
  }
  audioServerSpeed.set(blob, !isAsyncJobResponse && /\bspeed\b/i.test(resp.vieneuIgnored ?? '') ? 1 : serverSpeed);

  if (audioBlobCache.size >= MAX_AUDIO_CACHE) {
    const oldestKey = audioBlobCache.keys().next().value;
    if (oldestKey) audioBlobCache.delete(oldestKey);
  }
  audioBlobCache.set(cacheKey, blob);
  return { blob };
}

export async function synthesizeVieneuAudio(
  text: string,
  config: TtsConfig = activeTtsConfig,
  speedOverride?: number,
  signal?: AbortSignal
): Promise<Blob | null> {
  const result = await synthesizeVieneuAudioInternal(text, config, speedOverride, signal);
  return result.blob;
}

/**
 * Silently pre-warms the VieNeu audio cache for the next card/sentence so playback starts with 0ms wait.
 */
export function prefetchVieneuAudio(
  text: string,
  targetLang: 'en-US' | 'en-GB' | 'en-AU' | 'vi-VN' = 'vi-VN',
  config: TtsConfig = activeTtsConfig
): void {
  const clean = text.trim();
  if (!clean || !shouldRouteToVieneu(targetLang)) return;
  const base = normalizeBaseUrl(config.vieneuUrl);
  if (!base) return;
  const serverSpeed = Math.min(1.5, Math.max(0.75, config.speed ?? 1.0));
  const mode = config.vieneuMode || 'auto';
  const key = `${base}|${mode}|${config.voiceId}|${serverSpeed.toFixed(2)}|${clean}`;
  if (audioBlobCache.has(key) || prefetchInFlight.has(key)) return;
  prefetchInFlight.add(key);
  void synthesizeVieneuAudio(clean, config, serverSpeed)
    .catch(() => null)
    .finally(() => {
      prefetchInFlight.delete(key);
    });
}

function stopActiveVieneuAudio(): void {
  if (activeAudio) {
    try {
      activeAudio.pause();
      activeAudio.onended = null;
      activeAudio.onerror = null;
      activeAudio.onloadedmetadata = null;
      activeAudio.ontimeupdate = null;
    } catch {
      // ignore
    }
    activeAudio = null;
  }
  if (activeAudioUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(activeAudioUrl);
    activeAudioUrl = null;
  }
}

function refreshEnglishVoicesCache(): Array<{ name: string; lang: string }> {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  try {
    const list = window.speechSynthesis
      .getVoices()
      .filter((v) => v.lang.toLowerCase().startsWith('en'))
      .map((v) => ({ name: v.name, lang: v.lang }));
    if (list.length > 0 || cachedEnglishVoices.length === 0) {
      cachedEnglishVoices = list;
    }
    return cachedEnglishVoices;
  } catch {
    return cachedEnglishVoices;
  }
}

function ensureVoicesChangedSubscription(): void {
  if (voicesChangeBound || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  voicesChangeBound = true;
  const notify = () => {
    const voices = refreshEnglishVoicesCache();
    voiceChangeListeners.forEach((fn) => {
      try {
        fn(voices);
      } catch {
        // ignore
      }
    });
  };
  try {
    if (typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', notify);
    } else {
      window.speechSynthesis.onvoiceschanged = notify;
    }
  } catch {
    // ignore
  }
}

export function getAvailableEnglishVoices(): Array<{ name: string; lang: string }> {
  ensureVoicesChangedSubscription();
  return refreshEnglishVoicesCache();
}

export function subscribeSystemVoicesChanged(
  listener: (voices: Array<{ name: string; lang: string }>) => void
): () => void {
  ensureVoicesChangedSubscription();
  voiceChangeListeners.add(listener);
  listener(refreshEnglishVoicesCache());
  return () => {
    voiceChangeListeners.delete(listener);
  };
}

function pickBestSystemVoice(
  voices: SpeechSynthesisVoice[],
  targetLang: 'en-US' | 'en-GB' | 'en-AU' | 'vi-VN'
): SpeechSynthesisVoice | undefined {
  if (targetLang.startsWith('en') && activeTtsConfig.englishVoiceName) {
    const exact = voices.find((v) => v.name === activeTtsConfig.englishVoiceName);
    if (exact) return exact;
  }

  const langPrefix = targetLang.split('-')[0];
  const preferredPattern =
    targetLang === 'en-GB'
      ? /daniel|oliver|serena|kate|arthur|stephanie|google uk/i
      : targetLang === 'en-AU'
        ? /karen|lee|matilda|catherine/i
        : targetLang === 'vi-VN'
          ? /linh|an|mai/i
          : /ava|zoe|samantha|allison|alex|aaron|nicky|google us/i;

  return (
    voices.find((v) => v.lang.startsWith(targetLang) && /premium|enhanced/i.test(v.name) && preferredPattern.test(v.name)) ||
    voices.find((v) => v.lang.startsWith(targetLang) && preferredPattern.test(v.name)) ||
    voices.find((v) => v.lang.startsWith(targetLang)) ||
    voices.find((v) => v.lang.startsWith(langPrefix))
  );
}

let activeWordBoundaryTimer: number | null = null;
let activeWordBoundaryDelayTimer: number | null = null;

function clearWordBoundaryTimer(): void {
  if (activeWordBoundaryDelayTimer !== null && typeof globalThis.clearTimeout === 'function') {
    globalThis.clearTimeout(activeWordBoundaryDelayTimer);
    activeWordBoundaryDelayTimer = null;
  }
  if (activeWordBoundaryTimer !== null && typeof globalThis.clearInterval === 'function') {
    globalThis.clearInterval(activeWordBoundaryTimer);
    activeWordBoundaryTimer = null;
  }
}

function startProportionalWordBoundary(
  text: string,
  rate: number,
  onWordBoundary: (charIdx: number, charLen: number) => void,
  durationMsOverride?: number
): () => void {
  clearWordBoundaryTimer();
  const spans: Array<{ idx: number; len: number }> = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    spans.push({ idx: m.index, len: m[0].length });
  }
  if (spans.length === 0) return () => undefined;

  const estDurationMs =
    durationMsOverride && Number.isFinite(durationMsOverride) && durationMsOverride > 0
      ? durationMsOverride
      : Math.max(600, Math.round((spans.length / (2.7 * Math.max(0.5, rate))) * 1000));
  const stepMs = Math.max(90, Math.round(estDurationMs / spans.length));
  let cursor = 0;
  onWordBoundary(spans[0].idx, spans[0].len);

  activeWordBoundaryTimer = Number(
    globalThis.setInterval(() => {
      cursor += 1;
      if (cursor >= spans.length) {
        clearWordBoundaryTimer();
        return;
      }
      onWordBoundary(spans[cursor].idx, spans[cursor].len);
    }, stepMs)
  );
  return clearWordBoundaryTimer;
}

function speakWithSystemSpeech(
  text: string,
  targetLang: 'en-US' | 'en-GB' | 'en-AU' | 'vi-VN',
  rate?: number,
  onEnd?: () => void,
  onWordBoundary?: (charIdx: number, charLen: number) => void
): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    emitSpeechState({ status: 'idle' });
    onEnd?.();
    return;
  }

  try {
    window.speechSynthesis.cancel();
    clearWordBoundaryTimer();
    const utter = new SpeechSynthesisUtterance(text);
    const effectiveRate = rate ?? (targetLang === 'vi-VN' ? activeTtsConfig.speed || 1.0 : 0.96);
    utter.lang = targetLang;
    utter.rate = effectiveRate;

    const voices = window.speechSynthesis.getVoices();
    const preferred = pickBestSystemVoice(voices, targetLang);
    if (preferred) utter.voice = preferred;

    const mySeq = speechRequestSeq;
    let nativeBoundaryFired = false;
    if (onWordBoundary) {
      utter.onboundary = (ev) => {
        if (mySeq !== speechRequestSeq) return;
        if (ev.name === 'word' || ev.name === undefined) {
          nativeBoundaryFired = true;
          clearWordBoundaryTimer();
          const rest = text.slice(ev.charIndex);
          const nextWord = rest.match(/^\S+/);
          onWordBoundary(ev.charIndex, ev.charLength || nextWord?.[0].length || 1);
        }
      };
      // Proportional fallback for WebKit/environments where onboundary never fires
      activeWordBoundaryDelayTimer = Number(
        globalThis.setTimeout(() => {
          activeWordBoundaryDelayTimer = null;
          if (mySeq === speechRequestSeq && !nativeBoundaryFired && runtimeState.status === 'playing') {
            startProportionalWordBoundary(text, effectiveRate, onWordBoundary);
          }
        }, 280)
      );
    }

    emitSpeechState({ status: 'playing', text, lang: targetLang, engineUsed: 'system' });
    utter.onend = () => {
      if (mySeq !== speechRequestSeq) return;
      clearWordBoundaryTimer();
      emitSpeechState({ status: 'idle' });
      onEnd?.();
    };
    utter.onerror = () => {
      if (mySeq !== speechRequestSeq) return;
      clearWordBoundaryTimer();
      emitSpeechState({ status: 'idle' });
      onEnd?.();
    };
    window.speechSynthesis.speak(utter);
  } catch {
    clearWordBoundaryTimer();
    emitSpeechState({ status: 'idle' });
    onEnd?.();
  }
}

export function shouldRouteToVieneu(targetLang: 'en-US' | 'en-GB' | 'en-AU' | 'vi-VN'): boolean {
  if (!activeTtsConfig.vieneuUrl.trim()) return false;
  if (activeTtsConfig.engine === 'system') return false;

  // Hybrid mode (recommended): Native EN voices for IPA accuracy + VieNeu 48kHz for Vietnamese
  if (activeTtsConfig.engine === 'hybrid') {
    return targetLang === 'vi-VN' && activeTtsConfig.useVieneuForVietnamese;
  }

  // Full VieNeu mode: Vietnamese always (if enabled) + English only if explicitly opted in
  if (targetLang === 'vi-VN') {
    return activeTtsConfig.useVieneuForVietnamese;
  }
  return activeTtsConfig.useVieneuForEnglish;
}

function speakInternal(
  text: string,
  targetLang: 'en-US' | 'en-GB' | 'en-AU' | 'vi-VN',
  options: {
    rate?: number;
    onEnd?: () => void;
    onWordBoundary?: (charIdx: number, charLen: number) => void;
    forceVieneu?: boolean;
    voiceId?: string;
    ttsConfig?: Partial<TtsConfig>;
    onVieneuPlay?: () => void;
    onVieneuFallback?: (reason: string) => void;
  } = {}
): void {
  const seq = ++speechRequestSeq;
  activeSpeechAbort?.abort();
  const synthController = new AbortController();
  activeSpeechAbort = synthController;
  clearWordBoundaryTimer();
  stopActiveVieneuAudio();
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }

  if (!text.trim()) {
    emitSpeechState({ status: 'idle' });
    options.onEnd?.();
    return;
  }

  const effectiveConfig: TtsConfig = {
    ...activeTtsConfig,
    ...(options.ttsConfig ?? {}),
    ...(options.voiceId !== undefined ? { voiceId: options.voiceId } : {}),
  };

  const fallbackRate = options.rate ?? (targetLang === 'vi-VN' ? effectiveConfig.speed : undefined);
  const hasVieneuUrl = Boolean(normalizeBaseUrl(effectiveConfig.vieneuUrl));
  const routeToVieneu = options.forceVieneu ? hasVieneuUrl : shouldRouteToVieneu(targetLang);

  if (!routeToVieneu) {
    if (options.forceVieneu && !hasVieneuUrl) {
      options.onVieneuFallback?.('Chưa cấu hình địa chỉ VieNeu TTS — đang phát tạm bằng giọng hệ thống.');
    }
    speakWithSystemSpeech(text, targetLang, fallbackRate, options.onEnd, options.onWordBoundary);
    return;
  }

  emitSpeechState({ status: 'loading', text, lang: targetLang, engineUsed: 'vieneu' });

  let fallbackTriggered = false;
  const triggerFallback = (reason: string) => {
    if (fallbackTriggered || seq !== speechRequestSeq || synthController.signal.aborted) return;
    fallbackTriggered = true;
    options.onVieneuFallback?.(reason);
    speakWithSystemSpeech(text, targetLang, fallbackRate, options.onEnd, options.onWordBoundary);
  };

  const requestedRate = options.rate ?? effectiveConfig.speed ?? 1.0;
  void synthesizeVieneuAudioInternal(text, effectiveConfig, requestedRate, synthController.signal)
    .then(({ blob, errorReason }) => {
      if (seq !== speechRequestSeq || synthController.signal.aborted) return;
      if (
        !blob ||
        typeof Audio === 'undefined' ||
        typeof URL === 'undefined' ||
        typeof URL.createObjectURL !== 'function'
      ) {
        triggerFallback(
          !blob
            ? errorReason || 'Không thể tổng hợp âm thanh từ VieNeu endpoint — đang phát tạm bằng giọng hệ thống.'
            : 'Môi trường hiện tại không hỗ trợ phát Audio VieNeu — đang phát tạm bằng giọng hệ thống.'
        );
        return;
      }

      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      const targetRate = Math.min(1.75, Math.max(0.55, requestedRate));
      audio.playbackRate = targetRate / (audioServerSpeed.get(blob) ?? 1);
      activeAudio = audio;
      activeAudioUrl = url;

      const wordSpans: Array<{ idx: number; len: number }> = [];
      if (options.onWordBoundary) {
        const re = /\S+/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(text)) !== null) {
          wordSpans.push({ idx: m.index, len: m[0].length });
        }
      }
      let lastKaraokeIdx = -1;
      let timeupdateActive = false;
      let playbackFinished = false;

      const cleanupAndDone = (callEnd: boolean) => {
        clearWordBoundaryTimer();
        audio.onloadedmetadata = null;
        audio.ontimeupdate = null;
        audio.onended = null;
        audio.onerror = null;
        if (activeAudio === audio) {
          stopActiveVieneuAudio();
        } else if (typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
        }
        if (seq === speechRequestSeq) {
          emitSpeechState({ status: 'idle' });
          if (callEnd && !playbackFinished) {
            playbackFinished = true;
            options.onEnd?.();
          }
        }
      };

      if (options.onWordBoundary && wordSpans.length > 0) {
        audio.onloadedmetadata = () => {
          if (seq !== speechRequestSeq || timeupdateActive) return;
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            const realDurMs = (audio.duration / Math.max(0.25, audio.playbackRate)) * 1000;
            startProportionalWordBoundary(text, targetRate, options.onWordBoundary!, realDurMs);
          }
        };
        audio.ontimeupdate = () => {
          if (seq !== speechRequestSeq) return;
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            if (!timeupdateActive) {
              timeupdateActive = true;
              clearWordBoundaryTimer();
            }
            const progress = Math.min(0.999, Math.max(0, audio.currentTime / audio.duration));
            const idx = Math.min(wordSpans.length - 1, Math.floor(progress * wordSpans.length));
            if (idx !== lastKaraokeIdx) {
              lastKaraokeIdx = idx;
              options.onWordBoundary!(wordSpans[idx].idx, wordSpans[idx].len);
            }
          }
        };
      }

      audio.onended = () => {
        if (fallbackTriggered) return;
        cleanupAndDone(true);
      };
      audio.onerror = () => {
        if (fallbackTriggered) return;
        cleanupAndDone(false);
        triggerFallback('Không thể phát âm thanh VieNeu — đang phát tạm bằng giọng hệ thống.');
      };

      emitSpeechState({ status: 'playing', text, lang: targetLang, engineUsed: 'vieneu' });
      if (options.onWordBoundary && wordSpans.length > 0) {
        const durMs = Number.isFinite(audio.duration) && audio.duration > 0 ? (audio.duration / audio.playbackRate) * 1000 : undefined;
        startProportionalWordBoundary(text, targetRate, options.onWordBoundary, durMs);
      }
      try {
        const playPromise = audio.play();
        if (playPromise && typeof playPromise.then === 'function') {
          playPromise.then(
            () => {
              if (!fallbackTriggered && seq === speechRequestSeq && !synthController.signal.aborted) {
                options.onVieneuPlay?.();
              }
            },
            () => {
              if (fallbackTriggered) return;
              cleanupAndDone(false);
              triggerFallback('Trình duyệt chặn phát audio VieNeu — đang phát tạm bằng giọng hệ thống.');
            }
          );
        } else if (!fallbackTriggered && seq === speechRequestSeq) {
          options.onVieneuPlay?.();
        }
      } catch {
        cleanupAndDone(false);
        triggerFallback('Không thể phát âm thanh VieNeu — đang phát tạm bằng giọng hệ thống.');
      }
    })
    .catch(() => {
      triggerFallback('Lỗi kết nối tới VieNeu endpoint — đang phát tạm bằng giọng hệ thống.');
    });
}

export function speakEnglish(
  text: string,
  options: {
    accent?: EnglishAccent;
    rate?: number;
    onEnd?: () => void;
    onWordBoundary?: (charIdx: number, charLen: number) => void;
  } = {}
): void {
  const accent = options.accent ?? activeTtsConfig.englishAccent ?? 'US General';
  const targetLang = accent === 'UK RP' ? 'en-GB' : accent === 'AUS' ? 'en-AU' : 'en-US';
  speakInternal(text, targetLang, options);
}

export interface SpeakVietnameseOptions {
  rate?: number;
  onEnd?: () => void;
  forceVieneu?: boolean;
  voiceId?: string;
  ttsConfig?: Partial<TtsConfig>;
  onVieneuPlay?: () => void;
  onVieneuFallback?: (reason: string) => void;
}

export function speakVietnamese(
  text: string,
  options: SpeakVietnameseOptions = {}
): void {
  speakInternal(text, 'vi-VN', options);
}

/**
 * Bilingual Podcast Playback: Speaks English in native EN voice -> brief pause -> Vietnamese meaning in VieNeu 48kHz!
 */
export function speakBilingual(
  enText: string,
  viText: string,
  options: { accent?: EnglishAccent; rate?: number; onEnd?: () => void } = {}
): void {
  const seqAtStart = speechRequestSeq + 1;
  speakEnglish(enText, {
    accent: options.accent,
    rate: options.rate,
    onEnd: () => {
      if (!viText.trim()) {
        options.onEnd?.();
        return;
      }
      globalThis.setTimeout(() => {
        if (speechRequestSeq !== seqAtStart) return;
        speakVietnamese(viText, {
          rate: activeTtsConfig.speed,
          onEnd: options.onEnd,
        });
      }, 320);
    },
  });
}

export function stopSpeaking(): void {
  speechRequestSeq += 1;
  activeSpeechAbort?.abort();
  activeSpeechAbort = null;
  clearWordBoundaryTimer();
  stopActiveVieneuAudio();
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
  emitSpeechState({ status: 'idle' });
}

export function showNativeVocabNotification(payload: {
  cardId: string;
  word: string;
  ipa: string;
  meaningVi: string;
  example: string;
  cefr: string;
  hideMeaning?: boolean;
  quizChoices?: Array<{ cardId: string; meaningVi: string; isCorrect: boolean }>;
}): boolean {
  if (hasNativeMacBridge()) {
    try {
      const win = window as unknown as {
        webkit: { messageHandlers: { tenglish: { postMessage: (msg: unknown) => void } } };
      };
      win.webkit.messageHandlers.tenglish.postMessage({
        action: 'showVocabNotification',
        ...payload,
      });
      return true;
    } catch {
      return false;
    }
  }
  // Browser Web Notification API fallback when tab is hidden or granted
  if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(`${payload.word} ${payload.ipa} (${payload.cefr})`, {
        body: `${payload.meaningVi}\n"${payload.example}"`,
        silent: false,
      });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export async function triggerHaptic(type: 'light' | 'success' | 'warning' = 'light'): Promise<void> {
  try {
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    if (cap?.isNativePlatform?.()) {
      const { Haptics, ImpactStyle, NotificationType } = await import('@capacitor/haptics');
      if (type === 'success') {
        await Haptics.notification({ type: NotificationType.Success });
      } else if (type === 'warning') {
        await Haptics.notification({ type: NotificationType.Warning });
      } else {
        await Haptics.impact({ style: ImpactStyle.Light });
      }
      return;
    }
  } catch {
    // Fallback below
  }

  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    navigator.vibrate(type === 'success' ? [12, 30, 18] : 10);
  }
}

export interface SpeechRecognitionSession {
  stop: () => void;
}

export function startSpeechCapture(callbacks: {
  locale?: string;
  continuous?: boolean;
  onInterim?: (text: string) => void;
  onFinal: (text: string, meta?: { pauseRatio?: number }) => void;
  onRms?: (rmsLevel: number, pauseRatio: number) => void;
  onPitch?: (pitchHz: number) => void;
  onAudioRecorded?: (audioUrl: string) => void;
  onError?: (reason: string) => void;
  onEnd?: () => void;
}): SpeechRecognitionSession | null {
  if (typeof window === 'undefined') return null;

  // Prefer Native macOS On-Device SFSpeechRecognizer + AVAudioEngine when running inside T-English.app
  if (hasNativeMacBridge() && typeof window.addEventListener === 'function') {
    const sessionId = `ns-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    let latest = '';
    let latestPauseRatio = 0;
    let delivered = false;
    let stopped = false;
    let endedEmitted = false;
    let stopFlushTimer: number | null = null;

    const cleanup = () => {
      if (stopFlushTimer !== null) {
        window.clearTimeout(stopFlushTimer);
        stopFlushTimer = null;
      }
      window.removeEventListener('tenglish-native-speech', onNativeEvent);
    };

    const deliverOnce = (txt: string) => {
      if (delivered || !txt) return;
      delivered = true;
      callbacks.onFinal(txt, { pauseRatio: latestPauseRatio });
    };

    const finalizeEnded = (audioBase64?: string) => {
      if (endedEmitted) return;
      endedEmitted = true;
      cleanup();
      if (audioBase64 && callbacks.onAudioRecorded && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        try {
          const wavBuf = base64ToArrayBuffer(audioBase64);
          if (wavBuf.byteLength > 44) {
            const url = URL.createObjectURL(new Blob([wavBuf], { type: 'audio/wav' }));
            callbacks.onAudioRecorded(url);
          }
        } catch {
          // ignore decode error
        }
      }
      if (latest) deliverOnce(latest);
      callbacks.onEnd?.();
    };

    const onNativeEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        sessionId?: string;
        type?: string;
        text?: string;
        rmsLevel?: number;
        pauseRatio?: number;
        pitchHz?: number;
        audioBase64?: string;
        error?: string;
      }>).detail;
      if (!detail || detail.sessionId !== sessionId) return;
      if (typeof detail.pauseRatio === 'number' && Number.isFinite(detail.pauseRatio)) {
        latestPauseRatio = detail.pauseRatio;
      }
      if (detail.type === 'rms') {
        callbacks.onRms?.(Number(detail.rmsLevel ?? 0), latestPauseRatio);
        if (typeof detail.pitchHz === 'number' && Number.isFinite(detail.pitchHz) && detail.pitchHz >= 75 && detail.pitchHz <= 420) {
          callbacks.onPitch?.(detail.pitchHz);
        }
      } else if (detail.type === 'interim') {
        const nextText = String(detail.text ?? '').trim();
        if (nextText) {
          latest = nextText;
          callbacks.onInterim?.(latest);
        }
      } else if (detail.type === 'final') {
        const nextText = String(detail.text ?? '').trim();
        if (nextText) {
          latest = nextText;
          deliverOnce(latest);
        }
      } else if (detail.type === 'error') {
        callbacks.onError?.(detail.error || 'speech_recognition_error');
      } else if (detail.type === 'ended') {
        finalizeEnded(detail.audioBase64);
      }
    };

    window.addEventListener('tenglish-native-speech', onNativeEvent);
    try {
      const win = window as unknown as {
        webkit: { messageHandlers: { tenglish: { postMessage: (msg: unknown) => void } } };
      };
      win.webkit.messageHandlers.tenglish.postMessage({
        action: 'startNativeSpeechCapture',
        sessionId,
        locale: callbacks.locale || 'en-US',
      });
    } catch {
      cleanup();
      callbacks.onError?.('Không thể khởi tạo nhận diện giọng nói macOS.');
      return null;
    }

    return {
      stop: () => {
        if (stopped) return;
        stopped = true;
        try {
          const win = window as unknown as {
            webkit?: { messageHandlers?: { tenglish?: { postMessage: (msg: unknown) => void } } };
          };
          win.webkit?.messageHandlers?.tenglish?.postMessage({
            action: 'stopNativeSpeechCapture',
            sessionId,
          });
        } catch {
          // ignore
        }
        // Allow up to 650ms grace window (> native 350ms endAudio+finish timeout) so final words & WAV audio are never clipped
        stopFlushTimer = window.setTimeout(() => {
          finalizeEnded();
        }, 650);
      },
    };
  }

  const win = window as unknown as {
    SpeechRecognition?: new () => {
      lang: string;
      interimResults: boolean;
      continuous: boolean;
      onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void;
      onerror: (ev: { error: string }) => void;
      onend: () => void;
      start: () => void;
      stop: () => void;
    };
    webkitSpeechRecognition?: new () => {
      lang: string;
      interimResults: boolean;
      continuous: boolean;
      onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void;
      onerror: (ev: { error: string }) => void;
      onend: () => void;
      start: () => void;
      stop: () => void;
    };
  };

  const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
  if (!Ctor) {
    callbacks.onError?.('WebView chưa hỗ trợ Web Speech Recognition — bạn vẫn ghi âm nghe lại A/B và nhập câu đọc để chấm IPA.');
    return null;
  }

  try {
    const rec = new Ctor();
    rec.lang = callbacks.locale || 'en-US';
    rec.interimResults = true;
    rec.continuous = Boolean(callbacks.continuous);
    let latest = '';
    let delivered = false;

    const deliverOnce = (txt: string) => {
      if (delivered || !txt) return;
      delivered = true;
      callbacks.onFinal(txt);
    };

    rec.onresult = (event) => {
      let full = '';
      for (let i = 0; i < event.results.length; i++) {
        full += event.results[i][0].transcript + ' ';
      }
      latest = full.trim();
      callbacks.onInterim?.(latest);
      const last = event.results[event.results.length - 1];
      if (!rec.continuous && last?.isFinal && latest) {
        deliverOnce(latest);
      }
    };
    rec.onerror = (ev) => callbacks.onError?.(ev.error || 'microphone_unavailable');
    rec.onend = () => {
      if (latest) deliverOnce(latest);
      callbacks.onEnd?.();
    };
    rec.start();
    return {
      stop: () => {
        try {
          rec.stop();
        } catch {
          // ignore
        }
      },
    };
  } catch {
    callbacks.onError?.('Không thể khởi tạo micro.');
    return null;
  }
}

export function setMacGlobalHotkey(enabled: boolean): void {
  try {
    const win = window as unknown as {
      webkit?: { messageHandlers?: { tenglish?: { postMessage: (msg: unknown) => void } } };
    };
    win.webkit?.messageHandlers?.tenglish?.postMessage({
      action: 'setGlobalHotkey',
      enabled: Boolean(enabled),
    });
  } catch {
    // Web mode no-op
  }
}

export function notifyMacNativeHost(payload: {
  theme: 'dark' | 'light';
  glass: 'clear' | 'balanced' | 'solid';
  reduceTransparency: boolean;
  statusSummary: string;
}): void {
  try {
    const win = window as unknown as {
      webkit?: { messageHandlers?: { tenglish?: { postMessage: (msg: unknown) => void } } };
    };
    win.webkit?.messageHandlers?.tenglish?.postMessage({
      action: 'syncAppearance',
      ...payload,
    });
  } catch {
    // Web mode no-op
  }
}

export function notifyMacStateSync(): void {
  try {
    const win = window as unknown as {
      webkit?: { messageHandlers?: { tenglish?: { postMessage: (msg: unknown) => void } } };
    };
    win.webkit?.messageHandlers?.tenglish?.postMessage({ action: 'stateUpdated' });
  } catch {
    // Web mode no-op
  }
}

export function syncMcpStateToMacHost(sanitizedStateJson: string): boolean {
  try {
    const win = window as unknown as {
      webkit?: { messageHandlers?: { tenglish?: { postMessage: (msg: unknown) => void } } };
    };
    if (!win.webkit?.messageHandlers?.tenglish) return false;
    win.webkit.messageHandlers.tenglish.postMessage({
      action: 'syncMcpState',
      content: sanitizedStateJson,
    });
    return true;
  } catch {
    return false;
  }
}

export function signalMcpReadyToMacHost(): boolean {
  try {
    const win = window as unknown as {
      webkit?: { messageHandlers?: { tenglish?: { postMessage: (msg: unknown) => void } } };
    };
    if (!win.webkit?.messageHandlers?.tenglish) return false;
    win.webkit.messageHandlers.tenglish.postMessage({ action: 'mcpReady' });
    return true;
  } catch {
    return false;
  }
}

export interface MacMcpBridgeStatus {
  available: boolean;
  dataDir?: string;
  statePath: string;
  inboxPath: string;
  mcpServerPath: string;
  pendingInboxCount: number;
  stateExists: boolean;
  stateBytes: number;
}

export async function requestMcpStatusFromMacHost(): Promise<MacMcpBridgeStatus> {
  const fallback: MacMcpBridgeStatus = {
    available: false,
    dataDir: undefined,
    statePath: '~/Library/Application Support/T-English/mcp-state.json',
    inboxPath: '~/Library/Application Support/T-English/mcp-inbox',
    mcpServerPath: '/Applications/T-English.app/Contents/Resources/mcp-server/t-english-mcp.mjs',
    pendingInboxCount: 0,
    stateExists: false,
    stateBytes: 0,
  };
  if (!hasNativeMacBridge() || typeof window === 'undefined') return fallback;
  const requestId = `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  return new Promise((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      window.removeEventListener('tenglish-mcp-status', onResp);
      resolve(fallback);
    }, 3000);

    const onResp = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        requestId: string;
        dataDir?: string;
        statePath?: string;
        inboxPath?: string;
        mcpServerPath?: string;
        pendingInboxCount?: number;
        stateExists?: boolean;
        stateBytes?: number;
      }>).detail;
      if (!detail || detail.requestId !== requestId || settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener('tenglish-mcp-status', onResp);
      const derivedDataDir =
        detail.dataDir?.trim() ||
        (detail.statePath &&
        detail.statePath.startsWith('/') &&
        detail.statePath.endsWith('/mcp-state.json')
          ? detail.statePath.slice(0, -'/mcp-state.json'.length)
          : undefined);
      resolve({
        available: true,
        dataDir: derivedDataDir,
        statePath: detail.statePath || fallback.statePath,
        inboxPath: detail.inboxPath || fallback.inboxPath,
        mcpServerPath: detail.mcpServerPath || fallback.mcpServerPath,
        pendingInboxCount: Number(detail.pendingInboxCount || 0),
        stateExists: Boolean(detail.stateExists),
        stateBytes: Number(detail.stateBytes || 0),
      });
    };

    window.addEventListener('tenglish-mcp-status', onResp);
    const win = window as unknown as {
      webkit: { messageHandlers: { tenglish: { postMessage: (msg: unknown) => void } } };
    };
    win.webkit.messageHandlers.tenglish.postMessage({
      action: 'getMcpBridgeStatus',
      requestId,
    });
  });
}

export function exportTextFile(filename: string, content: string, mimeType = 'text/csv;charset=utf-8;'): void {
  try {
    const win = window as unknown as {
      webkit?: { messageHandlers?: { tenglish?: { postMessage: (msg: unknown) => void } } };
    };
    if (win.webkit?.messageHandlers?.tenglish) {
      win.webkit.messageHandlers.tenglish.postMessage({
        action: 'saveFile',
        filename,
        content,
      });
      return;
    }
  } catch {
    // Fall back to browser download
  }

  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export async function readClipboardText(): Promise<string> {
  if (hasNativeMacBridge() && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const requestId = `cb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    return new Promise((resolve) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        window.removeEventListener('tenglish-clipboard-response', onResp);
        resolve('');
      }, 2000);
      const onResp = (ev: Event) => {
        const detail = (ev as CustomEvent<{ requestId?: string; text?: string }>).detail;
        if (!detail || detail.requestId !== requestId || settled) return;
        settled = true;
        window.clearTimeout(timer);
        window.removeEventListener('tenglish-clipboard-response', onResp);
        resolve(typeof detail.text === 'string' ? detail.text : '');
      };
      window.addEventListener('tenglish-clipboard-response', onResp);
      const win = window as unknown as {
        webkit: { messageHandlers: { tenglish: { postMessage: (msg: unknown) => void } } };
      };
      win.webkit.messageHandlers.tenglish.postMessage({ action: 'readClipboard', requestId });
    });
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
    try {
      return (await navigator.clipboard.readText()).trim();
    } catch {
      return '';
    }
  }
  return '';
}

export function isAllowedExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'youglish.com' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function openAllowedExternalUrl(rawUrl: string): boolean {
  if (!isAllowedExternalUrl(rawUrl)) return false;
  if (hasNativeMacBridge() && typeof window !== 'undefined') {
    try {
      const win = window as unknown as {
        webkit: { messageHandlers: { tenglish: { postMessage: (msg: unknown) => void } } };
      };
      win.webkit.messageHandlers.tenglish.postMessage({
        action: 'openExternalUrl',
        requestId: `ext-${Date.now()}`,
        url: rawUrl,
      });
      return true;
    } catch {
      return false;
    }
  }
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(rawUrl, '_blank', 'noopener,noreferrer');
    return true;
  }
  return false;
}
