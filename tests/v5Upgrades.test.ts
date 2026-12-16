import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  computeTrueRetention,
  exportCardsToAnkiCsv,
  forecastWorkload,
  isCardQueueEligible,
  isLeechCard,
  type FsrsCard,
  type ReviewLogEntry,
} from '../src/core/fsrs/fsrsEngine';
import { parseAnkiCsvOrTsv, stripHtmlSafely } from '../src/core/fsrs/ankiImport';
import { pickNextNotificationCard } from '../src/core/fsrs/vocabNotifier';
import { evaluatePronunciation, wordToIpa } from '../src/core/phonetics/ipaScorer';
import { analyzeSpokenProsody } from '../src/core/phonetics/speechMetrics';
import { isAllowedExternalUrl } from '../src/core/phonetics/speechIO';
import {
  computeArticleComprehension,
  extractUnmarkedNewWords,
  getWordFamiliarity,
} from '../src/core/reader/familiarity';
import { isSubtitleContent, parseSubtitleText } from '../src/core/reader/subtitleParser';
import { evaluateWriting } from '../src/core/ai/writingEvaluator';
import {
  GRAMMAR_RULES,
  generateTutorReply,
  rescueVietnamesePhrase,
} from '../src/core/ai/tutorService';
import { alignDictationWords } from '../src/components/modules/QwertyDictation';
import {
  DEFAULT_VOCAB_NOTIFICATION_CONFIG,
  createDefaultState,
  exportStateBackup,
  importStateBackup,
  loadState,
  saveState,
  hydrateState,
} from '../src/core/storage/db';
import { WRITING_PROMPTS } from '../src/data/writingPrompts';
import { ROLEPLAY_SCENARIOS } from '../src/data/roleplayScenarios';
import { PATTERN_DRILLS } from '../src/data/patternDrills';
import { CURRICULUM_UNITS } from '../src/data/curriculumData';

