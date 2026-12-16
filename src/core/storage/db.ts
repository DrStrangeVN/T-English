import type { AIConfig, MemoryLedgerItem, TurnCorrection } from '../ai/tutorService';
import type { FsrsCard, ReviewLogEntry } from '../fsrs/fsrsEngine';
import type { ReaderArticle } from '../../data/readerArticles';
import type { RoleplayScenario } from '../../data/roleplayScenarios';
import { INITIAL_FSRS_CARDS } from '../../data/dictionaries';
import { saveStateToIdb } from './indexedDbStore';

export type ThemeMode = 'dark' | 'light';
export type GlassIntensity = 'clear' | 'balanced' | 'solid';
export type ViewportPreview = 'auto' | 'mac' | 'iphone' | 'menubar';
export type SpeechEngine = 'hybrid' | 'system' | 'vieneu';
export type VieneuMode = 'auto' | 'direct' | 'coordinator';
export type EnglishAccent = 'US General' | 'UK RP' | 'AUS';

export interface TtsConfig {
  engine: SpeechEngine;
  englishAccent: EnglishAccent;
  englishVoiceName: string;
  vieneuUrl: string;
  vieneuMode: VieneuMode;
  vieneuToken: string;
  voiceId: string;
  voiceName: string;
  speed: number;
  useVieneuForVietnamese: boolean;
  useVieneuForEnglish: boolean;
}

export type VocabNotifyInterval = 5 | 15 | 30 | 60 | 120;
export type VocabNotifySource = 'due' | 'new' | 'weak' | 'all';
export type VocabNotifyStyle = 'quiz' | 'flash';

export interface VocabNotificationConfig {
  enabled: boolean;
  intervalMinutes: VocabNotifyInterval;
  source: VocabNotifySource;
  deckFilter: string;
  style: VocabNotifyStyle;
  autoSpeak: boolean;
  useNativeHud: boolean;
  quietStartHour: number;
  quietEndHour: number;
  dailyCap: number;
}

export interface VocabNotificationLogItem {
  id: string;
  cardId: string;
  word: string;
  ipa: string;
  meaningVi: string;
  notifiedAt: number;
  outcome: 'pending' | 'remembered' | 'again' | 'dismissed' | 'quiz-correct' | 'quiz-wrong';
}

export interface SavedChatTurn {
  id: string;
  sender: 'ai' | 'user';
  text: string;
  textVi?: string;
  correction?: TurnCorrection;
  memoryTriggered?: string;
  source?: 'live' | 'fallback';
  fallbackReason?: string;
}

export interface SavedTutorSession {
  turns: SavedChatTurn[];
  completedMissions: string[];
}

export interface AppSettings {
  theme: ThemeMode;
  glass: GlassIntensity;
  reduceTransparency: boolean;
  soundEffectsEnabled: boolean;
  globalHotkeyEnabled?: boolean;
  desiredRetention: number;
  dailyGoalMinutes: number;
  aiConfig: AIConfig;
  ttsConfig: TtsConfig;
  vocabNotifications: VocabNotificationConfig;
}

export interface WritingRevisionSnapshot {
  id: string;
  timestamp: number;
  tone: 'ielts-academic' | 'business-email' | 'tech-rfc' | 'conversational';
  overallBand: number;
  wordCount: number;
  text: string;
}

export interface SpeakingMetricsSnapshot {
  date: string;
  wpm: number;
  fillerRate: number;
  overallBand: number;
}

export interface StudyStats {
  immersionMinutes: number; // 1,000-hour target = 60,000 mins
  streakDays: number;
  streakFreezesLeft: number;
  dailyMinutesDone: number;
  lastActiveDate: string;
  pronunciationScores: number[];
  phonemeMastery: Record<string, number>; // ipa symbol -> 0..100
  completedDailySteps: string[];
  completedUnitIds: string[];
  cefrLevel: string;
  typingWpmBest: number;
  xpTotal: number;
  wordFamiliarity: Record<string, 1 | 2 | 3 | 4 | 5>; // LingQ 1..5 scale
  dailyActivityLog: Record<string, number>; // YYYY-MM-DD -> activity units
  streakShieldUsedDate?: string;
  dictationScores?: number[];
  writingBandHistory?: number[];
  matchBestSec?: number | null;
  speakingMetricsHistory?: SpeakingMetricsSnapshot[];
}

