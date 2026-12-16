/**
 * FSRS v5 (Free Spaced Repetition Scheduler) Core Engine
 * Implements Stability (S), Difficulty (D), Retrievability (R),
 * and optimal interval scheduling with configurable desired retention.
 */

export type FsrsRating = 1 | 2 | 3 | 4; // 1: Again, 2: Hard, 3: Good, 4: Easy
export type CardState = 'new' | 'learning' | 'review' | 'relearning';

export interface YouGlishClip {
  accent: 'US' | 'UK' | 'AUS';
  speaker: string;
  timestamp: string;
  sentence: string;
}

export interface FsrsCard {
  id: string;
  word: string;
  ipa: string;
  pos: string;
  meaningVi: string;
  meaningEn: string;
  clozeSentence: string;
  clozeAnswer: string;
  translationVi: string;
  wordFamily: string[];
  collocations: string[];
  nuance: string;
  mnemonic: string;
  deck: string;
  cefr: 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2';
  sourceTitle?: string;
  rootId?: string;
  youglishContexts?: YouGlishClip[];
  state: CardState;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  reps: number;
  lapses: number;
  lastReview: number | null;
  due: number;
  suspended?: boolean;
  buriedUntil?: number;
}

export interface ReviewLogEntry {
  id: string;
  cardId: string;
  rating: FsrsRating;
  reviewedAt: number;
  stabilityBefore: number;
  stateBefore: CardState;
}

export interface TrueRetentionReport {
  windowDays: number;
  sampleCount: number;
  youngCount: number;
  matureCount: number;
  youngRetentionPct: number | null;
  matureRetentionPct: number | null;
  overallRetentionPct: number | null;
  desiredRetentionPct: number;
  deltaPct: number | null;
  hardCount: number;
  hardRatioPct: number;
  showHardNotAgainTip: boolean;
  calibrationAdviceVi: string;
  leechCount: number;
  suspendedCount: number;
}

export interface SchedulingPreview {
  rating: FsrsRating;
  label: 'Again' | 'Hard' | 'Good' | 'Easy';
  intervalLabel: string;
  nextCard: FsrsCard;
}

export interface ForecastPoint {
  dayOffset: number;
  dateLabel: string;
  dueCount: number;
  avgRetention: number;
}

// Standard FSRS v5 19-parameter default weights
export const FSRS_V5_WEIGHTS: readonly number[] = [
  0.40255, 1.18385, 3.173, 15.69105,
  7.1949, 0.5345, 1.4604, 0.0046,
  1.54575, 0.1192, 1.01925, 1.9395,
  0.11, 0.29605, 2.2698, 0.2315,
  2.9898, 0.51655, 0.6621,
];

const DECAY = -0.5;
const FACTOR = 19 / 81; // Ensures R(S, S) = 0.9
const MS_PER_DAY = 86_400_000;

export function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function isCardQueueEligible(card: FsrsCard, now = Date.now()): boolean {
  if (card.suspended) return false;
  if (typeof card.buriedUntil === 'number' && card.buriedUntil > now) return false;
  return true;
}

export function isLeechCard(card: FsrsCard, threshold = 6): boolean {
  return (card.lapses ?? 0) >= threshold;
}

