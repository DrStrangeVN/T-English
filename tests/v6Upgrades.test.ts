// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  getCoreLexiconSize,
  lookupCoreLexicon,
  searchCoreLexicon,
} from '../src/data/coreLexicon';
import {
  isSoundEffectsEnabled,
  playErrorSound,
  playKeyClickSound,
  playSuccessSound,
  setSoundEffectsEnabled,
} from '../src/core/phonetics/soundEffects';
import {
  STORAGE_KEY,
  createDefaultState,
  exportStateBackup,
  importStateBackup,
  saveState,
} from '../src/core/storage/db';
import {
  applyDeterministicFuzz,
  exportCardsToAnkiCsv,
  forecastWorkload,
  scheduleCard,
} from '../src/core/fsrs/fsrsEngine';
import { parseAnkiCsvOrTsv } from '../src/core/fsrs/ankiImport';
import { buildVocabQuizChoices } from '../src/core/fsrs/vocabNotifier';
import {
  callAIJsonCompletion,
  callAIStreamCompletion,
  fetchAvailableAiModels,
  generateTutorReply,
  parseJsonSafe,
  type AIConfig,
} from '../src/core/ai/tutorService';
import {
  evaluateWriting,
  evaluateWritingWithAI,
  streamBand85Rewrite,
} from '../src/core/ai/writingEvaluator';
import { WRITING_PROMPTS } from '../src/data/writingPrompts';
import { ROLEPLAY_SCENARIOS } from '../src/data/roleplayScenarios';
import {
  clearSpeechCache,
  configureSpeechEngine,
  pcm16ToWavBytes,
  speakVietnamese,
  startSpeechCapture,
  stopSpeaking,
  subscribeSystemVoicesChanged,
} from '../src/core/phonetics/speechIO';
import {
  MCP_PROMPTS,
  MCP_RESOURCES,
  MCP_SERVER_INFO,
  MCP_TOOLS,
  executeTool,
  handleMcpRequest,
  readMcpState,
  readPendingMcpInbox,
// @ts-expect-error Zero-dependency ESM MCP core module without separate .d.ts
} from '../mcp-server/mcpCore.mjs';

afterEach(() => {
  vi.restoreAllMocks();
  setSoundEffectsEnabled(true);
});

describe('T-English v6.0 Core Lexicon, Sound Gate, Storage Hardening & FSRS', () => {
  it('expands Core Lexicon to 500+ B1-C2 entries with inflection & search support', () => {
    expect(getCoreLexiconSize()).toBeGreaterThanOrEqual(500);
    expect(lookupCoreLexicon('mitigated')?.meaningVi).toBeTruthy();
    expect(lookupCoreLexicon('priorities')?.ipa).toBeTruthy();
    expect(lookupCoreLexicon('clarified')?.meaningVi).toBeTruthy();
    expect(lookupCoreLexicon('resilient')?.ipa).toContain('zɪl');
    const hits = searchCoreLexicon('latency', 10);
    expect(hits.some((h) => h.word === 'latency')).toBe(true);
  });

  it('enforces global soundEffectsEnabled gate inside soundEffects.ts', () => {
    const audioCtor = vi.fn();
    const orig = globalThis.AudioContext;
    Object.defineProperty(globalThis, 'AudioContext', {
      value: audioCtor,
      configurable: true,
      writable: true,
    });
    try {
      setSoundEffectsEnabled(false);
      expect(isSoundEffectsEnabled()).toBe(false);
      playKeyClickSound();
      playErrorSound();
      playSuccessSound();
      expect(audioCtor).not.toHaveBeenCalled();

      setSoundEffectsEnabled(true);
      expect(isSoundEffectsEnabled()).toBe(true);
    } finally {
      Object.defineProperty(globalThis, 'AudioContext', {
        value: orig,
        configurable: true,
        writable: true,
      });
    }
  });

  it('self-heals corrupted localStorage JSON on saveState and rejects unsafe backup fields', async () => {
    localStorage.setItem(STORAGE_KEY, '{corrupted-not-json');
    const st = createDefaultState();
    const saved = await saveState(st);
    expect(saved).toBe(true);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}').cards.length).toBeGreaterThan(0);

    // Reject unsafe URL schemes & malformed collections in importStateBackup
    const base = JSON.parse(exportStateBackup(st, false));
    expect(() =>
      importStateBackup(
        JSON.stringify({
          ...base,
          data: {
            ...base.data,
            settings: { ...base.data.settings, aiConfig: { ...base.data.settings.aiConfig, baseUrl: 'javascript:alert(1)' } },
          },
        })
      )
    ).toThrow(/không hợp lệ/i);

    expect(() =>
      importStateBackup(
        JSON.stringify({
          ...base,
          data: {
            ...base.data,
            settings: { ...base.data.settings, ttsConfig: { ...base.data.settings.ttsConfig, vieneuUrl: 'file:///etc/passwd' } },
          },
        })
      )
    ).toThrow(/không hợp lệ/i);

    expect(() =>
      importStateBackup(
        JSON.stringify({
          ...base,
          data: { ...base.data, writingDrafts: ['not-a-plain-object'] },
        })
      )
    ).toThrow(/không hợp lệ/i);

    expect(() =>
      importStateBackup(
        JSON.stringify({
          ...base,
          data: {
            ...base.data,
            memoryLedger: [{ id: 'm1', mistakePattern: 'a -> b', targetVocab: 123, userGoal: 'g', lastPracticedAt: 1, resolved: false }],
          },
        })
      )
    ).toThrow(/không hợp lệ/i);

    expect(() =>
      importStateBackup(
        JSON.stringify({
          ...base,
          data: { ...base.data, stats: { ...base.data.stats, streakFreezesLeft: 99 } },
        })
      )
    ).toThrow(/không hợp lệ/i);

    expect(st.settings.globalHotkeyEnabled).toBe(true);
    expect(st.settings.aiConfig.model).toBe('gpt-4.1-mini');
  });

  it('handles FSRS buried forecast, opt-in deterministic fuzz, salted quiz choices, and lossless CSV round-trip', () => {
    const now = Date.UTC(2026, 6, 10, 10, 0, 0);
    const pool = createDefaultState().cards;
    const buriedCard = {
      ...pool[0],
      id: 'c-buried',
      word: 'pragmatic',
      ipa: '/præɡˈmæt.ɪk/',
      pos: 'adj',
      meaningVi: 'thực tế',
      meaningEn: 'practical',
      clozeSentence: 'Adopt a {{pragmatic}} design.',
      translationVi: 'Áp dụng thiết kế thực tế.',
      nuance: 'Dùng trong bối cảnh đánh đổi kỹ thuật và quản trị.',
      deck: 'IELTS',
      cefr: 'C1' as const,
      state: 'review' as const,
      stability: 5,
      difficulty: 5,
      due: now - 3600_000,
      lastReview: now - 5 * 86_400_000,
      buriedUntil: now + 20 * 3600_000, // buried today, eligible tomorrow
    };

    const fc = forecastWorkload([buriedCard], 3, now);
    expect(fc[0].dueCount).toBe(0); // hidden today
    expect(fc[1].dueCount).toBe(1); // surfaces tomorrow!

    // Deterministic fuzz is opt-in and reproducible
    expect(applyDeterministicFuzz(10, 'c-buried', 3)).toBe(applyDeterministicFuzz(10, 'c-buried', 3));
    const reviewNoFuzz = scheduleCard(buriedCard, 3, now, 0.9);
    expect(reviewNoFuzz.scheduledDays).toBeGreaterThanOrEqual(5);

    // Strict Hard < Good separation when Good > 1d
    const reviewHard = scheduleCard(buriedCard, 2, now, 0.9);
    expect(reviewHard.scheduledDays).toBeLessThan(reviewNoFuzz.scheduledDays);

    // Lossless Translation_VI + Nuance CSV round-trip
    const csv = exportCardsToAnkiCsv([buriedCard]);
    expect(csv).toContain('Translation_VI');
    expect(csv).toContain('Nuance');
    const parsed = parseAnkiCsvOrTsv(csv);
    expect(parsed.cards).toHaveLength(1);
    expect(parsed.cards[0].translationVi).toBe('Áp dụng thiết kế thực tế.');
    expect(parsed.cards[0].nuance).toBe('Dùng trong bối cảnh đánh đổi kỹ thuật và quản trị.');

    // Salted quiz choices deterministic per salt & rotatable across salts
    const c0a = buildVocabQuizChoices(pool[0], pool, 0);
    const c0b = buildVocabQuizChoices(pool[0], pool, 0);
    const c3 = buildVocabQuizChoices(pool[0], pool, 3);
    expect(c0a).toEqual(c0b);
    expect(c0a.filter((x) => x.isCorrect)).toHaveLength(1);
    expect(c3.filter((x) => x.isCorrect)).toHaveLength(1);
    const sig0 = c0a.map((x) => x.meaningVi).join('|');
    const sig3 = c3.map((x) => x.meaningVi).join('|');
    const sig7 = buildVocabQuizChoices(pool[0], pool, 7).map((x) => x.meaningVi).join('|');
    expect(new Set([sig0, sig3, sig7]).size).toBeGreaterThan(1);
  });
});

