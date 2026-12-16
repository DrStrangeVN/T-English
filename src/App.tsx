import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  isCardQueueEligible,
  scheduleCard,
  type FsrsCard,
  type FsrsRating,
  type ReviewLogEntry,
} from './core/fsrs/fsrsEngine';
import {
  buildVocabQuizChoices,
  countNotificationsToday,
  isWithinQuietHours,
  pickNextNotificationCard,
} from './core/fsrs/vocabNotifier';
import { lookupCoreLexicon } from './data/coreLexicon';
import { wordToIpa } from './core/phonetics/ipaScorer';
import {
  configureSpeechEngine,
  hasNativeMacBridge,
  notifyMacNativeHost,
  notifyMacStateSync,
  readClipboardText,
  setMacGlobalHotkey,
  showNativeVocabNotification,
  signalMcpReadyToMacHost,
  speakBilingual,
  speakEnglish,
  speakVietnamese,
  stopSpeaking,
  syncMcpStateToMacHost,
} from './core/phonetics/speechIO';
import { setSoundEffectsEnabled } from './core/phonetics/soundEffects';
import {
  STORAGE_KEY,
  applyStreakFreeze,
  bumpDailyActivity,
  computeRealStreakDays,
  createCleanStartState,
  createDefaultState,
  exportStateBackup,
  getTodayIsoDate,
  hydrateState,
  loadState,
  saveState,
  type AppSettings,
  type TEnglishState,
  type ViewportPreview,
  type VocabNotificationLogItem,
  type VocabNotifyStyle,
  type WritingRevisionSnapshot,
} from './core/storage/db';
import type { ReaderArticle } from './data/readerArticles';
import { loadStateFromIdb } from './core/storage/indexedDbStore';
import {
  IconBellRing,
  IconBook,
  IconCards,
  IconCurriculum,
  IconDashboard,
  IconKeyboard,
  IconLogo,
  IconPen,
  IconSettings,
  IconSidebar,
  IconSparkChat,
  IconWaveform,
} from './components/icons/Icons';
import { TopHeader } from './components/layout/TopHeader';
import { MenuBarPopover } from './components/layout/MenuBarPopover';
import { FloatingMiniDock } from './components/common/FloatingMiniDock';
import { VocabNotificationPopup } from './components/common/VocabNotificationPopup';
import { DashboardView } from './components/modules/DashboardView';

const CommandPalette = lazy(() =>
  import('./components/layout/CommandPalette').then((m) => ({ default: m.CommandPalette }))
);
const KeyboardShortcutsModal = lazy(() =>
  import('./components/common/KeyboardShortcutsModal').then((m) => ({ default: m.KeyboardShortcutsModal }))
);

const CurriculumView = lazy(() =>
  import('./components/modules/CurriculumView').then((m) => ({ default: m.CurriculumView }))
);
const ShadowingStudio = lazy(() =>
  import('./components/modules/ShadowingStudio').then((m) => ({ default: m.ShadowingStudio }))
);
const AITutorView = lazy(() =>
  import('./components/modules/AITutorView').then((m) => ({ default: m.AITutorView }))
);
const WritingStudioView = lazy(() =>
  import('./components/modules/WritingStudioView').then((m) => ({ default: m.WritingStudioView }))
);
const FSRSDeckView = lazy(() =>
  import('./components/modules/FSRSDeckView').then((m) => ({ default: m.FSRSDeckView }))
);
const ImmersiveReader = lazy(() =>
  import('./components/modules/ImmersiveReader').then((m) => ({ default: m.ImmersiveReader }))
);
const QwertyDictation = lazy(() =>
  import('./components/modules/QwertyDictation').then((m) => ({ default: m.QwertyDictation }))
);
const SettingsView = lazy(() =>
  import('./components/layout/SettingsView').then((m) => ({ default: m.SettingsView }))
);

export type NavTab =
  | 'dashboard'
  | 'curriculum'
  | 'shadowing'
  | 'tutor'
  | 'writing'
  | 'fsrs'
  | 'reader'
  | 'qwerty'
  | 'settings';

const TAB_META: Record<
  NavTab,
  { label: string; title: string; subtitle: string; badge: string }
> = {
  dashboard: {
    label: 'Dashboard',
    title: 'Learning Studio',
    subtitle: 'Phiên học hôm nay · 6 kỹ năng · Known Words · MCP v6',
    badge: 'v6.0',
  },
  curriculum: {
    label: 'Lộ trình CEFR',
    title: 'Lộ trình CEFR',
    subtitle: '10 Units A1→C2, Smart Grammar Review & 24 Phrasal Verbs',
    badge: 'A1–C2',
  },
  shadowing: {
    label: 'Shadowing IPA',
    title: 'Shadowing IPA',
    subtitle: 'Voice Mirror A/B, 5-Pillar Speech Analyzer & Weak-IPA',
    badge: 'ELSA Lab',
  },
  tutor: {
    label: 'AI Roleplay',
    title: 'AI Roleplay',
    subtitle: '12 Roleplay · Speak Pattern Drills · Bilingual Rescue',
    badge: 'Speak AI',
  },
  writing: {
    label: 'Writing Studio',
    title: 'Writing Studio',
    subtitle: '4 Tone Modes, Style X-Ray, Revision Delta & Ludwig',
    badge: 'Band 8.5',
  },
  fsrs: {
    label: 'FSRS & Từ vựng',
    title: 'FSRS & Từ vựng',
    subtitle: 'True Retention, Leeches, Anki CSV & 5-Min Sprint',
    badge: 'FSRS v5',
  },
  reader: {
    label: 'Engoo Reader',
    title: 'Engoo Reader',
    subtitle: 'LingQ i+1 % · Karaoke Mode · SRT/VTT · Phrase Mining',
    badge: '5-Step',
  },
  qwerty: {
    label: 'Qwerty Lab',
    title: 'Qwerty Lab',
    subtitle: 'Gõ Zen Mode & Nghe chép LCS 12 bài nói nối',
    badge: 'Dictation',
  },
  settings: {
    label: 'Cài đặt',
    title: 'Cài đặt',
    subtitle: 'Liquid Glass · 12 AI Hosts · MCP v6 (23 Tools) · VieNeu',
    badge: 'MCP v6',
  },
};