import {
  MCP_PROMPTS,
  MCP_RESOURCES,
  MCP_TOOLS,
  executeTool,
  handleMcpRequest,
  readMcpState,
  readPendingMcpInbox,
  // @ts-expect-error ESM core module tested directly in Node runtime
} from '../mcp-server/mcpCore.mjs';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('T-English v5.0 Core Engines (Prosody, Anki FSRS, LingQ Familiarity, Subtitles, Style X-Ray, LCS)', () => {
  it('analyzes 5-pillar spoken prosody (pace bands, fillers, pause ratio, ending drops, collocations, 4-band IELTS)', () => {
    const empty = analyzeSpokenProsody({ transcript: '   ', durationSec: 15 });
    expect(empty.wordCount).toBe(0);
    expect(empty.ieltsBreakdown.overall).toBe(0);

    // Optimal pace (~135 WPM): 45 words in 20s -> 135 WPM
    const optimalText =
      'From my perspective, distributed systems require resilient design to mitigate risk and iron out performance bottlenecks. Although latency can spike unexpectedly, engineers should strike a balance between scalability and simplicity. For instance, caching frequently requested data helps teams boil down to practical tradeoffs cleanly.';
    const opt = analyzeSpokenProsody({
      transcript: optimalText,
      durationSec: 20,
      pauseRatio: 0.14,
      pitchSamples: [110, 145, 165, 125, 170],
    });
    expect(opt.paceBand).toBe('optimal');
    expect(opt.pauseRatioPct).toBe(14);
    expect(opt.fillerCount).toBe(0);
    expect(opt.naturalnessHits.length).toBeGreaterThanOrEqual(3);
    expect(opt.ieltsBreakdown.overall).toBeGreaterThanOrEqual(6.5);
    expect(opt.ieltsBreakdown.fluency).toBeGreaterThanOrEqual(6.5);

    // Slow pace with fillers & dropped endings (target vs spoken)
    const messy = analyzeSpokenProsody({
      targetText: 'Yesterday we developed three resilient systems and worked across teams.',
      transcript: 'Um yesterday we develop uh three resilient system you know and basically work across team.',
      durationSec: 30,
      pauseRatio: 0.42,
    });
    expect(messy.paceBand).toBe('slow');
    expect(messy.fillerCount).toBeGreaterThanOrEqual(4);
    expect(messy.fillerRatePerMin).toBeGreaterThanOrEqual(8);
    expect(messy.pauseRatioPct).toBe(42);
    expect(messy.droppedEndings.some((d) => d.target === 'developed' && d.missingEnding === '-ed')).toBe(true);
    expect(messy.droppedEndings.some((d) => d.target === 'systems' && d.missingEnding === '-s')).toBe(true);
    expect(messy.ieltsBreakdown.overall).toBeLessThan(opt.ieltsBreakdown.overall);

    // Fast pace (>165 WPM) + free-speech plural/past ending drop heuristic
    const fastFree = analyzeSpokenProsody({
      transcript:
        'Yesterday I work on many project and several feature while we talk about ten plan across various team in our office quickly right now today.',
      durationSec: 6,
    });
    expect(fastFree.paceBand).toBe('fast');
    expect(fastFree.droppedEndings.some((d) => d.spoken === 'project' && d.missingEnding === '-s')).toBe(true);
    expect(fastFree.droppedEndings.some((d) => d.spoken === 'work' && d.missingEnding === '-ed')).toBe(true);
  });

  it('generates stress-aware pitch contours, question rise, irregular IPA, and droppedEndings in ipaScorer', () => {
    expect(wordToIpa('island')).toBe('ˈaɪ.lənd');
    expect(wordToIpa('queue')).toBe('kjuː');
    expect(wordToIpa('subtle')).toBe('ˈsʌt.əl');

    const statement = evaluatePronunciation(
      'Engineers developed resilient systems.',
      'Engineers develop resilient system.'
    );
    const question = evaluatePronunciation(
      'Can engineers develop resilient systems?',
      'Can engineers develop resilient systems?'
    );
    expect(statement.pitchNative.length).toBe(24);
    expect(statement.droppedEndings.length).toBeGreaterThanOrEqual(2);
    // Question contour rises at the end relative to statement falling tail
    const qTail = question.pitchNative[question.pitchNative.length - 1];
    const sTail = statement.pitchNative[statement.pitchNative.length - 1];
    expect(qTail).toBeGreaterThan(sTail);
  });

  it('enforces isCardQueueEligible (suspend/bury), leech detection, and True Retention analytics', () => {
    const state = createDefaultState();
    const now = Date.now();
    const normalCard: FsrsCard = { ...state.cards[0], id: 'c-normal', due: now - 1000, lapses: 1 };
    const suspendedCard: FsrsCard = { ...state.cards[1], id: 'c-susp', due: now - 1000, suspended: true };
    const buriedCard: FsrsCard = { ...state.cards[2], id: 'c-bury', due: now - 1000, buriedUntil: now + 3_600_000 };
    const unburiedCard: FsrsCard = { ...state.cards[3], id: 'c-unbury', due: now - 1000, buriedUntil: now - 1000 };
    const leechCard: FsrsCard = { ...state.cards[4], id: 'c-leech', lapses: 6 };

    expect(isCardQueueEligible(normalCard, now)).toBe(true);
    expect(isCardQueueEligible(suspendedCard, now)).toBe(false);
    expect(isCardQueueEligible(buriedCard, now)).toBe(false);
    expect(isCardQueueEligible(unburiedCard, now)).toBe(true);
    expect(isLeechCard(leechCard)).toBe(true);
    expect(isLeechCard(normalCard)).toBe(false);

    // Forecast & notifier respect queue eligibility
    const forecast = forecastWorkload([suspendedCard, buriedCard], 7, now);
    expect(forecast[0].dueCount).toBe(0);
    const notifCfg = { ...DEFAULT_VOCAB_NOTIFICATION_CONFIG, source: 'due' as const };
    expect(pickNextNotificationCard([suspendedCard, buriedCard], notifCfg, [], now)).toBeNull();
    expect(pickNextNotificationCard([suspendedCard, buriedCard, unburiedCard], notifCfg, [], now)?.id).toBe('c-unbury');

    // True Retention (Young S<21 vs Mature S>=21, 30d window, Hard!=Again tip)
    const emptyRet = computeTrueRetention([], state.cards, 0.9, 30, now);
    expect(emptyRet.sampleCount).toBe(0);
    expect(emptyRet.overallRetentionPct).toBeNull();

    const history: ReviewLogEntry[] = [
      // Young review-stage reviews (2 pass, 1 fail -> 66.7%) + 1 learning-stage Hard
      { id: 'r1', cardId: 'c1', reviewedAt: now - 1000, rating: 3, stateBefore: 'learning', stabilityBefore: 5 },
      { id: 'r2', cardId: 'c1', reviewedAt: now - 2000, rating: 2, stateBefore: 'review', stabilityBefore: 10 },
      { id: 'r3', cardId: 'c1', reviewedAt: now - 3000, rating: 2, stateBefore: 'review', stabilityBefore: 12 },
      { id: 'r4', cardId: 'c1', reviewedAt: now - 4000, rating: 1, stateBefore: 'review', stabilityBefore: 8 },
      // Mature review-stage reviews (2 pass -> 100%, with heavy Hard usage)
      { id: 'r5', cardId: 'c2', reviewedAt: now - 5000, rating: 2, stateBefore: 'review', stabilityBefore: 30 },
      { id: 'r6', cardId: 'c2', reviewedAt: now - 6000, rating: 4, stateBefore: 'review', stabilityBefore: 40 },
      // Outside 30-day window (ignored)
      { id: 'r-old', cardId: 'c2', reviewedAt: now - 45 * 86_400_000, rating: 1, stateBefore: 'review', stabilityBefore: 30 },
    ];
    const report = computeTrueRetention(history, [normalCard, leechCard], 0.9, 30, now);
    expect(report.sampleCount).toBe(5);
    expect(report.youngCount).toBe(3);
    expect(report.youngRetentionPct).toBe(66.7);
    expect(report.matureCount).toBe(2);
    expect(report.matureRetentionPct).toBe(100);
    expect(report.overallRetentionPct).toBe(80);
    expect(report.showHardNotAgainTip).toBe(true); // 3/6 = 50% Hard
    expect(report.leechCount).toBe(1);
  });

  it('parses T-English CSV round-trips and generic Anki TSV/CSV safely without DOM/innerHTML', () => {
    const state = createDefaultState();
    const exported = exportCardsToAnkiCsv(state.cards.slice(0, 3));
    const roundTrip = parseAnkiCsvOrTsv(exported);
    expect(roundTrip.format).toBe('t-english-csv');
    expect(roundTrip.cards).toHaveLength(3);
    expect(roundTrip.cards[0].word).toBe(state.cards[0].word);
    expect(roundTrip.cards[0].ipa).toBe(state.cards[0].ipa);

    // Generic Anki TSV with headers, HTML tags, quoted commas/newlines, and duplicates
    const ankiTsv = [
      '#separator:tab',
      '#html:true',
      '<b>ephemeral</b>\tngắn ngủi, <i>chóng tàn</i><br>tạm thời\t"Social trends are often ephemeral,\nlasting only weeks."\t/ɪˈfem.ər.əl/',
      'ephemeral\tduplicate row ignored\tignored',
      'island\thòn đảo',
      '\tmissing word row skipped',
    ].join('\n');
    const parsed = parseAnkiCsvOrTsv(ankiTsv, 'My Anki Deck');
    expect(parsed.format).toBe('anki-tsv');
    expect(parsed.cards).toHaveLength(2);
    expect(parsed.skippedRows).toBe(2);
    expect(parsed.cards[0].word).toBe('ephemeral');
    expect(parsed.cards[0].meaningVi).toBe('ngắn ngủi, chóng tàn tạm thời');
    expect(parsed.cards[0].ipa).toBe('/ɪˈfem.ər.əl/');
    expect(parsed.cards[0].clozeSentence).toContain('{{ephemeral}}');
    expect(parsed.cards[1].word).toBe('island');
    expect(parsed.cards[1].ipa).toBe('/ˈaɪ.lənd/');
    expect(stripHtmlSafely('<script>x</script><div>Hello &amp; <b>world</b></div>')).toBe('x Hello & world');
    expect(parseAnkiCsvOrTsv('').cards).toHaveLength(0);

    // Only strip `#` comment lines at the top of the file; preserve `#`-prefixed lines inside quoted multiline card content
    const hashInsideMultiline = [
      '#separator:comma',
      '#html:true',
      'word,ipa,meaning_vi,cloze',
      '"meticulous","/məˈtɪk.jə.ləs/","tỉ mỉ\n#2 detail\n#separator:tab","She is meticulous about\n#1 quality checks."',
      '"pragmatic","/præɡˈmæt.ɪk/","thực tế","A pragmatic solution."',
    ].join('\n');
    const parsedHash = parseAnkiCsvOrTsv(hashInsideMultiline, 'Hash Deck');
    expect(parsedHash.format).toBe('t-english-csv');
    expect(parsedHash.cards).toHaveLength(2);
    expect(parsedHash.cards[0].word).toBe('meticulous');
    expect(parsedHash.cards[0].meaningVi).toContain('#2 detail');
    expect(parsedHash.cards[0].meaningVi).toContain('#separator:tab');
    expect(parsedHash.cards[0].clozeSentence).toContain('#1 quality checks.');
    expect(parsedHash.cards[1].word).toBe('pragmatic');
    // Headerless TSV with quoted multiline `#` line right on row 1
    const headerlessHashTsv = 'resilient\t"Line 1\n#2 detail"';
    const parsedHeaderless = parseAnkiCsvOrTsv(headerlessHashTsv);
    expect(parsedHeaderless.cards).toHaveLength(1);
    expect(parsedHeaderless.cards[0].meaningVi).toBe('Line 1 #2 detail');
    // Leading delimiter (empty first column) on row 1 must be skipped, not trimmed into a bogus word
    const leadingTabRow = parseAnkiCsvOrTsv('\tignored-empty-word\nresilient\tkiên cường');
    expect(leadingTabRow.cards).toHaveLength(1);
    expect(leadingTabRow.cards[0].word).toBe('resilient');
    expect(leadingTabRow.skippedRows).toBe(1);
    expect(parseAnkiCsvOrTsv('#separator:comma\n#html:true\n').cards).toHaveLength(0);
  });

  it('resolves unified LingQ word familiarity, article comprehension %, and real SRT/WebVTT subtitles', () => {
    const masteredCard: FsrsCard = {
      ...createDefaultState().cards[0],
      word: 'resilient',
      state: 'review',
      stability: 14,
    };
    const explicit: Record<string, 1 | 2 | 3 | 4 | 5> = {
      resilient: 2, // explicit overrides mastered card
      mitigate: 4,
    };
    expect(getWordFamiliarity('resilient', explicit, [masteredCard])).toBe(2);
    expect(getWordFamiliarity('resilient', {}, [masteredCard])).toBe(5);
    expect(getWordFamiliarity('the', {}, [])).toBe(5); // foundational stopword
    expect(getWordFamiliarity('ephemeral', {}, [])).toBe(1); // new content word

    const article = 'The resilient system can mitigate ephemeral bottlenecks quickly.';
    const stats = computeArticleComprehension(article, explicit, [masteredCard]);
    expect(stats.totalUniqueWords).toBeGreaterThanOrEqual(7);
    expect(stats.knownCount + stats.learningCount + stats.newCount).toBe(stats.totalUniqueWords);
    const unmarked = extractUnmarkedNewWords(article, explicit, [masteredCard]);
    expect(unmarked).toContain('ephemeral');
    expect(unmarked).not.toContain('resilient');
    expect(unmarked).not.toContain('the');

    // SRT parsing
    const srt = `1\n00:00:01,250 --> 00:00:04,500\n<i>Resilient</i> systems\nhandle spikes.\n\n2\n00:01:05,000 --> 00:01:09,200\n{\\an8}We mitigate risk cleanly.`;
    expect(isSubtitleContent(srt)).toBe(true);
    const srtCues = parseSubtitleText(srt);
    expect(srtCues).toHaveLength(2);
    expect(srtCues[0]).toMatchObject({ startMs: 1250, endMs: 4500, timestamp: '00:01', text: 'Resilient systems handle spikes.' });
    expect(srtCues[1]).toMatchObject({ startMs: 65000, timestamp: '01:05', text: 'We mitigate risk cleanly.' });

    // WebVTT parsing (skips WEBVTT, NOTE, STYLE blocks)
    const vtt = `WEBVTT\n\nNOTE translator comment\n\nSTYLE\n::cue { color: white; }\n\n00:02.500 --> 00:05.000\n<v Speaker>Hello &amp; welcome.</v>`;
    const vttCues = parseSubtitleText(vtt);
    expect(vttCues).toHaveLength(1);
    expect(vttCues[0]).toMatchObject({ startMs: 2500, endMs: 5000, text: 'Hello & welcome.' });
    expect(parseSubtitleText('plain paragraph without timestamps')).toEqual([]);
  });

  it('runs Writing Style X-Ray across 4 tones, 40 Grammar Rules, Bilingual Rescue, LCS Dictation, and URL guard', async () => {
    const essay =
      'In order to mitigate latency, the cache was redesigned by our team. Due to the fact that traffic spiked, we deployed resilient edge nodes. It is very important to note that tradeoffs were carefully evaluated.';
    const bizEval = evaluateWriting(essay, WRITING_PROMPTS[0], 'business-email');
    const acadEval = evaluateWriting(essay, WRITING_PROMPTS[0], 'ielts-academic');
    expect(bizEval.styleDiagnostics.tone).toBe('business-email');
    expect(acadEval.styleDiagnostics.tone).toBe('ielts-academic');
    expect(bizEval.styleDiagnostics.passiveVoicePct).toBeGreaterThan(0);
    expect(bizEval.styleDiagnostics.fleschKincaidGrade).toBeGreaterThan(0);
    expect(bizEval.styleDiagnostics.wordinessFlags.length).toBeGreaterThanOrEqual(2); // "in order to", "due to the fact that"
    expect(bizEval.styleDiagnostics.cefrProfile.c1c2Pct).toBeGreaterThan(0);

    // 40 grammar rules + 12 Pattern Drills + 10 Curriculum Units
    expect(GRAMMAR_RULES.length).toBeGreaterThanOrEqual(40);
    expect(PATTERN_DRILLS.length).toBe(12);
    expect(PATTERN_DRILLS.every((d) => d.steps.length === 3)).toBe(true);
    expect(CURRICULUM_UNITS.length).toBe(10);

    // Scenario-aware offline AI Tutor reply uses targetVocab & missions
    const scenario = ROLEPLAY_SCENARIOS[0];
    const reply = await generateTutorReply({
      scenarioTitle: scenario.title,
      scenarioPrompt: `${scenario.roleAi} interviewing ${scenario.roleUser}`,
      userText: 'We reduced latency by adding Redis caching.',
      history: [{ sender: 'ai', text: scenario.openingLine }],
      memoryLedger: [],
      config: { provider: 'builtin', apiKey: '', model: '', ollamaUrl: '' },
      scenarioMissions: scenario.missions,
      targetVocab: scenario.targetVocab,
    });
    expect(reply.source).toBe('fallback');
    expect(reply.aiText.length).toBeGreaterThan(20);
    expect(
      scenario.targetVocab.some((v) => reply.aiText.toLowerCase().includes(v.toLowerCase())) ||
        reply.aiText.toLowerCase().includes(scenario.missions[0].checkKeywords[0])
    ).toBe(true);

    // Bilingual Rescue offline phrasebook + live AI fallback
    const offlineRescue = await rescueVietnamesePhrase('theo quan điểm của tôi');
    expect(offlineRescue.source).toBe('phrasebook');
    expect(offlineRescue.casual.length).toBeGreaterThan(5);
    expect(offlineRescue.c1.toLowerCase()).toContain('perspective');

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    casual: "Let's get on the same page about priorities.",
                    c1: 'Let us align on strategic priorities before proceeding.',
                    tipVi: 'Dùng tự nhiên trong họp team kỹ thuật.',
                    keyPhrase: 'align on priorities',
                  }),
                },
              },
            ],
          }),
      })
    );
    const liveRescue = await rescueVietnamesePhrase('hãy thống nhất ưu tiên nhé', 'Tech Sync', {
      provider: 'openai',
      apiKey: 'sk-test',
      model: 'gpt-4o-mini',
      ollamaUrl: '',
    });
    expect(liveRescue.source).toBe('live');
    expect(liveRescue.c1).toContain('align on strategic priorities');
    expect(liveRescue.keyPhrase).toBe('align on priorities');

    // DP/LCS dictation alignment prevents cascade failure when 1 word is dropped or inserted
    const dropped = alignDictationWords(
      'Resilient distributed systems gracefully mitigate unexpected traffic spikes',
      'Resilient systems gracefully mitigate unexpected traffic spikes'
    );
    expect(dropped.matchPct).toBe(88); // 7/8 words match (naive index diff would drop to 13%)
    expect(dropped.wordComparison.filter((w) => w.match)).toHaveLength(7);

    const extra = alignDictationWords(
      'We mitigate latency with edge caching',
      'We really quickly mitigate latency with edge caching'
    );
    expect(extra.matchPct).toBe(100);

    // External URL strict allowlist
    expect(isAllowedExternalUrl('https://youglish.com/pronounce/resilient/english')).toBe(true);
    expect(isAllowedExternalUrl('http://youglish.com/pronounce/resilient/english')).toBe(false);
    expect(isAllowedExternalUrl('https://youglish.com.evil.test/pronounce/x')).toBe(false);
    expect(isAllowedExternalUrl('https://evil.com')).toBe(false);
    expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false);

    // v5 state hydration & zero-secret backup export
    const hydrated = hydrateState({
      settings: {
        ...createDefaultState().settings,
        aiConfig: { provider: 'openai', apiKey: 'sk-super-secret', model: 'gpt-4o-mini', ollamaUrl: '' },
        ttsConfig: { ...createDefaultState().settings.ttsConfig, vieneuToken: 'tok-secret' },
      },
      reviewHistory: [{ id: 'rh-1', cardId: 'c1', reviewedAt: Date.now(), rating: 3, stateBefore: 'new', stabilityBefore: 0 }],
    });
    expect(hydrated.reviewHistory).toHaveLength(1);
    expect(hydrated.stats.dictationScores).toEqual([]);
    expect(hydrated.stats.writingBandHistory).toEqual([]);
    const safeBackup = exportStateBackup(hydrated, false);
    expect(safeBackup).not.toContain('sk-super-secret');
    expect(safeBackup).not.toContain('tok-secret');
  });
});