describe('T-English v6.0 AI Streaming, Balanced JSON, Anthropic Headers & Writing Evaluator', () => {
  it('extracts balanced JSON safely even with trailing braces or extra text', () => {
    const raw = 'Sure! Here is the evaluation:\n{"score": 88, "note": "use {braces} carefully"}\nExtra trailing { ignored } text.';
    const parsed = parseJsonSafe<{ score: number; note: string }>(raw);
    expect(parsed).toEqual({ score: 88, note: 'use {braces} carefully' });
    expect(parseJsonSafe('not json at all')).toBeNull();
  });

  it('sends anthropic-dangerous-direct-browser-access in browser mode for both completions and model discovery', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers['anthropic-dangerous-direct-browser-access']).toBe('true');
      if (String(url).includes('/v1/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-4-6' }] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ content: [{ text: '{"replyEn":"Good point!","replyVi":"Ý hay!","score":150}' }] }),
        { status: 200 }
      );
    });

    const cfg: AIConfig = {
      provider: 'claude',
      apiKey: 'sk-ant-test',
      model: 'claude-sonnet-4-6',
      ollamaUrl: 'http://127.0.0.1:11434',
    };
    const modelsRes = await fetchAvailableAiModels(cfg);
    expect(modelsRes.ok).toBe(true);
    expect(modelsRes.models).toContain('claude-sonnet-4-6');

    const comp = await callAIJsonCompletion({
      config: cfg,
      systemPrompt: 'Test',
      messages: [{ role: 'user', content: 'Hello' }],
    });
    expect(comp.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('injects scenario missions/targetVocab, clamps NaN scores, and streams SSE tokens with cancellation', async () => {
    const encoder = new TextEncoder();
    let capturedBody = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      capturedBody = String(init?.body ?? '');
      const payload = [
        'data: {"choices":[{"delta":{"content":"{\\"aiText\\":\\"Great "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"architecture!\\",\\"aiTextVi\\":\\"Kiến trúc tốt!\\",\\"score\\":null}"}}]}\n\n',
        'data: [DONE]\n\n',
      ];
      const stream = new ReadableStream({
        start(controller) {
          for (const chunk of payload) controller.enqueue(encoder.encode(chunk));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    });

    const tokens: string[] = [];
    const sc = ROLEPLAY_SCENARIOS[0];
    const reply = await generateTutorReply({
      scenarioTitle: sc.title,
      scenarioPrompt: `AI is ${sc.roleAi}, learner is ${sc.roleUser}`,
      userText: 'We mitigate latency bottlenecks using local caching.',
      history: [],
      memoryLedger: [],
      scenarioMissions: sc.missions,
      targetVocab: sc.targetVocab,
      config: {
        provider: 'openai',
        apiKey: 'sk-test',
        model: 'gpt-4.1-mini',
        ollamaUrl: 'http://127.0.0.1:11434',
      },
      onStreamToken: (partial) => tokens.push(partial),
    });

    expect(tokens.length).toBeGreaterThanOrEqual(2);
    expect(reply.source).toBe('live');
    expect(reply.aiText).toContain('Great architecture!');
    expect(Number.isFinite(reply.correction.score)).toBe(true);
    expect(capturedBody).toContain('Active uncompleted learner missions');
    expect(capturedBody).toContain('Target scenario vocabulary');

    // Test AbortSignal cancellation in callAIStreamCompletion & streamBand85Rewrite
    const ctrl = new AbortController();
    ctrl.abort();
    const aborted = await callAIStreamCompletion({
      config: { provider: 'openai', apiKey: 'sk-test', model: 'gpt-4.1-mini', ollamaUrl: '' },
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      signal: ctrl.signal,
      onToken: () => {},
    });
    expect(aborted.ok).toBe(false);

    const rewriteStream = await streamBand85Rewrite({
      text: 'Technology is good for students.',
      prompt: WRITING_PROMPTS[0],
      config: { provider: 'builtin', apiKey: '', model: '', ollamaUrl: '' },
      onToken: () => {},
    });
    expect(rewriteStream.ok).toBe(true);

    // Truncated JSON stream recovers clean aiText instead of dumping raw broken JSON into chat
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode('data: {"choices":[{"delta":{"content":"{\\"aiText\\":\\"Recovered clean reply from truncated stream"}}]}\n\n')
          );
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    });
    const recovered = await generateTutorReply({
      scenarioTitle: sc.title,
      scenarioPrompt: 'Test',
      userText: 'Testing recovery',
      history: [],
      memoryLedger: [],
      config: { provider: 'openai', apiKey: 'sk-test', model: 'gpt-4.1-mini', ollamaUrl: '' },
      onStreamToken: () => {},
    });
    expect(recovered.source).toBe('live');
    expect(recovered.aiText).toBe('Recovered clean reply from truncated stream');
    expect(recovered.aiText.startsWith('{')).toBe(false);
  });

  it('guards NaN bands in evaluateWritingWithAI and avoids single-word false collocation hits', async () => {
    const local = evaluateWriting('We should make a quick note about play today.', WRITING_PROMPTS[0], 'ielts-academic');
    expect(local.styleDiagnostics.naturalnessHits).not.toContain('play a pivotal / paramount / instrumental role');

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  overallBand: Number.NaN,
                  taskResponse: 12,
                  coherenceCohesion: 'bad',
                  lexicalResource: 7.5,
                  grammaticalRange: -5,
                  coachSummaryVi: 'Đánh giá thử nghiệm',
                  inlineDiffs: [],
                }),
              },
            },
          ],
        }),
        { status: 200 }
      )
    );
    const live = await evaluateWritingWithAI(
      'Although automation accelerates productivity, human judgment remains paramount.',
      WRITING_PROMPTS[0],
      { provider: 'openai', apiKey: 'sk-test', model: 'gpt-4.1-mini', ollamaUrl: '' }
    );
    expect(Number.isFinite(live.overallBand)).toBe(true);
    expect(live.taskResponse).toBeLessThanOrEqual(9);
    expect(live.grammaticalRange).toBeGreaterThanOrEqual(2);
  });
});