export function computeTrueRetention(
  history: ReviewLogEntry[],
  cards: FsrsCard[],
  desiredRetention = 0.9,
  windowDays = 30,
  now = Date.now()
): TrueRetentionReport {
  const cutoff = now - Math.max(1, windowDays) * MS_PER_DAY;
  const recent = history.filter((h) => h.reviewedAt >= cutoff && h.reviewedAt <= now);
  const reviewEntries = recent.filter((h) => h.stateBefore === 'review');
  const youngEntries = reviewEntries.filter((h) => h.stabilityBefore < 21);
  const matureEntries = reviewEntries.filter((h) => h.stabilityBefore >= 21);

  const calcPct = (list: ReviewLogEntry[]): number | null => {
    if (list.length === 0) return null;
    const passed = list.filter((e) => e.rating >= 2).length;
    return Math.round((passed / list.length) * 1000) / 10;
  };

  const youngRetentionPct = calcPct(youngEntries);
  const matureRetentionPct = calcPct(matureEntries);
  const overallRetentionPct = calcPct(reviewEntries);
  const desiredRetentionPct = Math.round(clamp(desiredRetention, 0.7, 0.99) * 1000) / 10;
  const deltaPct =
    overallRetentionPct !== null
      ? Math.round((overallRetentionPct - desiredRetentionPct) * 10) / 10
      : null;

  const hardCount = recent.filter((h) => h.rating === 2).length;
  const hardRatioPct =
    recent.length > 0 ? Math.round((hardCount / recent.length) * 1000) / 10 : 0;
  const showHardNotAgainTip = recent.length >= 4 && hardRatioPct >= 25;

  let calibrationAdviceVi: string;
  if (overallRetentionPct === null) {
    calibrationAdviceVi =
      'Chưa đủ lượt ôn thẻ Review trong 30 ngày qua để tính True Retention thực tế — hãy ôn đều để FSRS hiệu chuẩn.';
  } else if (deltaPct !== null && deltaPct < -5) {
    calibrationAdviceVi = `Độ nhớ thực tế (${overallRetentionPct}%) đang thấp hơn mục tiêu (${desiredRetentionPct}%). Hãy tăng Desired Retention thêm +2–3% hoặc bổ sung câu ngữ cảnh cho các thẻ hay quên (Leeches).`;
  } else if (deltaPct !== null && deltaPct > 5) {
    calibrationAdviceVi = `Độ nhớ thực tế (${overallRetentionPct}%) vượt mục tiêu (${desiredRetentionPct}%). Bạn có thể giảm nhẹ Desired Retention để cắt 20–30% khối lượng ôn mà vẫn nhớ chắc.`;
  } else {
    calibrationAdviceVi = `Tuyệt vời! Độ nhớ thực tế (${overallRetentionPct}%) bám sát mục tiêu ${desiredRetentionPct}% của FSRS v5.`;
  }

  return {
    windowDays,
    sampleCount: reviewEntries.length,
    youngCount: youngEntries.length,
    matureCount: matureEntries.length,
    youngRetentionPct,
    matureRetentionPct,
    overallRetentionPct,
    desiredRetentionPct,
    deltaPct,
    hardCount,
    hardRatioPct,
    showHardNotAgainTip,
    calibrationAdviceVi,
    leechCount: cards.filter((c) => isLeechCard(c)).length,
    suspendedCount: cards.filter((c) => Boolean(c.suspended)).length,
  };
}

/**
 * Retrievability R(t, S) = (1 + FACTOR * t / S) ^ DECAY
 */
export function computeRetrievability(elapsedDays: number, stability: number): number {
  if (stability <= 0) return 0;
  const t = Math.max(0, elapsedDays);
  return Math.pow(1 + (FACTOR * t) / stability, DECAY);
}

/**
 * Optimal interval in days to hit target retention R_d
 */
export function nextInterval(stability: number, desiredRetention = 0.9, maximumInterval = 36500): number {
  const r = clamp(desiredRetention, 0.7, 0.99);
  const raw = (stability / FACTOR) * (Math.pow(r, 1 / DECAY) - 1);
  return clamp(Math.round(raw), 1, maximumInterval);
}

function initStability(rating: FsrsRating, w = FSRS_V5_WEIGHTS): number {
  return Math.max(0.1, w[rating - 1]);
}

function initDifficulty(rating: FsrsRating, w = FSRS_V5_WEIGHTS): number {
  const d = w[4] - Math.exp(w[5] * (rating - 1)) + 1;
  return clamp(d, 1, 10);
}

function meanReversion(initD: number, currentD: number, w = FSRS_V5_WEIGHTS): number {
  return w[7] * initD + (1 - w[7]) * currentD;
}

function nextDifficulty(d: number, rating: FsrsRating, w = FSRS_V5_WEIGHTS): number {
  const deltaD = -w[6] * (rating - 3);
  const nextD = d + deltaD * ((10 - d) / 9);
  return clamp(meanReversion(initDifficulty(4, w), nextD, w), 1, 10);
}

function nextRecallStability(
  d: number,
  s: number,
  r: number,
  rating: FsrsRating,
  w = FSRS_V5_WEIGHTS
): number {
  const hardPenalty = rating === 2 ? w[15] : 1;
  const easyBonus = rating === 4 ? w[16] : 1;
  const gain =
    Math.exp(w[8]) *
    (11 - d) *
    Math.pow(s, -w[9]) *
    (Math.exp((1 - r) * w[10]) - 1) *
    hardPenalty *
    easyBonus;
  return Math.max(0.1, s * (1 + gain));
}

function nextForgetStability(d: number, s: number, r: number, w = FSRS_V5_WEIGHTS): number {
  const sMin =
    w[11] *
    Math.pow(d, -w[12]) *
    (Math.pow(s + 1, w[13]) - 1) *
    Math.exp((1 - r) * w[14]);
  return Math.max(0.1, Math.min(s, sMin));
}