export interface TEnglishState {
  updatedAt: number;
  snooze?: { cardId: string; until: number };
  cards: FsrsCard[];
  settings: AppSettings;
  stats: StudyStats;
  memoryLedger: MemoryLedgerItem[];
  writingDrafts: Record<string, string>;
  writingHistory: Record<string, WritingRevisionSnapshot[]>;
  customArticles: ReaderArticle[];
  customScenarios: RoleplayScenario[];
  tutorSessions: Record<string, SavedTutorSession>;
  notificationHistory: VocabNotificationLogItem[];
  reviewHistory: ReviewLogEntry[];
}

export const STORAGE_KEY = 't-english-state-v2';

export function getTodayIsoDate(now = Date.now()): string {
  const d = new Date(now);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function buildSeededActivityLog(streakDays = 14, now = Date.now()): Record<string, number> {
  const log: Record<string, number> = {};
  for (let i = 0; i < streakDays; i++) {
    const key = getTodayIsoDate(now - i * 86_400_000);
    log[key] = 2 + ((i * 3) % 4);
  }
  return log;
}

/**
 * Dynamically computes actual consecutive active streak days from dailyActivityLog.
 * Allows continuing yesterday's streak if today hasn't logged activity yet.
 */
export function computeRealStreakDays(
  log: Record<string, number>,
  now = Date.now()
): number {
  const todayKey = getTodayIsoDate(now);
  const yesterdayKey = getTodayIsoDate(now - 86_400_000);

  let cursorOffset = 0;
  if ((log[todayKey] ?? 0) > 0) {
    cursorOffset = 0;
  } else if ((log[yesterdayKey] ?? 0) > 0) {
    cursorOffset = 1;
  } else {
    return 0;
  }

  let streak = 0;
  for (let i = cursorOffset; i < 3650; i++) {
    const key = getTodayIsoDate(now - i * 86_400_000);
    if ((log[key] ?? 0) > 0) {
      streak += 1;
    } else {
      break;
    }
  }
  return streak;
}

export function bumpDailyActivity(
  log: Record<string, number>,
  delta = 1,
  now = Date.now()
): Record<string, number> {
  const key = getTodayIsoDate(now);
  return {
    ...log,
    [key]: (log[key] ?? 0) + delta,
  };
}

/**
 * Applies a Streak Freeze shield to preserve today's or yesterday's streak continuity.
 * Refuses to consume a freeze if there is no existing streak to bridge or protect.
 */
export function applyStreakFreeze(stats: StudyStats, now = Date.now()): StudyStats {
  if (stats.streakFreezesLeft <= 0) return stats;
  const todayKey = getTodayIsoDate(now);
  if (stats.streakShieldUsedDate === todayKey) return stats;
  const yesterdayKey = getTodayIsoDate(now - 86_400_000);
  const twoDaysAgoKey = getTodayIsoDate(now - 2 * 86_400_000);

  const hasToday = (stats.dailyActivityLog[todayKey] ?? 0) > 0;
  const hasYesterday = (stats.dailyActivityLog[yesterdayKey] ?? 0) > 0;
  const hasTwoDaysAgo = (stats.dailyActivityLog[twoDaysAgoKey] ?? 0) > 0;

  let targetKey: string | null = null;
  if (!hasYesterday && hasTwoDaysAgo) {
    targetKey = yesterdayKey;
  } else if (hasYesterday && !hasToday) {
    targetKey = todayKey;
  }
  if (!targetKey) return stats;

  const nextLog = {
    ...stats.dailyActivityLog,
    [targetKey]: Math.max(1, stats.dailyActivityLog[targetKey] ?? 0),
  };
  return {
    ...stats,
    streakFreezesLeft: Math.max(0, stats.streakFreezesLeft - 1),
    streakShieldUsedDate: todayKey,
    dailyActivityLog: nextLog,
    streakDays: computeRealStreakDays(nextLog, now),
  };
}

export const DEFAULT_PHONEME_MASTERY: Record<string, number> = {
  'iː': 92, 'ɪ': 84, 'ʊ': 88, 'uː': 91, 'e': 89, 'ə': 86, 'ɜː': 76, 'ɔː': 85,
  'æ': 71, 'ʌ': 87, 'ɑː': 90, 'ɒ': 83,
  'ɪə': 84, 'eɪ': 93, 'ʊə': 79, 'ɔɪ': 91, 'əʊ': 85, 'eə': 82, 'aɪ': 94, 'aʊ': 89,
  'p': 91, 'b': 94, 't': 81, 'd': 90, 'tʃ': 74, 'dʒ': 78, 'k': 93, 'g': 92,
  'f': 95, 'v': 89, 'θ': 64, 'ð': 68, 's': 88, 'z': 77, 'ʃ': 73, 'ʒ': 70,
  'm': 96, 'n': 95, 'ŋ': 86, 'h': 94, 'l': 85, 'r': 75, 'w': 92, 'j': 93,
};

export const DEFAULT_MEMORY_LEDGER: MemoryLedgerItem[] = [
  {
    id: 'mem-1',
    mistakePattern: 'discuss about -> discuss',
    targetVocab: 'bottleneck',
    userGoal: 'System Design Interview & Senior Tech Lead',
    lastPracticedAt: Date.now() - 86_400_000,
    resolved: false,
  },
  {
    id: 'mem-2',
    mistakePattern: 'I am agree -> I agree',
    targetVocab: 'resilient',
    userGoal: 'IELTS Speaking Band 8.0',
    lastPracticedAt: Date.now() - 2 * 86_400_000,
    resolved: false,
  },
];

export const DEFAULT_TTS_CONFIG: TtsConfig = {
  engine: 'system',
  englishAccent: 'US General',
  englishVoiceName: '',
  vieneuUrl: 'http://127.0.0.1:8765',
  vieneuMode: 'auto',
  vieneuToken: '',
  voiceId: '',
  voiceName: 'Mặc định VieNeu (48kHz)',
  speed: 1.0,
  useVieneuForVietnamese: true,
  useVieneuForEnglish: false,
};

export const DEFAULT_VOCAB_NOTIFICATION_CONFIG: VocabNotificationConfig = {
  enabled: true,
  intervalMinutes: 30,
  source: 'due',
  deckFilter: 'All',
  style: 'quiz',
  autoSpeak: false,
  useNativeHud: true,
  quietStartHour: 22,
  quietEndHour: 7,
  dailyCap: 24,
};

export function createDefaultState(): TEnglishState {
  const seededLog = buildSeededActivityLog(14);
  return {
    updatedAt: 0,
    cards: INITIAL_FSRS_CARDS,
    settings: {
      theme: 'dark',
      glass: 'balanced',
      reduceTransparency: false,
      soundEffectsEnabled: true,
      globalHotkeyEnabled: true,
      desiredRetention: 0.9,
      dailyGoalMinutes: 25,
      aiConfig: {
        provider: 'builtin',
        apiKey: '',
        model: 'gpt-4.1-mini',
        ollamaUrl: 'http://127.0.0.1:11434',
        baseUrl: 'http://127.0.0.1:24180/v1',
      },
      ttsConfig: { ...DEFAULT_TTS_CONFIG },
      vocabNotifications: { ...DEFAULT_VOCAB_NOTIFICATION_CONFIG },
    },
    stats: {
      immersionMinutes: 1_260, // 21.0 hrs starter profile
      streakDays: computeRealStreakDays(seededLog),
      streakFreezesLeft: 2,
      dailyMinutesDone: 10,
      lastActiveDate: getTodayIsoDate(),
      pronunciationScores: [82, 85, 84, 87, 89, 88, 91],
      phonemeMastery: { ...DEFAULT_PHONEME_MASTERY },
      completedDailySteps: ['step-fsrs'],
      completedUnitIds: ['unit-a1-1'],
      cefrLevel: 'B2',
      typingWpmBest: 62,
      xpTotal: 1_450,
      wordFamiliarity: {
        architecture: 4,
        latency: 5,
        resilient: 3,
        scalability: 4,
        tradeoff: 3,
        eloquent: 2,
        bottleneck: 3,
      },
      dailyActivityLog: seededLog,
      dictationScores: [],
      writingBandHistory: [],
      matchBestSec: null,
      speakingMetricsHistory: [],
    },
    memoryLedger: DEFAULT_MEMORY_LEDGER,
    writingDrafts: {},
    writingHistory: {},
    customArticles: [],
    customScenarios: [],
    tutorSessions: {},
    notificationHistory: [],
    reviewHistory: [],
  };
}

/**
 * Clean Learner Profile (zero fake hours/streak, fresh FSRS deck ready to study).
 */
export function createCleanStartState(): TEnglishState {
  const base = createDefaultState();
  return {
    ...base,
    stats: {
      ...base.stats,
      immersionMinutes: 0,
      streakDays: 0,
      streakFreezesLeft: 2,
      dailyMinutesDone: 0,
      lastActiveDate: getTodayIsoDate(),
      pronunciationScores: [],
      completedDailySteps: [],
      completedUnitIds: [],
      cefrLevel: 'A2',
      typingWpmBest: 0,
      xpTotal: 0,
      wordFamiliarity: {},
      dailyActivityLog: {},
      dictationScores: [],
      writingBandHistory: [],
      matchBestSec: null,
      speakingMetricsHistory: [],
    },
    memoryLedger: [],
    writingDrafts: {},
    writingHistory: {},
    customArticles: [],
    customScenarios: [],
    tutorSessions: {},
    notificationHistory: [],
    reviewHistory: [],
  };
}

export function hydrateState(parsed: Partial<TEnglishState>): TEnglishState {
  const fallback = createDefaultState();
  const providerRaw = parsed.settings?.aiConfig?.provider as string | undefined;
  const safeProvider: AIConfig['provider'] =
    providerRaw === 'openai' ||
    providerRaw === 'gemini' ||
    providerRaw === 'claude' ||
    providerRaw === 'openai-compatible' ||
    providerRaw === 'ollama'
      ? providerRaw
      : 'builtin';

  const ttsEngineRaw = parsed.settings?.ttsConfig?.engine as string | undefined;
  const safeTtsEngine: SpeechEngine =
    ttsEngineRaw === 'vieneu' || ttsEngineRaw === 'hybrid' || ttsEngineRaw === 'system'
      ? ttsEngineRaw
      : 'system';

  const activityLog =
    parsed.stats?.dailyActivityLog && Object.keys(parsed.stats.dailyActivityLog).length > 0
      ? parsed.stats.dailyActivityLog
      : parsed.stats?.immersionMinutes === 0
        ? {}
        : fallback.stats.dailyActivityLog;

  // Merge new built-in cards seamlessly if upgrading from older version with fewer cards
  let mergedCards = Array.isArray(parsed.cards) && (parsed.cards.length > 0 || (parsed.updatedAt ?? 0) > 0) ? parsed.cards : fallback.cards;
  if (!parsed.updatedAt && Array.isArray(parsed.cards) && parsed.cards.length > 0 && parsed.cards.length < 35) {
    const existingWords = new Set(parsed.cards.map((c) => c.word.toLowerCase()));
    const extras = INITIAL_FSRS_CARDS.filter((c) => !existingWords.has(c.word.toLowerCase()));
    if (extras.length > 0) {
      mergedCards = [...parsed.cards, ...extras];
    }
  }

  const today = getTodayIsoDate();
  const lastDate = parsed.stats?.lastActiveDate ?? today;
  const dailyMinutesDone = lastDate === today ? (parsed.stats?.dailyMinutesDone ?? fallback.stats.dailyMinutesDone) : 0;
  const completedDailySteps = lastDate === today ? (parsed.stats?.completedDailySteps ?? fallback.stats.completedDailySteps) : [];
  const realStreak = computeRealStreakDays(activityLog);

  return {
    updatedAt: Number.isFinite(parsed.updatedAt) ? Math.max(0, parsed.updatedAt!) : 0,
    snooze: parsed.snooze && Number.isFinite(parsed.snooze.until) &&
      mergedCards.some((c) => c.id === parsed.snooze?.cardId) ? parsed.snooze : undefined,
    cards: mergedCards,
    settings: {
      ...fallback.settings,
      ...(parsed.settings ?? {}),
      aiConfig: {
        ...fallback.settings.aiConfig,
        ...(parsed.settings?.aiConfig ?? {}),
        provider: safeProvider,
      },
      ttsConfig: {
        ...fallback.settings.ttsConfig,
        ...(parsed.settings?.ttsConfig ?? {}),
        engine: safeTtsEngine,
      },
      vocabNotifications: {
        ...fallback.settings.vocabNotifications,
        ...(parsed.settings?.vocabNotifications ?? {}),
      },
    },
    stats: {
      ...fallback.stats,
      ...(parsed.stats ?? {}),
      dailyMinutesDone,
      completedDailySteps,
      lastActiveDate: today,
      streakDays: realStreak,
      phonemeMastery: {
        ...fallback.stats.phonemeMastery,
        ...(parsed.stats?.phonemeMastery ?? {}),
      },
      wordFamiliarity:
        parsed.stats?.wordFamiliarity !== undefined
          ? parsed.stats.wordFamiliarity
          : fallback.stats.wordFamiliarity,
      dailyActivityLog: activityLog,
      dictationScores: Array.isArray(parsed.stats?.dictationScores)
        ? parsed.stats.dictationScores.filter((n) => typeof n === 'number' && Number.isFinite(n)).slice(-20)
        : [],
      writingBandHistory: Array.isArray(parsed.stats?.writingBandHistory)
        ? parsed.stats.writingBandHistory.filter((n) => typeof n === 'number' && Number.isFinite(n)).slice(-20)
        : [],
      matchBestSec:
        typeof parsed.stats?.matchBestSec === 'number' && Number.isFinite(parsed.stats.matchBestSec)
          ? parsed.stats.matchBestSec
          : null,
      speakingMetricsHistory: Array.isArray(parsed.stats?.speakingMetricsHistory)
        ? parsed.stats.speakingMetricsHistory.slice(-20)
        : [],
    },
    memoryLedger: Array.isArray(parsed.memoryLedger) ? parsed.memoryLedger : fallback.memoryLedger,
    writingDrafts: isPlainObject(parsed.writingDrafts) ? parsed.writingDrafts as Record<string, string> : {},
    writingHistory:
      isPlainObject(parsed.writingHistory)
        ? Object.fromEntries(
            Object.entries(parsed.writingHistory).map(([k, v]) => [
              k,
              Array.isArray(v) ? v.slice(-10) : [],
            ])
          )
        : {},
    customArticles: Array.isArray(parsed.customArticles) ? parsed.customArticles.slice(0, 30) : [],
    customScenarios: Array.isArray(parsed.customScenarios) ? parsed.customScenarios.slice(0, 20) : [],
    tutorSessions: isPlainObject(parsed.tutorSessions) ? parsed.tutorSessions as Record<string, SavedTutorSession> : {},
    notificationHistory: Array.isArray(parsed.notificationHistory) ? parsed.notificationHistory.slice(0, 500) : [],
    reviewHistory: Array.isArray(parsed.reviewHistory) ? parsed.reviewHistory.slice(-1000) : [],
  };
}

export function loadState(): TEnglishState {
  try {
    const raw = typeof window !== 'undefined' && window.localStorage?.getItem(STORAGE_KEY);
    if (raw) return hydrateState(JSON.parse(raw));
  } catch {
    // Storage can be disabled by the WebView. Hydration still checks IndexedDB.
  }
  return createDefaultState();
}

export async function saveState(state: TEnglishState): Promise<boolean> {
  const snapshot = state.updatedAt ? state : { ...state, updatedAt: Date.now() };
  let localSaved = false;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        let existingUpdatedAt = 0;
        try {
          const parsedExisting = JSON.parse(raw) as { updatedAt?: unknown };
          if (parsedExisting && typeof parsedExisting === 'object' && Number.isFinite(parsedExisting.updatedAt)) {
            existingUpdatedAt = Number(parsedExisting.updatedAt);
          }
        } catch {
          // Corrupted localStorage JSON — proceed to overwrite & self-heal
          existingUpdatedAt = 0;
        }
        if (existingUpdatedAt > snapshot.updatedAt) return true;
      }
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
      localSaved = true;
    }
  } catch {
    // IndexedDB can still store the full snapshot when localStorage is full.
  }
  const durableSaved = await saveStateToIdb(snapshot);
  return localSaved || durableSaved;
}