describe('T-English v6.0 SpeechIO: voiceschanged, VieNeu mode & cancellation, Web Speech locale/continuous', () => {
  it('subscribes to voiceschanged, honors locale/continuous, and aborts VieNeu Coordinator polling on stopSpeaking', async () => {
    const listeners: Array<() => void> = [];
    const origSynth = window.speechSynthesis;
    const mockSynth = {
      getVoices: () => [{ name: 'Samantha', lang: 'en-US', default: true, localService: true, voiceURI: 's' }],
      cancel: vi.fn(),
      speak: vi.fn(),
      addEventListener: (_ev: string, fn: () => void) => listeners.push(fn),
      removeEventListener: vi.fn(),
    };
    Object.defineProperty(window, 'speechSynthesis', { value: mockSynth, configurable: true });
    let fired = 0;
    const unsub = subscribeSystemVoicesChanged(() => { fired += 1; });
    expect(fired).toBe(1); // immediate snapshot on subscribe
    listeners.forEach((fn) => fn());
    expect(fired).toBe(2); // refreshed on voiceschanged
    unsub();

    // Web Speech API honors locale & continuous
    const createdRecs: Array<{ lang: string; continuous: boolean }> = [];
    class MockSR {
      lang = '';
      continuous = false;
      interimResults = false;
      maxAlternatives = 1;
      start = vi.fn();
      stop = vi.fn();
      constructor() {
        createdRecs.push(this);
      }
    }
    const origSR = (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition = MockSR;
    try {
      const session = startSpeechCapture({
        locale: 'en-GB',
        continuous: true,
        onInterim: () => {},
        onFinal: () => {},
      });
      expect(session).not.toBeNull();
      expect(createdRecs[0]?.lang).toBe('en-GB');
      expect(createdRecs[0]?.continuous).toBe(true);
      session?.stop();
    } finally {
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition = origSR;
    }

    // Coordinator polling aborts cleanly on stopSpeaking()
    let pollCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url);
      if (u.includes('/v1/audio/speech') || u.includes('/tts')) {
        return new Response(JSON.stringify({ job_id: 'job-abort-1', status: 'queued' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      pollCalls += 1;
      return new Response(JSON.stringify({ status: 'processing' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    configureSpeechEngine({
      engine: 'vieneu',
      vieneuMode: 'coordinator',
      vieneuUrl: 'http://127.0.0.1:8765',
      vieneuToken: 'tok',
      voiceId: 'v1',
      voiceName: 'V1',
      speed: 1,
      englishAccent: 'US General',
      englishVoiceName: '',
      useVieneuForVietnamese: true,
      useVieneuForEnglish: false,
    });
    speakVietnamese('Kiểm tra dừng polling VieNeu');
    await new Promise((r) => setTimeout(r, 30));
    stopSpeaking();
    const afterStopCalls = pollCalls;
    await new Promise((r) => setTimeout(r, 120));
    expect(pollCalls).toBe(afterStopCalls);
    Object.defineProperty(window, 'speechSynthesis', { value: origSynth, configurable: true });

    // Native macOS speech bridge preserves non-empty latest transcript when empty interim/final arrives
    const posted: Array<Record<string, unknown>> = [];
    const origWebkit = (window as unknown as Record<string, unknown>).webkit;
    (window as unknown as Record<string, unknown>).webkit = {
      messageHandlers: { tenglish: { postMessage: (m: Record<string, unknown>) => posted.push(m) } },
    };
    try {
      const finals: string[] = [];
      const sess = startSpeechCapture({
        onFinal: (txt) => finals.push(txt),
      });
      expect(sess).not.toBeNull();
      const sid = String(posted[0]?.sessionId ?? '');
      window.dispatchEvent(new CustomEvent('tenglish-native-speech', { detail: { sessionId: sid, type: 'interim', text: 'resilient architecture' } }));
      window.dispatchEvent(new CustomEvent('tenglish-native-speech', { detail: { sessionId: sid, type: 'interim', text: '' } }));
      window.dispatchEvent(new CustomEvent('tenglish-native-speech', { detail: { sessionId: sid, type: 'final', text: '' } }));
      window.dispatchEvent(new CustomEvent('tenglish-native-speech', { detail: { sessionId: sid, type: 'ended' } }));
      expect(finals).toEqual(['resilient architecture']);
    } finally {
      (window as unknown as Record<string, unknown>).webkit = origWebkit;
    }
  });

  it('forces VieNeu preview for selected voice even when engine=system or useVieneuForVietnamese=false, and surfaces fallback reason on endpoint failure', async () => {
    clearSpeechCache();
    const playedAudios: Array<{ src: string; play: ReturnType<typeof vi.fn> }> = [];
    const origAudio = globalThis.Audio;
    const origSynth = window.speechSynthesis;
    const synthSpeak = vi.fn();
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        getVoices: () => [],
        cancel: vi.fn(),
        speak: synthSpeak,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
      configurable: true,
    });
    const origUtter = globalThis.SpeechSynthesisUtterance;
    class MockUtter {
      text: string;
      lang = '';
      rate = 1;
      constructor(t: string) { this.text = t; }
    }
    vi.stubGlobal('SpeechSynthesisUtterance', MockUtter);
    vi.stubGlobal(
      'Audio',
      class MockAudio {
        src: string;
        playbackRate = 1;
        play = vi.fn().mockResolvedValue(undefined);
        pause = vi.fn();
        constructor(src: string) {
          this.src = src;
          playedAudios.push(this);
        }
      }
    );
    const origCreateObjUrl = URL.createObjectURL;
    const origRevokeObjUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn().mockReturnValue('blob:vieneu-preview');
    URL.revokeObjectURL = vi.fn();

    try {
      configureSpeechEngine({
        engine: 'system',
        vieneuMode: 'direct',
        vieneuUrl: 'http://127.0.0.1:8766',
        vieneuToken: '',
        voiceId: 'old-voice',
        voiceName: 'Old Voice',
        speed: 1,
        englishAccent: 'US General',
        englishVoiceName: '',
        useVieneuForVietnamese: false,
        useVieneuForEnglish: false,
      });

      const wav = pcm16ToWavBytes(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]).buffer);
      let capturedVoice = '';
      vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (_url, init) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { voice?: string };
        capturedVoice = parsed.voice ?? '';
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'audio/wav' }),
          arrayBuffer: async () => wav.buffer.slice(0),
        } as unknown as Response;
      });

      const onFallbackOk = vi.fn();
      const onPlayOk = vi.fn();
      speakVietnamese('Nghe thử giọng VieNeu cụ thể', {
        forceVieneu: true,
        voiceId: 'khanh-an-48k',
        onVieneuPlay: onPlayOk,
        onVieneuFallback: onFallbackOk,
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(capturedVoice).toBe('khanh-an-48k');
      expect(playedAudios).toHaveLength(1);
      expect(playedAudios[0].play).toHaveBeenCalledTimes(1);
      expect(onPlayOk).toHaveBeenCalledTimes(1);
      expect(onFallbackOk).not.toHaveBeenCalled();
      expect(synthSpeak).not.toHaveBeenCalled();

      // Now simulate VieNeu endpoint failure (HTTP 503) -> notifies status-aware fallback reason & falls back to system speech
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response('Service Unavailable', { status: 503 })
      );
      const onFallbackFail = vi.fn();
      const onPlayFail = vi.fn();
      speakVietnamese('Nghe thử khi endpoint lỗi', {
        forceVieneu: true,
        voiceId: 'nhat-phong-48k',
        onVieneuPlay: onPlayFail,
        onVieneuFallback: onFallbackFail,
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(onPlayFail).not.toHaveBeenCalled();
      expect(onFallbackFail).toHaveBeenCalledTimes(1);
      expect(onFallbackFail.mock.calls[0][0]).toMatch(/VieNeu.*503/i);
      expect(synthSpeak).toHaveBeenCalledTimes(1);

      // Simultaneous audio.onerror + play() rejection must fire fallback & system speech ONCE (no double fallback race)
      vi.stubGlobal(
        'Audio',
        class FailingAudio {
          src: string;
          playbackRate = 1;
          onerror: (() => void) | null = null;
          onended: (() => void) | null = null;
          pause = vi.fn();
          constructor(src: string) {
            this.src = src;
          }
          play = vi.fn().mockImplementation(() => {
            this.onerror?.();
            return Promise.reject(new DOMException('NotSupportedError', 'NotSupportedError'));
          });
        }
      );
      vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'audio/wav' }),
        arrayBuffer: async () => wav.buffer.slice(0),
      } as unknown as Response));
      const onDoubleGuardFallback = vi.fn();
      synthSpeak.mockClear();
      speakVietnamese('Kiểm tra chống rơi fallback kép', {
        forceVieneu: true,
        voiceId: 'race-voice',
        onVieneuFallback: onDoubleGuardFallback,
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(onDoubleGuardFallback).toHaveBeenCalledTimes(1);
      expect(synthSpeak).toHaveBeenCalledTimes(1);

      // Slash-only URL treated as unconfigured and fallback honors ttsConfig.speed; whitespace-only text does NOT error
      synthSpeak.mockClear();
      const onSlashFallback = vi.fn();
      speakVietnamese('Kiểm tra URL gạch chéo', {
        forceVieneu: true,
        ttsConfig: { vieneuUrl: '///', speed: 1.3 },
        onVieneuFallback: onSlashFallback,
      });
      expect(onSlashFallback).toHaveBeenCalledTimes(1);
      expect(onSlashFallback.mock.calls[0][0]).toMatch(/Chưa cấu hình/i);
      expect(synthSpeak).toHaveBeenCalledTimes(1);
      expect((synthSpeak.mock.calls[0][0] as { rate?: number }).rate).toBe(1.3);

      const onEmptyFallback = vi.fn();
      const onEmptyEnd = vi.fn();
      speakVietnamese('   ', {
        forceVieneu: true,
        onEnd: onEmptyEnd,
        onVieneuFallback: onEmptyFallback,
      });
      expect(onEmptyEnd).toHaveBeenCalledTimes(1);
      expect(onEmptyFallback).not.toHaveBeenCalled();
    } finally {
      stopSpeaking();
      clearSpeechCache();
      globalThis.Audio = origAudio;
      globalThis.SpeechSynthesisUtterance = origUtter;
      Object.defineProperty(window, 'speechSynthesis', { value: origSynth, configurable: true });
      URL.createObjectURL = origCreateObjUrl;
      URL.revokeObjectURL = origRevokeObjUrl;
    }
  });
});