/**
 * FSRS v5 short-term stability update for same-day reviews (elapsedDays < 1):
 * S'(S, G) = S * exp(w17 * (G - 3 + w18))
 */
export function nextShortTermStability(s: number, rating: FsrsRating, w = FSRS_V5_WEIGHTS): number {
  const nextS = s * Math.exp(w[17] * (rating - 3 + w[18]));
  return Math.max(0.1, nextS);
}

export function formatIntervalLabel(days: number, minutesFallback?: number): string {
  if (minutesFallback !== undefined && days < 1) {
    return `${minutesFallback}m`;
  }
  if (days < 1) return '<1d';
  if (days < 30) return `${days}d`;
  if (days < 365) return `${(days / 30).toFixed(1).replace(/\.0$/, '')}mo`;
  return `${(days / 365).toFixed(1).replace(/\.0$/, '')}yr`;
}

export function applyDeterministicFuzz(intervalDays: number, cardId: string, reps: number): number {
  if (intervalDays < 3) return intervalDays;
  const maxDelta = Math.max(1, Math.min(7, Math.round(intervalDays * 0.05)));
  let hash = reps * 31 + intervalDays * 17;
  for (let i = 0; i < cardId.length; i += 1) {
    hash = (hash * 33 + cardId.charCodeAt(i)) >>> 0;
  }
  const offset = (hash % (maxDelta * 2 + 1)) - maxDelta;
  return Math.max(1, intervalDays + offset);
}

/**
 * Schedules a single FSRS v5 review transition for a card.
 * Interval fuzz is opt-in & deterministic so previews match commits cleanly.
 */
export function scheduleCard(
  card: FsrsCard,
  rating: FsrsRating,
  now = Date.now(),
  desiredRetention = 0.9,
  options?: { enableFuzz?: boolean }
): FsrsCard {
  const elapsedDays =
    card.lastReview !== null ? Math.max(0, (now - card.lastReview) / MS_PER_DAY) : 0;

  let nextS: number;
  let nextD: number;
  let nextState: CardState;
  let lapses = card.lapses;
  let scheduledDays: number;
  let due: number;

  if (card.state === 'new') {
    nextS = initStability(rating);
    nextD = initDifficulty(rating);
    if (rating === 1) {
      nextState = 'learning';
      scheduledDays = 0;
      due = now + 5 * 60_000;
    } else if (rating === 2) {
      nextState = 'learning';
      scheduledDays = 0;
      due = now + 10 * 60_000;
    } else if (rating === 3) {
      nextState = 'review';
      scheduledDays = nextInterval(nextS, desiredRetention);
      due = now + scheduledDays * MS_PER_DAY;
    } else {
      nextState = 'review';
      scheduledDays = Math.max(4, nextInterval(nextS, desiredRetention));
      due = now + scheduledDays * MS_PER_DAY;
    }
  } else {
    const r = computeRetrievability(elapsedDays, card.stability);
    nextD = nextDifficulty(card.difficulty, rating);

    if (rating === 1) {
      nextS =
        elapsedDays < 1 && (card.state === 'learning' || card.state === 'relearning')
          ? nextShortTermStability(card.stability, rating)
          : nextForgetStability(card.difficulty, card.stability, r);
      nextState = 'relearning';
      if (card.state === 'review') {
        lapses += 1;
      }
      scheduledDays = 0;
      due = now + 10 * 60_000;
    } else {
      const isSameDay = elapsedDays < 1;
      const isShortTerm = isSameDay && (card.state === 'learning' || card.state === 'relearning' || card.state === 'review');
      nextS = isShortTerm
        ? nextShortTermStability(card.stability, rating)
        : nextRecallStability(card.difficulty, card.stability, r, rating);
      nextState = 'review';
      const rawGoodDays = nextInterval(
        isShortTerm ? nextShortTermStability(card.stability, 3) : nextRecallStability(card.difficulty, card.stability, r, 3),
        desiredRetention
      );
      scheduledDays = nextInterval(nextS, desiredRetention);
      if (rating === 2) {
        const hardCap = Math.max(1, Math.min(rawGoodDays, Math.round(card.scheduledDays * 1.2) || 1));
        scheduledDays = Math.max(1, Math.min(scheduledDays, hardCap));
      } else if (rating === 3 && !isSameDay && card.scheduledDays >= 1) {
        scheduledDays = Math.max(scheduledDays, Math.min(rawGoodDays, scheduledDays));
      } else if (rating === 4) {
        scheduledDays = Math.max(rawGoodDays + 1, scheduledDays + 1, Math.round(scheduledDays * 1.25));
      }
      if (options?.enableFuzz) {
        scheduledDays = applyDeterministicFuzz(scheduledDays, card.id, card.reps);
      }
      due = now + scheduledDays * MS_PER_DAY;
    }
  }

  return {
    ...card,
    state: nextState,
    stability: Number(nextS.toFixed(4)),
    difficulty: Number(nextD.toFixed(4)),
    elapsedDays: Number(elapsedDays.toFixed(2)),
    scheduledDays,
    reps: card.reps + 1,
    lapses,
    lastReview: now,
    due,
  };
}

