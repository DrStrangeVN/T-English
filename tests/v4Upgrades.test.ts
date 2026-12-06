import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  analyzeSentenceSyntax,
  analyzeUtteranceLocally,
  enrichVocabCardWithAI,
  fetchAvailableAiModels,
  generateTutorReply,
  GRAMMAR_RULES,
  normalizeConversationMessages,
  parseJsonSafe,
  testAIConnection,
} from '../src/core/ai/tutorService';
import { scheduleCard } from '../src/core/fsrs/fsrsEngine';
import { evaluateWriting, evaluateWritingWithAI } from '../src/core/ai/writingEvaluator';
import {
  clearSpeechCache,
  configureSpeechEngine,
  getSpeechCacheSize,
  pcm16ToWavBytes,
  prefetchVieneuAudio,
} from '../src/core/phonetics/speechIO';
import {
  applyStreakFreeze,
  createCleanStartState,
  createDefaultState,
  DEFAULT_TTS_CONFIG,
  getTodayIsoDate,
  hydrateState,
} from '../src/core/storage/db';
import { WRITING_PROMPTS } from '../src/data/writingPrompts';
import { PHRASAL_VERBS_VAULT } from '../src/data/phrasalVerbs';
// @ts-expect-error ESM JS MCP core module
import { executeTool, handleMcpRequest, MCP_PROMPTS, MCP_RESOURCES, MCP_TOOLS, readMcpState, readPendingMcpInbox, resolveDataDir, scheduleFsrsCard } from '../mcp-server/mcpCore.mjs';