let cardIdCounter = 0;
function nextUniqueCardId(prefix = 'card'): string {
  cardIdCounter += 1;
  return `${prefix}-${Date.now()}-${cardIdCounter}-${Math.random().toString(36).slice(2, 6)}`;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function ensureClozeSentence(word: string, rawSentence: string): string {
  const cleanWord = word.trim();
  const trimmed = rawSentence.trim();
  if (!trimmed) return `We should use {{${cleanWord}}} naturally in real contexts.`;
  if (trimmed.includes('{{') && trimmed.includes('}}')) return trimmed;
  const re = new RegExp(`\\b${escapeRegExp(cleanWord)}\\b`, 'i');
  return re.test(trimmed) ? trimmed.replace(re, `{{${cleanWord}}}`) : `${trimmed} ({{${cleanWord}}})`;
}

function normalizeIncomingMcpCard(payload: Record<string, unknown>): FsrsCard {
  const word = String(payload.word ?? '').trim();
  const meaningVi = String(payload.meaningVi ?? '').trim();
  const now = Date.now();
  const ipa = typeof payload.ipa === 'string' && payload.ipa.trim() ? payload.ipa.trim() : `/${wordToIpa(word)}/`;
  const clozeSentence = ensureClozeSentence(word, typeof payload.clozeSentence === 'string' ? payload.clozeSentence : '');
  const cefrRaw = String(payload.cefr ?? 'B2').toUpperCase();
  const cefr: FsrsCard['cefr'] =
    cefrRaw === 'A1' || cefrRaw === 'A2' || cefrRaw === 'B1' || cefrRaw === 'B2' || cefrRaw === 'C1' || cefrRaw === 'C2'
      ? cefrRaw
      : 'B2';
  const stateRaw = String(payload.state ?? 'new');
  const cardState: FsrsCard['state'] =
    stateRaw === 'learning' || stateRaw === 'review' || stateRaw === 'relearning' ? stateRaw : 'new';

  return {
    id: typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : nextUniqueCardId('mcp-card'),
    word,
    ipa,
    pos: typeof payload.pos === 'string' && payload.pos.trim() ? payload.pos.trim() : 'vocab',
    meaningVi,
    meaningEn: typeof payload.meaningEn === 'string' && payload.meaningEn.trim() ? payload.meaningEn.trim() : 'Captured via T-English MCP',
    clozeSentence,
    clozeAnswer: typeof payload.clozeAnswer === 'string' && payload.clozeAnswer.trim() ? payload.clozeAnswer.trim() : word,
    translationVi: typeof payload.translationVi === 'string' && payload.translationVi.trim() ? payload.translationVi.trim() : meaningVi,
    wordFamily: Array.isArray(payload.wordFamily) && payload.wordFamily.length > 0 ? payload.wordFamily.map(String) : [word],
    collocations: Array.isArray(payload.collocations) && payload.collocations.length > 0 ? payload.collocations.map(String) : [`${word} in context`],
    nuance: typeof payload.nuance === 'string' && payload.nuance.trim() ? payload.nuance.trim() : 'Thẻ được đồng bộ từ MCP.',
    mnemonic: typeof payload.mnemonic === 'string' && payload.mnemonic.trim() ? payload.mnemonic.trim() : `Gắn "${word}" với ngữ cảnh: ${clozeSentence.replace(/\{\{|\}\}/g, '')}`,
    deck: typeof payload.deck === 'string' && payload.deck.trim() ? payload.deck.trim() : 'MCP Mined Deck',
    cefr,
    state: cardState,
    stability: Number.isFinite(Number(payload.stability)) ? Number(payload.stability) : 0,
    difficulty: Number.isFinite(Number(payload.difficulty)) ? Number(payload.difficulty) : 0,
    elapsedDays: Number.isFinite(Number(payload.elapsedDays)) ? Number(payload.elapsedDays) : 0,
    scheduledDays: Number.isFinite(Number(payload.scheduledDays)) ? Number(payload.scheduledDays) : 0,
    reps: Number.isFinite(Number(payload.reps)) ? Number(payload.reps) : 0,
    lapses: Number.isFinite(Number(payload.lapses)) ? Number(payload.lapses) : 0,
    lastReview: typeof payload.lastReview === 'number' && Number.isFinite(payload.lastReview) ? payload.lastReview : null,
    due: typeof payload.due === 'number' && Number.isFinite(payload.due) ? payload.due : now - 1000,
  };
}

interface LastRatingUndoSnapshot {
  card: FsrsCard;
  xpDelta: number;
  minutesDelta: number;
  dateKey: string;
  reviewLogId: string;
  prevStreakDays: number;
  prevLastActiveDate: string;
  prevDailyActivityCount: number;
  prevNotificationId?: string;
  prevNotificationOutcome?: VocabNotificationLogItem['outcome'];
}

function buildStructuralMcpDigest(s: TEnglishState): string {
  const famEntries = Object.entries(s.stats.wordFamiliarity);
  const famSum = famEntries.reduce((acc, [, lv]) => acc + lv, 0);
  return JSON.stringify({
    cards: s.cards.length,
    cardSig: s.cards
      .map(
        (c) =>
          `${c.id}:${c.word}:${c.ipa}:${c.meaningVi}:${c.clozeSentence}:${c.deck}:${c.reps}:${c.suspended ? 1 : 0}:${c.buriedUntil ?? 0}`
      )
      .join('|'),
    xp: s.stats.xpTotal,
    mins: s.stats.dailyMinutesDone,
    streak: s.stats.streakDays,
    cefr: s.stats.cefrLevel,
    known: famEntries.length,
    famSum,
    dict: s.stats.dictationScores?.length ?? 0,
    wbh: s.stats.writingBandHistory?.length ?? 0,
    smh: s.stats.speakingMetricsHistory?.length ?? 0,
    ledger: s.memoryLedger.map((m) => `${m.id}:${m.resolved}`).join(','),
    articles: s.customArticles.length,
    reviews: s.reviewHistory.length,
    wh: Object.keys(s.writingHistory).reduce((a, k) => a + (s.writingHistory[k]?.length ?? 0), 0),
    notifs: s.notificationHistory.length,
    notifCfg: s.settings.vocabNotifications,
    ret: s.settings.desiredRetention,
    goal: s.settings.dailyGoalMinutes,
  });
}

export const App: React.FC = () => {
  const [state, setSnapshot] = useState<TEnglishState>(() => loadState());
  const [hydrated, setHydrated] = useState(false);
  const hydratedRef = useRef(false);
  const setState = useCallback((action: React.SetStateAction<TEnglishState>) => {
    setSnapshot((prev) => {
      const next = typeof action === 'function' ? action(prev) : action;
      return { ...next, updatedAt: Math.max(Date.now(), prev.updatedAt + 1) };
    });
  }, []);
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const activeTabRef = useRef<NavTab>('dashboard');
  activeTabRef.current = activeTab;
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const lastNativeSyncRef = useRef('');
  const [preview, setPreview] = useState<ViewportPreview>('auto');
  const [tutorSeedPrompt, setTutorSeedPrompt] = useState<string | null>(null);
  const [openAddFormNonce, setOpenAddFormNonce] = useState(0);
  const [activeNotifCard, setActiveNotifCard] = useState<FsrsCard | null>(null);
  const [activeNotifStyleOverride, setActiveNotifStyleOverride] = useState<VocabNotifyStyle | undefined>(undefined);
  const [activeNotifNonce, setActiveNotifNonce] = useState(0);
  const [lastRatedSnapshot, setLastRatedSnapshot] = useState<LastRatingUndoSnapshot | null>(null);

  const saveTimerRef = useRef<number | null>(null);
  const mcpSyncTimerRef = useRef<number | null>(null);
  const lastMcpStructuralDigestRef = useRef<string>('');
  const lastMcpSliceRefs = useRef<{
    cards: TEnglishState['cards'];
    stats: TEnglishState['stats'];
    memoryLedger: TEnglishState['memoryLedger'];
    customArticles: TEnglishState['customArticles'];
    reviewHistory: TEnglishState['reviewHistory'];
    writingHistory: TEnglishState['writingHistory'];
    notificationHistory: TEnglishState['notificationHistory'];
    settings: TEnglishState['settings'];
  } | null>(null);
  const lastNotifyAtRef = useRef<number>(state.notificationHistory[0]?.notifiedAt ?? Date.now());
  const [saveFailed, setSaveFailed] = useState(false);
  const [queueEpoch, setQueueEpoch] = useState(0);
  const queueCards = useMemo(() => queueEpoch ? state.cards.slice() : state.cards, [state.cards, queueEpoch]);
  const stateRef = useRef(state);
  stateRef.current = state;

  const isMenuBarUrlMode = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('mode') === 'menubar';
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2800);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Sync global Web Audio sound effects mute flag and macOS Global Hotkey (⌥⌘T)
  useEffect(() => {
    setSoundEffectsEnabled(state.settings.soundEffectsEnabled);
  }, [state.settings.soundEffectsEnabled]);

  useEffect(() => {
    setMacGlobalHotkey(state.settings.globalHotkeyEnabled !== false);
  }, [state.settings.globalHotkeyEnabled]);

  // Never persist the synchronous fallback before the durable snapshot is loaded.
  useEffect(() => {
    let mounted = true;
    void loadStateFromIdb<Partial<TEnglishState>>().then((idbState) => {
      if (!mounted) return;
      setSnapshot((cur) => {
        const next = idbState && Array.isArray(idbState.cards) && (idbState.updatedAt ?? 0) > cur.updatedAt
          ? hydrateState(idbState) : cur;
        lastNotifyAtRef.current = next.notificationHistory[0]?.notifiedAt ?? lastNotifyAtRef.current;
        return next.updatedAt > 0 ? next : { ...next, updatedAt: Date.now() };
      });
      hydratedRef.current = true;
      setHydrated(true);
    });
    return () => { mounted = false; hydratedRef.current = false; };
  }, []);

  // Wake at the next due date, unbury time or local midnight, including after Mac sleep.
  useEffect(() => {
    if (!hydrated) return;
    const now = Date.now();
    const midnight = new Date(now);
    midnight.setHours(24, 0, 0, 0);
    let wakeAt = midnight.getTime();
    for (const card of state.cards) {
      if (card.suspended) continue;
      if (card.buriedUntil && card.buriedUntil > now) wakeAt = Math.min(wakeAt, card.buriedUntil);
      if (card.state !== 'new' && card.due > now) wakeAt = Math.min(wakeAt, card.due);
    }
    const refresh = () => {
      if (Date.now() < wakeAt && stateRef.current.stats.lastActiveDate === getTodayIsoDate()) return;
      setQueueEpoch((v) => v + 1);
      if (stateRef.current.stats.lastActiveDate !== getTodayIsoDate()) {
        setState((prev) => ({ ...prev, stats: {
          ...prev.stats, lastActiveDate: getTodayIsoDate(), dailyMinutesDone: 0, completedDailySteps: [],
          streakDays: computeRealStreakDays(prev.stats.dailyActivityLog),
        } }));
        setLastRatedSnapshot(null);
      }
    };
    const timer = window.setTimeout(refresh, wakeAt - now);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [hydrated, state.cards, queueEpoch, setState]);

  // Split persistence: localStorage + IDB + Popover sync at 350ms
  useEffect(() => {
    if (!hydrated) return;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void saveState(state).then((saved) => {
        if (!hydratedRef.current || stateRef.current !== state) return;
        setSaveFailed(!saved);
        if (saved) notifyMacStateSync();
      });
    }, 350);
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, [state, hydrated]);

  // Separate MCP host sync: 1,200ms for structural changes, 3,000ms idle for writingDrafts-only churn, disabled in MenuBarPopover
  useEffect(() => {
    if (!hydrated || isMenuBarUrlMode) return;
    const prevSlices = lastMcpSliceRefs.current;
    const nonDraftSliceChanged =
      !prevSlices ||
      prevSlices.cards !== state.cards ||
      prevSlices.stats !== state.stats ||
      prevSlices.memoryLedger !== state.memoryLedger ||
      prevSlices.customArticles !== state.customArticles ||
      prevSlices.reviewHistory !== state.reviewHistory ||
      prevSlices.writingHistory !== state.writingHistory ||
      prevSlices.notificationHistory !== state.notificationHistory ||
      prevSlices.settings !== state.settings;
    let isStructural = false;
    let nextDigest = lastMcpStructuralDigestRef.current;
    if (nonDraftSliceChanged) {
      lastMcpSliceRefs.current = {
        cards: state.cards,
        stats: state.stats,
        memoryLedger: state.memoryLedger,
        customArticles: state.customArticles,
        reviewHistory: state.reviewHistory,
        writingHistory: state.writingHistory,
        notificationHistory: state.notificationHistory,
        settings: state.settings,
      };
      nextDigest = buildStructuralMcpDigest(state);
      isStructural = nextDigest !== lastMcpStructuralDigestRef.current;
    }
    const delayMs = isStructural ? 1200 : 3000;
    if (mcpSyncTimerRef.current) window.clearTimeout(mcpSyncTimerRef.current);
    mcpSyncTimerRef.current = window.setTimeout(() => {
      lastMcpStructuralDigestRef.current = nextDigest;
      syncMcpStateToMacHost(exportStateBackup(stateRef.current, false));
    }, delayMs);
    return () => {
      if (mcpSyncTimerRef.current) window.clearTimeout(mcpSyncTimerRef.current);
    };
  }, [state, hydrated, isMenuBarUrlMode]);

  // Ensure immediate flush (localStorage + MCP host sync) on unload / pagehide
  useEffect(() => {
    const flush = () => {
      if (!hydratedRef.current) return;
      saveState(stateRef.current);
      if (!isMenuBarUrlMode) {
        syncMcpStateToMacHost(exportStateBackup(stateRef.current, false));
      }
    };
    window.addEventListener('beforeunload', flush);
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      window.removeEventListener('pagehide', flush);
    };
  }, [isMenuBarUrlMode]);

  useEffect(() => {
    let mounted = true;
    const handleExternalSync = async () => {
      const local = loadState();
      const durable = await loadStateFromIdb<TEnglishState>();
      if (!mounted) return;
      const incoming = durable && Array.isArray(durable.cards) && durable.updatedAt > local.updatedAt
        ? hydrateState(durable) : local;
      if (incoming.updatedAt <= stateRef.current.updatedAt) return;
      lastNotifyAtRef.current = incoming.notificationHistory[0]?.notifiedAt ?? Date.now();
      setLastRatedSnapshot(null);
      setSnapshot((cur) => incoming.updatedAt > cur.updatedAt ? incoming : cur);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === STORAGE_KEY) {
        handleExternalSync();
      }
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('tenglish-sync', handleExternalSync);
    return () => {
      mounted = false;
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('tenglish-sync', handleExternalSync);
    };
  }, []);

  useEffect(() => {
    configureSpeechEngine(state.settings.ttsConfig);
  }, [state.settings.ttsConfig]);

  useEffect(() => {
    const body = document.body;
    const { theme, glass, reduceTransparency } = state.settings;
    body.classList.toggle('light', theme === 'light');
    body.classList.toggle('glass-clear', glass === 'clear');
    body.classList.toggle('glass-solid', glass === 'solid');
    body.classList.toggle('reduce-transparency', reduceTransparency);
    body.classList.toggle('sb-off', sidebarCollapsed);
    body.classList.toggle('mobile-nav-open', mobileDrawerOpen);

    const isNativeMac =
      typeof navigator !== 'undefined' &&
      /macintosh/i.test(navigator.userAgent) &&
      Boolean(
        (window as unknown as { webkit?: { messageHandlers?: { tenglish?: unknown } } }).webkit
          ?.messageHandlers?.tenglish
      );
    body.classList.toggle('native-macos', isNativeMac);

    const now = Date.now();
    const dueCount = queueCards.filter(
      (c) => isCardQueueEligible(c, now) && (c.state === 'new' || c.due <= now)
    ).length;
    const statusSummary = `${state.stats.streakDays}d streak · ${dueCount} due · CEFR ${state.stats.cefrLevel}`;
    const syncSig = `${theme}|${glass}|${reduceTransparency}|${statusSummary}`;
    if (lastNativeSyncRef.current !== syncSig) {
      lastNativeSyncRef.current = syncSig;
      notifyMacNativeHost({
        theme,
        glass,
        reduceTransparency,
        statusSummary,
      });
    }
  }, [state.settings, queueCards, state.stats.streakDays, state.stats.cefrLevel, sidebarCollapsed, mobileDrawerOpen]);

  const handleRateCard = useCallback(
    (
      cardId: string,
      rating: FsrsRating,
      notifOutcome?: 'remembered' | 'again' | 'quiz-correct' | 'quiz-wrong'
    ): boolean => {
      const curState = stateRef.current;
      const targetBefore = curState.cards.find((c) => c.id === cardId) ?? null;
      if (!targetBefore) return false;
      const now = Date.now();
      const dateKey = getTodayIsoDate(now);
      const xpDelta = rating >= 3 ? 15 : 5;
      const minutesDelta = 1;
      const reviewLogId = `rev-${now}-${Math.random().toString(36).slice(2, 6)}`;
      const topNotif = curState.notificationHistory[0];
      const willTouchNotif = Boolean(notifOutcome && topNotif && topNotif.cardId === cardId);

      setLastRatedSnapshot({
        card: targetBefore,
        xpDelta,
        minutesDelta,
        dateKey,
        reviewLogId,
        prevStreakDays: curState.stats.streakDays,
        prevLastActiveDate: curState.stats.lastActiveDate,
        prevDailyActivityCount: curState.stats.dailyActivityLog[dateKey] ?? 0,
        prevNotificationId: willTouchNotif ? topNotif.id : undefined,
        prevNotificationOutcome: willTouchNotif ? topNotif.outcome : undefined,
      });

      const reviewEntry: ReviewLogEntry = {
        id: reviewLogId,
        cardId,
        rating,
        reviewedAt: now,
        stabilityBefore: targetBefore.stability,
        stateBefore: targetBefore.state,
      };

      setState((prev) => {
        if (!prev.cards.some((c) => c.id === cardId)) return prev;
        const nextLog = bumpDailyActivity(prev.stats.dailyActivityLog, 1, now);
        const nextHistory = notifOutcome
          ? prev.notificationHistory.map((item, i) =>
              i === 0 && item.cardId === cardId ? { ...item, outcome: notifOutcome } : item
            )
          : prev.notificationHistory;

        return {
          ...prev,
          cards: prev.cards.map((c) =>
            c.id === cardId
              ? scheduleCard(c, rating, now, prev.settings.desiredRetention)
              : c
          ),
          stats: {
            ...prev.stats,
            dailyMinutesDone: prev.stats.dailyMinutesDone + minutesDelta,
            immersionMinutes: prev.stats.immersionMinutes + minutesDelta,
            xpTotal: (prev.stats.xpTotal ?? 0) + xpDelta,
            lastActiveDate: dateKey,
            dailyActivityLog: nextLog,
            streakDays: computeRealStreakDays(nextLog, now),
          },
          notificationHistory: nextHistory,
          reviewHistory: [...prev.reviewHistory, reviewEntry].slice(-1000),
        };
      });
      return true;
    },
    [setState]
  );

  const handleUndoLastRating = useCallback(() => {
    if (!lastRatedSnapshot) return;
    const snap = lastRatedSnapshot;
    setState((prev) => {
      const nextLog = { ...prev.stats.dailyActivityLog };
      const currentDayCount = nextLog[snap.dateKey] ?? 0;
      const decremented = Math.max(0, currentDayCount - 1);
      if (decremented <= 0) {
        delete nextLog[snap.dateKey];
      } else {
        nextLog[snap.dateKey] = decremented;
      }
      const noOtherTodayActivity = currentDayCount <= snap.prevDailyActivityCount + 1;
      const nextStreak = noOtherTodayActivity
        ? snap.prevStreakDays
        : computeRealStreakDays(nextLog);
      const nextLastActiveDate = noOtherTodayActivity
        ? snap.prevLastActiveDate
        : prev.stats.lastActiveDate;
      const nextNotifHistory =
        snap.prevNotificationId && snap.prevNotificationOutcome
          ? prev.notificationHistory.map((item) =>
              item.id === snap.prevNotificationId
                ? { ...item, outcome: snap.prevNotificationOutcome! }
                : item
            )
          : prev.notificationHistory;

      return {
        ...prev,
        cards: prev.cards.map((c) => (c.id === snap.card.id ? snap.card : c)),
        stats: {
          ...prev.stats,
          xpTotal: Math.max(0, (prev.stats.xpTotal ?? 0) - snap.xpDelta),
          dailyMinutesDone: Math.max(0, prev.stats.dailyMinutesDone - snap.minutesDelta),
          immersionMinutes: Math.max(0, prev.stats.immersionMinutes - snap.minutesDelta),
          dailyActivityLog: nextLog,
          streakDays: nextStreak,
          lastActiveDate: nextLastActiveDate,
        },
        reviewHistory: prev.reviewHistory.filter((r) => r.id !== snap.reviewLogId),
        notificationHistory: nextNotifHistory,
      };
    });
    setLastRatedSnapshot(null);
    showToast(`Đã hoàn tác trọn vẹn lượt chấm thẻ "${snap.card.word}" (-${snap.xpDelta} XP)`);
  }, [lastRatedSnapshot, setState, showToast]);

  const handleEditCard = useCallback(
    (cardId: string, patch: Partial<Pick<FsrsCard, 'word' | 'ipa' | 'meaningVi' | 'clozeSentence' | 'deck' | 'mnemonic'>>) => {
      setState((prev) => ({
        ...prev,
        cards: prev.cards.map((c) => (c.id === cardId ? { ...c, ...patch } : c)),
      }));
      showToast('Đã cập nhật nội dung thẻ FSRS');
    },
    [showToast]
  );

  // Trigger a Smart Vocabulary Notification (Native macOS Desktop HUD OR In-App Floating Card — never double-popup!)
  const triggerVocabNotification = useCallback(
    (
      manual: boolean | 'snooze' = false,
      cardId?: string,
      styleOverride?: VocabNotifyStyle,
      excludeCardId?: string
    ) => {
      const cur = stateRef.current;
      const cfg = cur.settings.vocabNotifications;
      const now = Date.now();
      if (manual !== true) {
        // Snoozed reminders from manual popups may wake when cfg.enabled is false,
        // but still strictly honor quiet hours and daily cap.
        if (manual !== 'snooze' && !cfg.enabled) return;
        if (isWithinQuietHours(cfg, now)) return;
        if (countNotificationsToday(cur.notificationHistory, now) >= cfg.dailyCap) return;
      }

      const candidateCards = excludeCardId
        ? cur.cards.filter((c) => c.id !== excludeCardId)
        : cur.cards;
      const pool = candidateCards.length > 0 ? candidateCards : cur.cards;

      const card = cardId
        ? cur.cards.find((c) => c.id === cardId)
        : pickNextNotificationCard(pool, cfg, cur.notificationHistory, now);
      if (!card) {
        if (manual) showToast('Kho thẻ đang trống — hãy thêm thẻ từ vựng mới.');
        return;
      }

      const effectiveStyle = styleOverride ?? cfg.style;
      const suppressInAppPopup = cfg.useNativeHud && hasNativeMacBridge();
      lastNotifyAtRef.current = now;
      if (suppressInAppPopup) {
        setActiveNotifCard(null);
      } else {
        setActiveNotifStyleOverride(styleOverride);
        setActiveNotifCard(card);
        setActiveNotifNonce((n) => n + 1);
      }
      setState((prev) => ({
        ...prev,
        snooze: prev.snooze?.cardId === card.id ? undefined : prev.snooze,
        notificationHistory: [
          {
            id: `vn-${now}-${Math.random().toString(36).slice(2, 5)}`,
            cardId: card.id,
            word: card.word,
            ipa: card.ipa,
            meaningVi: card.meaningVi,
            notifiedAt: now,
            outcome: 'pending' as const,
          },
          ...prev.notificationHistory,
        ].slice(0, 500),
      }));

      if (cfg.useNativeHud) {
        showNativeVocabNotification({
          cardId: card.id,
          word: card.word,
          ipa: card.ipa,
          meaningVi: card.meaningVi,
          example: card.clozeSentence.replace(/\{\{|\}\}/g, ''),
          cefr: card.cefr,
          hideMeaning: effectiveStyle === 'quiz',
          quizChoices: effectiveStyle === 'quiz' ? buildVocabQuizChoices(card, cur.cards, card.reps) : undefined,
        });
      }

      if (cfg.autoSpeak) {
        speakBilingual(card.word, card.meaningVi);
      }
    },
    [showToast, setState]
  );

  const snoozeCard = useCallback((cardId: string) => {
    const until = Date.now() + 10 * 60_000;
    setState((prev) => ({ ...prev, snooze: { cardId, until } }));
    setActiveNotifCard(null);
    showToast('Sẽ nhắc lại từ vựng sau 10 phút');
  }, [showToast, setState]);

  useEffect(() => {
    if (isMenuBarUrlMode || !hydrated) return;
    const cfg = state.settings.vocabNotifications;
    if (!cfg.enabled && !state.snooze) return;
    let timer = 0;
    const schedule = () => {
      window.clearTimeout(timer);
      const cur = stateRef.current;
      const liveCfg = cur.settings.vocabNotifications;
      if (!liveCfg.enabled && !cur.snooze) return;
      const now = Date.now();
      const next = cur.snooze?.until ?? (lastNotifyAtRef.current + Math.max(1, liveCfg.intervalMinutes) * 60_000);
      if (now < next) {
        timer = window.setTimeout(schedule, Math.min(next - now, 2_147_483_647));
        return;
      }
      if (cur.snooze && !cur.cards.some((c) => c.id === cur.snooze?.cardId && isCardQueueEligible(c, now))) {
        setState((prev) => ({ ...prev, snooze: undefined }));
        return;
      }
      const triggerMode: boolean | 'snooze' = cur.snooze ? 'snooze' : false;
      triggerVocabNotification(triggerMode, cur.snooze?.cardId);
      if (liveCfg.enabled || cur.snooze) {
        // Retry blocked reminders at the next minute boundary while quiet hours or the cap apply.
        timer = window.setTimeout(schedule, 60_000 - (now % 60_000));
      }
    };
    const onWake = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      schedule();
    };
    timer = window.setTimeout(schedule, Math.max(0, Math.min(1000, (state.snooze?.until ?? Infinity) - Date.now())));
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
    };
  }, [isMenuBarUrlMode, hydrated, triggerVocabNotification, state.snooze, state.settings.vocabNotifications, state.notificationHistory, setState]);

  // Listen for actions clicked inside the Native macOS Floating Glass Vocab HUD (full 1..4 ratings, quiz outcomes & next chaining)
  useEffect(() => {
    const onHudAction = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        type: string;
        cardId: string;
        rating?: number;
        outcome?: 'remembered' | 'again' | 'quiz-correct' | 'quiz-wrong';
      }>).detail;
      if (!detail) return;
      const card = stateRef.current.cards.find((c) => c.id === detail.cardId);
      if (detail.type === 'speak' && card) {
        speakBilingual(`${card.word}. ${card.clozeSentence.replace(/\{\{|\}\}/g, '')}`, card.meaningVi);
      } else if (detail.type === 'rate' && card) {
        const rawR = Number(detail.rating);
        const r: FsrsRating =
          rawR === 1 || rawR === 2 || rawR === 3 || rawR === 4 ? (rawR as FsrsRating) : 3;
        const outcome: 'remembered' | 'again' | 'quiz-correct' | 'quiz-wrong' =
          detail.outcome === 'quiz-correct' ||
          detail.outcome === 'quiz-wrong' ||
          detail.outcome === 'again' ||
          detail.outcome === 'remembered'
            ? detail.outcome
            : r === 1
              ? 'again'
              : 'remembered';
        handleRateCard(card.id, r, outcome);
        setActiveNotifCard(null);
        const labels: Record<FsrsRating, string> = {
          1: `Đã xếp "${card.word}" ôn lại sớm (Again)`,
          2: `Đã chấm Khó "${card.word}" (Hard)`,
          3: `Tuyệt vời! Đã ghi nhớ "${card.word}" (Good · +15 XP)`,
          4: `Xuất sắc! Đã nắm chắc "${card.word}" (Easy · +15 XP)`,
        };
        showToast(labels[r]);
      } else if (detail.type === 'next') {
        triggerVocabNotification(true, undefined, undefined, detail.cardId || undefined);
      } else if (detail.type === 'open') {
        setActiveNotifCard(null);
        setActiveTab('fsrs');
      } else if (detail.type === 'snooze' && card) {
        snoozeCard(card.id);
      } else if (detail.type === 'dismiss') {
        const dismissedCardId = detail.cardId;
        if (dismissedCardId) {
          setState((prev) => ({
            ...prev,
            notificationHistory: prev.notificationHistory.map((item, i) =>
              i === 0 && item.cardId === dismissedCardId && item.outcome === 'pending'
                ? { ...item, outcome: 'dismissed' as const }
                : item
            ),
          }));
        }
        setActiveNotifCard(null);
      }
    };
    window.addEventListener('tenglish-vocab-hud-action', onHudAction);
    return () => window.removeEventListener('tenglish-vocab-hud-action', onHudAction);
  }, [handleRateCard, showToast, snoozeCard, triggerVocabNotification]);

  // Listen for live two-way MCP inbox commands dispatched by T-English macOS host
  useEffect(() => {
    const onMcpCommand = (ev: Event) => {
      const cmd = (ev as CustomEvent<{ type?: string; payload?: Record<string, unknown> }>).detail;
      if (!cmd?.type) return;
      const payload = cmd.payload ?? {};

      if (cmd.type === 'add_flashcard' && typeof payload.word === 'string' && typeof payload.meaningVi === 'string') {
        const word = payload.word.trim();
        if (!word) return;
        const alreadyExists = stateRef.current.cards.some(
          (c) => c.word.toLowerCase() === word.toLowerCase()
        );
        if (alreadyExists) return;
        const card = normalizeIncomingMcpCard(payload);
        // Update stateRef synchronously so same-batch trigger_vocab_hud / review_flashcard sees the card immediately
        stateRef.current = {
          ...stateRef.current,
          cards: [card, ...stateRef.current.cards],
        };
        setState((prev) => {
          if (prev.cards.some((c) => c.word.toLowerCase() === word.toLowerCase())) return prev;
          return { ...prev, cards: [card, ...prev.cards] };
        });
        showToast(`MCP đã thêm thẻ "${word}" vào FSRS v5`);
      } else if (cmd.type === 'review_flashcard' && typeof payload.cardId === 'string') {
        const ratingVal = Number(payload.rating);
        if (Number.isInteger(ratingVal) && ratingVal >= 1 && ratingVal <= 4) {
          if (handleRateCard(payload.cardId, ratingVal as FsrsRating)) {
            showToast('MCP đã đồng bộ kết quả ôn FSRS');
          }
        }
      } else if (cmd.type === 'trigger_vocab_hud') {
        const byId = typeof payload.cardId === 'string' && payload.cardId ? payload.cardId : undefined;
        const byWord =
          !byId && typeof payload.word === 'string' && payload.word
            ? stateRef.current.cards.find((c) => c.word.toLowerCase() === String(payload.word).toLowerCase())?.id
            : undefined;
        const requestedStyle: VocabNotifyStyle | undefined =
          payload.style === 'flash' ? 'flash' : payload.style === 'quiz' ? 'quiz' : undefined;
        triggerVocabNotification(true, byId ?? byWord, requestedStyle);
      } else if (cmd.type === 'import_article' && typeof payload.title === 'string') {
        const art = payload as unknown as ReaderArticle;
        if (!art.id || !Array.isArray(art.sentences) || art.sentences.length === 0) return;
        const dup = stateRef.current.customArticles.some((a) => a.id === art.id);
        if (dup) return;
        stateRef.current = {
          ...stateRef.current,
          customArticles: [art, ...stateRef.current.customArticles].slice(0, 30),
        };
        setState((prev) => {
          if (prev.customArticles.some((a) => a.id === art.id)) return prev;
          return { ...prev, customArticles: [art, ...prev.customArticles].slice(0, 30) };
        });
        showToast(`MCP đã nạp bài đọc "${payload.title}" vào Engoo Reader`);
      } else if (cmd.type === 'batch_add_flashcards' && Array.isArray(payload.cards)) {
        const existing = new Set(stateRef.current.cards.map((c) => c.word.toLowerCase()));
        const fresh: FsrsCard[] = [];
        for (const raw of payload.cards) {
          if (!raw || typeof raw !== 'object') continue;
          const cardObj = normalizeIncomingMcpCard(raw as Record<string, unknown>);
          if (!cardObj.word || existing.has(cardObj.word.toLowerCase())) continue;
          existing.add(cardObj.word.toLowerCase());
          fresh.push(cardObj);
        }
        if (fresh.length === 0) return;
        stateRef.current = {
          ...stateRef.current,
          cards: [...fresh, ...stateRef.current.cards],
        };
        setState((prev) => {
          const prevWords = new Set(prev.cards.map((c) => c.word.toLowerCase()));
          const unique = fresh.filter((c) => !prevWords.has(c.word.toLowerCase()));
          return unique.length > 0 ? { ...prev, cards: [...unique, ...prev.cards] } : prev;
        });
        showToast(`MCP đã thêm hàng loạt ${fresh.length} thẻ vào FSRS v5`);
      } else if (cmd.type === 'manage_memory_ledger') {
        const action = String(payload.action ?? '');
        if (action === 'add' && payload.item && typeof payload.item === 'object') {
          const item = payload.item as TEnglishState['memoryLedger'][number];
          if (!item.id || !item.mistakePattern) return;
          setState((prev) => {
            if (prev.memoryLedger.some((m) => m.id === item.id)) return prev;
            return { ...prev, memoryLedger: [item, ...prev.memoryLedger] };
          });
          showToast(`MCP đã ghi lỗi "${item.mistakePattern}" vào Memory Ledger`);
        } else if (action === 'resolve' && typeof payload.id === 'string') {
          const targetId = payload.id;
          setState((prev) => ({
            ...prev,
            memoryLedger: prev.memoryLedger.map((m) =>
              m.id === targetId ? { ...m, resolved: true, lastPracticedAt: Date.now() } : m
            ),
          }));
          showToast('MCP đã đánh dấu khắc phục 1 mục trong Memory Ledger');
        } else if (action === 'delete' && typeof payload.id === 'string') {
          const targetId = payload.id;
          setState((prev) => ({
            ...prev,
            memoryLedger: prev.memoryLedger.filter((m) => m.id !== targetId),
          }));
          showToast('MCP đã xóa 1 mục khỏi Memory Ledger');
        }
      } else if (cmd.type === 'edit_flashcard') {
        const targetId = typeof payload.cardId === 'string' ? payload.cardId : '';
        const targetWord = typeof payload.wordMatch === 'string' ? payload.wordMatch.toLowerCase() : '';
        const rawPatch = (payload.patch && typeof payload.patch === 'object' ? payload.patch : {}) as Record<string, unknown>;
        const safePatch: Partial<FsrsCard> = {};
        if (typeof rawPatch.word === 'string' && rawPatch.word.trim()) {
          safePatch.word = rawPatch.word.trim();
          safePatch.clozeAnswer = safePatch.word;
        }
        if (typeof rawPatch.ipa === 'string' && rawPatch.ipa.trim()) safePatch.ipa = rawPatch.ipa.trim();
        if (typeof rawPatch.meaningVi === 'string' && rawPatch.meaningVi.trim()) safePatch.meaningVi = rawPatch.meaningVi.trim();
        if (typeof rawPatch.meaningEn === 'string' && rawPatch.meaningEn.trim()) safePatch.meaningEn = rawPatch.meaningEn.trim();
        if (typeof rawPatch.clozeSentence === 'string' && rawPatch.clozeSentence.trim()) safePatch.clozeSentence = rawPatch.clozeSentence.trim();
        if (typeof rawPatch.translationVi === 'string' && rawPatch.translationVi.trim()) safePatch.translationVi = rawPatch.translationVi.trim();
        if (typeof rawPatch.deck === 'string' && rawPatch.deck.trim()) safePatch.deck = rawPatch.deck.trim();
        if (typeof rawPatch.mnemonic === 'string' && rawPatch.mnemonic.trim()) safePatch.mnemonic = rawPatch.mnemonic.trim();
        if (typeof rawPatch.nuance === 'string' && rawPatch.nuance.trim()) safePatch.nuance = rawPatch.nuance.trim();
        if (typeof rawPatch.cefr === 'string') {
          const upperCefr = rawPatch.cefr.toUpperCase();
          if (upperCefr === 'A1' || upperCefr === 'A2' || upperCefr === 'B1' || upperCefr === 'B2' || upperCefr === 'C1' || upperCefr === 'C2') {
            safePatch.cefr = upperCefr;
          }
        }
        if (Object.keys(safePatch).length === 0) return;
        const applyEdit = (list: FsrsCard[]) =>
          list.map((c) => {
            const matched = targetId ? c.id === targetId : targetWord && c.word.toLowerCase() === targetWord;
            return matched ? { ...c, ...safePatch } : c;
          });
        stateRef.current = { ...stateRef.current, cards: applyEdit(stateRef.current.cards) };
        setState((prev) => ({ ...prev, cards: applyEdit(prev.cards) }));
        showToast('MCP đã chỉnh sửa nội dung thẻ FSRS');
      } else if (cmd.type === 'delete_flashcard') {
        const targetId = typeof payload.cardId === 'string' ? payload.cardId : '';
        const targetWord = typeof payload.word === 'string' ? payload.word.toLowerCase() : '';
        const removedIds = new Set<string>();
        for (const c of stateRef.current.cards) {
          if ((targetId && c.id === targetId) || (!targetId && targetWord && c.word.toLowerCase() === targetWord)) {
            removedIds.add(c.id);
          }
        }
        if (removedIds.size > 0) {
          stateRef.current = {
            ...stateRef.current,
            cards: stateRef.current.cards.filter((c) => !removedIds.has(c.id)),
          };
          setState((prev) => ({
            ...prev,
            cards: prev.cards.filter((c) => !removedIds.has(c.id)),
          }));
          setLastRatedSnapshot((snap) => (snap && removedIds.has(snap.card.id) ? null : snap));
          showToast('MCP đã xóa thẻ khỏi FSRS Deck');
        }
      } else if (cmd.type === 'speak_text' && typeof payload.text === 'string' && payload.text.trim()) {
        const text = payload.text.trim();
        const lang = typeof payload.lang === 'string' ? payload.lang : 'en';
        const rate = typeof payload.rate === 'number' && Number.isFinite(payload.rate) ? payload.rate : undefined;
        if (lang.toLowerCase().startsWith('vi')) {
          speakVietnamese(text, { rate });
        } else {
          const accent =
            payload.accent === 'UK RP' || payload.accent === 'AUS' || payload.accent === 'US General'
              ? payload.accent
              : undefined;
          speakEnglish(text, { accent, rate });
        }
      } else if (cmd.type === 'update_vocab_notifications' && payload.patch && typeof payload.patch === 'object') {
        const rawPatch = payload.patch as Record<string, unknown>;
        const safeNotifPatch: Partial<AppSettings['vocabNotifications']> = {};
        if (typeof rawPatch.enabled === 'boolean') safeNotifPatch.enabled = rawPatch.enabled;
        const intervalVal = Number(rawPatch.intervalMinutes);
        if (intervalVal === 5 || intervalVal === 15 || intervalVal === 30 || intervalVal === 60 || intervalVal === 120) {
          safeNotifPatch.intervalMinutes = intervalVal;
        }
        if (rawPatch.source === 'due' || rawPatch.source === 'new' || rawPatch.source === 'weak' || rawPatch.source === 'all') {
          safeNotifPatch.source = rawPatch.source;
        }
        if (typeof rawPatch.deckFilter === 'string' && rawPatch.deckFilter.trim()) {
          safeNotifPatch.deckFilter = rawPatch.deckFilter.trim();
        }
        if (rawPatch.style === 'flash' || rawPatch.style === 'quiz') {
          safeNotifPatch.style = rawPatch.style;
        }
        if (typeof rawPatch.autoSpeak === 'boolean') safeNotifPatch.autoSpeak = rawPatch.autoSpeak;
        if (typeof rawPatch.useNativeHud === 'boolean') safeNotifPatch.useNativeHud = rawPatch.useNativeHud;
        if (typeof rawPatch.quietStartHour === 'number' && Number.isFinite(rawPatch.quietStartHour)) {
          safeNotifPatch.quietStartHour = Math.min(23, Math.max(0, Math.trunc(rawPatch.quietStartHour)));
        }
        if (typeof rawPatch.quietEndHour === 'number' && Number.isFinite(rawPatch.quietEndHour)) {
          safeNotifPatch.quietEndHour = Math.min(23, Math.max(0, Math.trunc(rawPatch.quietEndHour)));
        }
        if (typeof rawPatch.dailyCap === 'number' && Number.isFinite(rawPatch.dailyCap)) {
          safeNotifPatch.dailyCap = Math.min(100, Math.max(1, Math.trunc(rawPatch.dailyCap)));
        }
        if (Object.keys(safeNotifPatch).length === 0) return;
        setState((prev) => ({
          ...prev,
          settings: {
            ...prev.settings,
            vocabNotifications: { ...prev.settings.vocabNotifications, ...safeNotifPatch },
          },
        }));
        showToast('MCP đã cập nhật cấu hình Nhắc từ vựng');
      } else if (cmd.type === 'suspend_or_bury_card' && typeof payload.cardId === 'string') {
        const targetId = payload.cardId;
        const action = String(payload.action ?? '');
        const buriedUntil = typeof payload.buriedUntil === 'number' ? payload.buriedUntil : undefined;
        const applyCardStatus = (cardsList: FsrsCard[]): FsrsCard[] =>
          cardsList.map((c) => {
            if (c.id !== targetId) return c;
            if (action === 'suspend') return { ...c, suspended: true };
            if (action === 'unsuspend') return { ...c, suspended: false };
            if (action === 'bury') return { ...c, buriedUntil: buriedUntil ?? Date.now() + 86_400_000 };
            if (action === 'unbury') return { ...c, buriedUntil: undefined };
            return c;
          });
        stateRef.current = {
          ...stateRef.current,
          cards: applyCardStatus(stateRef.current.cards),
        };
        setState((prev) => ({
          ...prev,
          cards: applyCardStatus(prev.cards),
        }));
        showToast(`MCP đã cập nhật trạng thái thẻ (${action})`);
      }
    };
    window.addEventListener('tenglish-mcp-command', onMcpCommand);
    if (hydrated && !isMenuBarUrlMode) {
      signalMcpReadyToMacHost();
    }
    return () => window.removeEventListener('tenglish-mcp-command', onMcpCommand);
  }, [hydrated, isMenuBarUrlMode, handleRateCard, showToast, triggerVocabNotification, setState]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const targetTag = target?.tagName;
      const editableHost =
        typeof target?.closest === 'function' ? target.closest('[contenteditable]') : null;
      const attrContentEditable =
        editableHost != null &&
        (editableHost.getAttribute('contenteditable') ?? '').toLowerCase() !== 'false';
      const inInput =
        targetTag === 'INPUT' ||
        targetTag === 'TEXTAREA' ||
        targetTag === 'SELECT' ||
        Boolean(target?.isContentEditable) ||
        attrContentEditable;
      const isQuestionShortcut = e.key === '?' || (e.shiftKey && e.code === 'Slash');

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShortcutsOpen(false);
        setPaletteOpen((v) => !v);
      } else if (!inInput && !e.metaKey && !e.ctrlKey && !e.altKey && isQuestionShortcut) {
        e.preventDefault();
        setPaletteOpen(false);
        setShortcutsOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setPaletteOpen(false);
        setShortcutsOpen(false);
      } else if (!inInput && !e.altKey && (e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        void handleClipboardQuickMineRef.current();
      } else if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault();
        setSidebarCollapsed((v) => !v);
      } else if (e.metaKey || e.ctrlKey) {
        const idxMap: Record<string, NavTab> = {
          '1': 'dashboard',
          '2': 'curriculum',
          '3': 'shadowing',
          '4': 'tutor',
          '5': 'writing',
          '6': 'fsrs',
          '7': 'reader',
          '8': 'qwerty',
          '9': 'settings',
        };
        if (idxMap[e.key]) {
          e.preventDefault();
          stopSpeaking();
          setActiveTab(idxMap[e.key]);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const dueCount = useMemo(() => {
    const now = Date.now();
    return queueCards.filter(
      (c) => isCardQueueEligible(c, now) && (c.state === 'new' || c.due <= now)
    ).length;
  }, [queueCards]);

  const notificationsToday = useMemo(
    () => countNotificationsToday(state.notificationHistory),
    [state.notificationHistory, queueEpoch]
  );

  const replaceProfile = (next: TEnglishState) => {
    stopSpeaking();
    setLastRatedSnapshot(null);
    setActiveNotifCard(null);
    lastNotifyAtRef.current = next.notificationHistory[0]?.notifiedAt ?? Date.now();
    setState(next);
  };

  const handleUpdateSettings = (patch: Partial<AppSettings>) => {
    setState((prev) => ({
      ...prev,
      settings: { ...prev.settings, ...patch },
    }));
  };

  const buildCardFromInput = (input: {
    word: string;
    ipa: string;
    meaningVi: string;
    clozeSentence: string;
    deck: string;
    translationVi?: string;
    sourceTitle?: string;
    pos?: string;
    meaningEn?: string;
    collocations?: string[];
    mnemonic?: string;
    nuance?: string;
    cefr?: FsrsCard['cefr'];
  }): FsrsCard => {
    const cleanWord = input.word.trim();
    const ipaFormatted = input.ipa.trim() || `/${wordToIpa(cleanWord)}/`;
    const cloze = ensureClozeSentence(cleanWord, input.clozeSentence);
    const cefr = input.cefr && ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].includes(input.cefr) ? input.cefr : 'B2';
    return {
      id: nextUniqueCardId('card'),
      word: cleanWord,
      ipa: ipaFormatted,
      pos: input.pos?.trim() || 'vocab',
      meaningVi: input.meaningVi.trim(),
      meaningEn: input.meaningEn?.trim() || 'Captured from active immersion study',
      clozeSentence: cloze,
      clozeAnswer: cleanWord,
      translationVi: input.translationVi ?? input.meaningVi.trim(),
      wordFamily: [cleanWord],
      collocations:
        Array.isArray(input.collocations) && input.collocations.length > 0
          ? input.collocations
          : [`${cleanWord} in context`],
      nuance: input.nuance?.trim() || 'Thẻ được trích xuất trực tiếp từ quá trình luyện tập thực tế.',
      mnemonic: input.mnemonic?.trim() || `Gắn với ngữ cảnh: ${cloze.replace(/\{\{|\}\}/g, '')}`,
      deck: input.deck.trim() || 'Custom Mined Deck',
      cefr,
      sourceTitle: input.sourceTitle,
      youglishContexts: [
        {
          accent: 'US',
          speaker: 'Immersion Clip',
          timestamp: '01:05',
          sentence: cloze.replace(/\{\{|\}\}/g, ''),
        },
        {
          accent: 'UK',
          speaker: 'BBC Study Context',
          timestamp: '03:20',
          sentence: `Notice how "${cleanWord}" clarifies meaning in natural prose.`,
        },
        {
          accent: 'AUS',
          speaker: 'Melbourne Talk',
          timestamp: '04:12',
          sentence: `Try using "${cleanWord}" during your next speaking session.`,
        },
      ],
      state: 'new',
      stability: 0,
      difficulty: 0,
      elapsedDays: 0,
      scheduledDays: 0,
      reps: 0,
      lapses: 0,
      lastReview: null,
      due: Date.now() - 1000,
    };
  };

  const handleAddCard = (input: {
    word: string;
    ipa: string;
    meaningVi: string;
    clozeSentence: string;
    deck: string;
    translationVi?: string;
    sourceTitle?: string;
    pos?: string;
    meaningEn?: string;
    collocations?: string[];
    mnemonic?: string;
    nuance?: string;
    cefr?: FsrsCard['cefr'];
  }): boolean => {
    const cleanWord = input.word.trim();
    if (!cleanWord) return false;
    const exists = stateRef.current.cards.some(
      (c) => c.word.toLowerCase() === cleanWord.toLowerCase()
    );
    if (exists) {
      showToast(`Từ "${cleanWord}" đã có sẵn trong FSRS Deck`);
      return false;
    }

    const newCard = buildCardFromInput(input);
    stateRef.current = { ...stateRef.current, cards: [newCard, ...stateRef.current.cards] };
    setState((prev) => {
      if (prev.cards.some((c) => c.word.toLowerCase() === cleanWord.toLowerCase())) return prev;
      return { ...prev, cards: [newCard, ...prev.cards] };
    });
    showToast(`Đã thêm "${cleanWord}" vào FSRS Deck`);
    return true;
  };

  const handleAddCardsBatch = (
    inputs: Array<{
      word: string;
      ipa: string;
      meaningVi: string;
      clozeSentence: string;
      deck: string;
      translationVi?: string;
      sourceTitle?: string;
      pos?: string;
      meaningEn?: string;
      collocations?: string[];
      mnemonic?: string;
      nuance?: string;
      cefr?: FsrsCard['cefr'];
    }>
  ) => {
    const existingWords = new Set(stateRef.current.cards.map((c) => c.word.toLowerCase()));
    const freshCards: FsrsCard[] = [];
    let skipped = 0;

    for (const inp of inputs) {
      const cleanWord = inp.word.trim();
      const key = cleanWord.toLowerCase();
      if (!cleanWord || existingWords.has(key)) {
        skipped += 1;
        continue;
      }
      existingWords.add(key);
      freshCards.push(buildCardFromInput(inp));
    }

    if (freshCards.length > 0) {
      stateRef.current = { ...stateRef.current, cards: [...freshCards, ...stateRef.current.cards] };
      setState((prev) => {
        const prevWords = new Set(prev.cards.map((c) => c.word.toLowerCase()));
        const unique = freshCards.filter((c) => !prevWords.has(c.word.toLowerCase()));
        return unique.length > 0 ? { ...prev, cards: [...unique, ...prev.cards] } : prev;
      });
    }

    showToast(
      freshCards.length > 0
        ? skipped > 0
          ? `Đã nhập ${freshCards.length} từ mới vào FSRS v5 (bỏ qua ${skipped} từ trùng).`
          : `Đã nhập ${freshCards.length} từ mới vào FSRS v5!`
        : 'Tất cả các từ nhập vào đều đã tồn tại trong FSRS Deck.'
    );
  };

  const handleClipboardQuickMine = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    const raw = (await readClipboardText()).trim();
    if (!raw) {
      const msg = 'Clipboard đang trống — hãy copy một từ hoặc cụm tiếng Anh trước khi bấm ⌘⇧V.';
      showToast(msg);
      return { ok: false, message: msg };
    }
    const candidate = raw
      .split(/[\r\n.!?]+/)[0]
      .trim()
      .replace(/^[^a-zA-Z]+|[^a-zA-Z'-]+$/g, '')
      .slice(0, 48);
    if (!candidate || !/[a-zA-Z]{2,}/.test(candidate)) {
      const msg = 'Clipboard không chứa từ tiếng Anh hợp lệ để đào sang FSRS.';
      showToast(msg);
      return { ok: false, message: msg };
    }
    const lex = lookupCoreLexicon(candidate.toLowerCase());
    const added = handleAddCard({
      word: candidate,
      ipa: lex?.ipa ?? `/${wordToIpa(candidate)}/`,
      meaningVi: lex?.meaningVi ?? `Đào nhanh từ Clipboard (${candidate})`,
      clozeSentence: raw.length > candidate.length + 4 && raw.length <= 220
        ? ensureClozeSentence(candidate, raw)
        : lex
          ? `We naturally use {{${candidate}}} in "${lex.collocation}".`
          : `Let us practice {{${candidate}}} naturally in context.`,
      deck: 'Clipboard Mined Deck',
    });
    return added
      ? { ok: true, message: `Đã đào "${candidate}" từ Clipboard vào FSRS v5!` }
      : { ok: false, message: `Từ "${candidate}" đã có sẵn trong FSRS Deck.` };
  }, [showToast]);

  const handleClipboardQuickMineRef = useRef(handleClipboardQuickMine);
  handleClipboardQuickMineRef.current = handleClipboardQuickMine;

  const handleSuspendCard = useCallback(
    (cardId: string, suspended: boolean) => {
      setState((prev) => ({
        ...prev,
        cards: prev.cards.map((c) => (c.id === cardId ? { ...c, suspended } : c)),
      }));
      showToast(suspended ? 'Đã tạm ẩn thẻ khỏi hàng đợi FSRS' : 'Đã bật lại thẻ vào hàng đợi FSRS');
    },
    [setState, showToast]
  );

  const handleBuryCard = useCallback(
    (cardId: string, bury: boolean) => {
      setState((prev) => ({
        ...prev,
        cards: prev.cards.map((c) =>
          c.id === cardId ? { ...c, buriedUntil: bury ? Date.now() + 86_400_000 : undefined } : c
        ),
      }));
      showToast(bury ? 'Đã hoãn thẻ sang ngày mai (Bury 24h)' : 'Đã hủy hoãn thẻ (Unbury)');
    },
    [setState, showToast]
  );

  const handleRecordPronunciation = (score: number, weakSymbols: string[]) => {
    setState((prev) => {
      const updatedMastery = { ...prev.stats.phonemeMastery };
      Object.keys(updatedMastery).forEach((sym) => {
        if (weakSymbols.includes(sym)) {
          updatedMastery[sym] = Math.max(45, updatedMastery[sym] - 2);
        } else if (score >= 85) {
          updatedMastery[sym] = Math.min(99, updatedMastery[sym] + 1);
        }
      });
      const now = Date.now();
      const nextLog = bumpDailyActivity(prev.stats.dailyActivityLog, 2, now);
      return {
        ...prev,
        stats: {
          ...prev.stats,
          pronunciationScores: [...prev.stats.pronunciationScores.slice(-11), score],
          phonemeMastery: updatedMastery,
          dailyMinutesDone: prev.stats.dailyMinutesDone + 2,
          immersionMinutes: prev.stats.immersionMinutes + 2,
          xpTotal: (prev.stats.xpTotal ?? 0) + 25,
          lastActiveDate: getTodayIsoDate(now),
          dailyActivityLog: nextLog,
          streakDays: computeRealStreakDays(nextLog, now),
        },
      };
    });
  };

  const addStudyMinutes = useCallback((mins: number) => {
    setState((prev) => {
      const now = Date.now();
      const nextLog = bumpDailyActivity(prev.stats.dailyActivityLog, mins, now);
      return {
        ...prev,
        stats: {
          ...prev.stats,
          dailyMinutesDone: prev.stats.dailyMinutesDone + mins,
          immersionMinutes: prev.stats.immersionMinutes + mins,
          xpTotal: (prev.stats.xpTotal ?? 0) + mins * 10,
          lastActiveDate: getTodayIsoDate(now),
          dailyActivityLog: nextLog,
          streakDays: computeRealStreakDays(nextLog, now),
        },
      };
    });
  }, []);

  const navigateTo = useCallback((tab: NavTab) => {
    if (tab !== activeTabRef.current) {
      stopSpeaking();
    }
    activeTabRef.current = tab;
    setActiveTab(tab);
    setMobileDrawerOpen(false);
  }, []);

  const handleDashboardQuickRate = useCallback(
    (id: string, r: FsrsRating) => {
      handleRateCard(id, r);
    },
    [handleRateCard]
  );

  const handleDashboardTriggerNotify = useCallback(() => {
    triggerVocabNotification(true);
  }, [triggerVocabNotification]);

  const handleUseStreakFreeze = useCallback(() => {
    const before = stateRef.current.stats;
    const after = applyStreakFreeze(before);
    if (after === before) {
      showToast('Chuỗi học hôm nay đã an toàn — không cần tiêu hao Khiên.');
      return;
    }
    setState((prev) => ({
      ...prev,
      stats: applyStreakFreeze(prev.stats),
    }));
    showToast('Đã kích hoạt Khiên bảo vệ chuỗi học hôm nay!');
  }, [setState, showToast]);

  const handleToggleDailyStep = useCallback(
    (stepId: string) => {
      setState((prev) => {
        const exists = prev.stats.completedDailySteps.includes(stepId);
        const nextSteps = exists
          ? prev.stats.completedDailySteps.filter((s) => s !== stepId)
          : [...prev.stats.completedDailySteps, stepId];
        return {
          ...prev,
          stats: { ...prev.stats, completedDailySteps: nextSteps },
        };
      });
    },
    [setState]
  );

  const handleAddCardRef = useRef(handleAddCard);
  handleAddCardRef.current = handleAddCard;

  // Listen for macOS custom URL scheme deep links (tenglish://lookup?word=..., tenglish://review, tenglish://add?word=...&meaning=...)
  useEffect(() => {
    if (isMenuBarUrlMode) return;
    const onDeepLink = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        action?: string;
        word?: string;
        meaning?: string;
        deck?: string;
        sentence?: string;
      }>).detail;
      if (!detail?.action) return;
      if (detail.action === 'review') {
        navigateTo('fsrs');
        showToast('Đã mở hàng đợi ôn tập FSRS từ tenglish://review');
      } else if (detail.action === 'lookup' && detail.word?.trim()) {
        const w = detail.word.trim();
        const existing = stateRef.current.cards.find((c) => c.word.toLowerCase() === w.toLowerCase());
        const lex = lookupCoreLexicon(w.toLowerCase());
        // Navigate BEFORE speaking so navigateTo()'s stopSpeaking() does not silence the lookup pronunciation
        navigateTo('fsrs');
        speakEnglish(w);
        if (existing) {
          showToast(`${existing.word} ${existing.ipa} — ${existing.meaningVi}`);
        } else if (lex) {
          showToast(`${w} ${lex.ipa} — ${lex.meaningVi}`);
        } else {
          showToast(`Đang tra từ "${w}" — mở bảng tìm kiếm nhanh`);
          setPaletteOpen(true);
        }
      } else if (detail.action === 'add' && detail.word?.trim()) {
        const w = detail.word.trim();
        const lex = lookupCoreLexicon(w.toLowerCase());
        handleAddCardRef.current({
          word: w,
          ipa: lex?.ipa ?? `/${wordToIpa(w)}/`,
          meaningVi: detail.meaning?.trim() || lex?.meaningVi || `Từ lưu từ URL (${w})`,
          clozeSentence:
            detail.sentence?.trim() ||
            (lex ? `We naturally use {{${w}}} in "${lex.collocation}".` : `Let us practice {{${w}}} in context.`),
          deck: detail.deck?.trim() || 'Deep Link Deck',
        });
        navigateTo('fsrs');
      }
    };
    const onVieneuDiscovered = (ev: Event) => {
      const detail = (ev as CustomEvent<{ url?: string; port?: number }>).detail;
      if (!detail?.url) return;
      const currentUrl = stateRef.current.settings.ttsConfig.vieneuUrl.trim().replace(/\/+$/, '');
      const isDefaultLocalEndpoint =
        currentUrl === '' ||
        currentUrl === 'http://127.0.0.1:8765' ||
        currentUrl === 'http://127.0.0.1:8766';
      if (isDefaultLocalEndpoint && detail.url !== currentUrl) {
        setState((prev) => ({
          ...prev,
          settings: {
            ...prev.settings,
            ttsConfig: {
              ...prev.settings.ttsConfig,
              vieneuUrl: detail.url!,
              vieneuMode: detail.port === 8765 ? 'coordinator' : 'auto',
            },
          },
        }));
      }
    };
    window.addEventListener('tenglish-deep-link', onDeepLink);
    window.addEventListener('tenglish-vieneu-discovered', onVieneuDiscovered);
    return () => {
      window.removeEventListener('tenglish-deep-link', onDeepLink);
      window.removeEventListener('tenglish-vieneu-discovered', onVieneuDiscovered);
    };
  }, [isMenuBarUrlMode, navigateTo, setState, showToast]);

  const toggleSidebarOrDrawer = () => {
    const isNarrow =
      preview === 'iphone' || (typeof window !== 'undefined' && window.innerWidth <= 768);
    if (isNarrow) {
      setMobileDrawerOpen((v) => !v);
    } else {
      setSidebarCollapsed((v) => !v);
    }
  };

  const navItems: Array<{ id: NavTab; label: string; badge?: string; icon: React.ReactNode }> = [
    { id: 'dashboard', label: 'Dashboard', icon: <IconDashboard size={15} /> },
    {
      id: 'fsrs',
      label: 'FSRS & Từ vựng',
      badge: dueCount > 0 ? String(dueCount) : undefined,
      icon: <IconCards size={15} />,
    },
    { id: 'shadowing', label: 'Shadowing IPA', icon: <IconWaveform size={15} /> },
    { id: 'tutor', label: 'AI Roleplay', icon: <IconSparkChat size={15} /> },
    { id: 'reader', label: 'Engoo Reader', icon: <IconBook size={15} /> },
    { id: 'writing', label: 'Writing Studio', icon: <IconPen size={15} /> },
    { id: 'curriculum', label: 'Lộ trình CEFR', badge: state.stats.cefrLevel, icon: <IconCurriculum size={15} /> },
    { id: 'qwerty', label: 'Qwerty Lab', icon: <IconKeyboard size={15} /> },
    { id: 'settings', label: 'Cài đặt', icon: <IconSettings size={15} /> },
  ];

  if (isMenuBarUrlMode || preview === 'menubar') {
    return (
      <div
        className={isMenuBarUrlMode ? 'menubar-native-shell' : undefined}
        style={
          isMenuBarUrlMode
            ? undefined
            : {
                height: '100dvh',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 20,
                gap: 12,
                position: 'relative',
                zIndex: 1,
              }
        }
      >
        <MenuBarPopover
          cards={queueCards}
          dailyMinutesDone={state.stats.dailyMinutesDone}
          dailyGoalMinutes={state.settings.dailyGoalMinutes}
          streakDays={state.stats.streakDays}
          nativeEmbed={isMenuBarUrlMode}
          onRateCard={handleRateCard}
          onQuickAddCard={handleAddCard}
          onClipboardQuickMine={handleClipboardQuickMine}
          onOpenFullApp={isMenuBarUrlMode ? undefined : () => setPreview('auto')}
        />
        {!isMenuBarUrlMode && (
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>
            Chế độ xem trước Menu Bar Popover macOS (chuẩn rộng 364px)
          </div>
        )}
      </div>
    );
  }

  const immersionPct = Math.min(100, Math.round((state.stats.immersionMinutes / 60_000) * 100));
  const meta = TAB_META[activeTab];
  const currentIcon = navItems.find((n) => n.id === activeTab)?.icon ?? <IconDashboard size={16} />;

  const appShell = (
    <div className="shell">
      {saveFailed && (
        <div className="save-warning" role="alert">
          Chưa lưu được tiến độ. Hãy xuất bản sao trước khi đóng ứng dụng.
          <button type="button" className="gb sm" onClick={() => navigateTo('settings')}>Mở cài đặt</button>
          <button type="button" className="gb sm" onClick={() => setState((prev) => prev)}>Thử lưu lại</button>
        </div>
      )}
      <div className="drawer-scrim" onClick={() => setMobileDrawerOpen(false)} aria-hidden="true" />

      <aside className="side" aria-label="Điều hướng chính">
        <div className="brand">
          <div className="logo">
            <IconLogo size={28} />
          </div>
          <b>T-English</b>
          <span className="ver-pill">v6.0</span>
          <button
            type="button"
            className="sb-collapse"
            aria-label="Thu gọn Sidebar"
            title="Thu gọn Sidebar (⌘\)"
            onClick={toggleSidebarOrDrawer}
          >
            <IconSidebar size={15} />
          </button>
        </div>

        <div className="slabel">Không gian học tập</div>
        <nav className="nav">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`ni ${activeTab === item.id ? 'on' : ''}`}
              aria-current={activeTab === item.id ? 'page' : undefined}
              onClick={() => navigateTo(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
              {item.badge && <small>{item.badge}</small>}
            </button>
          ))}
        </nav>

        <div className="slabel">Truy cập nhanh</div>
        <div className="qlist">
          <button type="button" className="qi" onClick={() => triggerVocabNotification(true)}>
            <IconBellRing size={13} />
            <b>Thông báo 1 từ vựng ngay</b>
          </button>
          <button type="button" className="qi" onClick={() => navigateTo('curriculum')}>
            <span className="sdot" style={{ background: 'var(--green)' }} />
            <b>Placement Test (CEFR)</b>
          </button>
          <button type="button" className="qi" onClick={() => navigateTo('writing')}>
            <span className="sdot" style={{ background: 'var(--amber)' }} />
            <b>IELTS Writing &amp; Ludwig</b>
          </button>
          <button type="button" className="qi" onClick={() => navigateTo('shadowing')}>
            <span className="sdot" style={{ background: 'var(--cyan)' }} />
            <b>Minimal Pairs &amp; Ending -ed</b>
          </button>
        </div>

        <div className="sfoot">
          <div className="cap">
            <svg width="32" height="32" viewBox="0 0 36 36" aria-hidden="true">
              <circle cx="18" cy="18" r="14" fill="none" stroke="var(--track)" strokeWidth="3.5" />
              <circle
                cx="18"
                cy="18"
                r="14"
                fill="none"
                stroke="var(--cyan)"
                strokeWidth="3.5"
                strokeDasharray={`${Math.max(6, Math.round((immersionPct / 100) * 88))} 88`}
                strokeLinecap="round"
                transform="rotate(-90 18 18)"
              />
            </svg>
            <div className="cap-t">
              <b>{(state.stats.immersionMinutes / 60).toFixed(1)} / 1,000 hrs</b>
              <span>{state.stats.streakDays} ngày liên tiếp · {state.stats.xpTotal ?? 0} XP</span>
            </div>
          </div>
        </div>
      </aside>

      <div className="inset-sheet">
        <TopHeader
          title={meta.title}
          subtitle={meta.subtitle}
          badge={meta.badge}
          icon={currentIcon}
          theme={state.settings.theme}
          preview={preview}
          activeTab={activeTab}
          onToggleSidebar={toggleSidebarOrDrawer}
          onOpenPalette={() => {
            setShortcutsOpen(false);
            setPaletteOpen(true);
          }}
          onToggleTheme={() =>
            handleUpdateSettings({
              theme: state.settings.theme === 'dark' ? 'light' : 'dark',
            })
          }
          onChangePreview={(m) => {
            setMobileDrawerOpen(false);
            setPreview(m);
          }}
          onQuickAddCard={() => {
            setOpenAddFormNonce((n) => n + 1);
            navigateTo('fsrs');
          }}
          ttsEngine={state.settings.ttsConfig.engine}
          onStopSpeaking={stopSpeaking}
          onOpenTtsSettings={() => navigateTo('settings')}
          vocabNotifyEnabled={state.settings.vocabNotifications.enabled}
          onTriggerVocabNotify={() => triggerVocabNotification(true)}
        />

        <main className="main">
          <div key={activeTab} className="wrap view-enter" style={{ paddingBottom: 80 }}>
            <Suspense
              fallback={
                <div className="bento-card" style={{ color: 'var(--muted)' }}>
                  Đang tải không gian học tập...
                </div>
              }
            >
              {activeTab === 'dashboard' && (
                <DashboardView
                  cards={queueCards}
                  stats={state.stats}
                  dailyGoalMinutes={state.settings.dailyGoalMinutes}
                  vocabNotifications={state.settings.vocabNotifications}
                  notificationsToday={notificationsToday}
                  onNavigate={navigateTo}
                  onQuickRateCard={handleDashboardQuickRate}
                  onTriggerVocabNotifyNow={handleDashboardTriggerNotify}
                  onUseStreakFreeze={handleUseStreakFreeze}
                  onToggleDailyStep={handleToggleDailyStep}
                />
              )}

              {activeTab === 'curriculum' && (
                <CurriculumView
                  completedUnitIds={state.stats.completedUnitIds}
                  cefrLevel={state.stats.cefrLevel}
                  memoryLedger={state.memoryLedger}
                  onResolveLedgerItem={(id) => {
                    setState((prev) => ({
                      ...prev,
                      memoryLedger: prev.memoryLedger.map((m) =>
                        m.id === id ? { ...m, resolved: true, lastPracticedAt: Date.now() } : m
                      ),
                    }));
                  }}
                  onDeleteLedgerItem={(id) => {
                    setState((prev) => ({
                      ...prev,
                      memoryLedger: prev.memoryLedger.filter((m) => m.id !== id),
                    }));
                  }}
                  onCompleteUnit={(unitId) => {
                    if (stateRef.current.stats.completedUnitIds.includes(unitId)) {
                      showToast('Unit này đã hoàn thành trước đó — không cộng trùng XP.');
                      return;
                    }
                    setState((prev) => {
                      if (prev.stats.completedUnitIds.includes(unitId)) return prev;
                      const now = Date.now();
                      const nextLog = bumpDailyActivity(prev.stats.dailyActivityLog, 5, now);
                      return {
                        ...prev,
                        stats: {
                          ...prev.stats,
                          completedUnitIds: [...prev.stats.completedUnitIds, unitId],
                          dailyMinutesDone: prev.stats.dailyMinutesDone + 5,
                          immersionMinutes: prev.stats.immersionMinutes + 5,
                          xpTotal: (prev.stats.xpTotal ?? 0) + 50,
                          lastActiveDate: getTodayIsoDate(now),
                          dailyActivityLog: nextLog,
                          streakDays: computeRealStreakDays(nextLog, now),
                        },
                      };
                    });
                    showToast('Đã ghi nhận hoàn thành Unit vào lộ trình CEFR (+50 XP)!');
                  }}
                  onSavePlacementLevel={(cefr) => {
                    setState((prev) => ({
                      ...prev,
                      stats: { ...prev.stats, cefrLevel: cefr },
                    }));
                    showToast(`Đã cập nhật trình độ CEFR của bạn → ${cefr}`);
                  }}
                  onSavePhraseToFsrs={(payload) => handleAddCard(payload)}
                  onShowToast={showToast}
                />
              )}

              {activeTab === 'shadowing' && (
                <ShadowingStudio
                  phonemeMastery={state.stats.phonemeMastery}
                  onRecordScore={handleRecordPronunciation}
                  onSaveWordToFsrs={(word, contextSentence) =>
                    handleAddCard({
                      word,
                      ipa: '',
                      meaningVi: `Từ luyện từ Speech Analyzer (${word})`,
                      clozeSentence: contextSentence,
                      deck: 'Speech Lab Mined',
                    })
                  }
                  onRecordSpeakingMetrics={(m) => {
                    setState((prev) => {
                      const now = Date.now();
                      const dateKey = getTodayIsoDate(now);
                      const nextLog = bumpDailyActivity(prev.stats.dailyActivityLog, 2, now);
                      return {
                        ...prev,
                        stats: {
                          ...prev.stats,
                          pronunciationScores: [...prev.stats.pronunciationScores.slice(-11), m.score100],
                          speakingMetricsHistory: [
                            ...(prev.stats.speakingMetricsHistory ?? []).slice(-19),
                            { date: dateKey, wpm: m.wpm, fillerRate: m.fillerRate, overallBand: m.overallBand },
                          ],
                          dailyMinutesDone: prev.stats.dailyMinutesDone + 2,
                          immersionMinutes: prev.stats.immersionMinutes + 2,
                          xpTotal: (prev.stats.xpTotal ?? 0) + 30,
                          lastActiveDate: dateKey,
                          dailyActivityLog: nextLog,
                          streakDays: computeRealStreakDays(nextLog, now),
                        },
                      };
                    });
                  }}
                  onShowToast={showToast}
                />
              )}

              {activeTab === 'tutor' && (
                <AITutorView
                  aiConfig={state.settings.aiConfig}
                  memoryLedger={state.memoryLedger}
                  savedSessions={state.tutorSessions}
                  customScenarios={state.customScenarios}
                  initialTopicPrompt={tutorSeedPrompt}
                  onConsumeTopicPrompt={() => setTutorSeedPrompt(null)}
                  onAddCustomScenario={(sc) => {
                    setState((prev) => ({
                      ...prev,
                      customScenarios: [sc, ...prev.customScenarios],
                    }));
                    showToast(`Đã tạo kịch bản AI Roleplay "${sc.title}"`);
                  }}
                  onDeleteCustomScenario={(scenarioId) => {
                    setState((prev) => {
                      const nextSessions = { ...prev.tutorSessions };
                      delete nextSessions[scenarioId];
                      return {
                        ...prev,
                        customScenarios: prev.customScenarios.filter((s) => s.id !== scenarioId),
                        tutorSessions: nextSessions,
                      };
                    });
                  }}
                  onResolveLedgerItem={(id) => {
                    setState((prev) => ({
                      ...prev,
                      memoryLedger: prev.memoryLedger.map((m) =>
                        m.id === id ? { ...m, resolved: true, lastPracticedAt: Date.now() } : m
                      ),
                    }));
                  }}
                  onDeleteLedgerItem={(id) => {
                    setState((prev) => ({
                      ...prev,
                      memoryLedger: prev.memoryLedger.filter((m) => m.id !== id),
                    }));
                  }}
                  onSaveSession={(scenarioId, session) => {
                    setState((prev) => ({
                      ...prev,
                      tutorSessions: {
                        ...prev.tutorSessions,
                        [scenarioId]: session,
                      },
                    }));
                  }}
                  onTutorOutcome={({ usedText, detectedMistakePattern }) => {
                    const lowerText = usedText.toLowerCase();
                    const now = Date.now();
                    setState((prev) => {
                      let nextLedger = prev.memoryLedger.map((item) => {
                        if (detectedMistakePattern && item.mistakePattern === detectedMistakePattern) {
                          return { ...item, lastPracticedAt: now, resolved: false };
                        }
                        const vocabHit =
                          item.targetVocab.length > 0 &&
                          lowerText.includes(item.targetVocab.toLowerCase());
                        if (vocabHit && !item.resolved) {
                          return { ...item, lastPracticedAt: now, resolved: true };
                        }
                        return item;
                      });

                      if (
                        detectedMistakePattern &&
                        !nextLedger.some((m) => m.mistakePattern === detectedMistakePattern)
                      ) {
                        nextLedger = [
                          {
                            id: `mem-${now}`,
                            mistakePattern: detectedMistakePattern,
                            targetVocab: usedText.slice(0, 28),
                            userGoal: 'Khắc phục lỗi diễn đạt trong hội thoại AI',
                            lastPracticedAt: now,
                            resolved: false,
                          },
                          ...nextLedger,
                        ];
                      }

                      const nextLog = bumpDailyActivity(prev.stats.dailyActivityLog, 1, now);
                      return {
                        ...prev,
                        memoryLedger: nextLedger,
                        stats: {
                          ...prev.stats,
                          lastActiveDate: getTodayIsoDate(now),
                          dailyActivityLog: nextLog,
                          streakDays: computeRealStreakDays(nextLog, now),
                        },
                      };
                    });
                  }}
                  onSaveWordToFsrs={(word, contextSentence) =>
                    handleAddCard({
                      word,
                      ipa: '',
                      meaningVi: `Từ luyện trong AI Tutor (${word})`,
                      clozeSentence: contextSentence,
                      deck: 'AI Tutor Mined',
                    })
                  }
                  onRecordPracticeMinutes={addStudyMinutes}
                  onShowToast={showToast}
                />
              )}

              {activeTab === 'writing' && (
                <WritingStudioView
                  aiConfig={state.settings.aiConfig}
                  writingDrafts={state.writingDrafts}
                  writingHistory={state.writingHistory}
                  onUpdateDraft={(promptId, text) => {
                    setState((prev) => ({
                      ...prev,
                      writingDrafts: {
                        ...prev.writingDrafts,
                        [promptId]: text,
                      },
                    }));
                  }}
                  onRecordWritingResult={(promptId, snapshot: WritingRevisionSnapshot) => {
                    setState((prev) => ({
                      ...prev,
                      writingHistory: {
                        ...prev.writingHistory,
                        [promptId]: [...(prev.writingHistory[promptId] ?? []), snapshot].slice(-10),
                      },
                      stats: {
                        ...prev.stats,
                        writingBandHistory: [...(prev.stats.writingBandHistory ?? []), snapshot.overallBand].slice(-20),
                      },
                    }));
                  }}
                  onRecordWritingMinutes={addStudyMinutes}
                  onSavePhraseToFsrs={(word, meaningVi, sentence) =>
                    handleAddCard({
                      word,
                      ipa: '',
                      meaningVi,
                      clozeSentence: sentence,
                      deck: 'IELTS Writing Upgrades',
                    })
                  }
                  onShowToast={showToast}
                />
              )}

              {activeTab === 'fsrs' && (
                <FSRSDeckView
                  cards={queueCards}
                  reviewHistory={state.reviewHistory}
                  desiredRetention={state.settings.desiredRetention}
                  matchBestSec={state.stats.matchBestSec ?? null}
                  aiConfig={state.settings.aiConfig}
                  openAddFormNonce={openAddFormNonce}
                  canUndo={Boolean(lastRatedSnapshot)}
                  vocabNotifications={state.settings.vocabNotifications}
                  notificationHistory={state.notificationHistory}
                  onUpdateVocabNotifications={(patch) =>
                    handleUpdateSettings({
                      vocabNotifications: { ...state.settings.vocabNotifications, ...patch },
                    })
                  }
                  onTriggerVocabNotifyNow={() => triggerVocabNotification(true)}
                  onUndoLastRating={handleUndoLastRating}
                  onEditCard={handleEditCard}
                  onSuspendCard={handleSuspendCard}
                  onBuryCard={handleBuryCard}
                  onUpdateMatchBestSec={(sec) => {
                    setState((prev) => ({
                      ...prev,
                      stats: {
                        ...prev.stats,
                        matchBestSec:
                          prev.stats.matchBestSec === null || prev.stats.matchBestSec === undefined
                            ? sec
                            : Math.min(prev.stats.matchBestSec, sec),
                      },
                    }));
                  }}
                  onRateCard={(id, r) => handleRateCard(id, r)}
                  onAddCard={(inp) => handleAddCard(inp)}
                  onAddCardsBatch={handleAddCardsBatch}
                  onBatchDelete={(ids) => {
                    setState((prev) => ({
                      ...prev,
                      cards: prev.cards.filter((c) => !ids.includes(c.id)),
                    }));
                    setLastRatedSnapshot((snap) => (snap && ids.includes(snap.card.id) ? null : snap));
                    showToast(`Đã xóa ${ids.length} thẻ`);
                  }}
                  onBatchMoveDeck={(ids, deck) => {
                    setState((prev) => ({
                      ...prev,
                      cards: prev.cards.map((c) => (ids.includes(c.id) ? { ...c, deck } : c)),
                    }));
                    showToast(`Đã chuyển ${ids.length} thẻ vào "${deck}"`);
                  }}
                  onLaunchTutorWithWords={(words) => {
                    setTutorSeedPrompt(`Let us practice using these target words naturally: ${words.join(', ')}.`);
                    showToast(`Mở AI Tutor tập nói với: ${words.join(', ')}`);
                    navigateTo('tutor');
                  }}
                  onShowToast={showToast}
                />
              )}

              {activeTab === 'reader' && (
                <ImmersiveReader
                  wordFamiliarity={state.stats.wordFamiliarity}
                  cards={state.cards}
                  aiConfig={state.settings.aiConfig}
                  customArticles={state.customArticles}
                  onAddCustomArticle={(article) => {
                    setState((prev) => ({
                      ...prev,
                      customArticles: [article, ...prev.customArticles],
                    }));
                  }}
                  onDeleteCustomArticle={(articleId) => {
                    setState((prev) => ({
                      ...prev,
                      customArticles: prev.customArticles.filter((a) => a.id !== articleId),
                    }));
                  }}
                  onSetWordFamiliarity={(word, level) => {
                    setState((prev) => ({
                      ...prev,
                      stats: {
                        ...prev.stats,
                        wordFamiliarity: { ...prev.stats.wordFamiliarity, [word]: level },
                      },
                    }));
                    showToast(`Đã cập nhật mức thuộc "${word}" → Level ${level}`);
                  }}
                  onBatchSetWordFamiliarity={(updates) => {
                    setState((prev) => {
                      const now = Date.now();
                      const nextLog = bumpDailyActivity(prev.stats.dailyActivityLog, 2, now);
                      return {
                        ...prev,
                        stats: {
                          ...prev.stats,
                          wordFamiliarity: { ...prev.stats.wordFamiliarity, ...updates },
                          xpTotal: (prev.stats.xpTotal ?? 0) + 25,
                          lastActiveDate: getTodayIsoDate(now),
                          dailyActivityLog: nextLog,
                          streakDays: computeRealStreakDays(nextLog, now),
                        },
                      };
                    });
                  }}
                  onMineSentence={(payload) =>
                    handleAddCard({
                      word: payload.word,
                      ipa: payload.ipa,
                      meaningVi: payload.meaningVi,
                      clozeSentence: payload.clozeSentence,
                      translationVi: payload.translationVi,
                      sourceTitle: payload.sourceTitle,
                      deck: 'Mined from Reader',
                    })
                  }
                  onDiscussWithTutor={(question) => {
                    setTutorSeedPrompt(`Let's discuss this question from Engoo Reader: "${question}" — From my perspective, `);
                    navigateTo('tutor');
                    showToast('Đã chuyển câu hỏi thảo luận sang AI Tutor');
                  }}
                  onShowToast={showToast}
                />
              )}

              {activeTab === 'qwerty' && (
                <QwertyDictation
                  bestWpm={state.stats.typingWpmBest}
                  soundEffectsEnabled={state.settings.soundEffectsEnabled}
                  cards={queueCards}
                  onUpdateBestWpm={(wpm) =>
                    setState((prev) => {
                      const now = Date.now();
                      const nextLog = bumpDailyActivity(prev.stats.dailyActivityLog, 1, now);
                      return {
                        ...prev,
                        stats: {
                          ...prev.stats,
                          typingWpmBest: wpm,
                          lastActiveDate: getTodayIsoDate(now),
                          dailyActivityLog: nextLog,
                          streakDays: computeRealStreakDays(nextLog, now),
                        },
                      };
                    })
                  }
                  onRecordDictationScore={(scorePct) =>
                    setState((prev) => {
                      const now = Date.now();
                      const nextLog = bumpDailyActivity(prev.stats.dailyActivityLog, 2, now);
                      return {
                        ...prev,
                        stats: {
                          ...prev.stats,
                          dictationScores: [...(prev.stats.dictationScores ?? []), scorePct].slice(-20),
                          dailyMinutesDone: prev.stats.dailyMinutesDone + 2,
                          immersionMinutes: prev.stats.immersionMinutes + 2,
                          xpTotal: (prev.stats.xpTotal ?? 0) + (scorePct >= 80 ? 20 : 10),
                          lastActiveDate: getTodayIsoDate(now),
                          dailyActivityLog: nextLog,
                          streakDays: computeRealStreakDays(nextLog, now),
                        },
                      };
                    })
                  }
                  onShowToast={showToast}
                />
              )}

              {activeTab === 'settings' && (
                <SettingsView
                  settings={state.settings}
                  cards={state.cards}
                  fullState={state}
                  onUpdateSettings={handleUpdateSettings}
                  onImportBackup={replaceProfile}
                  onShowToast={showToast}
                  onTriggerVocabNotifyNow={() => triggerVocabNotification(true)}
                  onCleanStart={(clearConfigs = false) => {
                    const base = createCleanStartState();
                    const cur = stateRef.current.settings;
                    replaceProfile(
                      clearConfigs
                        ? base
                        : {
                            ...base,
                            settings: {
                              ...base.settings,
                              aiConfig: cur.aiConfig,
                              ttsConfig: cur.ttsConfig,
                            },
                          }
                    );
                    showToast(
                      clearConfigs
                        ? 'Đã tạo hồ sơ học tập mới (đã xóa cấu hình AI & VieNeu)!'
                        : 'Đã tạo hồ sơ học tập mới (0 giờ, 0 streak · giữ cấu hình AI & VieNeu)!'
                    );
                  }}
                  onResetAll={(clearConfigs = false) => {
                    const base = createDefaultState();
                    const cur = stateRef.current.settings;
                    replaceProfile(
                      clearConfigs
                        ? base
                        : {
                            ...base,
                            settings: {
                              ...base.settings,
                              aiConfig: cur.aiConfig,
                              ttsConfig: cur.ttsConfig,
                            },
                          }
                    );
                    showToast('Đã khôi phục toàn bộ dữ liệu mẫu T-English v6.0');
                  }}
                />
              )}
            </Suspense>
          </div>
        </main>

        <nav className="mobile-bottom-bar" aria-label="Thanh điều hướng nhanh iPhone">
          {(
            [
              { id: 'dashboard', label: 'Home', icon: <IconDashboard size={15} /> },
              { id: 'fsrs', label: 'Từ vựng', icon: <IconCards size={15} /> },
              { id: 'shadowing', label: 'IPA', icon: <IconWaveform size={15} /> },
              { id: 'tutor', label: 'Tutor', icon: <IconSparkChat size={15} /> },
              { id: 'reader', label: 'Đọc', icon: <IconBook size={15} /> },
            ] as Array<{ id: NavTab; label: string; icon: React.ReactNode }>
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              className={`mbb-btn ${activeTab === m.id ? 'on' : ''}`}
              aria-current={activeTab === m.id ? 'page' : undefined}
              onClick={() => navigateTo(m.id)}
            >
              {m.icon}
              <span>{m.label}</span>
            </button>
          ))}
        </nav>
      </div>
    </div>
  );

  return (
    <>
      {preview === 'iphone' ? (
        <div className="device-stage">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="tag">Chế độ xem trước iPhone 16 Pro (390×844)</span>
            <button type="button" className="gb sm" onClick={() => setPreview('auto')}>
              Quay lại Mac Desktop
            </button>
          </div>
          <div className="iphone-bezel">
            <div className="iphone-notch">
              <span>9:41</span>
              <div className="dynamic-island" />
              <span>5G</span>
            </div>
            {appShell}
          </div>
        </div>
      ) : (
        appShell
      )}

      {preview === 'auto' && (
        <FloatingMiniDock
          cards={queueCards}
          onAddStudyMinutes={addStudyMinutes}
          onShowToast={showToast}
        />
      )}

      {/* Smart Interactive Floating Vocabulary Notification Card (suppressed on macOS when Native HUD is active) */}
      {activeNotifCard && (!state.settings.vocabNotifications.useNativeHud || !hasNativeMacBridge()) && (
        <VocabNotificationPopup
          key={`${activeNotifCard.id}-${activeNotifNonce}`}
          card={activeNotifCard}
          allCards={state.cards}
          styleMode={activeNotifStyleOverride ?? state.settings.vocabNotifications.style}
          soundEffectsEnabled={state.settings.soundEffectsEnabled}
          onRate={(cardId, rating, outcome) => {
            handleRateCard(cardId, rating, outcome);
            setActiveNotifCard(null);
            showToast(
              rating >= 3
                ? `Đã ghi nhớ "${activeNotifCard.word}" (+15 XP · FSRS cập nhật)`
                : `Đã xếp "${activeNotifCard.word}" vào hàng đợi ôn lại sớm`
            );
          }}
          onSnooze={() => snoozeCard(activeNotifCard.id)}
          onDismiss={() => {
            const cid = activeNotifCard.id;
            setState((prev) => ({
              ...prev,
              notificationHistory: prev.notificationHistory.map((item, i) =>
                i === 0 && item.cardId === cid ? { ...item, outcome: 'dismissed' } : item
              ),
            }));
            setActiveNotifCard(null);
          }}
          onOpenDeck={() => {
            setActiveNotifCard(null);
            navigateTo('fsrs');
          }}
        />
      )}

      {paletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            open={paletteOpen}
            onClose={() => setPaletteOpen(false)}
            cards={state.cards}
            onNavigate={navigateTo}
            onToggleTheme={() =>
              handleUpdateSettings({
                theme: state.settings.theme === 'dark' ? 'light' : 'dark',
              })
            }
            onCycleGlass={() => {
              const order: Array<'clear' | 'balanced' | 'solid'> = ['clear', 'balanced', 'solid'];
              const next = order[(order.indexOf(state.settings.glass) + 1) % order.length];
              handleUpdateSettings({ glass: next });
              showToast(`Cường độ kính: ${next}`);
            }}
            onTriggerVocabNotify={() => triggerVocabNotification(true)}
            onClipboardQuickMine={handleClipboardQuickMine}
            onOpenShortcuts={() => {
              setPaletteOpen(false);
              setShortcutsOpen(true);
            }}
            onQuickAddWord={(payload) => handleAddCard(payload)}
          />
        </Suspense>
      )}

      {shortcutsOpen && (
        <Suspense fallback={null}>
          <KeyboardShortcutsModal
            open={shortcutsOpen}
            onClose={() => setShortcutsOpen(false)}
          />
        </Suspense>
      )}

      <div className={`toast ${toast ? 'on' : ''}`} role="status" aria-live="polite">
        {toast}
      </div>
    </>
  );
};