/**
 * Generates all 4 rating previews (Again, Hard, Good, Easy) for a flashcard.
 */
export function getSchedulingOptions(
  card: FsrsCard,
  now = Date.now(),
  desiredRetention = 0.9
): SchedulingPreview[] {
  const labels: Record<FsrsRating, SchedulingPreview['label']> = {
    1: 'Again',
    2: 'Hard',
    3: 'Good',
    4: 'Easy',
  };

  return ([1, 2, 3, 4] as FsrsRating[]).map((rating) => {
    const nextCard = scheduleCard(card, rating, now, desiredRetention);
    const diffMinutes = Math.max(1, Math.round((nextCard.due - now) / 60_000));
    const intervalLabel =
      nextCard.scheduledDays === 0
        ? formatIntervalLabel(0, diffMinutes)
        : formatIntervalLabel(nextCard.scheduledDays);
    return {
      rating,
      label: labels[rating],
      intervalLabel,
      nextCard,
    };
  });
}

/**
 * Forecasts 30-day review workload and average deck retrievability.
 */
export function forecastWorkload(cards: FsrsCard[], days = 30, now = Date.now()): ForecastPoint[] {
  const points: ForecastPoint[] = [];
  for (let d = 0; d < days; d++) {
    const boundary = new Date(now);
    const dayStart = boundary.setHours(d * 24, 0, 0, 0);
    const dayEnd = boundary.setDate(boundary.getDate() + 1);
    let dueCount = 0;
    let rSum = 0;
    let rCount = 0;

    for (const c of cards) {
      const evalTs = d === 0 ? now : dayEnd - 1;
      if (!isCardQueueEligible(c, evalTs)) continue;
      const wasBuriedToday = typeof c.buriedUntil === 'number' && c.buriedUntil > now;
      if (c.state === 'new') {
        if (d === 0 || (wasBuriedToday && c.buriedUntil! >= dayStart && c.buriedUntil! < dayEnd)) {
          dueCount += 1;
        }
        continue;
      }
      const effectiveDue = wasBuriedToday ? Math.max(c.due, c.buriedUntil!) : c.due;
      if ((d === 0 || effectiveDue >= dayStart) && effectiveDue < dayEnd) {
        dueCount += 1;
      }
      const elapsed = Math.max(0, (Math.max(now, dayStart) - (c.lastReview ?? now)) / MS_PER_DAY);
      rSum += computeRetrievability(elapsed, c.stability);
      rCount += 1;
    }

    const dt = new Date(dayStart);
    points.push({
      dayOffset: d,
      dateLabel: `${dt.getDate()}/${dt.getMonth() + 1}`,
      dueCount,
      avgRetention: rCount > 0 ? Math.round((rSum / rCount) * 1000) / 10 : 94.0,
    });
  }
  return points;
}

/**
 * Exports selected or all FSRS cards to Anki-compatible TSV/CSV format.
 */
export function exportCardsToAnkiCsv(cards: FsrsCard[]): string {
  const escape = (val: string) => `"${val.replace(/"/g, '""')}"`;
  const header = [
    'Word',
    'IPA',
    'POS',
    'Meaning_VI',
    'Meaning_EN',
    'Cloze',
    'Collocations',
    'Mnemonic',
    'Deck',
    'CEFR',
    'Translation_VI',
    'Nuance',
  ];
  const rows = cards.map((c) =>
    [
      escape(c.word),
      escape(c.ipa),
      escape(c.pos),
      escape(c.meaningVi),
      escape(c.meaningEn),
      escape(c.clozeSentence),
      escape(c.collocations.join('; ')),
      escape(c.mnemonic),
      escape(c.deck),
      escape(c.cefr),
      escape(c.translationVi ?? ''),
      escape(c.nuance ?? ''),
    ].join(',')
  );
  return [header.join(','), ...rows].join('\n');
}
