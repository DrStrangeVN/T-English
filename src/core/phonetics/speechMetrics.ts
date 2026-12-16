/**
 * 5-Pillar Spoken Prosody & Free-Speech Analyzer (ELSA Pro / Stimuler / Superfluent inspired)
 * Evaluates WPM & pace band, filler-word rate, pause ratio, Vietnamese ending-consonant drops,
 * native collocation/phrasal-verb hits, and 4-band IELTS Speaking breakdown.
 */
import { LUDWIG_CORPUS } from '../../data/ludwigCorpus';
import { PHRASAL_VERBS_VAULT } from '../../data/phrasalVerbs';
import { analyzeUtteranceLocally, type TurnCorrection } from '../ai/tutorService';
import { detectDroppedEndings, type EndingDropIssue } from './ipaScorer';

export type PaceBand = 'slow' | 'optimal' | 'fast';

export interface FillerHit {
  filler: string;
  count: number;
}

export interface SpokenProsodyInput {
  targetText?: string;
  transcript: string;
  durationSec: number;
  pauseRatio?: number; // 0..1 from mic RMS or native AVAudioEngine
  pitchSamples?: number[];
}

export interface IeltsSpeakingBreakdown {
  fluency: number;
  pronunciation: number;
  lexical: number;
  grammar: number;
  overall: number;
}

export interface SpokenProsodyReport {
  wordCount: number;
  durationSec: number;
  wpm: number;
  paceBand: PaceBand;
  paceLabelVi: string;
  fillers: FillerHit[];
  fillerCount: number;
  fillerRatePerMin: number;
  pauseRatioPct: number;
  pitchSpreadHz: number | null;
  intonationLabelVi: string;
  droppedEndings: EndingDropIssue[];
  naturalnessHits: string[];
  naturalnessScore: number;
  grammarCheck: TurnCorrection;
  ieltsBreakdown: IeltsSpeakingBreakdown;
  suggestedSaveWords: string[];
  coachTipsVi: string[];
}

const FILLER_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: 'um', re: /\b(?:um+|umm+)\b/gi },
  { label: 'uh', re: /\b(?:uh+|uhh+)\b/gi },
  { label: 'er', re: /\b(?:er+|erm+)\b/gi },
  { label: 'you know', re: /\byou know\b/gi },
  { label: 'sort of', re: /\bsort of\b/gi },
  { label: 'kind of', re: /\bkind of\b/gi },
  { label: 'actually', re: /\bactually\b/gi },
  { label: 'basically', re: /\bbasically\b/gi },
  { label: 'i mean', re: /\bi mean\b/gi },
  { label: 'like', re: /(?:^|,\s*|\s)like(?=,|\s+(?:i|we|they|he|she|it|the|a|um|uh|you))/gi },
];

const FREE_SPEECH_ENDING_CLUES: Array<{ re: RegExp; missingEnding: string; tipVi: string }> = [
  {
    re: /\b(?:many|several|two|three|four|five|ten|all|most|various)\s+([a-z]{3,})\b/gi,
    missingEnding: '-s',
    tipVi: 'Sau lượng từ số nhiều (many/several/two/all...) danh từ cần bật rõ đuôi -s/-es.',
  },
  {
    re: /\b(?:yesterday|last\s+(?:week|month|year|night)|ago)\s+(?:i|we|they|he|she)\s+(work|walk|talk|help|stop|develop|finish|launch|watch|ask|plan|start|decide|need)\b/gi,
    missingEnding: '-ed',
    tipVi: 'Có mốc quá khứ (yesterday/last week/ago) cần phát âm rõ đuôi -ed (/t/, /d/, /ɪd/).',
  },
];

const IRREGULAR_PLURALS = new Set([
  'people', 'children', 'men', 'women', 'data', 'criteria', 'phenomena', 'staff', 'information', 'advice', 'equipment', 'feedback', 'research', 'time', 'money', 'work',
]);

function roundHalfBand(v: number, min = 4.0, max = 9.0): number {
  const clamped = Math.min(max, Math.max(min, v));
  return Math.round(clamped * 2) / 2;
}

function detectFreeSpeechEndingDrops(transcript: string): EndingDropIssue[] {
  const issues: EndingDropIssue[] = [];
  const seen = new Set<string>();

  for (const clue of FREE_SPEECH_ENDING_CLUES) {
    clue.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = clue.re.exec(transcript)) !== null) {
      const candidate = (m[1] ?? '').toLowerCase();
      if (!candidate) continue;
      if (clue.missingEnding === '-s') {
        if (candidate.endsWith('s') || IRREGULAR_PLURALS.has(candidate)) continue;
        // Skip adjectives before another noun in common phrases
        if (['good', 'great', 'new', 'different', 'important', 'other', 'small', 'large', 'high', 'low', 'local', 'global', 'modern', 'senior', 'major', 'key'].includes(candidate)) {
          continue;
        }
        const target = `${candidate}s`;
        if (!seen.has(target)) {
          seen.add(target);
          issues.push({ target, spoken: candidate, missingEnding: '-s', tipVi: clue.tipVi });
        }
      } else {
        const target = candidate.endsWith('e') ? `${candidate}d` : `${candidate}ed`;
        if (!seen.has(target)) {
          seen.add(target);
          issues.push({ target, spoken: candidate, missingEnding: '-ed', tipVi: clue.tipVi });
        }
      }
    }
  }
  return issues;
}