export function exportStateBackup(state: TEnglishState, includeSecrets = false): string {
  const sanitized: TEnglishState = {
    ...state,
    settings: {
      ...state.settings,
      aiConfig: {
        ...state.settings.aiConfig,
        apiKey: includeSecrets ? state.settings.aiConfig.apiKey : '',
      },
      ttsConfig: {
        ...state.settings.ttsConfig,
        vieneuToken: includeSecrets ? state.settings.ttsConfig.vieneuToken : '',
      },
    },
  };
  return JSON.stringify({ version: 3, exportedAt: new Date().toISOString(), data: sanitized }, null, 2);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isSafeHttpOrEmptyUrl(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function importStateBackup(rawJson: string): TEnglishState {
  const parsed = JSON.parse(rawJson) as { version?: number; data?: Partial<TEnglishState> } | Partial<TEnglishState>;
  const candidate =
    parsed && typeof parsed === 'object' && 'data' in parsed && parsed.data
      ? parsed.data
      : (parsed as Partial<TEnglishState>);

  if (!isPlainObject(candidate) || !Array.isArray(candidate.cards)) {
    throw new Error('Tệp backup JSON không hợp lệ hoặc thiếu danh sách thẻ FSRS.');
  }
  const stats = candidate.stats;
  if ((stats !== undefined && !isPlainObject(stats)) ||
      (candidate.settings !== undefined && !isPlainObject(candidate.settings))) {
    throw new Error('Tiến độ hoặc cài đặt học không hợp lệ.');
  }
  const notifications = candidate.settings?.vocabNotifications;
  const aiCfg = candidate.settings?.aiConfig;
  const ttsCfg = candidate.settings?.ttsConfig;
  const invalidNumbers = (values: unknown[]) => values.some((n) => n !== undefined && !Number.isFinite(n));
  if (invalidNumbers([stats?.immersionMinutes, stats?.dailyMinutesDone, stats?.typingWpmBest, stats?.xpTotal,
      stats?.streakFreezesLeft,
      candidate.settings?.desiredRetention, candidate.settings?.dailyGoalMinutes, notifications?.intervalMinutes,
      notifications?.dailyCap, notifications?.quietStartHour, notifications?.quietEndHour]) ||
      (stats?.streakFreezesLeft !== undefined && (stats.streakFreezesLeft < 0 || stats.streakFreezesLeft > 14)) ||
      [stats?.completedDailySteps, stats?.completedUnitIds].some((list) =>
        list !== undefined && (!Array.isArray(list) || list.some((id) => typeof id !== 'string'))) ||
      [stats?.pronunciationScores, stats?.dictationScores, stats?.writingBandHistory].some((list) =>
        list !== undefined && (!Array.isArray(list) || invalidNumbers(list))) ||
      (stats?.speakingMetricsHistory !== undefined && (!Array.isArray(stats.speakingMetricsHistory) ||
        stats.speakingMetricsHistory.some((m) =>
          !isPlainObject(m) || typeof m.date !== 'string' ||
          ![m.wpm, m.fillerRate, m.overallBand].every(Number.isFinite)))) ||
      [stats?.dailyActivityLog, stats?.phonemeMastery, stats?.wordFamiliarity].some((map) =>
        map !== undefined && (!isPlainObject(map) || invalidNumbers(Object.values(map)))) ||
      !isSafeHttpOrEmptyUrl(aiCfg?.baseUrl) ||
      !isSafeHttpOrEmptyUrl(aiCfg?.ollamaUrl) ||
      !isSafeHttpOrEmptyUrl(ttsCfg?.vieneuUrl)) {
    throw new Error('Tiến độ hoặc cài đặt học không hợp lệ.');
  }
  const ids = new Set<string>();
  for (const [index, card] of candidate.cards.entries()) {
    if (!card || typeof card.id !== 'string' || !card.id.trim() || ids.has(card.id) ||
      ![card.word, card.ipa, card.pos, card.deck, card.meaningVi, card.meaningEn, card.clozeSentence,
        card.clozeAnswer, card.translationVi, card.mnemonic, card.nuance, card.cefr].every((x) => typeof x === 'string') ||
      !card.word.trim() || !['new', 'learning', 'review', 'relearning'].includes(card.state) ||
      ![card.stability, card.difficulty, card.elapsedDays, card.scheduledDays, card.reps, card.lapses, card.due].every(Number.isFinite) ||
      (card.lastReview !== null && !Number.isFinite(card.lastReview)) ||
      ![card.collocations, card.wordFamily].every((v) => Array.isArray(v) && v.every((w) => typeof w === 'string'))) {
      throw new Error(`Thẻ số ${index + 1} thiếu dữ liệu, sai định dạng hoặc trùng ID.`);
    }
    ids.add(card.id);
  }
  if ((candidate.memoryLedger !== undefined && (!Array.isArray(candidate.memoryLedger) ||
        candidate.memoryLedger.some((m) =>
          !isPlainObject(m) ||
          ![m.id, m.mistakePattern, m.targetVocab, m.userGoal].every((s) => typeof s === 'string') ||
          !Number.isFinite(m.lastPracticedAt) ||
          typeof m.resolved !== 'boolean'))) ||
      (candidate.writingDrafts !== undefined && (!isPlainObject(candidate.writingDrafts) ||
        Object.values(candidate.writingDrafts).some((d) => typeof d !== 'string'))) ||
      (candidate.writingHistory !== undefined && (!isPlainObject(candidate.writingHistory) ||
        Object.values(candidate.writingHistory).some((list) =>
          !Array.isArray(list) ||
          list.some((snap) =>
            !isPlainObject(snap) ||
            typeof snap.id !== 'string' ||
            typeof snap.text !== 'string' ||
            typeof snap.tone !== 'string' ||
            ![snap.timestamp, snap.overallBand, snap.wordCount].every(Number.isFinite))))) ||
      (candidate.tutorSessions !== undefined && (!isPlainObject(candidate.tutorSessions) ||
        Object.values(candidate.tutorSessions).some((s) => !isPlainObject(s) || !Array.isArray(s.turns) || !Array.isArray(s.completedMissions)))) ||
      (candidate.reviewHistory !== undefined && (!Array.isArray(candidate.reviewHistory) ||
        candidate.reviewHistory.some((r) => !isPlainObject(r) || !Number.isFinite(r.reviewedAt) || ![1,2,3,4].includes(r.rating)))) ||
      (candidate.notificationHistory !== undefined && (!Array.isArray(candidate.notificationHistory) ||
        candidate.notificationHistory.some((n) => !isPlainObject(n) || !Number.isFinite(n.notifiedAt)))) ||
      (candidate.customArticles !== undefined && (!Array.isArray(candidate.customArticles) ||
        candidate.customArticles.some((a) => !isPlainObject(a) || !Array.isArray(a.sentences) || !Array.isArray(a.vocabPreview)))) ||
      (candidate.customScenarios !== undefined && (!Array.isArray(candidate.customScenarios) ||
        candidate.customScenarios.some((s) => !isPlainObject(s) || !Array.isArray(s.missions) || !Array.isArray(s.targetVocab))))) {
    throw new Error('Lịch sử học hoặc nội dung tùy chỉnh không hợp lệ.');
  }
  return hydrateState(candidate);
}
