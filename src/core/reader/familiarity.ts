/**
 * Unified LingQ Word Familiarity & Comprehensible Input Analyzer
 * Resolves familiarity consistently across rendering, popover inspection, and article stats:
 *  1) Explicit user wordFamiliarity[clean] always wins
 *  2) Mastered FSRS card (state === 'review' && stability >= 7) defaults to 5 (Known)
 *  3) Top-200 foundational English stopwords default to 5 (Known)
 *  4) Other content words default to 1 (New)
 */
import type { FsrsCard } from '../fsrs/fsrsEngine';

export const BASIC_KNOWN_STOPWORDS = new Set<string>([
  'a', 'about', 'after', 'all', 'also', 'am', 'an', 'and', 'any', 'are', 'as', 'at',
  'back', 'be', 'because', 'been', 'before', 'being', 'between', 'both', 'but', 'by',
  'came', 'can', 'come', 'could', 'day', 'did', 'do', 'does', 'doing', 'done', 'down', 'during',
  'each', 'even', 'every', 'few', 'find', 'first', 'for', 'from', 'get', 'give', 'go', 'going', 'good', 'got', 'great',
  'had', 'has', 'have', 'he', 'her', 'here', 'him', 'his', 'home', 'how',
  'i', 'if', 'in', 'into', 'is', 'it', 'its', 'just',
  'keep', 'know', 'last', 'left', 'let', 'life', 'like', 'little', 'long', 'look',
  'made', 'make', 'man', 'many', 'may', 'me', 'men', 'might', 'more', 'most', 'much', 'must', 'my',
  'name', 'need', 'never', 'new', 'next', 'no', 'not', 'now', 'number',
  'of', 'off', 'old', 'on', 'once', 'one', 'only', 'open', 'or', 'other', 'our', 'out', 'over', 'own',
  'part', 'people', 'place', 'put', 'really', 'right',
  'said', 'same', 'saw', 'say', 'see', 'she', 'should', 'show', 'side', 'since', 'small', 'so', 'some', 'something', 'still', 'such',
  'take', 'tell', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'thing', 'things', 'think', 'this', 'those', 'though', 'three', 'through', 'time', 'to', 'today', 'together', 'too', 'two',
  'under', 'up', 'us', 'use', 'used', 'using', 'very',
  'want', 'was', 'way', 'we', 'well', 'went', 'were', 'what', 'when', 'where', 'which', 'while', 'who', 'why', 'will', 'with', 'without', 'word', 'work', 'world', 'would', 'write',
  'year', 'years', 'yes', 'yet', 'you', 'your',
]);

export function normalizeReaderWord(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z]/g, '');
}

export function buildMasteredCardWordSet(cards?: FsrsCard[]): Set<string> {
  const set = new Set<string>();
  if (!cards) return set;
  for (const c of cards) {
    if (c.state === 'review' && c.stability >= 7) {
      const key = normalizeReaderWord(c.word);
      if (key) set.add(key);
    }
  }
  return set;
}

export function getWordFamiliarity(
  rawWord: string,
  wordFamiliarity: Record<string, 1 | 2 | 3 | 4 | 5>,
  cardsOrMasteredSet?: FsrsCard[] | Set<string>
): 1 | 2 | 3 | 4 | 5 {
  const clean = normalizeReaderWord(rawWord);
  if (!clean) return 5;
  const explicit = wordFamiliarity[clean];
  if (explicit) return explicit;
  if (BASIC_KNOWN_STOPWORDS.has(clean)) return 5;
  if (cardsOrMasteredSet) {
    const mastered =
      cardsOrMasteredSet instanceof Set
        ? cardsOrMasteredSet
        : buildMasteredCardWordSet(cardsOrMasteredSet);
    if (mastered.has(clean)) return 5;
  }
  return 1;
}

export interface ArticleComprehensionStats {
  totalUniqueWords: number;
  knownCount: number;
  learningCount: number;
  newCount: number;
  knownPct: number;
  learningPct: number;
  newPct: number;
  comprehensibleBadgeVi: string;
}

export function computeArticleComprehension(
  text: string,
  wordFamiliarity: Record<string, 1 | 2 | 3 | 4 | 5>,
  cards?: FsrsCard[]
): ArticleComprehensionStats {
  const masteredSet = buildMasteredCardWordSet(cards);
  const tokens = text
    .split(/[^a-zA-Z]+/)
    .map((w) => normalizeReaderWord(w))
    .filter((w) => w.length >= 2);
  const unique = Array.from(new Set(tokens));

  let knownCount = 0;
  let learningCount = 0;
  let newCount = 0;

  for (const w of unique) {
    const lv = getWordFamiliarity(w, wordFamiliarity, masteredSet);
    if (lv >= 4) knownCount += 1;
    else if (lv >= 2) learningCount += 1;
    else newCount += 1;
  }

  const totalUniqueWords = unique.length;
  const knownPct = totalUniqueWords > 0 ? Math.round((knownCount / totalUniqueWords) * 100) : 100;
  const learningPct = totalUniqueWords > 0 ? Math.round((learningCount / totalUniqueWords) * 100) : 0;
  const newPct = Math.max(0, 100 - knownPct - learningPct);

  const comprehensibleBadgeVi =
    knownPct >= 95
      ? 'Siêu dễ hiểu (95%+)'
      : knownPct >= 80
        ? 'Vùng vàng i+1 (80–94%)'
        : knownPct >= 60
          ? 'Thử thách vừa phải (60–79%)'
          : 'Nhiều từ mới (<60%)';

  return {
    totalUniqueWords,
    knownCount,
    learningCount,
    newCount,
    knownPct,
    learningPct,
    newPct,
    comprehensibleBadgeVi,
  };
}

export function extractUnmarkedNewWords(
  text: string,
  wordFamiliarity: Record<string, 1 | 2 | 3 | 4 | 5>,
  cards?: FsrsCard[]
): string[] {
  const masteredSet = buildMasteredCardWordSet(cards);
  const tokens = text
    .split(/[^a-zA-Z]+/)
    .map((w) => normalizeReaderWord(w))
    .filter((w) => w.length >= 2);
  const unique = Array.from(new Set(tokens));
  return unique.filter(
    (w) => !wordFamiliarity[w] && getWordFamiliarity(w, wordFamiliarity, masteredSet) === 1
  );
}