export function analyzeSpokenProsody(input: SpokenProsodyInput): SpokenProsodyReport {
  const transcript = input.transcript.trim();
  const durationSec = Math.max(1, Number.isFinite(input.durationSec) ? input.durationSec : 1);
  const words = transcript
    ? transcript
        .split(/\s+/)
        .map((w) => w.replace(/[^a-zA-Z'-]/g, ''))
        .filter(Boolean)
    : [];
  const wordCount = words.length;

  const grammarCheck = analyzeUtteranceLocally(transcript || 'I would like to share my perspective.');

  if (wordCount === 0) {
    return {
      wordCount: 0,
      durationSec,
      wpm: 0,
      paceBand: 'slow',
      paceLabelVi: 'Chưa có lời nói để phân tích',
      fillers: [],
      fillerCount: 0,
      fillerRatePerMin: 0,
      pauseRatioPct: 100,
      pitchSpreadHz: null,
      intonationLabelVi: 'Chưa có mẫu F0',
      droppedEndings: [],
      naturalnessHits: [],
      naturalnessScore: 0,
      grammarCheck,
      ieltsBreakdown: { fluency: 0, pronunciation: 0, lexical: 0, grammar: 0, overall: 0 },
      suggestedSaveWords: [],
      coachTipsVi: ['Bấm "Bắt đầu nói" hoặc dán transcript bài nói để phân tích 5 trụ cột Prosody.'],
    };
  }

  const wpm = Math.round((wordCount / durationSec) * 60);
  const paceBand: PaceBand = wpm < 110 ? 'slow' : wpm <= 165 ? 'optimal' : 'fast';
  const paceLabelVi =
    paceBand === 'optimal'
      ? `Chuẩn tự nhiên (${wpm} WPM · khung vàng 110–165)`
      : paceBand === 'slow'
        ? `Hơi chậm (${wpm} WPM · mục tiêu 110–165 WPM)`
        : `Hơi nhanh (${wpm} WPM · nên chậm lại nhẹ để rõ âm cuối)`;

  // Filler detection
  const fillers: FillerHit[] = [];
  let fillerCount = 0;
  for (const pat of FILLER_PATTERNS) {
    pat.re.lastIndex = 0;
    const matches = transcript.match(pat.re);
    if (matches && matches.length > 0) {
      fillers.push({ filler: pat.label, count: matches.length });
      fillerCount += matches.length;
    }
  }
  const fillerRatePerMin = Math.round((fillerCount / Math.max(durationSec / 60, 0.1)) * 10) / 10;

  // Pause ratio %
  let pauseRatioPct: number;
  if (typeof input.pauseRatio === 'number' && Number.isFinite(input.pauseRatio)) {
    pauseRatioPct = Math.round(Math.min(100, Math.max(0, input.pauseRatio * 100)));
  } else {
    const hesitationMarks = (transcript.match(/\.\.\.|--|—/g) ?? []).length;
    const est = Math.min(0.65, 0.12 + fillerCount * 0.04 + hesitationMarks * 0.06 + (wpm < 95 ? 0.12 : 0));
    pauseRatioPct = Math.round(est * 100);
  }

  // Vietnamese ending-consonant drop audit
  const spokenLower = words.map((w) => w.toLowerCase());
  const droppedEndings: EndingDropIssue[] = input.targetText?.trim()
    ? detectDroppedEndings(
        input.targetText
          .split(/\s+/)
          .map((w) => w.replace(/[^a-zA-Z']/g, ''))
          .filter(Boolean),
        spokenLower
      )
    : detectFreeSpeechEndingDrops(transcript);

  // Naturalness / collocation hits against PHRASAL_VERBS_VAULT & LUDWIG_CORPUS
  const lower = transcript.toLowerCase();
  const naturalnessSet = new Set<string>();
  for (const pv of PHRASAL_VERBS_VAULT) {
    const phrase = pv.phrase.toLowerCase();
    if (lower.includes(phrase)) naturalnessSet.add(pv.phrase);
  }
  for (const entry of LUDWIG_CORPUS) {
    const cleanPref = entry.preferredPhrase
      .split('/')[0]
      .replace(/\[.*?\]/g, '')
      .trim()
      .toLowerCase();
    if (cleanPref.length >= 6 && lower.includes(cleanPref)) {
      naturalnessSet.add(entry.preferredPhrase.split('/')[0].trim());
    }
  }
  const discourseMarkers = [
    'from my perspective',
    'on the other hand',
    'for instance',
    'in particular',
    'as a result',
    'that being said',
    'tradeoff',
    'resilient',
    'bottleneck',
    'mitigate',
    'pragmatic',
    'scalable',
    'consequently',
    'furthermore',
  ];
  for (const dm of discourseMarkers) {
    if (lower.includes(dm)) naturalnessSet.add(dm);
  }

  const naturalnessHits = Array.from(naturalnessSet).slice(0, 8);
  const uniqueWords = new Set(spokenLower).size;
  const ttr = uniqueWords / wordCount;
  const longWords = spokenLower.filter((w) => w.length >= 7).length;
  const naturalnessScore = Math.min(
    99,
    Math.max(38, Math.round(54 + naturalnessHits.length * 10 + ttr * 22 + Math.min(14, longWords * 2) - fillerCount * 3))
  );

  // 4-Band IELTS Speaking Breakdown
  const paceBonus = paceBand === 'optimal' ? 1.5 : paceBand === 'fast' ? 0.8 : 0.4;
  const pausePenalty = pauseRatioPct > 35 ? 1.0 : pauseRatioPct > 25 ? 0.5 : 0;
  const fillerPenalty = Math.min(1.5, fillerRatePerMin * 0.18);
  const lengthBonus = Math.min(1.0, (wordCount / 75) * 1.0);
  const fluency = roundHalfBand(5.2 + paceBonus + lengthBonus - pausePenalty - fillerPenalty);

  const validPitch = (input.pitchSamples ?? []).filter(
    (hz) => typeof hz === 'number' && Number.isFinite(hz) && hz >= 75 && hz <= 420
  );
  const pitchSpreadHz =
    validPitch.length >= 4
      ? Math.round(Math.max(...validPitch) - Math.min(...validPitch))
      : null;
  const intonationLabelVi =
    pitchSpreadHz === null
      ? 'Chưa đo được F0 (cần thu âm micro)'
      : pitchSpreadHz >= 35
        ? `Ngữ điệu giàu biểu cảm (Δ${pitchSpreadHz} Hz)`
        : pitchSpreadHz >= 20
          ? `Ngữ điệu tự nhiên (Δ${pitchSpreadHz} Hz)`
          : `Hơi đều giọng (Δ${pitchSpreadHz} Hz · nên nhấn lên xuống cao độ)`;
  const intonationBonus =
    pitchSpreadHz === null ? 0 : pitchSpreadHz >= 25 ? 0.8 : pitchSpreadHz >= 15 ? 0.3 : -0.2;
  const pronunciation = roundHalfBand(6.2 + intonationBonus - droppedEndings.length * 0.55 - (paceBand === 'fast' ? 0.3 : 0));

  const lexical = roundHalfBand(
    5.4 + Math.min(1.8, naturalnessHits.length * 0.5) + (ttr > 0.62 ? 0.8 : 0.3) + Math.min(0.8, longWords * 0.15)
  );

  const grammarErrCount = grammarCheck.highlightedIssues.filter((h) => h.isError).length;
  const hasComplex = /\b(although|whereas|while|which|because|if|unless|however|moreover)\b/i.test(transcript);
  const grammar = roundHalfBand(6.0 + (hasComplex ? 1.1 : 0.2) - grammarErrCount * 0.65);

  const overall = roundHalfBand((fluency + pronunciation + lexical + grammar) / 4);

  const coachTipsVi: string[] = [];
  if (paceBand !== 'optimal') coachTipsVi.push(paceLabelVi);
  if (fillerCount > 0) {
    coachTipsVi.push(
      `Phát hiện ${fillerCount} từ đệm (${fillers.map((f) => `"${f.filler}" ×${f.count}`).join(', ')}). Thay khoảng ngập ngừng bằng im lặng 0.5 giây hoặc cụm nối "That being said".`
    );
  }
  if (droppedEndings.length > 0) {
    coachTipsVi.push(
      `Cảnh báo nuốt âm cuối (${droppedEndings.map((d) => `${d.spoken} → ${d.target}`).join(', ')}): bật rõ phụ âm cuối để giữ band Pronunciation 7.0+.`
    );
  }
  if (naturalnessHits.length === 0) {
    coachTipsVi.push('Thử chèn 1–2 collocation hoặc phrasal verb tự nhiên (VD: "boil down to", "strike a balance", "mitigate risk").');
  } else {
    coachTipsVi.push(`Rất tự nhiên! Bạn đã dùng ${naturalnessHits.length} cụm bản xứ: ${naturalnessHits.slice(0, 4).join(', ')}.`);
  }

  const suggestedSaveWords = Array.from(
    new Set([
      ...droppedEndings.map((d) => d.target.toLowerCase()),
      ...grammarCheck.extractedVocab.map((w) => w.toLowerCase()),
      ...spokenLower.filter((w) => w.length >= 7).slice(0, 3),
    ])
  ).slice(0, 5);

  return {
    wordCount,
    durationSec,
    wpm,
    paceBand,
    paceLabelVi,
    fillers,
    fillerCount,
    fillerRatePerMin,
    pauseRatioPct,
    pitchSpreadHz,
    intonationLabelVi,
    droppedEndings,
    naturalnessHits,
    naturalnessScore,
    grammarCheck,
    ieltsBreakdown: { fluency, pronunciation, lexical, grammar, overall },
    suggestedSaveWords,
    coachTipsVi,
  };
}