describe('T-English v5.0 MCP Server (16 Tools, 6 Resources, 4 Prompts, Stdio E2E)', () => {
  it('executes all 6 new v5 tools, 2 new resources, and speaking_prosody_coach prompt', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tenglish-mcp-v5-'));
    try {
      expect(MCP_TOOLS.length).toBeGreaterThanOrEqual(23);
      expect(MCP_RESOURCES).toHaveLength(6);
      expect(MCP_PROMPTS).toHaveLength(4);

      // 1. batch_add_flashcards (structured array + Anki CSV + duplicate skip)
      const batchArr = executeTool(
        'batch_add_flashcards',
        {
          cards: [
            { word: 'ephemeral', meaningVi: 'ngắn ngủi', cefr: 'C1', deck: 'Batch Deck' },
            { word: 'island', meaningVi: 'hòn đảo', cefr: 'B1', deck: 'Batch Deck' },
            { word: 'ephemeral', meaningVi: 'trùng lặp' },
          ],
        },
        { dataDir: dir }
      );
      expect(batchArr.addedCount).toBe(2);
      expect(batchArr.skippedCount).toBe(1);

      const batchCsv = executeTool(
        'batch_add_flashcards',
        {
          csvText: 'Word,Meaning_VI\ncandid,thẳng thắn\nisland,trùng lặp',
          deck: 'CSV Deck',
        },
        { dataDir: dir }
      );
      expect(batchCsv.addedCount).toBe(1);
      expect(batchCsv.skippedCount).toBe(1);

      // 2. suspend_or_bury_card hides cards from list_due_cards and restores on unsuspend/unbury
      const susp = executeTool('suspend_or_bury_card', { word: 'ephemeral', action: 'suspend' }, { dataDir: dir });
      expect(susp.ok).toBe(true);
      expect(susp.suspended).toBe(true);
      const bury = executeTool('suspend_or_bury_card', { word: 'island', action: 'bury', buryHours: 24 }, { dataDir: dir });
      expect(bury.ok).toBe(true);
      expect(bury.buriedUntil).toBeGreaterThan(Date.now());

      const dueAfterHide = executeTool('list_due_cards', { filter: 'due' }, { dataDir: dir });
      expect(dueAfterHide.cards.map((c: { word: string }) => c.word)).toEqual(['candid']);

      executeTool('suspend_or_bury_card', { word: 'ephemeral', action: 'unsuspend' }, { dataDir: dir });
      const dueAfterRestore = executeTool('list_due_cards', { filter: 'due' }, { dataDir: dir });
      expect(dueAfterRestore.cards.map((c: { word: string }) => c.word)).toContain('ephemeral');

      // 3. Review cards -> get_retention_analytics
      executeTool('review_flashcard', { word: 'candid', rating: 3 }, { dataDir: dir });
      executeTool('review_flashcard', { word: 'ephemeral', rating: 1 }, { dataDir: dir });
      const retention = executeTool('get_retention_analytics', { windowDays: 30 }, { dataDir: dir });
      expect(retention.totalReviewsInWindow).toBe(2);

      // 4. analyze_speaking_transcript
      const prosody = executeTool(
        'analyze_speaking_transcript',
        {
          targetText: 'Yesterday we developed systems to mitigate risk cleanly.',
          transcript: 'Um yesterday we develop system to mitigate risk cleanly.',
          durationSec: 12,
        },
        { dataDir: dir }
      );
      expect(prosody.wpm).toBeGreaterThan(0);
      expect(prosody.fillerCount).toBeGreaterThanOrEqual(1);
      expect(prosody.droppedEndings.length).toBeGreaterThanOrEqual(1);
      expect(prosody.ieltsSpeaking.overall).toBeGreaterThan(0);

      // 5. get_known_words_stats
      const known = executeTool('get_known_words_stats', {}, { dataDir: dir });
      expect(known.nextMilestone).toBeGreaterThan(0);
      expect(known.cefrDistribution.C1).toBeGreaterThanOrEqual(1);

      // 6. manage_memory_ledger (add -> list -> resolve)
      const addedErr = executeTool(
        'manage_memory_ledger',
        {
          action: 'add',
          mistakePattern: 'I am agree -> I agree',
          targetVocab: 'I agree',
          userGoal: 'Tránh thêm to-be trước agree',
        },
        { dataDir: dir }
      );
      expect(addedErr.ok).toBe(true);
      const ledgerList = executeTool('manage_memory_ledger', { action: 'list' }, { dataDir: dir });
      expect(ledgerList.unresolvedCount).toBe(1);

      const resolvedErr = executeTool(
        'manage_memory_ledger',
        { action: 'resolve', id: addedErr.item.id },
        { dataDir: dir }
      );
      expect(resolvedErr.ok).toBe(true);
      const ledgerAfter = executeTool('manage_memory_ledger', { action: 'list' }, { dataDir: dir });
      expect(ledgerAfter.unresolvedCount).toBe(0);

      // 7. New resources & prompt
      const leechesRes = handleMcpRequest(
        { jsonrpc: '2.0', id: 20, method: 'resources/read', params: { uri: 't-english://fsrs/leeches' } },
        { dataDir: dir }
      );
      expect(leechesRes.result.contents[0].mimeType).toBe('application/json');

      const writingRes = handleMcpRequest(
        { jsonrpc: '2.0', id: 21, method: 'resources/read', params: { uri: 't-english://writing/history' } },
        { dataDir: dir }
      );
      expect(writingRes.result.contents[0].mimeType).toBe('application/json');

      const prosodyPrompt = handleMcpRequest(
        {
          jsonrpc: '2.0',
          id: 22,
          method: 'prompts/get',
          params: { name: 'speaking_prosody_coach', arguments: { transcript: 'We designed resilient architecture.' } },
        },
        { dataDir: dir }
      );
      expect(prosodyPrompt.result.messages[0].content.text).toContain('resilient architecture');

      // Inbox recorded batch_add_flashcards, suspend_or_bury_card, manage_memory_ledger
      const inboxTypes = readPendingMcpInbox(dir).map((c: { type: string }) => c.type);
      expect(inboxTypes).toContain('batch_add_flashcards');
      expect(inboxTypes).toContain('suspend_or_bury_card');
      expect(inboxTypes).toContain('manage_memory_ledger');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves v5.0.0 capabilities over live stdio JSON-RPC subprocess', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tenglish-mcp-v5-stdio-'));
    try {
      const serverPath = resolve('mcp-server/t-english-mcp.mjs');
      const input = [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'resources/list' }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'prompts/list' }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'batch_add_flashcards',
            arguments: { cards: [{ word: 'scalable', meaningVi: 'có khả năng mở rộng' }] },
          },
        }),
      ].join('\n') + '\n';

      const run = spawnSync(process.execPath, [serverPath], {
        input,
        encoding: 'utf8',
        env: { ...process.env, T_ENGLISH_DATA_DIR: dir },
        timeout: 10_000,
      });
      expect(run.status).toBe(0);
      const frames = run.stdout.trim().split('\n').map((l) => JSON.parse(l));
      expect(frames[0].result.serverInfo.version).toBe('6.0.0');
      expect(frames[1].result.resources).toHaveLength(6);
      expect(frames[2].result.prompts).toHaveLength(4);
      const payload = JSON.parse(frames[3].result.content[0].text);
      expect(payload.addedCount).toBe(1);
      expect(readMcpState(dir).cards.some((c: { word: string }) => c.word === 'scalable')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('macOS native host v5.0 regression harness (POSIX Lock, Anti-Clobber, Delivery-Confirmed Inbox, Allowlist & 4-Rating/Quiz HUD)', () => {
  it.skipIf(process.platform !== 'darwin')(
    'verifies POSIX lock, stale reap, sync anti-clobber, inbox failure retention, allowlists, and v5 HUD',
    () => {
      const folder = mkdtempSync(join(tmpdir(), 'tenglish-native-v5-'));
      const dataDir = join(folder, 'mcp-data');
      const source = join(folder, 'host-v5-tests.mm');
      const binary = join(folder, 'host-v5-tests');
      const hostPath = resolve('macos-host/TEnglishApp.mm');

      writeFileSync(
        source,
        `
#define main TEnglishProductionMain
#import "${hostPath}"
#undef main

@interface FailingMockWebView : NSObject
@property (nonatomic, assign) BOOL shouldFail;
@property (nonatomic, strong) NSMutableArray<NSString *> *scripts;
@end
@implementation FailingMockWebView
- (instancetype)init { self = [super init]; _scripts = [NSMutableArray array]; return self; }
- (void)evaluateJavaScript:(NSString *)js completionHandler:(void (^)(id _Nullable, NSError * _Nullable))handler {
    [self.scripts addObject:js ?: @""];
    if (handler) {
        if (self.shouldFail) {
            handler(nil, [NSError errorWithDomain:@"MockWK" code:1 userInfo:@{NSLocalizedDescriptionKey: @"Transient JS error"}]);
        } else {
            handler(@YES, nil);
        }
    }
}
@end

@interface V5Delegate : TEnglishAppDelegate
@property (nonatomic, strong) NSMutableArray *events;
@end
@implementation V5Delegate
- (instancetype)init { self = [super init]; _events = [NSMutableArray array]; return self; }
- (void)dispatchEventName:(NSString *)name payload:(NSDictionary *)payload toWebView:(WKWebView *)view {
    [self.events addObject:@{@"name": name, @"payload": payload}];
}
@end

static void check(BOOL cond, const char *msg) {
    if (!cond) { fprintf(stderr, "FAIL: %s\\n", msg); exit(1); }
}
static void pumpUntil(BOOL (^pred)(void)) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:3.0];
    while (!pred() && deadline.timeIntervalSinceNow > 0) {
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    }
}
static NSButton *findButtonByTitle(NSView *root, NSString *title) {
    for (NSView *sub in root.subviews) {
        if ([sub isKindOfClass:[NSButton class]] && [((NSButton *)sub).title isEqualToString:title]) {
            return (NSButton *)sub;
        }
        NSButton *nested = findButtonByTitle(sub, title);
        if (nested) return nested;
    }
    return nil;
}

int main() {
  @autoreleasepool {
    // 1. Verify v5 cloud AI allowlist + strict RFC1918 & link-local SSRF blocking
    check(IsAllowedNativeURL([NSURL URLWithString:@"https://api.mistral.ai/v1/chat/completions"]), "Mistral rejected");
    check(IsAllowedNativeURL([NSURL URLWithString:@"https://api.x.ai/v1/chat/completions"]), "xAI rejected");
    check(IsAllowedNativeURL([NSURL URLWithString:@"https://api.together.xyz/v1/chat/completions"]), "Together rejected");
    check(IsAllowedNativeURL([NSURL URLWithString:@"https://api.fireworks.ai/inference/v1/chat/completions"]), "Fireworks rejected");
    check(IsAllowedNativeURL([NSURL URLWithString:@"https://api.cerebras.ai/v1/chat/completions"]), "Cerebras rejected");
    check(IsAllowedNativeURL([NSURL URLWithString:@"https://api.perplexity.ai/chat/completions"]), "Perplexity rejected");
    check(!IsAllowedNativeURL([NSURL URLWithString:@"https://api.mistral.ai.evil.test/v1"]), "Spoofed Mistral accepted");
    check(!IsAllowedNativeURL([NSURL URLWithString:@"http://192.168.1.50:8080/v1"]), "RFC1918 192.168 accepted");
    check(!IsAllowedNativeURL([NSURL URLWithString:@"http://10.0.0.5:8080/v1"]), "RFC1918 10.x accepted");
    check(!IsAllowedNativeURL([NSURL URLWithString:@"http://172.16.0.10:8080/v1"]), "RFC1918 172.16 accepted");
    check(!IsAllowedNativeURL([NSURL URLWithString:@"http://169.254.169.254/latest/meta-data"]), "Link-local metadata accepted");

    // 2. Verify IsAllowedExternalUrl allowlists ONLY https://youglish.com/
    check(IsAllowedExternalUrl([NSURL URLWithString:@"https://youglish.com/pronounce/resilient/english"]), "YouGlish https rejected");
    check(!IsAllowedExternalUrl([NSURL URLWithString:@"http://youglish.com/pronounce/resilient/english"]), "YouGlish http accepted");
    check(!IsAllowedExternalUrl([NSURL URLWithString:@"https://youglish.com.evil.test/"]), "Spoofed YouGlish accepted");
    check(!IsAllowedExternalUrl([NSURL URLWithString:@"file:///etc/passwd"]), "file:// accepted");

    // 3. Verify POSIX AcquireMcpStateLock / ReleaseMcpStateLock token check + stale reap
    NSFileManager *fm = [NSFileManager defaultManager];
    NSString *lockDir = [NSString stringWithUTF8String:"${dataDir.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"];
    NSString *lockPath = [lockDir stringByAppendingPathComponent:@"mcp-state.lock"];
    NSString *tok1 = nil;
    check(AcquireMcpStateLock(lockDir, 0.5, 10.0, &tok1) && tok1.length > 0, "AcquireMcpStateLock failed");
    check([fm fileExistsAtPath:lockPath], "Lock file not created");
    NSString *tok2 = nil;
    check(!AcquireMcpStateLock(lockDir, 0.08, 10.0, &tok2), "Second lock should contend while held");
    // Wrong token must NOT unlink lock
    ReleaseMcpStateLock(lockDir, @"wrong-token");
    check([fm fileExistsAtPath:lockPath], "Wrong token unlinked lock");
    // Correct token unlinks lock
    ReleaseMcpStateLock(lockDir, tok1);
    check(![fm fileExistsAtPath:lockPath], "Owner token failed to release lock");

    // Stale lock reaping
    [@"99999-stale" writeToFile:lockPath atomically:YES encoding:NSUTF8StringEncoding error:nil];
    NSDate *oldDate = [NSDate dateWithTimeIntervalSinceNow:-60.0];
    [fm setAttributes:@{NSFileModificationDate: oldDate} ofItemAtPath:lockPath error:nil];
    NSString *tokReaped = nil;
    check(AcquireMcpStateLock(lockDir, 0.5, 1.0, &tokReaped), "Stale lock was not reaped");
    ReleaseMcpStateLock(lockDir, tokReaped);
    check(![fm fileExistsAtPath:lockPath], "Reaped lock cleanup failed");

    // 4. Verify handleSyncMcpState anti-clobber (newer disk updatedAt top-level & nested data.updatedAt, plus pending inbox)
    [NSApplication sharedApplication];
    V5Delegate *d = [V5Delegate new];
    check(d.inboxWatcherFd == -1, "inboxWatcherFd was not initialized to -1");
    NSString *statePath = [lockDir stringByAppendingPathComponent:@"mcp-state.json"];
    NSString *inboxDir = [lockDir stringByAppendingPathComponent:@"mcp-inbox"];
    [fm createDirectoryAtPath:inboxDir withIntermediateDirectories:YES attributes:nil error:nil];

    // Write disk state with top-level updatedAt=5000
    [@"{\\"updatedAt\\":5000,\\"cards\\":[{\\"word\\":\\"disk-newer\\"}]}" writeToFile:statePath atomically:YES encoding:NSUTF8StringEncoding error:nil];
    [d handleSyncMcpState:@{@"content": @"{\\"updatedAt\\":4000,\\"cards\\":[{\\"word\\":\\"stale-react\\"}]}"}];
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.2]];
    NSString *afterTopCheck = [NSString stringWithContentsOfFile:statePath encoding:NSUTF8StringEncoding error:nil];
    check([afterTopCheck containsString:@"disk-newer"], "Stale incoming sync clobbered newer top-level updatedAt");

    // Write disk state with nested data.updatedAt=9000
    [@"{\\"data\\":{\\"updatedAt\\":9000,\\"cards\\":[{\\"word\\":\\"nested-newer\\"}]}}" writeToFile:statePath atomically:YES encoding:NSUTF8StringEncoding error:nil];
    [d handleSyncMcpState:@{@"content": @"{\\"data\\":{\\"updatedAt\\":8000,\\"cards\\":[{\\"word\\":\\"stale-nested\\"}]}}"}];
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.2]];
    NSString *afterNestedCheck = [NSString stringWithContentsOfFile:statePath encoding:NSUTF8StringEncoding error:nil];
    check([afterNestedCheck containsString:@"nested-newer"], "Stale incoming sync clobbered newer nested data.updatedAt");

    // Pending mcp-inbox .json file blocks overwrite even if incoming updatedAt is higher
    NSString *pendingFile = [inboxDir stringByAppendingPathComponent:@"0001-pending.json"];
    [@"{\\"type\\":\\"add_flashcard\\",\\"payload\\":{\\"word\\":\\"pending-word\\"}}" writeToFile:pendingFile atomically:YES encoding:NSUTF8StringEncoding error:nil];
    [d handleSyncMcpState:@{@"content": @"{\\"updatedAt\\":999999,\\"cards\\":[{\\"word\\":\\"should-not-overwrite\\"}]}"}];
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.2]];
    NSString *afterInboxCheck = [NSString stringWithContentsOfFile:statePath encoding:NSUTF8StringEncoding error:nil];
    check([afterInboxCheck containsString:@"nested-newer"], "Pending inbox file did not guard mcp-state.json against overwrite");
    [fm removeItemAtPath:pendingFile error:nil];

    // Newer valid incoming sync succeeds when inbox is clear, and rapid consecutive syncs coalesce atomically to latest.
    // Pause mcpQueue so call #1 (higher updatedAt) is guaranteed queued when call #2 supersedes it:
    // if coalescing failed, call #1 would write updatedAt=9999999 and anti-clobber would reject call #2.
    dispatch_semaphore_t holdQueue = dispatch_semaphore_create(0);
    dispatch_semaphore_t queueEntered = dispatch_semaphore_create(0);
    dispatch_async([d ensureMcpQueue], ^{
        dispatch_semaphore_signal(queueEntered);
        dispatch_semaphore_wait(holdQueue, DISPATCH_TIME_FOREVER);
    });
    dispatch_semaphore_wait(queueEntered, DISPATCH_TIME_FOREVER);
    [d handleSyncMcpState:@{@"content": @"{\\"updatedAt\\":9999999,\\"cards\\":[{\\"word\\":\\"superseded-sync\\"}]}"}];
    [d handleSyncMcpState:@{@"content": @"{\\"updatedAt\\":999999,\\"cards\\":[{\\"word\\":\\"fresh-sync\\"}]}"}];
    dispatch_semaphore_signal(holdQueue);
    dispatch_sync([d ensureMcpQueue], ^{});
    NSString *coalesced = [NSString stringWithContentsOfFile:statePath encoding:NSUTF8StringEncoding error:nil];
    check([coalesced containsString:@"fresh-sync"] && ![coalesced containsString:@"superseded-sync"], "Atomic _mcpSyncSeq coalescing did not skip superseded sync");

    // Verify startMcpInboxWatcher / stopMcpInboxWatcher fd lifecycle (-1 -> >=0 -> -1)
    [d startMcpInboxWatcher];
    check(d.inboxWatcherFd >= 0, "startMcpInboxWatcher did not store open fd");
    [d stopMcpInboxWatcher];
    check(d.inboxWatcherFd == -1, "stopMcpInboxWatcher did not reset inboxWatcherFd to -1");

    // 5. Verify pollMcpInbox retains file on evaluateJavaScript error and unlinks only on success
    TEnglishAppDelegate *realDel = [TEnglishAppDelegate new];
    FailingMockWebView *mockWv = [FailingMockWebView new];
    mockWv.shouldFail = YES;
    realDel.webView = (WKWebView *)mockWv;
    realDel.mcpWebReady = YES;
    NSString *retryFile = [inboxDir stringByAppendingPathComponent:@"0002-retry.json"];
    [@"{\\"type\\":\\"add_flashcard\\",\\"payload\\":{\\"word\\":\\"keep-on-fail\\"}}" writeToFile:retryFile atomically:YES encoding:NSUTF8StringEncoding error:nil];
    [realDel pollMcpInbox];
    pumpUntil(^BOOL{ return mockWv.scripts.count >= 1; });
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.08]];
    check([fm fileExistsAtPath:retryFile], "Inbox file was deleted despite JS delivery error");

    mockWv.shouldFail = NO;
    [realDel pollMcpInbox];
    pumpUntil(^BOOL{ return ![fm fileExistsAtPath:retryFile]; });
    check(![fm fileExistsAtPath:retryFile], "Inbox file was not deleted after successful JS delivery");

    // 6. Verify v5 VocabHudPanel: 4-button FSRS ratings (1..4) + Từ tiếp (next) + WordBit 4-choice Quiz mode (384x268)
    [d showNativeVocabHud:@{
        @"cardId": @"c-std",
        @"word": @"resilient",
        @"ipa": @"/rɪˈzɪl.i.ənt/",
        @"meaningVi": @"kiên cường",
        @"example": @"Resilient systems recover fast.",
        @"hideMeaning": @NO
    }];
    check(d.vocabHudPanel != nil, "Standard HUD not created");
    check((int)d.vocabHudPanel.frame.size.height == 218, "Standard HUD height != 218");
    NSButton *hardBtn = findButtonByTitle(d.vocabHudPanel.contentView, @"Khó");
    NSButton *easyBtn = findButtonByTitle(d.vocabHudPanel.contentView, @"Dễ");
    NSButton *nextBtn = findButtonByTitle(d.vocabHudPanel.contentView, @"Từ tiếp");
    check(hardBtn != nil && easyBtn != nil && nextBtn != nil, "Missing Khó/Dễ/Từ tiếp HUD buttons");
    [d hudRateButtonClicked:hardBtn];
    check(d.events.count >= 1 && [d.events.lastObject[@"payload"][@"rating"] integerValue] == 2, "HUD Khó did not emit rating=2");

    [d showNativeVocabHud:@{@"cardId": @"c-std", @"word": @"resilient", @"meaningVi": @"kiên cường"}];
    NSButton *easyBtn2 = findButtonByTitle(d.vocabHudPanel.contentView, @"Dễ");
    [d hudRateButtonClicked:easyBtn2];
    check([d.events.lastObject[@"payload"][@"rating"] integerValue] == 4, "HUD Dễ did not emit rating=4");

    [d showNativeVocabHud:@{@"cardId": @"c-std", @"word": @"resilient", @"meaningVi": @"kiên cường"}];
    NSButton *nextBtn2 = findButtonByTitle(d.vocabHudPanel.contentView, @"Từ tiếp");
    [d hudNextClicked:nextBtn2];
    check([d.events.lastObject[@"payload"][@"type"] isEqualToString:@"next"], "HUD Từ tiếp did not emit type=next");

    // Quiz mode (384x268 with 4 quizChoices)
    [d showNativeVocabHud:@{
        @"cardId": @"c-quiz",
        @"word": @"mitigate",
        @"meaningVi": @"giảm thiểu",
        @"hideMeaning": @YES,
        @"quizChoices": @[
            @{@"cardId": @"c-quiz", @"meaningVi": @"giảm thiểu", @"isCorrect": @YES},
            @{@"cardId": @"c-2", @"meaningVi": @"mở rộng", @"isCorrect": @NO},
            @{@"cardId": @"c-3", @"meaningVi": @"trì hoãn", @"isCorrect": @NO},
            @{@"cardId": @"c-4", @"meaningVi": @"lập luận", @"isCorrect": @NO}
        ]
    }];
    check((int)d.vocabHudPanel.frame.size.height == 268, "Quiz HUD height != 268");
    NSButton *correctChoice = findButtonByTitle(d.vocabHudPanel.contentView, @"giảm thiểu");
    check(correctChoice != nil, "Quiz choice button missing");
    [d hudQuizChoiceClicked:correctChoice];
    check([d.events.lastObject[@"payload"][@"type"] isEqualToString:@"rate"], "Quiz correct type != rate");
    check([d.events.lastObject[@"payload"][@"outcome"] isEqualToString:@"quiz-correct"], "Quiz correct outcome mismatch");
    check([d.events.lastObject[@"payload"][@"rating"] integerValue] == 3, "Quiz correct rating != 3");

    [d showNativeVocabHud:@{
        @"cardId": @"c-quiz",
        @"word": @"mitigate",
        @"meaningVi": @"giảm thiểu",
        @"hideMeaning": @YES,
        @"quizChoices": @[
            @{@"cardId": @"c-quiz", @"meaningVi": @"giảm thiểu", @"isCorrect": @YES},
            @{@"cardId": @"c-2", @"meaningVi": @"mở rộng", @"isCorrect": @NO}
        ]
    }];
    NSButton *wrongChoice = findButtonByTitle(d.vocabHudPanel.contentView, @"mở rộng");
    check(wrongChoice != nil, "Quiz wrong choice button missing");
    [d hudQuizChoiceClicked:wrongChoice];
    check([d.events.lastObject[@"payload"][@"outcome"] isEqualToString:@"quiz-wrong"], "Quiz wrong outcome mismatch");
    check([d.events.lastObject[@"payload"][@"rating"] integerValue] == 1, "Quiz wrong rating != 1");

    // 7. Native speech pending-session cancellation guard (stop before permission finishes)
    d.pendingSpeechSessionId = @"sess-early-stop";
    [d handleStopNativeSpeechCapture:@{@"sessionId": @"sess-early-stop"}];
    check(d.pendingSpeechSessionId == nil, "pendingSpeechSessionId was not cleared on early stop");

    puts("v5 native host harness passed");
  }
  return 0;
}
`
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
          { timeout: 25_000 }
        );
        const out = execFileSync(binary, {
          encoding: 'utf8',
          env: { ...process.env, T_ENGLISH_DATA_DIR: dataDir },
          timeout: 15_000,
        });
        expect(out).toContain('v5 native host harness passed');
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
    45_000
  );

  it('handles hostile MCP CSV multiline quoted cells, 3-column named headers, and zero-word transcripts safely', () => {
    const dir = mkdtempSync(join(tmpdir(), 'teng-v5-hostile-'));
    try {
      const multilineCsv =
        'word,meaning_vi,cloze\n"ubiquitous","có mặt\nkhắp nơi","Smartphones are ubiquitous today."';
      const batch = executeTool('batch_add_flashcards', { csvText: multilineCsv }, { dataDir: dir });
      expect(batch.addedCount).toBe(1);
      expect(batch.cards[0].word).toBe('ubiquitous');
      expect(batch.cards[0].ipa).not.toContain('có mặt');

      // Top-only `#` header stripping parity in MCP CSV/TSV importer (must not drop `#` lines inside quoted multiline cells)
      const hashMultilineCsv = [
        '#separator:comma',
        '#html:true',
        'word,ipa,meaning_vi,cloze',
        '"meticulous","/məˈtɪk.jə.ləs/","tỉ mỉ\n#2 detail\n#separator:tab","She is meticulous about\n#1 quality checks."',
        '"pragmatic","/præɡˈmæt.ɪk/","thực tế","A pragmatic approach."',
      ].join('\n');
      const hashBatch = executeTool('batch_add_flashcards', { csvText: hashMultilineCsv }, { dataDir: dir });
      expect(hashBatch.addedCount).toBe(2);
      expect(hashBatch.cards.map((c: { word: string }) => c.word)).toEqual(['meticulous', 'pragmatic']);
      const savedMcpState = readMcpState(dir);
      const metCard = savedMcpState.cards.find((c: { word: string }) => c.word === 'meticulous');
      expect(metCard?.meaningVi).toContain('#2 detail');
      expect(metCard?.meaningVi).toContain('#separator:tab');
      expect(metCard?.clozeSentence).toContain('#1 quality checks.');

      // Leading empty-word tab row must be skipped in MCP TSV importer too
      const leadingTabBatch = executeTool(
        'batch_add_flashcards',
        { csvText: '\tignored-empty-word\ncogent\tthuyết phục' },
        { dataDir: dir }
      );
      expect(leadingTabBatch.addedCount).toBe(1);
      expect(leadingTabBatch.cards[0].word).toBe('cogent');

      const punctOnly = executeTool(
        'analyze_speaking_transcript',
        { transcript: '!!! ... ???' },
        { dataDir: dir }
      );
      expect(punctOnly.wordCount).toBe(0);
      expect(punctOnly.pauseRatioPct).toBe(100);
      expect(punctOnly.ieltsSpeaking.overall).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('5.1 · durable progress', () => {
  it.skipIf(process.platform !== 'darwin')('preserves the installed bundle if verification or replacement fails', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tenglish-install-'));
    const installer = readFileSync(resolve('macos-host/build-macos.sh'), 'utf8');
    const fn = installer.match(/install_bundle\(\) \([\s\S]*?\n\)/)?.[0];
    expect(fn).toBeTruthy();
    try {
      const run = (failure: string) => spawnSync('bash', ['-c', `
        set -euo pipefail
        ${fn}
        mkdir -p new.app T-English.app
        echo old > T-English.app/version
        echo new > new.app/version
        codesign() { [[ "$1" == "--verify" && "$FAILURE" != "verify" ]]; }
        mv() {
          if [[ "$1" == */new.app && "$FAILURE" == "move" ]]; then return 1; fi
          command mv "$@"
        }
        install_bundle new.app "$PWD"
      `], { cwd: dir, env: { ...process.env, FAILURE: failure } });
      const installed = () => readFileSync(join(dir, 'T-English.app/version'), 'utf8').trim();
      for (const failure of ['verify', 'move']) {
        expect(run(failure).status).not.toBe(0);
        expect(installed()).toBe('old');
      }
      expect(run('none').status).toBe(0);
      expect(installed()).toBe('new');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects broken or duplicate cards before replacing the profile', () => {
    const s = createDefaultState();
    for (const cards of [[{}], [null], [s.cards[0], s.cards[0]], [{ ...s.cards[0], stability: 'bad' }]]) {
      expect(() => importStateBackup(JSON.stringify({ ...s, updatedAt: 1, cards }))).toThrow();
    }
  });

  it('counts a card due at local midnight only in the next calendar day', () => {
    const now = new Date(2026, 10, 7, 19).getTime();
    const due = new Date(2026, 10, 8).getTime();
    const card = { ...createDefaultState().cards[0], state: 'review' as const, due };
    expect(forecastWorkload([card], 2, now).map((d) => d.dueCount)).toEqual([0, 1]);
  });

  it('rejects invalid progress collections and notification settings before import', () => {
    const s = createDefaultState();
    for (const patch of [{ stats: { pronunciationScores: {} } }, { stats: { completedUnitIds: [null] } },
      { stats: { xpTotal: '100' } }, { settings: { vocabNotifications: { intervalMinutes: 'never' } } }]) {
      expect(() => importStateBackup(JSON.stringify({ ...s, ...patch }))).toThrow();
    }
  });

  it('keeps all notifications needed for the maximum daily cap', () => {
    const s = createDefaultState();
    const logs = Array.from({ length: 501 }, (_, i) => ({
      id: String(i), notifiedAt: Date.now(), cardId: 'a', word: 'a', ipa: '', meaningVi: '', outcome: 'pending' as const,
    }));
    expect(hydrateState({ ...s, notificationHistory: logs }).notificationHistory).toHaveLength(500);
  });

  it('keeps the selected deck strict when every card in it is suspended', () => {
    const [a,b] = createDefaultState().cards;
    expect(pickNextNotificationCard([{ ...a, deck: 'Only', suspended: true }, { ...b, deck: 'Other' }],
      { ...DEFAULT_VOCAB_NOTIFICATION_CONFIG, deckFilter: 'Only' }, [])).toBeNull();
  });

  it('handles denied localStorage access and reports when neither store saved', async () => {
    vi.stubGlobal('window', { get localStorage() { throw new Error('storage disabled'); } });
    expect(loadState().cards.length).toBeGreaterThan(0);
    expect(await saveState(createDefaultState())).toBe(false);
  });

  it('does not overwrite a newer local snapshot on stale window unload', async () => {
    const next = { ...createDefaultState(), updatedAt: 200 };
    const setItem = vi.fn();
    vi.stubGlobal('window', { localStorage: { getItem: () => JSON.stringify(next), setItem } });
    await saveState({ ...next, updatedAt: 100 });
    expect(setItem).not.toHaveBeenCalled();
  });
});