describe('T-English v4.0 AI Engine, Lexicon Enrichment, Streak Shield & Prefetch', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearSpeechCache();
    configureSpeechEngine(DEFAULT_TTS_CONFIG);
  });

  it('safely parses plain JSON, markdown-fenced JSON, and rejects invalid text', () => {
    expect(parseJsonSafe('{"ok":true}')).toEqual({ ok: true });
    expect(parseJsonSafe('Here is your result:\n```json\n{"band":8.0}\n```')).toEqual({ band: 8.0 });
    expect(parseJsonSafe('not json at all')).toBeNull();
    expect(parseJsonSafe('')).toBeNull();
  });

  it('detects expanded Vietnamese-English interference patterns (24 rules) and rich syntax structures', () => {
    expect(GRAMMAR_RULES.length).toBeGreaterThanOrEqual(24);
    const res = analyzeUtteranceLocally(
      'Despite of many informations, I suggest to go home and explain me why you are interested about this.'
    );
    expect(res.corrected.toLowerCase()).toContain('despite many information');
    expect(res.corrected.toLowerCase()).toContain('suggest going');
    expect(res.corrected.toLowerCase()).toContain('explain to me');
    expect(res.corrected.toLowerCase()).toContain('interested in');

    const cond = analyzeSentenceSyntax('If caching is configured properly, latency is reduced in order to scale globally.');
    expect(cond.some((c) => c.role === 'Conditional Clause')).toBe(true);
    expect(cond.some((c) => c.role === 'Passive Voice Structure')).toBe(true);
    expect(cond.some((c) => c.role === 'Infinitive Purpose Clause')).toBe(true);

    // Multi-error + regex-spanning grammar rules highlight ALL error spans accurately
    expect(res.highlightedIssues.filter((h) => h.isError).length).toBeGreaterThanOrEqual(4);
    const spanned = analyzeUtteranceLocally('Although latency is low but throughput dropped.');
    expect(spanned.highlightedIssues.some((h) => h.isError && /although/i.test(h.text))).toBe(true);
  });

  it('normalizes AI-first roleplay history so Claude and Gemini always receive user-first alternating turns', async () => {
    const norm = normalizeConversationMessages([
      { role: 'assistant', content: 'Welcome! Tell me about your architecture.' },
      { role: 'user', content: 'First message' },
      { role: 'user', content: 'Follow-up message' },
    ]);
    expect(norm.leadingContext).toContain('Welcome! Tell me about your architecture.');
    expect(norm.messages).toEqual([{ role: 'user', content: 'First message\n\nFollow-up message' }]);

    const claudeFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          content: [{ text: JSON.stringify({ aiText: 'Great answer!', aiTextVi: 'Trả lời hay!', score: 90 }) }],
        }),
    });
    vi.stubGlobal('fetch', claudeFetch);

    const reply = await generateTutorReply({
      scenarioTitle: 'System Design',
      scenarioPrompt: 'Staff Engineer',
      userText: 'We partition by tenant ID.',
      history: [{ sender: 'ai', text: 'Hi, walk me through your sharding design.' }],
      memoryLedger: [],
      config: { provider: 'claude', apiKey: 'sk-ant-test', model: 'claude-3-5-sonnet-latest', ollamaUrl: '' },
    });
    expect(reply.source).toBe('live');
    const sentBody = JSON.parse(String((claudeFetch.mock.calls[0][1] as RequestInit).body));
    expect(sentBody.messages[0].role).toBe('user');
    expect(sentBody.system).toContain('walk me through your sharding design');
  });

  it('supports Claude and OpenAI-Compatible (agy-forge) providers for Tutor, Writing & Connection Test', async () => {
    const claudeFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          content: [
            {
              text: '```json\n{"aiText":"Great architecture insight!","aiTextVi":"Góc nhìn kiến trúc tuyệt vời!","corrected":"We leverage edge caching.","c1Upgrade":"We systematically leverage distributed edge caching.","explainVi":"Dùng leverage chuẩn C1.","score":92}\n```',
            },
          ],
        }),
    });
    vi.stubGlobal('fetch', claudeFetch);

    const claudeReply = await generateTutorReply({
      scenarioTitle: 'System Design',
      scenarioPrompt: 'Staff Engineer',
      userText: 'We use edge caching.',
      memoryLedger: [],
      config: {
        provider: 'claude',
        apiKey: 'sk-ant-test',
        model: 'claude-3-5-sonnet-latest',
        ollamaUrl: '',
      },
    });
    expect(claudeReply.source).toBe('live');
    expect(claudeReply.aiText).toContain('Great architecture insight');
    expect((claudeFetch.mock.calls[0][1] as RequestInit).headers).toMatchObject({
      'x-api-key': 'sk-ant-test',
      'anthropic-version': '2023-06-01',
    });

    const gatewayFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  overallBand: 8.0,
                  taskResponse: 8.0,
                  coherenceCohesion: 8.0,
                  lexicalResource: 8.0,
                  grammaticalRange: 8.0,
                  coachSummaryVi: 'Bố cục học thuật chặt chẽ.',
                  rewrittenBand85: 'Notwithstanding short-term costs, resilient design yields enduring dividends.',
                  inlineDiffs: [
                    {
                      originalSpan: 'good idea',
                      replacement: 'pragmatic initiative',
                      category: 'Lexical Upgrade',
                      reasonVi: 'Nâng cấp từ vựng C1.',
                    },
                  ],
                }),
              },
            },
          ],
        }),
    });
    vi.stubGlobal('fetch', gatewayFetch);

    const essayRes = await evaluateWritingWithAI(
      'Although this is a good idea, we should evaluate tradeoffs carefully. Furthermore, latency matters.',
      WRITING_PROMPTS[0],
      {
        provider: 'openai-compatible',
        apiKey: '',
        model: 'gpt-4o-mini',
        ollamaUrl: '',
        baseUrl: 'http://127.0.0.1:24180/v1',
      }
    );
    expect(essayRes.source).toBe('live');
    expect(essayRes.overallBand).toBe(8.0);
    expect(essayRes.rewrittenBand85).toContain('resilient design');
    expect(essayRes.inlineDiffs.some((d) => d.replacement === 'pragmatic initiative')).toBe(true);
    expect(String(gatewayFetch.mock.calls[0][0])).toBe('http://127.0.0.1:24180/v1/chat/completions');

    const builtinPing = await testAIConnection({
      provider: 'builtin',
      apiKey: '',
      model: '',
      ollamaUrl: '',
    });
    expect(builtinPing.ok).toBe(true);

    // Hydrate claude & openai-compatible safely
    const hydrated = hydrateState({
      settings: {
        ...createDefaultState().settings,
        aiConfig: {
          provider: 'claude',
          apiKey: '',
          model: 'claude-3-5-sonnet-latest',
          ollamaUrl: '',
          baseUrl: 'http://127.0.0.1:24180/v1',
        },
      },
    });
    expect(hydrated.settings.aiConfig.provider).toBe('claude');
  });

  it('auto-enriches flashcards offline from Core Lexicon and detects expanded writing diffs', async () => {
    const offline = await enrichVocabCardWithAI('island');
    expect(offline.ipa).toBe('/ˈaɪ.lənd/');
    expect(offline.source).toBe('lexicon');
    expect(offline.clozeSentence).toContain('{{island}}');

    const evalRes = evaluateWriting(
      'Despite of many informations and advices, we should make a research because it is very big and very bad.',
      WRITING_PROMPTS[0]
    );
    expect(evalRes.inlineDiffs.length).toBeGreaterThanOrEqual(5);
    expect(PHRASAL_VERBS_VAULT.length).toBeGreaterThanOrEqual(24);
  });

  it('protects streaks with applyStreakFreeze and deduplicates VieNeu audio prefetching', async () => {
    const now = new Date(2026, 4, 25, 10, 0).getTime();
    const twoDaysAgo = getTodayIsoDate(now - 2 * 86_400_000);
    const baseStats = {
      ...createDefaultState().stats,
      streakFreezesLeft: 2,
      dailyActivityLog: { [twoDaysAgo]: 3 },
      streakDays: 0,
    };

    const shielded = applyStreakFreeze(baseStats, now);
    expect(shielded.streakFreezesLeft).toBe(1);
    expect(shielded.streakDays).toBe(2); // yesterday filled + 2 days ago = 2-day streak restored
    // Calling twice for same missed day is idempotent
    expect(applyStreakFreeze(shielded, now).streakFreezesLeft).toBe(1);
    // Clean empty profile must NOT burn a freeze to invent a fake streak
    const cleanStats = createCleanStartState().stats;
    expect(applyStreakFreeze(cleanStats, now).streakFreezesLeft).toBe(cleanStats.streakFreezesLeft);
    expect(applyStreakFreeze(cleanStats, now).streakDays).toBe(0);

    // Prefetch deduplication
    const wav = pcm16ToWavBytes(new Uint8Array([0, 1, 2, 3]).buffer);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'audio/wav' },
      arrayBuffer: async () => wav.buffer,
    });
    vi.stubGlobal('fetch', fetchMock);
    configureSpeechEngine({
      ...DEFAULT_TTS_CONFIG,
      engine: 'hybrid',
      vieneuUrl: 'http://127.0.0.1:8766',
      useVieneuForVietnamese: true,
    });
    prefetchVieneuAudio('Xin chào từ vựng mới', 'vi-VN');
    prefetchVieneuAudio('Xin chào từ vựng mới', 'vi-VN'); // deduplicated while in-flight
    await new Promise((r) => setTimeout(r, 25));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getSpeechCacheSize()).toBe(1);
  });

  it('discovers live AI models across OpenAI-Compatible (agy-forge), Ollama, Gemini, Claude and handles errors cleanly', async () => {
    const gatewayFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () =>
        JSON.stringify({
          data: [
            { id: 'codex-gpt-6.1-terra' },
            { id: 'codex-gpt-6.2-sol' },
            { id: 'codex-gpt-6.1-terra' },
          ],
        }),
    });
    vi.stubGlobal('fetch', gatewayFetch);

    const gwRes = await fetchAvailableAiModels({
      provider: 'openai-compatible',
      apiKey: 'secret-token',
      model: 'gpt-4o-mini',
      ollamaUrl: '',
      baseUrl: 'http://127.0.0.1:24180/v1/chat/completions',
    });
    expect(gwRes.ok).toBe(true);
    expect(gwRes.models).toEqual(['codex-gpt-6.1-terra', 'codex-gpt-6.2-sol']);
    expect(String(gatewayFetch.mock.calls[0][0])).toBe('http://127.0.0.1:24180/v1/models');
    expect((gatewayFetch.mock.calls[0][1] as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer secret-token',
    });

    const ollamaFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () =>
        JSON.stringify({
          models: [{ name: 'llama3.2:latest' }, { model: 'qwen2.5:7b' }],
        }),
    });
    vi.stubGlobal('fetch', ollamaFetch);

    const ollamaRes = await fetchAvailableAiModels({
      provider: 'ollama',
      apiKey: '',
      model: 'llama3.2',
      ollamaUrl: 'http://127.0.0.1:11434/',
    });
    expect(ollamaRes.ok).toBe(true);
    expect(ollamaRes.models).toEqual(['llama3.2:latest', 'qwen2.5:7b']);
    expect(String(ollamaFetch.mock.calls[0][0])).toBe('http://127.0.0.1:11434/api/tags');

    const geminiFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () =>
        JSON.stringify({
          models: [
            { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
          ],
        }),
    });
    vi.stubGlobal('fetch', geminiFetch);

    const geminiRes = await fetchAvailableAiModels({
      provider: 'gemini',
      apiKey: 'AIza-test',
      model: 'gemini-2.0-flash',
      ollamaUrl: '',
    });
    expect(geminiRes.ok).toBe(true);
    expect(geminiRes.models).toEqual(['gemini-2.0-flash']);

    const missingKey = await fetchAvailableAiModels({
      provider: 'openai',
      apiKey: '',
      model: 'gpt-4o-mini',
      ollamaUrl: '',
    });
    expect(missingKey.ok).toBe(false);
    expect(missingKey.models).toEqual([]);

    const builtinRes = await fetchAvailableAiModels({
      provider: 'builtin',
      apiKey: '',
      model: '',
      ollamaUrl: '',
    });
    expect(builtinRes.ok).toBe(true);
    expect(builtinRes.models).toEqual([]);

    // Explicit empty baseUrl / ollamaUrl must fail cleanly without falling back to localhost
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const emptyBase = await fetchAvailableAiModels({
      provider: 'openai-compatible',
      apiKey: '',
      model: 'codex-gpt-6.1-terra',
      ollamaUrl: '',
      baseUrl: '',
    });
    expect(emptyBase.ok).toBe(false);
    const emptyOllama = await fetchAvailableAiModels({
      provider: 'ollama',
      apiKey: '',
      model: 'llama3.2',
      ollamaUrl: '',
    });
    expect(emptyOllama.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    // callAIJsonCompletion normalizes /models suffix on openai-compatible and /api/chat/ on ollama
    const normFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ choices: [{ message: { content: '{"status":"ok"}' } }] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ message: { content: '{"status":"ok"}' } }),
      });
    vi.stubGlobal('fetch', normFetch);
    const gwPing = await testAIConnection({
      provider: 'openai-compatible',
      apiKey: '',
      model: 'codex-gpt-6.1-terra',
      ollamaUrl: '',
      baseUrl: 'http://127.0.0.1:24180/v1/models',
    });
    expect(gwPing.ok).toBe(true);
    expect(String(normFetch.mock.calls[0][0])).toBe('http://127.0.0.1:24180/v1/chat/completions');

    const ollamaPing = await testAIConnection({
      provider: 'ollama',
      apiKey: '',
      model: 'llama3.2',
      ollamaUrl: ' http://127.0.0.1:11434/api/chat/// ',
    });
    expect(ollamaPing.ok).toBe(true);
    expect(String(normFetch.mock.calls[1][0])).toBe('http://127.0.0.1:11434/api/chat');
  });
});