describe('T-English v6.0 MCP Server (23 Tools + Annotations + All Bug Fixes)', () => {
  it('exposes 23 annotated tools at v6.0.0 and executes all 7 new tools & correctness fixes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tenglish-mcp-v6-'));
    try {
      expect(MCP_SERVER_INFO.version).toBe('6.0.0');
      expect(MCP_TOOLS).toHaveLength(23);
      expect(MCP_RESOURCES).toHaveLength(6);
      expect(MCP_PROMPTS).toHaveLength(4);

      for (const tool of MCP_TOOLS) {
        expect(tool.annotations).toBeDefined();
        expect(typeof tool.annotations.readOnlyHint).toBe('boolean');
        expect(typeof tool.annotations.destructiveHint).toBe('boolean');
        expect(typeof tool.annotations.idempotentHint).toBe('boolean');
        expect(typeof tool.annotations.openWorldHint).toBe('boolean');
      }
      const delTool = MCP_TOOLS.find((t: { name: string }) => t.name === 'delete_flashcard');
      expect(delTool?.annotations.destructiveHint).toBe(true);

      // 1. Cloze fallback when inflected word doesn't regex-match
      const added = executeTool(
        'add_flashcard',
        {
          word: 'mitigate',
          meaningVi: 'giảm thiểu rủi ro',
          clozeSentence: 'We mitigated all latency spikes rapidly.',
          deck: 'Tech',
          cefr: 'C1',
          nuance: 'Dùng cho rủi ro & tác động xấu.',
        },
        { dataDir: dir }
      );
      expect(added.added).toBe(true);
      expect(added.card.clozeSentence).toContain('{{mitigate}}');

      // 2. edit_flashcard
      const edited = executeTool(
        'edit_flashcard',
        { cardId: added.card.id, meaningVi: 'giảm nhẹ, giảm thiểu rủi ro', nuance: 'Sắc thái trang trọng C1.' },
        { dataDir: dir }
      );
      expect(edited.edited).toBe(true);
      expect(edited.card.meaningVi).toBe('giảm nhẹ, giảm thiểu rủi ro');

      // 3. review_flashcard midnight rollover & real streakDays
      const day1 = Date.UTC(2026, 6, 10, 12, 0, 0);
      const day2 = Date.UTC(2026, 6, 11, 12, 0, 0);
      const r1 = executeTool('review_flashcard', { cardId: added.card.id, rating: 3 }, { dataDir: dir, now: day1 });
      expect(r1.streakDays).toBe(1);
      expect(r1.dailyMinutesDone).toBe(1);
      const r2 = executeTool('review_flashcard', { cardId: added.card.id, rating: 3 }, { dataDir: dir, now: day2 });
      expect(r2.streakDays).toBe(2);
      expect(r2.dailyMinutesDone).toBe(1); // rolled over at midnight!

      // 4. export_anki_csv (12 columns lossless)
      const exported = executeTool('export_anki_csv', { deck: 'Tech' }, { dataDir: dir });
      expect(exported.exportedCount).toBe(1);
      expect(exported.csv).toContain('Translation_VI');
      expect(exported.csv).toContain('Nuance');
      expect(exported.csv).toContain('Sắc thái trang trọng C1.');

      // 5. list_decks
      const decks = executeTool('list_decks', {}, { dataDir: dir });
      expect(decks.totalDecks).toBe(1);
      expect(decks.decks[0].deck).toBe('Tech');

      // 6. search_dictionary (searches synced cards + built-in lexicon)
      const dict = executeTool('search_dictionary', { query: 'resilient' }, { dataDir: dir });
      expect(dict.entries.some((e: { word: string }) => e.word === 'resilient')).toBe(true);

      // 7. speak_text + update_vocab_notifications
      const spk = executeTool('speak_text', { text: 'Resilient systems scale smoothly.', lang: 'en', accent: 'UK RP', rate: 0.9 }, { dataDir: dir });
      expect(spk.queued).toBe(true);

      const notif = executeTool(
        'update_vocab_notifications',
        { enabled: true, intervalMinutes: 120, source: 'new', style: 'quiz', dailyCap: 30 },
        { dataDir: dir }
      );
      expect(notif.updated).toBe(true);
      expect(notif.vocabNotifications.intervalMinutes).toBe(120);
      expect(notif.vocabNotifications.source).toBe('new');
      // Reject invalid enum values outside VocabNotifyInterval / VocabNotifySource
      expect(() =>
        executeTool('update_vocab_notifications', { intervalMinutes: 45, source: 'deck' }, { dataDir: dir })
      ).toThrow(/valid vocabNotifications/i);

      // 8. analyze_speaking_transcript NaN pauseRatio guard
      const prosody = executeTool(
        'analyze_speaking_transcript',
        { transcript: 'We built resilient architectures at scale.', durationSec: 5, pauseRatio: 'bad-nan' },
        { dataDir: dir }
      );
      expect(Number.isFinite(prosody.pauseRatioPct)).toBe(true);

      // 9. batch_add_flashcards CSV metadata + truncatedCount (>50)
      const csvRows = [
        'Word,IPA,POS,Meaning_VI,Meaning_EN,Cloze,Translation_VI,Collocations,Mnemonic,Nuance,Deck,CEFR',
        ...Array.from({ length: 55 }, (_, i) =>
          `word${i},/w/,noun,nghĩa ${i},meaning ${i},Use {{word${i}}} now.,Dịch ${i},col A; col B,tip ${i},nuance ${i},Bulk,B2`
        ),
      ].join('\n');
      const batch = executeTool('batch_add_flashcards', { csvText: csvRows }, { dataDir: dir });
      expect(batch.addedCount).toBe(50);
      expect(batch.truncatedCount).toBe(5);
      const importedCard0 = readMcpState(dir).cards.find((c: { word: string }) => c.word === 'word0');
      expect(importedCard0.translationVi).toBe('Dịch 0');
      expect(importedCard0.collocations).toEqual(['col A', 'col B']);
      expect(importedCard0.nuance).toBe('nuance 0');

      // 10. Buried card still counted in 30-day retention analytics forecast
      executeTool('suspend_or_bury_card', { word: 'word0', action: 'bury', buryHours: 24 }, { dataDir: dir, now: day2 });
      const analytics = executeTool('get_retention_analytics', { windowDays: 30 }, { dataDir: dir, now: day2 });
      expect(analytics.buriedCount).toBe(1);
      expect(analytics.dueIn30Days).toBeGreaterThanOrEqual(50);

      // 11. 20 Ludwig collocations & 12 Membean roots synced
      const colRoot = executeTool('lookup_collocations_and_roots', { query: 'root cause' }, { dataDir: dir });
      expect(colRoot.collocations.length).toBeGreaterThanOrEqual(1);
      const pelRoot = executeTool('lookup_collocations_and_roots', { query: 'compelling' }, { dataDir: dir });
      expect(pelRoot.wordRoots.length).toBeGreaterThanOrEqual(1);

      // 12. delete_flashcard + manage_memory_ledger delete
      const deleted = executeTool('delete_flashcard', { cardId: added.card.id }, { dataDir: dir });
      expect(deleted.deleted).toBe(true);
      expect(readMcpState(dir).cards.some((c: { id: string }) => c.id === added.card.id)).toBe(false);

      const ledAdd = executeTool('manage_memory_ledger', { action: 'add', mistakePattern: 'despite of -> despite' }, { dataDir: dir });
      const ledDel = executeTool('manage_memory_ledger', { action: 'delete', id: ledAdd.item.id }, { dataDir: dir });
      expect(ledDel.ok).toBe(true);
      expect(ledDel.remaining).toBe(0);

      // Verify all inbox command types were enqueued
      const inboxTypes = readPendingMcpInbox(dir).map((c: { type: string }) => c.type);
      expect(inboxTypes).toContain('edit_flashcard');
      expect(inboxTypes).toContain('delete_flashcard');
      expect(inboxTypes).toContain('speak_text');
      expect(inboxTypes).toContain('update_vocab_notifications');

      // Verify JSON-RPC initialize returns 6.0.0
      const initResp = handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { dataDir: dir });
      expect(initResp?.result?.serverInfo?.version).toBe('6.0.0');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('T-English v6.0 Release Metadata & Native macOS Host Hardening', () => {
  it('unifies version 6.0.0 / 600 across package.json, macOS & iOS plists, and safe PlistBuddy iOS script', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
    expect(pkg.version).toBe('6.0.0');

    const macPlist = readFileSync(resolve('macos-host/Info.plist'), 'utf8');
    expect(macPlist).toContain('<string>6.0.0</string>');
    expect(macPlist).toContain('<string>600</string>');
    expect(macPlist).toContain('<string>tenglish</string>');

    const iosPlist = readFileSync(resolve('ios-host/Info.plist'), 'utf8');
    expect(iosPlist).toContain('<string>com.tenglish.app</string>');
    expect(iosPlist).toContain('<string>6.0.0</string>');
    expect(iosPlist).toContain('<string>600</string>');
    expect(iosPlist).toContain('NSSpeechRecognitionUsageDescription');

    const iosScript = readFileSync(resolve('scripts/build-ios.sh'), 'utf8');
    expect(iosScript).toContain('PlistBuddy');
    expect(iosScript).not.toMatch(/^\s*cp\s+ios-host\/Info\.plist/m);

    const html = readFileSync(resolve('index.html'), 'utf8');
    expect(html).not.toContain('user-scalable=no');
    expect(html).not.toContain('maximum-scale=1.0');
  });

  it.skipIf(process.platform !== 'darwin')(
    'verifies v6 native host: HTTPS-only cloud AI, UTF-8 chunking, F0+WAV capture, Quiz HUD zero-overlap & dismiss, deep links & Carbon hotkey',
    () => {
      const folder = mkdtempSync(join(tmpdir(), 'tenglish-native-v6-'));
      const source = join(folder, 'host-v6-tests.mm');
      const binary = join(folder, 'host-v6-tests');
      const hostPath = resolve('macos-host/TEnglishApp.mm');

      writeFileSync(
        source,
        `
#define main TEnglishProductionMain
#import "${hostPath}"
#undef main

@interface V6MockWebView : NSObject
@property (nonatomic, strong) NSMutableArray<NSString *> *scripts;
@end
@implementation V6MockWebView
- (instancetype)init { self = [super init]; _scripts = [NSMutableArray array]; return self; }
- (void)evaluateJavaScript:(NSString *)js completionHandler:(void (^)(id _Nullable, NSError * _Nullable))handler {
    [self.scripts addObject:js ?: @""];
    if (handler) handler(@YES, nil);
}
@end

static void AssertTrue(BOOL cond, const char *msg) {
    if (!cond) {
        fprintf(stderr, "FAIL: %s\\n", msg);
        exit(1);
    }
}

int main() {
    @autoreleasepool {
        [NSApplication sharedApplication];

        // 1. HTTPS-only cloud AI allowlist (HTTP allowed only for loopback & Tailscale 100.64.0.0/10)
        AssertTrue(IsAllowedNativeURL([NSURL URLWithString:@"https://api.openai.com/v1/chat/completions"]), "HTTPS OpenAI allowed");
        AssertTrue(IsAllowedNativeURL([NSURL URLWithString:@"https://api.anthropic.com/v1/messages"]), "HTTPS Claude allowed");
        AssertTrue(!IsAllowedNativeURL([NSURL URLWithString:@"http://api.openai.com/v1/chat/completions"]), "HTTP OpenAI blocked");
        AssertTrue(!IsAllowedNativeURL([NSURL URLWithString:@"http://api.anthropic.com/v1/messages"]), "HTTP Claude blocked");
        AssertTrue(IsAllowedNativeURL([NSURL URLWithString:@"http://127.0.0.1:8766/tts"]), "HTTP loopback allowed");
        AssertTrue(IsAllowedNativeURL([NSURL URLWithString:@"http://100.64.12.3:8765/health"]), "HTTP Tailscale allowed");
        AssertTrue(!IsAllowedNativeURL([NSURL URLWithString:@"http://169.254.169.254/latest/meta-data/"]), "Link-local blocked");

        // 2. UTF-8 multi-byte boundary safety (Vietnamese "ệ" = E1 BB 87) & lossy recovery
        const uint8_t splitUtf8[] = {'O', 'K', 0xE1, 0xBB};
        AssertTrue(FindValidUtf8PrefixLength(splitUtf8, 4) == 2, "Incomplete 3-byte UTF-8 held back");
        const uint8_t fullUtf8[] = {'O', 'K', 0xE1, 0xBB, 0x87};
        AssertTrue(FindValidUtf8PrefixLength(fullUtf8, 5) == 5, "Complete 3-byte UTF-8 flushed");
        const uint8_t mixedBadUtf8[] = {0xE1, 0xBB, 0x87, 0xFF, '!'};
        NSString *lossy = DecodeUtf8Lossy(mixedBadUtf8, 5);
        AssertTrue([lossy containsString:@"ệ"] && [lossy containsString:@"!"], "Lossy UTF-8 preserves valid Vietnamese around invalid byte");

        // 3. Native F0 pitch estimation (~200 Hz sine) & WAV header builder
        const NSUInteger sr = 16000;
        const NSUInteger nSamples = 1600;
        float sine[nSamples];
        int16_t pcm[nSamples];
        for (NSUInteger i = 0; i < nSamples; i++) {
            float v = sinf(2.0f * (float)M_PI * 200.0f * (float)i / (float)sr);
            sine[i] = v;
            pcm[i] = (int16_t)(v * 16000.0f);
        }
        double f0 = EstimateNativePitchHz(sine, nSamples, (double)sr);
        AssertTrue(f0 >= 188.0 && f0 <= 212.0, "F0 autocorrelation detects 200Hz sine");
        NSData *wav = BuildMonoPcm16WavData([NSData dataWithBytes:pcm length:sizeof(pcm)], sr);
        AssertTrue(wav.length == 44 + sizeof(pcm), "WAV size exact");
        AssertTrue(memcmp(wav.bytes, "RIFF", 4) == 0, "RIFF header");
        AssertTrue(memcmp((const uint8_t *)wav.bytes + 8, "WAVE", 4) == 0, "WAVE tag");

        // 4. Quiz HUD zero-overlap, feedback banner, synchronous rate & 18s auto-expire dismiss
        TEnglishAppDelegate *del = [[TEnglishAppDelegate alloc] init];
        V6MockWebView *mockWeb = [[V6MockWebView alloc] init];
        del.webView = (WKWebView *)mockWeb;
        del.mcpWebReady = YES;
        del.lightMode = YES;
        del.userReduceTransparency = YES;

        [del showNativeVocabHud:@{
            @"cardId": @"c-v6-quiz",
            @"word": @"pragmatic",
            @"ipa": @"/præɡˈmæt.ɪk/",
            @"meaningVi": @"thực tế, hiệu quả",
            @"example": @"Take a pragmatic approach.",
            @"cefr": @"C1",
            @"hideMeaning": @YES,
            @"quizChoices": @[
                @{ @"cardId": @"c-v6-quiz", @"meaningVi": @"thực tế, hiệu quả", @"isCorrect": @YES },
                @{ @"cardId": @"c-d1", @"meaningVi": @"mơ hồ", @"isCorrect": @NO },
                @{ @"cardId": @"c-d2", @"meaningVi": @"chậm trễ", @"isCorrect": @NO },
                @{ @"cardId": @"c-d3", @"meaningVi": @"đơn điệu", @"isCorrect": @NO },
            ],
        }];
        AssertTrue(del.vocabHudPanel != nil, "HUD created");
        AssertTrue(del.vocabHudPanel.opaque == NO, "Rounded borderless HUD keeps opaque=NO to avoid black square corners");
        AssertTrue(fabs(del.vocabHudPanel.frame.size.height - 268.0) < 1.0, "Quiz HUD height preserved at 268");
        AssertTrue(del.hudQuizButtons.count == 4, "4 quiz buttons created");

        [del hudQuizChoiceClicked:del.hudQuizButtons[0]];
        [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
        for (NSButton *btn in del.hudQuizButtons) {
            AssertTrue(btn.hidden == YES, "Quiz choice buttons hidden immediately on click (zero overlap)");
        }
        AssertTrue(del.hudMeaningField.hidden == NO, "Meaning revealed cleanly");
        AssertTrue(del.hudFeedbackBanner.hidden == NO, "Feedback banner shown");
        NSUInteger countAfterQuiz = mockWeb.scripts.count;
        NSString *lastJs = mockWeb.scripts.lastObject ?: @"";
        AssertTrue([lastJs containsString:@"quiz-correct"], "Synchronous quiz-correct rate dispatched");

        // Clicking rating, snooze, or close during the 1.6s quiz feedback window must NOT emit duplicate rate/dismiss events
        [del hudRememberedClicked:nil];
        [del hudSnoozeClicked:nil];
        [del hudCloseClicked:nil];
        [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
        AssertTrue(mockWeb.scripts.count == countAfterQuiz, "No duplicate rate/snooze/dismiss emitted after quiz choice acted");

        // Auto-expire emits dismiss when unacted
        [mockWeb.scripts removeAllObjects];
        [del showNativeVocabHud:@{
            @"cardId": @"c-v6-expire",
            @"word": @"resilient",
            @"meaningVi": @"kiên cường",
            @"hideMeaning": @NO,
        }];
        [del hudAutoExpireTimerFired:nil];
        [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
        NSString *expireJs = mockWeb.scripts.lastObject ?: @"";
        AssertTrue([expireJs containsString:@"\\"type\\":\\"dismiss\\""], "Auto-expire emits dismiss");
        AssertTrue([expireJs containsString:@"c-v6-expire"], "Auto-expire carries cardId");

        // 5. Deep link routing (tenglish://lookup, tenglish://review, tenglish://add)
        [mockWeb.scripts removeAllObjects];
        [del application:NSApp openURLs:@[
            [NSURL URLWithString:@"tenglish://lookup?word=resilient"],
            [NSURL URLWithString:@"tenglish://review"],
            [NSURL URLWithString:@"tenglish://add?word=pragmatic&meaning=thuc%20te"],
        ]];
        [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
        NSString *joined = [mockWeb.scripts componentsJoinedByString:@"\\n"];
        AssertTrue([joined containsString:@"tenglish-deep-link"], "Deep link event dispatched");
        AssertTrue([joined containsString:@"resilient"], "Lookup word forwarded");
        AssertTrue([joined containsString:@"\\"action\\":\\"review\\""], "Review action forwarded");
        AssertTrue([joined containsString:@"pragmatic"], "Add word forwarded");

        // 6. Real Carbon global hotkey dlopen registration & clean teardown
        (void)[del registerGlobalHotkey];
        [del unregisterGlobalHotkey];
        AssertTrue(del.globalHotkeyRegistered == NO, "Global hotkey cleanly unregistered");

        printf("NATIVE_V6_OK\\n");
    }
    return 0;
}
`,
        'utf8'
      );

      try {
        execFileSync(
          'clang++',
          [
            '-std=c++17',
            '-ObjC++',
            '-fobjc-arc',
            '-Wno-nonnull',
            '-framework',
            'Cocoa',
            '-framework',
            'WebKit',
            '-framework',
            'Speech',
            '-framework',
            'AVFoundation',
            source,
            '-o',
            binary,
          ],
          { stdio: 'pipe', timeout: 30_000 }
        );
        const out = execFileSync(binary, { encoding: 'utf8', timeout: 15_000 });
        expect(out).toContain('NATIVE_V6_OK');
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
    45_000
  );

  it.skipIf(process.platform !== 'darwin')(
    'proves live native NSURLSession concurrency, cross-origin 302 auth strip, split-UTF8 SSE streaming, cancel, and 4MB HTTP 413 cap',
    async () => {
      const netCapture: {
        redirectedHeaders: Record<string, string | string[] | undefined> | null;
        sseInfiniteAborted: boolean;
      } = { redirectedHeaders: null, sseInfiniteAborted: false };

      const server2 = createServer((req, res) => {
        netCapture.redirectedHeaders = req.headers;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            gotAuth: Boolean(req.headers.authorization),
            gotApiKey: Boolean(req.headers['x-api-key']),
            gotVieneu: Boolean(req.headers['x-vieneu-studio-token']),
          })
        );
      });

      const server1 = createServer((req, res) => {
        if (req.url === '/slow') {
          setTimeout(() => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ id: 'slow' }));
          }, 180);
        } else if (req.url === '/fast') {
          setTimeout(() => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ id: 'fast' }));
          }, 25);
        } else if (req.url === '/redirect') {
          const addr2 = server2.address() as { port: number };
          res.writeHead(302, { Location: `http://127.0.0.1:${addr2.port}/landed` });
          res.end();
        } else if (req.url === '/sse-utf8') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          const msg = Buffer.from('data: {"text":"Tiếng Việt rất đẹp"}\n\n', 'utf8');
          const splitIdx = msg.indexOf(Buffer.from('ệ', 'utf8')) + 1;
          res.write(msg.subarray(0, splitIdx));
          setTimeout(() => {
            res.write(msg.subarray(splitIdx));
            res.end();
          }, 35);
        } else if (req.url === '/sse-infinite') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write('data: first\n\n');
          req.on('close', () => {
            netCapture.sseInfiniteAborted = true;
          });
        } else if (req.url === '/oversize') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          const chunk = Buffer.alloc(512 * 1024, 'a');
          for (let i = 0; i < 10; i++) res.write(chunk);
          res.end();
        }
      });

      await new Promise<void>((r) => server2.listen(0, '127.0.0.1', r));
      await new Promise<void>((r) => server1.listen(0, '127.0.0.1', r));
      const p1 = (server1.address() as { port: number }).port;

      const folder = mkdtempSync(join(tmpdir(), 'tenglish-native-net-v6-'));
      const source = join(folder, 'host-net-v6.mm');
      const binary = join(folder, 'host-net-v6');
      const hostPath = resolve('macos-host/TEnglishApp.mm');

      writeFileSync(
        source,
        `
#define main TEnglishProductionMain
#import "${hostPath}"
#undef main

@interface NetTestDelegate : TEnglishAppDelegate
@property (nonatomic, strong) NSMutableArray<NSDictionary *> *events;
@end
@implementation NetTestDelegate
- (instancetype)init { self = [super init]; if (self) _events = [NSMutableArray array]; return self; }
- (void)dispatchEventName:(NSString *)eventName payload:(NSDictionary *)payload toWebView:(WKWebView *)targetWebView {
    @synchronized (self.events) {
        [self.events addObject:@{@"event": eventName ?: @"", @"payload": payload ?: @{}}];
    }
}
@end

static void AssertTrue(BOOL cond, const char *msg) {
    if (!cond) { fprintf(stderr, "FAIL: %s\\n", msg); exit(1); }
}
static void Pump(double sec) {
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:sec]];
}

int main() {
    @autoreleasepool {
        NetTestDelegate *d = [[NetTestDelegate alloc] init];

        // 1. Concurrent HTTP requests must NEVER collide on taskIdentifier
        [d handleNativeHttpRequest:@{@"requestId": @"req-slow", @"url": @"http://127.0.0.1:${p1}/slow", @"method": @"GET"} eventName:@"tenglish-http-response" fromWebView:nil];
        [d handleNativeHttpRequest:@{@"requestId": @"req-fast", @"url": @"http://127.0.0.1:${p1}/fast", @"method": @"GET"} eventName:@"tenglish-http-response" fromWebView:nil];
        Pump(0.5);

        int slowHits = 0, fastHits = 0;
        NSString *slowBody = @"", *fastBody = @"";
        @synchronized (d.events) {
            for (NSDictionary *ev in d.events) {
                NSDictionary *p = ev[@"payload"];
                NSData *raw = [[NSData alloc] initWithBase64EncodedString:(p[@"bodyBase64"] ?: @"") options:0];
                NSString *txt = [[NSString alloc] initWithData:raw encoding:NSUTF8StringEncoding] ?: @"";
                if ([p[@"requestId"] isEqualToString:@"req-slow"]) { slowHits++; slowBody = txt; }
                if ([p[@"requestId"] isEqualToString:@"req-fast"]) { fastHits++; fastBody = txt; }
            }
            [d.events removeAllObjects];
        }
        AssertTrue(slowHits == 1 && [slowBody containsString:@"\\"slow\\""], "Concurrent slow request resolved cleanly");
        AssertTrue(fastHits == 1 && [fastBody containsString:@"\\"fast\\""], "Concurrent fast request resolved cleanly");

        // 2. Cross-origin 302 strips auth headers
        [d handleNativeHttpRequest:@{
            @"requestId": @"req-redir",
            @"url": @"http://127.0.0.1:${p1}/redirect",
            @"method": @"GET",
            @"token": @"secret-vieneu",
            @"headers": @{@"Authorization": @"Bearer secret", @"x-api-key": @"secret-key", @"X-Custom-Ok": @"keep"}
        } eventName:@"tenglish-http-response" fromWebView:nil];
        Pump(0.35);
        NSString *redirBody = @"";
        @synchronized (d.events) {
            for (NSDictionary *ev in d.events) {
                NSDictionary *p = ev[@"payload"];
                NSData *raw = [[NSData alloc] initWithBase64EncodedString:(p[@"bodyBase64"] ?: @"") options:0];
                redirBody = [[NSString alloc] initWithData:raw encoding:NSUTF8StringEncoding] ?: @"";
            }
            [d.events removeAllObjects];
        }
        AssertTrue([redirBody containsString:@"\\"gotAuth\\":false"], "Authorization stripped on cross-origin 302");
        AssertTrue([redirBody containsString:@"\\"gotApiKey\\":false"], "x-api-key stripped on cross-origin 302");
        AssertTrue([redirBody containsString:@"\\"gotVieneu\\":false"], "X-VieNeu-Studio-Token stripped on cross-origin 302");

        // 3. Split multi-byte UTF-8 SSE stream
        [d handleNativeHttpStreamRequest:@{@"requestId": @"req-sse", @"url": @"http://127.0.0.1:${p1}/sse-utf8", @"method": @"GET"} fromWebView:nil];
        Pump(0.35);
        NSMutableString *joined = [NSMutableString string];
        BOOL sseDoneOk = NO;
        @synchronized (d.events) {
            for (NSDictionary *ev in d.events) {
                NSDictionary *p = ev[@"payload"];
                if ([p[@"type"] isEqualToString:@"chunk"]) [joined appendString:(p[@"text"] ?: @"")];
                if ([p[@"type"] isEqualToString:@"done"]) sseDoneOk = [p[@"ok"] boolValue];
            }
            [d.events removeAllObjects];
        }
        AssertTrue(sseDoneOk && [joined containsString:@"Tiếng Việt rất đẹp"], "Multi-byte Vietnamese UTF-8 streamed intact");

        // 4. Stream cancel aborts connection
        [d handleNativeHttpStreamRequest:@{@"requestId": @"req-cancel", @"url": @"http://127.0.0.1:${p1}/sse-infinite", @"method": @"GET"} fromWebView:nil];
        Pump(0.12);
        [d handleCancelNativeHttpStream:@{@"requestId": @"req-cancel"}];
        Pump(0.18);
        BOOL cancelDone = NO;
        @synchronized (d.events) {
            for (NSDictionary *ev in d.events) {
                if ([ev[@"payload"][@"type"] isEqualToString:@"done"]) cancelDone = YES;
            }
            [d.events removeAllObjects];
        }
        AssertTrue(cancelDone, "Canceled SSE stream emits done");

        // 5. >4MB JSON body returns HTTP 413
        [d handleNativeHttpRequest:@{@"requestId": @"req-big", @"url": @"http://127.0.0.1:${p1}/oversize", @"method": @"GET"} eventName:@"tenglish-http-response" fromWebView:nil];
        Pump(0.45);
        NSInteger bigStatus = 0;
        @synchronized (d.events) {
            for (NSDictionary *ev in d.events) {
                bigStatus = [ev[@"payload"][@"status"] integerValue];
            }
        }
        AssertTrue(bigStatus == 413, "Oversize JSON body returns HTTP 413");

        printf("NATIVE_NET_V6_OK\\n");
    }
    return 0;
}
`,
        'utf8'
      );

      try {
        execFileSync(
          'clang++',
          [
            '-std=c++17',
            '-ObjC++',
            '-fobjc-arc',
            '-Wno-nonnull',
            '-framework',
            'Cocoa',
            '-framework',
            'WebKit',
            '-framework',
            'Speech',
            '-framework',
            'AVFoundation',
            source,
            '-o',
            binary,
          ],
          { stdio: 'pipe', timeout: 30_000 }
        );
        const out = await new Promise<string>((resolveOut, rejectOut) => {
          const child = spawn(binary);
          let buf = '';
          child.stdout.on('data', (d) => { buf += d.toString(); });
          child.stderr.on('data', (d) => { buf += d.toString(); });
          child.on('close', (code) => {
            if (code === 0) resolveOut(buf);
            else rejectOut(new Error(`Native net harness exited ${code}: ${buf}`));
          });
          child.on('error', rejectOut);
        });
        expect(out).toContain('NATIVE_NET_V6_OK');
        expect(netCapture.redirectedHeaders?.['x-custom-ok']).toBe('keep');
        expect(netCapture.redirectedHeaders?.authorization).toBeUndefined();
        expect(netCapture.sseInfiniteAborted).toBe(true);
      } finally {
        rmSync(folder, { recursive: true, force: true });
        server1.close();
        server2.close();
      }
    },
    45_000
  );

  it.skipIf(process.platform !== 'darwin')(
    'verifies local VieNeu HTTP probing rejects unrelated/generic dev servers, accepts VieNeu /v1/voices & HA /health, and emits discovered port on mcpReady',
    async () => {
      // 1. Dummy non-VieNeu HTML 404 server
      const dummyHtmlServer = createServer((_req, res) => {
        res.writeHead(404, { 'Content-Type': 'text/html' });
        res.end('<html>hello</html>');
      });

      // 2. Generic dev server (simulating Python/Django/FastAPI on :8000 with /health but no /v1/voices)
      const genericDevServer = createServer((req, res) => {
        if (req.url === '/health') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'ok' }));
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/html' });
        res.end('<html>Not Found</html>');
      });

      // 3. Mock VieNeu /v1/voices server with chunked transfer encoding ("voices" key)
      const vieneuVoicesServer = createServer((req, res) => {
        if (req.url === '/v1/voices') {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' });
          res.write('{"voices":[{"id":"khanh-an",');
          setTimeout(() => {
            res.end('"name":"Khánh An"}]}');
          }, 15);
          return;
        }
        res.writeHead(404);
        res.end();
      });

      // 4. Mock OpenAI Speech /v1/voices server ("data" key)
      const vieneuDataServer = createServer((req, res) => {
        if (req.url === '/v1/voices') {
          const body = JSON.stringify({ object: 'list', data: [{ id: 'nhat-phong', name: 'Nhật Phong' }] });
          res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) });
          res.end(body);
          return;
        }
        res.writeHead(404);
        res.end();
      });

      // 5. Mock HA Coordinator (:8765) returning 401 on /v1/voices and 200 JSON on /health
      const haCoord200Server = createServer((req, res) => {
        if (req.url === '/health') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'ok', coordinator: 'vieneu-ha', workers: { local: { ready: true } } }));
          return;
        }
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: 'Unauthorized' }));
      });

      // 6. Mock token-gated HA Coordinator (:8765) returning 401 JSON mentioning VieNeu on /health
      const haCoord401Server = createServer((_req, res) => {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: 'Missing X-VieNeu-Studio-Token header' }));
      });

      // 7. Unrelated 401 service returning generic JWT error
      const unrelated401Server = createServer((_req, res) => {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: 'Invalid JWT token' }));
      });

      // 8. Raw TCP server that accepts and never responds (verifies ~350ms timeout bound)
      const hungSockets = new Set<import('node:net').Socket>();
      const hungTcpServer = createTcpServer((sock) => {
        hungSockets.add(sock);
        sock.on('close', () => hungSockets.delete(sock));
      });

      // 9. Truncated chunked server (sends chunk 1 without terminating 0\r\n\r\n and closes)
      const truncatedChunkServer = createTcpServer((sock) => {
        sock.once('data', () => {
          const payload = '{"voices":[{"id":"partial"}]}';
          const hexLen = Buffer.byteLength(payload).toString(16);
          sock.end(
            `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n${hexLen}\r\n${payload}\r\n`
          );
        });
      });

      // 10. Chunked /v1/voices server with chunk extension + HTTP trailer over keep-alive
      const trailerChunkServer = createTcpServer((sock) => {
        sock.once('data', () => {
          const payload = '{"voices":[{"id":"trailer-voice"}]}';
          const hexLen = Buffer.byteLength(payload).toString(16);
          sock.write(
            `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: keep-alive\r\n\r\n${hexLen};ext=1\r\n${payload}\r\n0;last=1\r\nX-Checksum: ok\r\n\r\n`
          );
        });
      });

      // 11. Non-VieNeu service returning {"status": null} on /health
      const nullStatusServer = createServer((req, res) => {
        if (req.url === '/health') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"status":null}');
          return;
        }
        res.writeHead(404);
        res.end();
      });

      const allServers = [
        dummyHtmlServer,
        genericDevServer,
        vieneuVoicesServer,
        vieneuDataServer,
        haCoord200Server,
        haCoord401Server,
        unrelated401Server,
        hungTcpServer,
        truncatedChunkServer,
        trailerChunkServer,
        nullStatusServer,
      ];
      await Promise.all(allServers.map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))));

      const pDummy = (dummyHtmlServer.address() as { port: number }).port;
      const pGeneric = (genericDevServer.address() as { port: number }).port;
      const pVoices = (vieneuVoicesServer.address() as { port: number }).port;
      const pData = (vieneuDataServer.address() as { port: number }).port;
      const pHa200 = (haCoord200Server.address() as { port: number }).port;
      const pHa401 = (haCoord401Server.address() as { port: number }).port;
      const pUnrel401 = (unrelated401Server.address() as { port: number }).port;
      const pHung = (hungTcpServer.address() as { port: number }).port;
      const pTruncChunk = (truncatedChunkServer.address() as { port: number }).port;
      const pTrailerChunk = (trailerChunkServer.address() as { port: number }).port;
      const pNullStatus = (nullStatusServer.address() as { port: number }).port;

      const folder = mkdtempSync(join(tmpdir(), 'tenglish-native-probe-v6-'));
      const source = join(folder, 'host-probe-v6.mm');
      const binary = join(folder, 'host-probe-v6');
      const hostPath = resolve('macos-host/TEnglishApp.mm');

      writeFileSync(
        source,
        `
#define main TEnglishProductionMain
#import "${hostPath}"
#undef main

@interface ProbeMockWebView : NSObject
@end
@implementation ProbeMockWebView
- (void)evaluateJavaScript:(NSString *)js completionHandler:(void (^)(id _Nullable, NSError * _Nullable))handler {
    if (handler) handler(@YES, nil);
}
@end

@interface ProbeMockFrameInfo : NSObject
@property (nonatomic, assign) BOOL isMainFrame;
@property (nonatomic, strong) NSURLRequest *request;
@end
@implementation ProbeMockFrameInfo
@end

@interface ProbeMockScriptMessage : NSObject
@property (nonatomic, strong) id body;
@property (nonatomic, strong) ProbeMockFrameInfo *frameInfo;
@property (nonatomic, strong) WKWebView *webView;
@end
@implementation ProbeMockScriptMessage
@end

@interface ProbeTestDelegate : TEnglishAppDelegate
@property (nonatomic, strong) NSMutableArray<NSDictionary *> *events;
@end
@implementation ProbeTestDelegate
- (instancetype)init { self = [super init]; if (self) _events = [NSMutableArray array]; return self; }
- (void)dispatchEventName:(NSString *)eventName payload:(NSDictionary *)payload toWebView:(WKWebView *)targetWebView {
    @synchronized (self.events) {
        [self.events addObject:@{@"event": eventName ?: @"", @"payload": payload ?: @{}}];
    }
}
@end

static void AssertTrue(BOOL cond, const char *msg) {
    if (!cond) { fprintf(stderr, "FAIL: %s\\n", msg); exit(1); }
}

int main() {
    @autoreleasepool {
        // 1. Strict mode (default for non-8765/8766 including :8000): rejects HTML 404, generic /health-only dev server, truncated chunked body, and hung TCP
        AssertTrue(!IsVerifiedLocalVieneuPort(${pDummy}), "Dummy 404 HTML server must be rejected");
        AssertTrue(!IsVerifiedLocalVieneuPort(${pGeneric}), "Generic dev server with /health only must be rejected in strict mode");
        AssertTrue(!IsVerifiedLocalVieneuPort(${pTruncChunk}), "Truncated chunked /v1/voices without 0-terminator must be rejected");
        int64_t t0 = MonotonicNowMs();
        AssertTrue(!IsVerifiedLocalVieneuPort(${pHung}), "Hung TCP server must time out and be rejected");
        int64_t elapsed = MonotonicNowMs() - t0;
        AssertTrue(elapsed < 900, "Hung TCP server probe must respect ~350ms timeout");

        // Dedicated mode must short-circuit on non-HTTP/hung socket (single ~350ms timeout, not doubled to ~700ms)
        int64_t tHungDed = MonotonicNowMs();
        AssertTrue(!IsVerifiedLocalVieneuPortWithOptions(${pHung}, YES), "Dedicated mode rejects hung TCP server");
        int64_t elapsedDed = MonotonicNowMs() - tHungDed;
        AssertTrue(elapsedDed < 620, "Dedicated mode must short-circuit on statusCode==0 instead of hanging twice");

        // 2. Strict mode accepts real VieNeu / OpenAI Speech /v1/voices (chunked, chunked+trailers, & Content-Length)
        AssertTrue(IsVerifiedLocalVieneuPort(${pVoices}), "Mock VieNeu /v1/voices chunked JSON must be accepted");
        AssertTrue(IsVerifiedLocalVieneuPort(${pData}), "Mock OpenAI Speech /v1/voices data JSON must be accepted");
        int64_t tTrailer = MonotonicNowMs();
        AssertTrue(IsVerifiedLocalVieneuPort(${pTrailerChunk}), "Chunked /v1/voices with extension & trailer must be accepted");
        AssertTrue((MonotonicNowMs() - tTrailer) < 250, "Chunked /v1/voices with trailer must finish promptly without waiting for timeout");

        // 3. Dedicated port mode (8765/8766): accepts HA Coordinator /health (200 & VieNeu 401), rejects 404 HTML, null status & generic JWT 401
        AssertTrue(!IsVerifiedLocalVieneuPortWithOptions(${pDummy}, YES), "Dedicated mode still rejects 404 HTML server");
        AssertTrue(!IsVerifiedLocalVieneuPortWithOptions(${pUnrel401}, YES), "Dedicated mode rejects unrelated 401 JWT server");
        AssertTrue(!IsVerifiedLocalVieneuPortWithOptions(${pNullStatus}, YES), "Dedicated mode rejects null status health response");
        AssertTrue(IsVerifiedLocalVieneuPortWithOptions(${pHa200}, YES), "Dedicated mode accepts HA Coordinator 200 /health JSON");
        AssertTrue(IsVerifiedLocalVieneuPortWithOptions(${pHa401}, YES), "Dedicated mode accepts HA Coordinator 401 VieNeu response");

        // 4. probeLocalVieneuPortList skips non-VieNeu servers and returns the verified VieNeu port
        ProbeTestDelegate *d = [[ProbeTestDelegate alloc] init];
        NSInteger found = [d probeLocalVieneuPortList:@[@(${pDummy}), @(${pGeneric}), @(${pVoices})]];
        AssertTrue(found == ${pVoices}, "probeLocalVieneuPortList skips dummy/generic ports and returns verified VieNeu port");

        // 5. Startup race & deduplication: pre-mcpReady discovery emits ONCE on mcpReady, NOT duplicated on didFinishNavigation/repeated mcpReady, and re-emits after reload
        d.webView = (WKWebView *)[[ProbeMockWebView alloc] init];
        d.mcpWebReady = NO;
        d.detectedVieneuPort = found;
        [d emitDetectedVieneuIfReady];
        AssertTrue(d.events.count == 0, "Must not emit tenglish-vieneu-discovered before mcpReady");

        ProbeMockFrameInfo *frame = [[ProbeMockFrameInfo alloc] init];
        frame.isMainFrame = YES;
        frame.request = [NSURLRequest requestWithURL:[NSURL URLWithString:@"tenglish://app/index.html"]];
        ProbeMockScriptMessage *msg = [[ProbeMockScriptMessage alloc] init];
        msg.frameInfo = frame;
        msg.webView = d.webView;
        msg.body = @{@"action": @"mcpReady"};
        [d userContentController:nil didReceiveScriptMessage:(WKScriptMessage *)msg];
        [d webView:d.webView didFinishNavigation:nil];
        [d userContentController:nil didReceiveScriptMessage:(WKScriptMessage *)msg];
        [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];

        NSInteger discoveredCount = 0;
        @synchronized (d.events) {
            for (NSDictionary *ev in d.events) {
                if ([ev[@"event"] isEqualToString:@"tenglish-vieneu-discovered"] &&
                    [ev[@"payload"][@"port"] integerValue] == ${pVoices}) {
                    discoveredCount++;
                }
            }
        }
        AssertTrue(discoveredCount == 1, "tenglish-vieneu-discovered must emit exactly once across mcpReady + didFinishNavigation");

        // Reload resets readiness & emitted port so fresh page shell receives discovery once on its mcpReady
        [d webView:d.webView didStartProvisionalNavigation:nil];
        AssertTrue(!d.mcpWebReady, "didStartProvisionalNavigation must reset mcpWebReady");
        [d userContentController:nil didReceiveScriptMessage:(WKScriptMessage *)msg];
        [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
        discoveredCount = 0;
        @synchronized (d.events) {
            for (NSDictionary *ev in d.events) {
                if ([ev[@"event"] isEqualToString:@"tenglish-vieneu-discovered"] &&
                    [ev[@"payload"][@"port"] integerValue] == ${pVoices}) {
                    discoveredCount++;
                }
            }
        }
        AssertTrue(discoveredCount == 2, "Reload followed by mcpReady must re-emit discovered port cleanly");

        printf("NATIVE_PROBE_V6_OK\\n");
    }
    return 0;
}
`,
        'utf8'
      );

      try {
        execFileSync(
          'clang++',
          [
            '-std=c++17',
            '-ObjC++',
            '-fobjc-arc',
            '-Wno-nonnull',
            '-framework',
            'Cocoa',
            '-framework',
            'WebKit',
            '-framework',
            'Speech',
            '-framework',
            'AVFoundation',
            source,
            '-o',
            binary,
          ],
          { stdio: 'pipe', timeout: 30_000 }
        );
        const out = await new Promise<string>((resolveOut, rejectOut) => {
          const child = spawn(binary);
          let buf = '';
          child.stdout.on('data', (d) => { buf += d.toString(); });
          child.stderr.on('data', (d) => { buf += d.toString(); });
          child.on('close', (code) => {
            if (code === 0) resolveOut(buf);
            else rejectOut(new Error(`Native probe harness exited ${code}: ${buf}`));
          });
          child.on('error', rejectOut);
        });
        expect(out).toContain('NATIVE_PROBE_V6_OK');
      } finally {
        rmSync(folder, { recursive: true, force: true });
        for (const s of hungSockets) s.destroy();
        for (const s of allServers) s.close();
      }
    },
    45_000
  );
});