describe('T-English v4.0 MCP Server (Core + Live Stdio JSON-RPC E2E)', () => {
  it('handles all 10 MCP tools, 4 resources, 3 prompts, duplicate guards, and corrupted state recovery', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tenglish-mcp-core-'));
    try {
      // Corrupted state file recovers cleanly
      writeFileSync(join(dir, 'mcp-state.json'), '{broken json', 'utf8');
      const dash0 = executeTool('get_learning_dashboard', {}, { dataDir: dir });
      expect(dash0.fsrs.total).toBe(0);

      expect(MCP_TOOLS).toHaveLength(16);
      expect(MCP_RESOURCES).toHaveLength(6);
      expect(MCP_PROMPTS).toHaveLength(4);

      // Add card + duplicate guard
      const added = executeTool(
        'add_flashcard',
        { word: 'ephemeral', meaningVi: 'ngắn ngủi, chóng tàn', cefr: 'C1', deck: 'MCP Test' },
        { dataDir: dir }
      );
      expect(added.added).toBe(true);
      expect(added.card.clozeSentence).toContain('{{ephemeral}}');

      const dup = executeTool(
        'add_flashcard',
        { word: 'Ephemeral', meaningVi: 'trùng lặp' },
        { dataDir: dir }
      );
      expect(dup.added).toBe(false);
      expect(dup.duplicate).toBe(true);

      // List due cards & review via FSRS v5
      const listed = executeTool('list_due_cards', { filter: 'due' }, { dataDir: dir });
      expect(listed.returned).toBe(1);

      const reviewed = executeTool('review_flashcard', { word: 'ephemeral', rating: 3 }, { dataDir: dir });
      expect(reviewed.reviewed).toBe(true);
      expect(reviewed.newState).toBe('review');
      expect(reviewed.scheduledDays).toBeGreaterThanOrEqual(1);

      // Trigger HUD, analyze text, grade writing, lookup roots, study plan, import article
      const hud = executeTool('trigger_vocab_hud', { word: 'ephemeral' }, { dataDir: dir });
      expect(hud.queued).toBe(true);

      const analysis = executeTool(
        'analyze_english_text',
        { text: 'I am agree we should discuss about this very important problem.' },
        { dataDir: dir }
      );
      expect(analysis.issues.length).toBeGreaterThanOrEqual(3);
      expect(analysis.c1Upgrade.toLowerCase()).toContain('paramount');

      const grade = executeTool(
        'grade_ielts_writing',
        { essay: 'Although technology accelerates learning, human consistency remains paramount. Furthermore, spaced repetition mitigates forgetting over time.' },
        { dataDir: dir }
      );
      expect(grade.overallBand).toBeGreaterThanOrEqual(4.5);

      const lookup = executeTool('lookup_collocations_and_roots', { query: 'mitigate * risk' }, { dataDir: dir });
      expect(lookup.collocations.length).toBeGreaterThanOrEqual(1);
      expect(lookup.wordRoots.length).toBeGreaterThanOrEqual(1);

      const plan = executeTool('generate_study_plan', { minutes: 30, focus: 'speaking' }, { dataDir: dir });
      expect(plan.blocks).toHaveLength(4);

      const imported = executeTool(
        'import_reading_article',
        { title: 'Edge Caching Notes', body: 'Edge caches reduce p99 latency. Consistent invalidation keeps data fresh.' },
        { dataDir: dir }
      );
      expect(imported.imported).toBe(true);
      expect(imported.sentenceCount).toBe(2);

      // Verify race-free per-command inbox directory queued all commands in exact order
      const inbox = readPendingMcpInbox(dir);
      expect(inbox.map((c: { type: string }) => c.type)).toEqual([
        'add_flashcard',
        'review_flashcard',
        'trigger_vocab_hud',
        'import_article',
      ]);

      // Verify strict input validation (reject invalid ratings, never poison outputs with NaN)
      expect(() => executeTool('review_flashcard', { word: 'ephemeral', rating: 99 }, { dataDir: dir })).toThrow();
      expect(() => executeTool('review_flashcard', { word: 'ephemeral', rating: 'invalid' }, { dataDir: dir })).toThrow();
      expect(() => executeTool('review_flashcard', { word: 'ephemeral', rating: 2.5 }, { dataDir: dir })).toThrow();

      const gradeNaN = executeTool(
        'grade_ielts_writing',
        { essay: 'Although technology accelerates learning, consistency matters greatly.', minWords: 'abc' },
        { dataDir: dir }
      );
      expect(Number.isFinite(gradeNaN.overallBand)).toBe(true);
      const planNaN = executeTool('generate_study_plan', { minutes: 'abc' }, { dataDir: dir });
      expect(planNaN.blocks.every((b: { minutes: number }) => Number.isFinite(b.minutes) && b.minutes > 0)).toBe(true);

      // Verify same-millisecond unique IDs and review stats update
      const sameMsA = executeTool('add_flashcard', { word: 'candor', meaningVi: 'sự thẳng thắn' }, { dataDir: dir, now: 9999 });
      const sameMsB = executeTool('add_flashcard', { word: 'nuance', meaningVi: 'sắc thái' }, { dataDir: dir, now: 9999 });
      expect(sameMsA.card.id).not.toBe(sameMsB.card.id);
      const dashAfterReview = executeTool('get_learning_dashboard', {}, { dataDir: dir });
      expect(dashAfterReview.xpTotal).toBeGreaterThanOrEqual(15);

      // Verify FSRS v5 short-term stability parity with fsrsEngine.ts on same-day learning reviews
      const learningCard = createDefaultState().cards[0];
      const nowTs = Date.now();
      const firstStepTs = scheduleCard({ ...learningCard, state: 'new', lastReview: null }, 1, nowTs);
      const tsSecond = scheduleCard(firstStepTs, 3, nowTs + 600_000);
      const mcpSecond = scheduleFsrsCard(firstStepTs, 3, nowTs + 600_000);
      expect(mcpSecond.stability).toBe(tsSecond.stability);
      expect(mcpSecond.scheduledDays).toBe(tsSecond.scheduledDays);

      // Verify JSON-RPC resource, template, prompt, version negotiation & generic notification handlers
      const init2025 = handleMcpRequest(
        { jsonrpc: '2.0', id: 9, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
        { dataDir: dir }
      );
      expect(init2025.result.protocolVersion).toBe('2025-03-26');

      const templates = handleMcpRequest(
        { jsonrpc: '2.0', id: 90, method: 'resources/templates/list' },
        { dataDir: dir }
      );
      expect(templates.result.resourceTemplates).toEqual([]);

      const resRead = handleMcpRequest(
        { jsonrpc: '2.0', id: 10, method: 'resources/read', params: { uri: 't-english://state/summary' } },
        { dataDir: dir }
      );
      expect(resRead.result.contents[0].mimeType).toBe('application/json');

      const promptGet = handleMcpRequest(
        { jsonrpc: '2.0', id: 11, method: 'prompts/get', params: { name: 'roleplay_from_weak_words' } },
        { dataDir: dir }
      );
      expect(promptGet.result.messages[0].content.text).toContain('roleplay');

      const toolErr = handleMcpRequest(
        { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'add_flashcard', arguments: { word: '' } } },
        { dataDir: dir }
      );
      expect(toolErr.result.isError).toBe(true);

      expect(handleMcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }, { dataDir: dir })).toBeNull();
      expect(handleMcpRequest({ jsonrpc: '2.0', method: '$/cancelRequest', params: { id: 1 } }, { dataDir: dir })).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs the live stdio MCP server subprocess and responds cleanly to JSON-RPC 2.0 frames', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tenglish-mcp-stdio-'));
    try {
      const serverPath = resolve('mcp-server/t-english-mcp.mjs');
      const input = [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'add_flashcard', arguments: { word: 'ubiquitous', meaningVi: 'có mặt khắp nơi' } } }),
        '{invalid-json',
      ].join('\n') + '\n';

      const run = spawnSync(process.execPath, [serverPath], {
        input,
        encoding: 'utf8',
        env: { ...process.env, T_ENGLISH_DATA_DIR: dir },
        timeout: 10_000,
      });

      expect(run.status).toBe(0);
      const lines = run.stdout.trim().split('\n').map((l) => JSON.parse(l));
      expect(lines).toHaveLength(4); // notification produces no response
      expect(lines[0].result.serverInfo.name).toBe('t-english-mcp');
      expect(lines[1].result.tools).toHaveLength(16);
      const toolPayload = JSON.parse(lines[2].result.content[0].text);
      expect(toolPayload.added).toBe(true);
      expect(lines[3].error.code).toBe(-32700);
      expect(readPendingMcpInbox(dir)).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves sandboxed HOME fallback via os.userInfo().homedir when primary mcp-state.json is absent', () => {
    const root = mkdtempSync(join(tmpdir(), 'tenglish-homedir-fallback-'));
    try {
      const sandboxHome = join(root, 'agy-home');
      const realHome = join(root, 'real-user');
      const sandboxDir = join(sandboxHome, 'Library', 'Application Support', 'T-English');
      const realDir = join(realHome, 'Library', 'Application Support', 'T-English');
      mkdirSync(realDir, { recursive: true });
      writeFileSync(join(realDir, 'mcp-state.json'), '{"cards":[]}', 'utf8');

      // Sandboxed HOME without mcp-state.json falls back to realHome's T-English directory
      expect(
        resolveDataDir(undefined, {
          env: {},
          homedir: () => sandboxHome,
          userInfo: () => ({ homedir: realHome }),
        })
      ).toBe(realDir);

      // Explicit override or T_ENGLISH_DATA_DIR always takes precedence (and whitespace-only values are ignored)
      expect(
        resolveDataDir(undefined, {
          env: { T_ENGLISH_DATA_DIR: '/custom/override' },
          homedir: () => sandboxHome,
          userInfo: () => ({ homedir: realHome }),
        })
      ).toBe('/custom/override');
      expect(
        resolveDataDir('   ', {
          env: { T_ENGLISH_DATA_DIR: '   ' },
          homedir: () => sandboxHome,
          userInfo: () => ({ homedir: realHome }),
        })
      ).toBe(realDir);
      expect(resolveDataDir('/explicit/dir', { env: {} })).toBe('/explicit/dir');

      // Once primary sandbox has its own mcp-state.json, primary takes precedence
      mkdirSync(sandboxDir, { recursive: true });
      writeFileSync(join(sandboxDir, 'mcp-state.json'), '{"cards":[]}', 'utf8');
      expect(
        resolveDataDir(undefined, {
          env: {},
          homedir: () => sandboxHome,
          userInfo: () => ({ homedir: realHome }),
        })
      ).toBe(sandboxDir);

      // Gracefully handles userInfo() throwing
      const emptyHome = join(root, 'isolated');
      expect(
        resolveDataDir(undefined, {
          env: {},
          homedir: () => emptyHome,
          userInfo: () => {
            throw new Error('no passwd entry');
          },
        })
      ).toBe(join(emptyHome, 'Library', 'Application Support', 'T-English'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('prevents concurrent offline mcp-state.json clobbering across parallel MCP processes and cleans stale locks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tenglish-mcp-lock-'));
    try {
      const serverPath = resolve('mcp-server/t-english-mcp.mjs');
      const lockPath = join(dir, 'mcp-state.lock');

      // 1. Stale lock recovery (>15s old)
      writeFileSync(lockPath, JSON.stringify({ pid: 999999, token: 'stale', createdAt: 1 }), 'utf8');
      const staleTime = new Date(Date.now() - 60_000);
      utimesSync(lockPath, staleTime, staleTime);

      const recovered = executeTool(
        'add_flashcard',
        { word: 'resilience', meaningVi: 'khả năng phục hồi' },
        { dataDir: dir }
      );
      expect(recovered.added).toBe(true);
      expect(existsSync(lockPath)).toBe(false);

      // 2. Concurrent offline writes from 8 parallel stdio MCP server subprocesses contending on a STALE lock simultaneously
      writeFileSync(lockPath, JSON.stringify({ pid: 999998, token: 'stale-race', createdAt: 1 }), 'utf8');
      utimesSync(lockPath, staleTime, staleTime);

      const count = 8;
      const runChild = (idx: number) =>
        new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveChild, rejectChild) => {
          const child = spawn(process.execPath, [serverPath], {
            env: { ...process.env, T_ENGLISH_DATA_DIR: dir },
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          let stdout = '';
          let stderr = '';
          child.stdout.on('data', (chunk) => {
            stdout += String(chunk);
          });
          child.stderr.on('data', (chunk) => {
            stderr += String(chunk);
          });
          child.on('error', rejectChild);
          child.on('close', (code) => resolveChild({ code, stdout, stderr }));
          const req = JSON.stringify({
            jsonrpc: '2.0',
            id: idx + 1,
            method: 'tools/call',
            params: {
              name: 'add_flashcard',
              arguments: {
                word: `parallelword${idx}`,
                meaningVi: `nghĩa song song ${idx}`,
              },
            },
          });
          child.stdin.end(`${req}\n`);
        });

      const results = await Promise.all(Array.from({ length: count }, (_, i) => runChild(i)));
      for (const r of results) {
        expect(r.code).toBe(0);
        const parsed = JSON.parse(r.stdout.trim());
        expect(parsed.result?.isError).not.toBe(true);
        const payload = JSON.parse(parsed.result.content[0].text);
        expect(payload.added).toBe(true);
      }

      const finalState = readMcpState(dir);
      const words = new Set(finalState.cards.map((c: { word: string }) => c.word));
      expect(words.has('resilience')).toBe(true);
      for (let i = 0; i < count; i += 1) {
        expect(words.has(`parallelword${i}`)).toBe(true);
      }
      expect(finalState.cards).toHaveLength(count + 1);
      expect(readPendingMcpInbox(dir)).toHaveLength(count + 1);
      expect(existsSync(lockPath)).toBe(false);
      expect(existsSync(`${lockPath}.reap`)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});

describe('macOS native host v4.0 regression harness (MCP bridge, Claude/OpenRouter allowlist & Edit menu)', () => {
  it.skipIf(process.platform !== 'darwin')('verifies Claude allowlist, native Edit menu, syncMcpState, status check and inbox drain', () => {
    const folder = mkdtempSync(join(tmpdir(), 'tenglish-native-v4-'));
    const dataDir = join(folder, 'mcp-data');
    const source = join(folder, 'host-v4-tests.mm');
    const binary = join(folder, 'host-v4-tests');
    const hostPath = resolve('macos-host/TEnglishApp.mm');

    writeFileSync(source, `
#define main TEnglishProductionMain
#import "${hostPath}"
#undef main
@interface V4Delegate : TEnglishAppDelegate
@property (nonatomic, strong) NSMutableArray *events;
@end
@implementation V4Delegate
- (instancetype)init { self = [super init]; _events = [NSMutableArray array]; return self; }
- (void)dispatchEventName:(NSString *)name payload:(NSDictionary *)payload toWebView:(WKWebView *)view {
    [self.events addObject:@{@"name": name, @"payload": payload}];
}
@end
static void check(BOOL cond, const char *msg) {
    if (!cond) { fprintf(stderr, "%s\\n", msg); exit(1); }
}
static void pumpUntil(BOOL (^pred)(void)) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:3.0];
    while (!pred() && deadline.timeIntervalSinceNow > 0) {
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    }
}
int main() {
  @autoreleasepool {
    check(IsAllowedNativeURL([NSURL URLWithString:@"https://api.anthropic.com/v1/messages"]), "Anthropic rejected");
    check(IsAllowedNativeURL([NSURL URLWithString:@"https://openrouter.ai/api/v1/chat/completions"]), "OpenRouter rejected");
    check(IsAllowedNativeURL([NSURL URLWithString:@"https://api.deepseek.com/v1/chat/completions"]), "DeepSeek rejected");
    check(IsAllowedNativeURL([NSURL URLWithString:@"https://api.groq.com/openai/v1/models"]), "Groq rejected");
    check(!IsAllowedNativeURL([NSURL URLWithString:@"https://api.anthropic.com.evil.test"]), "Spoofed Anthropic accepted");
    check(!IsAllowedNativeURL([NSURL URLWithString:@"https://api.deepseek.com.evil.test"]), "Spoofed DeepSeek accepted");
    check(!IsAllowedNativeURL([NSURL URLWithString:@"https://api.groq.com.evil.test"]), "Spoofed Groq accepted");

    [NSApplication sharedApplication];
    V4Delegate *d = [V4Delegate new];
    [d setupMainMenu];
    NSMenu *main = [NSApp mainMenu];
    check(main != nil && main.numberOfItems == 3, "Main menu missing App/Edit/Window");
    NSMenu *editMenu = [main itemAtIndex:1].submenu;
    check(editMenu != nil && [editMenu itemWithTitle:@"Paste"] != nil && [editMenu itemWithTitle:@"Copy"] != nil, "Edit menu missing Copy/Paste");

    [d handleSyncMcpState:@{@"content": @"{\\"cards\\":[{\\"word\\":\\"resilient\\"}]}"}];
    [d handleGetMcpBridgeStatus:@{@"requestId": @"req-1"} fromWebView:nil];
    pumpUntil(^BOOL{ return d.events.count >= 1; });
    check(d.events.count == 1, "Status event missing");
    NSDictionary *st = d.events[0][@"payload"];
    check([st[@"stateExists"] boolValue] && [st[@"stateBytes"] unsignedLongLongValue] > 10, "mcp-state.json not written");
    check([st[@"mcpServerPath"] length] > 0, "mcpServerPath missing");
    check([st[@"dataDir"] length] > 0 && [st[@"statePath"] hasPrefix:st[@"dataDir"]], "dataDir missing or mismatched");

    // 1. Test race-free per-command directory queue (multiple concurrent files + ignoring .tmp)
    NSString *inboxDir = st[@"inboxDir"];
    NSFileManager *fm = [NSFileManager defaultManager];
    [fm createDirectoryAtPath:inboxDir withIntermediateDirectories:YES attributes:nil error:nil];
    [@"{\\"type\\":\\"add_flashcard\\",\\"payload\\":{\\"word\\":\\"pragmatic\\"}}" writeToFile:[inboxDir stringByAppendingPathComponent:@"0001-a.json"] atomically:YES encoding:NSUTF8StringEncoding error:nil];
    [@"{\\"type\\":\\"trigger_vocab_hud\\",\\"payload\\":{\\"word\\":\\"pragmatic\\",\\"style\\":\\"flash\\"}}" writeToFile:[inboxDir stringByAppendingPathComponent:@"0002-b.json"] atomically:YES encoding:NSUTF8StringEncoding error:nil];
    [@"{\\"incomplete\\":" writeToFile:[inboxDir stringByAppendingPathComponent:@"0003-inflight.json.tmp"] atomically:YES encoding:NSUTF8StringEncoding error:nil];

    // 2. Test cold-start mcpReady gating: commands must stay intact while webView != nil && !mcpWebReady
    d.webView = (WKWebView *)[NSObject new];
    d.mcpWebReady = NO;
    [d pollMcpInbox];
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
    check(d.events.count == 1, "pollMcpInbox drained before mcpReady");
    check([fm fileExistsAtPath:[inboxDir stringByAppendingPathComponent:@"0001-a.json"]], "Queued command deleted before mcpReady");

    // Signal mcpReady -> drains both .json commands in order and leaves .tmp untouched
    d.mcpWebReady = YES;
    [d pollMcpInbox];
    pumpUntil(^BOOL{ return d.events.count >= 3; });
    check(d.events.count == 3, "Directory queue commands not dispatched");
    check([d.events[1][@"payload"][@"type"] isEqualToString:@"add_flashcard"], "First dir cmd mismatch");
    check([d.events[2][@"payload"][@"type"] isEqualToString:@"trigger_vocab_hud"], "Second dir cmd mismatch");
    check(![fm fileExistsAtPath:[inboxDir stringByAppendingPathComponent:@"0001-a.json"]], "Command file 1 not deleted");
    check(![fm fileExistsAtPath:[inboxDir stringByAppendingPathComponent:@"0002-b.json"]], "Command file 2 not deleted");
    check([fm fileExistsAtPath:[inboxDir stringByAppendingPathComponent:@"0003-inflight.json.tmp"]], "In-flight .tmp file should not be touched");

    // 3. Test legacy mcp-inbox.json fallback compatibility
    NSString *inboxPath = st[@"inboxPath"];
    [@"[{\\"type\\":\\"add_flashcard\\",\\"payload\\":{\\"word\\":\\"legacy\\"}}]" writeToFile:inboxPath atomically:YES encoding:NSUTF8StringEncoding error:nil];
    [d pollMcpInbox];
    pumpUntil(^BOOL{ return d.events.count >= 4; });
    check(d.events.count == 4 && [d.events[3][@"payload"][@"type"] isEqualToString:@"add_flashcard"], "Legacy inbox command not dispatched");
    NSString *drained = [NSString stringWithContentsOfFile:inboxPath encoding:NSUTF8StringEncoding error:nil];
    check([drained isEqualToString:@"[]"], "Legacy inbox not drained atomically");
    puts("v4 native host harness passed");
  }
  return 0;
}
`);

    try {
      execFileSync(
        'clang++',
        ['-std=c++17', '-ObjC++', '-fobjc-arc', '-Wno-nonnull', '-framework', 'Cocoa', '-framework', 'WebKit', '-framework', 'Speech', '-framework', 'AVFoundation', source, '-o', binary],
        { timeout: 20_000 }
      );
      const out = execFileSync(binary, {
        encoding: 'utf8',
        env: { ...process.env, T_ENGLISH_DATA_DIR: dataDir },
        timeout: 15_000,
      });
      expect(out).toContain('v4 native host harness passed');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 40_000);
});
