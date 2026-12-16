import type { WritingPrompt } from '../../data/writingPrompts';
import { LUDWIG_CORPUS } from '../../data/ludwigCorpus';
import { PHRASAL_VERBS_VAULT } from '../../data/phrasalVerbs';
import { callAIJsonCompletion, callAIStreamCompletion, type AIConfig } from './tutorService';

export type WritingTone = 'ielts-academic' | 'business-email' | 'tech-rfc' | 'conversational';

export interface WordinessFlag {
  span: string;
  shorter: string;
  reasonVi: string;
}

export interface StyleDiagnostics {
  tone: WritingTone;
  passiveVoicePct: number;
  fleschKincaidGrade: number;
  sentenceLengthStdDev: number;
  burstinessLabelVi: string;
  cefrProfile: {
    basicPct: number;
    b2Pct: number;
    c1c2Pct: number;
  };
  wordinessFlags: WordinessFlag[];
  naturalnessHits: string[];
  toneFitScore: number;
  toneFeedbackVi: string;
}

export interface WritingInlineDiff {
  id: string;
  originalSpan: string;
  replacement: string;
  category: 'Grammar' | 'Lexical Upgrade' | 'Cohesion';
  reasonVi: string;
}

export interface WritingEvaluationResult {
  overallBand: number;
  taskResponse: number;
  coherenceCohesion: number;
  lexicalResource: number;
  grammaticalRange: number;
  wordCount: number;
  sentenceCount: number;
  academicWordRatio: number;
  cohesiveDeviceCount: number;
  inlineDiffs: WritingInlineDiff[];
  coachSummaryVi: string;
  rewrittenBand85?: string;
  styleDiagnostics: StyleDiagnostics;
  source?: 'live' | 'builtin';
  fallbackReason?: string;
}

const COHESIVE_DEVICES = [
  'however',
  'moreover',
  'furthermore',
  'consequently',
  'nevertheless',
  'although',
  'whereas',
  'while',
  'therefore',
  'overall',
  'meanwhile',
  'additionally',
  'not only',
  'on the one hand',
  'on the other hand',
  'in conclusion',
  'conversely',
  'notwithstanding',
  'subsequently',
];

const ACADEMIC_WORDS = [
  'mitigate',
  'ubiquitous',
  'resilient',
  'pragmatic',
  'conducive',
  'proliferation',
  'latency',
  'bottleneck',
  'tradeoff',
  'eloquent',
  'unprecedented',
  'exacerbate',
  'sustainable',
  'trajectory',
  'conspicuous',
  'leverage',
  'consensus',
  'asynchronous',
  'architectural',
  'perspective',
  'compelling',
  'contend',
  'augment',
  'supplant',
  'paramount',
  'pivotal',
  'expenditure',
  'negligible',
  'pronounced',
  'deterministic',
  'intermittent',
  'substantiate',
  'ramifications',
  'viable',
  'catalyst',
  'empirical',
];

const DIFF_RULES: Array<{
  pattern: RegExp;
  replacement: string;
  category: WritingInlineDiff['category'];
  reasonVi: string;
}> = [
  {
    pattern: /\bi am agree\b/gi,
    replacement: 'I firmly contend / I agree',
    category: 'Grammar',
    reasonVi: '"Agree" là động từ thường, tuyệt đối không đi với to-be "am". Nâng cấp C1: "I firmly contend".',
  },
  {
    pattern: /\bdiscuss about\b/gi,
    replacement: 'discuss / examine',
    category: 'Grammar',
    reasonVi: '"Discuss" là ngoại động từ không dùng kèm "about".',
  },
  {
    pattern: /\bdespite of\b/gi,
    replacement: 'despite / notwithstanding',
    category: 'Grammar',
    reasonVi: '"Despite" không đi kèm "of". Có thể thay bằng "despite" hoặc "in spite of".',
  },
  {
    pattern: /\bin the other hand\b/gi,
    replacement: 'on the other hand',
    category: 'Cohesion',
    reasonVi: 'Thành ngữ đối chiếu chuẩn luôn dùng giới từ "on".',
  },
  {
    pattern: /\baccording to me\b/gi,
    replacement: 'from my perspective',
    category: 'Lexical Upgrade',
    reasonVi: 'Người bản xứ không viết "according to me" trong văn học thuật/IELTS.',
  },
  {
    pattern: /\bin my opinion,?\s*i think\b/gi,
    replacement: 'from my perspective',
    category: 'Cohesion',
    reasonVi: 'Lặp nghĩa ("in my opinion" + "I think"). Chỉ giữ một cụm mở đầu quan điểm.',
  },
  {
    pattern: /\bmore better\b/gi,
    replacement: 'substantially better / far more effective',
    category: 'Grammar',
    reasonVi: 'Không ghép "more" trước dạng so sánh hơn "better".',
  },
  {
    pattern: /\bmore easier\b/gi,
    replacement: 'considerably easier / far simpler',
    category: 'Grammar',
    reasonVi: 'Không dùng "more" trước tính từ so sánh hơn "easier".',
  },
  {
    pattern: /\binformations\b/gi,
    replacement: 'information / empirical data',
    category: 'Grammar',
    reasonVi: '"Information" là danh từ không đếm được, không thêm hậu tố số nhiều "-s".',
  },
  {
    pattern: /\badvices\b/gi,
    replacement: 'guidance / recommendations',
    category: 'Grammar',
    reasonVi: '"Advice" là danh từ không đếm được; dùng "recommendations" hoặc "guidance" trong IELTS.',
  },
  {
    pattern: /\bmake a research\b/gi,
    replacement: 'conduct research / carry out empirical studies',
    category: 'Lexical Upgrade',
    reasonVi: 'Collocation chuẩn học thuật là "conduct research", không dùng "make a research".',
  },
  {
    pattern: /\bsuggest to ([a-z]+)\b/gi,
    replacement: 'propose implementing / suggest adopting',
    category: 'Grammar',
    reasonVi: 'Sau "suggest" dùng V-ing hoặc mệnh đề "suggest that S + V", không dùng "suggest to V".',
  },
  {
    pattern: /\bvery good\b/gi,
    replacement: 'exceptionally compelling / highly effective',
    category: 'Lexical Upgrade',
    reasonVi: 'Tránh từ "very + tính từ đơn giản" để tăng điểm Lexical Resource lên Band 7.5+.',
  },
  {
    pattern: /\bvery important\b/gi,
    replacement: 'paramount / pivotal',
    category: 'Lexical Upgrade',
    reasonVi: 'Thay "very important" bằng "paramount" hoặc "pivotal" chuẩn C1.',
  },
  {
    pattern: /\bvery big\b/gi,
    replacement: 'substantial / considerable',
    category: 'Lexical Upgrade',
    reasonVi: 'Nâng cấp "very big" thành "substantial" hoặc "pronounced" trong văn viết học thuật.',
  },
  {
    pattern: /\bvery bad\b/gi,
    replacement: 'severely detrimental / adverse',
    category: 'Lexical Upgrade',
    reasonVi: 'Thay "very bad" bằng "detrimental" hoặc "adverse" để tăng điểm Lexical Resource.',
  },
  {
    pattern: /\bvery common\b/gi,
    replacement: 'ubiquitous / widespread',
    category: 'Lexical Upgrade',
    reasonVi: 'Dùng "ubiquitous" để nâng cấp vốn từ học thuật Band 8.0.',
  },
  {
    pattern: /\ba lot of\b/gi,
    replacement: 'a substantial number of / extensive',
    category: 'Lexical Upgrade',
    reasonVi: '"A lot of" hơi mang tính văn nói; văn viết chuẩn nên dùng "extensive" hoặc "a multitude of".',
  },
  {
    pattern: /\bwent down a lot\b/gi,
    replacement: 'exhibited a pronounced downward trajectory',
    category: 'Lexical Upgrade',
    reasonVi: 'Cụm mô tả số liệu Task 1 Band 8.0 thay thế hoàn hảo cho "went down a lot".',
  },
  {
    pattern: /\bhas a problem\b/gi,
    replacement: 'encounters a latency bottleneck',
    category: 'Lexical Upgrade',
    reasonVi: 'Diễn đạt chuyên sâu và cụ thể hơn trong báo cáo kỹ thuật/RFC.',
  },
];

const WORDINESS_RULES: Array<{ re: RegExp; shorter: string; reasonVi: string }> = [
  { re: /\bin order to\b/gi, shorter: 'to', reasonVi: 'Cụm "in order to" có thể rút gọn thành "to" cho câu gọn sắc hơn.' },
  { re: /\bdue to the fact that\b/gi, shorter: 'because', reasonVi: 'Rút gọn cụm dài dòng "due to the fact that" thành "because".' },
  { re: /\bat this point in time\b/gi, shorter: 'now / currently', reasonVi: 'Tránh rườm rà — thay bằng "currently" hoặc "now".' },
  { re: /\bin the event that\b/gi, shorter: 'if', reasonVi: 'Thay "in the event that" bằng "if" để tăng tính trực diện.' },
  { re: /\bhas the ability to\b/gi, shorter: 'can', reasonVi: 'Thay "has the ability to" bằng "can" giúp câu mạnh hơn.' },
  { re: /\ba large number of\b/gi, shorter: 'many / numerous', reasonVi: 'Rút gọn bằng "numerous" hoặc "many".' },
  { re: /\bit is important to note that\b/gi, shorter: 'notably,', reasonVi: 'Cụm sáo rỗng (cliché) — cắt thẳng vào ý chính hoặc dùng "notably".' },
  { re: /\bin today's modern world\b/gi, shorter: 'today / currently', reasonVi: 'Cụm sáo rỗng hay bị giám khảo IELTS trừ điểm tự nhiên.' },
  { re: /\bevery coin has two sides\b/gi, shorter: 'this trend entails both benefits and drawbacks', reasonVi: 'Thành ngữ khuôn mẫu quá phổ biến trong IELTS — nên diễn đạt cụ thể hơn.' },
];

function countSyllables(word: string): number {
  const clean = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!clean) return 0;
  if (clean.length <= 3) return 1;
  const trimmed = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  const groups = trimmed.match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups ? groups.length : 1);
}

function analyzeStyleDiagnostics(
  clean: string,
  words: string[],
  sentences: string[],
  tone: WritingTone
): StyleDiagnostics {
  const wordCount = words.length;
  const sentenceCount = Math.max(1, sentences.length);
  const lower = clean.toLowerCase();

  if (wordCount === 0) {
    return {
      tone,
      passiveVoicePct: 0,
      fleschKincaidGrade: 0,
      sentenceLengthStdDev: 0,
      burstinessLabelVi: 'Chưa có dữ liệu',
      cefrProfile: { basicPct: 0, b2Pct: 0, c1c2Pct: 0 },
      wordinessFlags: [],
      naturalnessHits: [],
      toneFitScore: 0,
      toneFeedbackVi: 'Nhập nội dung để phân tích Style X-Ray.',
    };
  }

  // Passive voice ratio across sentences
  const passiveRe = /\b(?:am|is|are|was|were|be|been|being)\s+(?:[a-z]+ly\s+)?[a-z]+(?:ed|en|built|made|done|known|seen|shown|taken|given|driven|written)\b/i;
  const passiveSentences = sentences.filter((s) => passiveRe.test(s)).length;
  const passiveVoicePct = Math.round((passiveSentences / sentenceCount) * 100);

  // Flesch-Kincaid Grade Level
  const totalSyllables = words.reduce((acc, w) => acc + countSyllables(w), 0);
  const fkRaw = 0.39 * (wordCount / sentenceCount) + 11.8 * (totalSyllables / wordCount) - 15.59;
  const fleschKincaidGrade = Math.round(Math.max(1, Math.min(18, fkRaw)) * 10) / 10;

  // Sentence Length StdDev (Burstiness)
  const sentLens = sentences.map((s) => s.split(/\s+/).filter(Boolean).length);
  const meanLen = sentLens.reduce((a, b) => a + b, 0) / sentenceCount;
  const variance = sentLens.reduce((acc, len) => acc + Math.pow(len - meanLen, 2), 0) / sentenceCount;
  const sentenceLengthStdDev = Math.round(Math.sqrt(variance) * 10) / 10;
  const burstinessLabelVi =
    sentenceCount < 2
      ? 'Cần ≥2 câu để đo nhịp điệu'
      : sentenceLengthStdDev >= 5.5
        ? 'Nhịp câu đa dạng (tự nhiên)'
        : sentenceLengthStdDev >= 3.0
          ? 'Nhịp câu ổn định'
          : 'Đều đều (nên xen câu ngắn – dài)';

  // CEFR Vocabulary Profile
  let c1c2 = 0;
  let b2 = 0;
  let basic = 0;
  for (const w of words) {
    const norm = w.toLowerCase().replace(/[^a-z]/g, '');
    if (!norm) continue;
    if (ACADEMIC_WORDS.includes(norm) || norm.length >= 10) c1c2 += 1;
    else if (norm.length >= 7) b2 += 1;
    else basic += 1;
  }
  const totalLex = Math.max(1, c1c2 + b2 + basic);
  const c1c2Pct = Math.round((c1c2 / totalLex) * 100);
  const b2Pct = Math.round((b2 / totalLex) * 100);
  const basicPct = Math.max(0, 100 - c1c2Pct - b2Pct);

  // Wordiness / Cliché flags
  const wordinessFlags: WordinessFlag[] = [];
  for (const rule of WORDINESS_RULES) {
    rule.re.lastIndex = 0;
    const m = clean.match(rule.re);
    if (m) {
      wordinessFlags.push({ span: m[0], shorter: rule.shorter, reasonVi: rule.reasonVi });
    }
  }

  // Naturalness collocation hits against PHRASAL_VERBS_VAULT & LUDWIG_CORPUS
  const hitSet = new Set<string>();
  for (const pv of PHRASAL_VERBS_VAULT) {
    if (lower.includes(pv.phrase.toLowerCase())) hitSet.add(pv.phrase);
  }
  for (const entry of LUDWIG_CORPUS) {
    const phrase = entry.preferredPhrase.split('/')[0].replace(/\[.*?\]/g, '').trim();
    if (phrase.length >= 6 && lower.includes(phrase.toLowerCase())) hitSet.add(phrase);
  }
  const naturalnessHits = Array.from(hitSet).slice(0, 8);

  // Tone Fit scoring
  const hasContractions = /\b(?:don't|can't|won't|it's|i'm|we're|they're|isn't|aren't)\b/i.test(clean);
  const hasCasualSlang = /\b(?:gonna|wanna|stuff|things|cool|awesome|super|kids|lots of)\b/i.test(clean);
  const hasActionVerbs = /\b(?:propose|recommend|confirm|align|schedule|deliver|review|mitigate|deploy|benchmark|rollback)\b/i.test(clean);
  let toneFitScore = 82;
  let toneFeedbackVi = '';

  if (tone === 'ielts-academic') {
    if (hasContractions) toneFitScore -= 12;
    if (hasCasualSlang) toneFitScore -= 14;
    if (c1c2Pct >= 10) toneFitScore += 8;
    if (wordinessFlags.length > 0) toneFitScore -= wordinessFlags.length * 4;
    toneFeedbackVi = hasContractions || hasCasualSlang
      ? 'IELTS Academic: tránh viết tắt (don\'t/can\'t) và từ khẩu ngữ (gonna/stuff/lots of).'
      : 'Văn phong trang trọng, hợp chuẩn IELTS Academic.';
  } else if (tone === 'business-email') {
    if (passiveVoicePct > 35) toneFitScore -= 10;
    if (hasActionVerbs) toneFitScore += 8;
    if (meanLen > 24) toneFitScore -= 8;
    toneFeedbackVi =
      passiveVoicePct > 35 || meanLen > 24
        ? 'Business Email: nên giảm câu bị động và rút gọn câu dưới 22 từ để sếp/khách hàng quét nhanh.'
        : 'Giọng email chuyên nghiệp, súc tích và định hướng hành động rõ ràng.';
  } else if (tone === 'tech-rfc') {
    const hasMetricsOrTradeoffs = /\b(?:latency|p99|throughput|tradeoff|scalability|rollback|sla|slo|cache|index|bottleneck|resilient)\b/i.test(clean);
    if (hasMetricsOrTradeoffs) toneFitScore += 10;
    if (wordinessFlags.length > 0) toneFitScore -= 8;
    toneFeedbackVi = hasMetricsOrTradeoffs
      ? 'Tech RFC sắc bén: có thuật ngữ kiến trúc/tradeoff và cấu trúc trực diện.'
      : 'Tech RFC: nên bổ sung chỉ số đo lường (latency/throughput) và đánh đổi kỹ thuật (tradeoffs).';
  } else {
    if (fleschKincaidGrade > 13) toneFitScore -= 10;
    if (naturalnessHits.length > 0 || hasContractions) toneFitScore += 8;
    toneFeedbackVi =
      fleschKincaidGrade > 13
        ? 'Conversational: câu hơi nặng học thuật (FK Grade > 13) — hãy tách câu ngắn và dùng thêm phrasal verbs.'
        : 'Giọng văn tự nhiên, gần gũi và dễ đọc.';
  }

  return {
    tone,
    passiveVoicePct,
    fleschKincaidGrade,
    sentenceLengthStdDev,
    burstinessLabelVi,
    cefrProfile: { basicPct, b2Pct, c1c2Pct },
    wordinessFlags,
    naturalnessHits,
    toneFitScore: Math.max(35, Math.min(99, toneFitScore)),
    toneFeedbackVi,
  };
}

function matchesCollocationPhrase(lowerText: string, rawPhrase: string): boolean {
  const normalized = rawPhrase
    .toLowerCase()
    .replace(/\[.*?\]|\(.*?\)/g, ' ')
    .replace(/[^a-z\s'-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return false;
  if (lowerText.includes(normalized)) return true;
  const contentWords = normalized
    .split(' ')
    .filter((w) => w.length >= 4 && !['with', 'from', 'that', 'this', 'into', 'over', 'about', 'upon'].includes(w));
  if (contentWords.length <= 1) {
    const single = contentWords[0] ?? normalized;
    return new RegExp(`\\b${single.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(lowerText);
  }
  const hits = contentWords.filter((w) =>
    new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(lowerText)
  ).length;
  return hits >= Math.min(2, contentWords.length);
}

function roundHalfBand(val: number, min = 2.5, max = 9.0): number {
  if (!Number.isFinite(val)) return min;
  const clamped = Math.min(max, Math.max(min, val));
  return Math.round(clamped * 2) / 2;
}

export function evaluateWriting(
  text: string,
  prompt: WritingPrompt,
  tone: WritingTone = 'ielts-academic'
): WritingEvaluationResult {
  const clean = text.trim();
  const words = clean ? clean.split(/\s+/).filter(Boolean) : [];
  const wordCount = words.length;

  if (wordCount === 0) {
    return {
      overallBand: 0,
      taskResponse: 0,
      coherenceCohesion: 0,
      lexicalResource: 0,
      grammaticalRange: 0,
      wordCount: 0,
      sentenceCount: 0,
      academicWordRatio: 0,
      cohesiveDeviceCount: 0,
      inlineDiffs: [],
      coachSummaryVi: 'Vui lòng nhập nội dung bài viết trước khi chấm điểm.',
      styleDiagnostics: analyzeStyleDiagnostics('', [], [], tone),
      source: 'builtin',
    };
  }

  const sentences = clean
    .split(/[.!?]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 2);
  const sentenceCount = sentences.length;
  const lower = clean.toLowerCase();
  const styleDiagnostics = analyzeStyleDiagnostics(clean, words, sentences, tone);

  let cohesiveDeviceCount = 0;
  for (const dev of COHESIVE_DEVICES) {
    if (lower.includes(dev)) cohesiveDeviceCount += 1;
  }

  let academicHits = 0;
  for (const w of words) {
    const norm = w.toLowerCase().replace(/[^a-z]/g, '');
    if (ACADEMIC_WORDS.includes(norm)) academicHits += 1;
  }
  const academicWordRatio = Math.round((academicHits / wordCount) * 1000) / 10;

  const inlineDiffs: WritingInlineDiff[] = [];
  DIFF_RULES.forEach((rule, idx) => {
    rule.pattern.lastIndex = 0;
    const match = clean.match(rule.pattern);
    if (match) {
      inlineDiffs.push({
        id: `diff-${idx}`,
        originalSpan: match[0],
        replacement: rule.replacement,
        category: rule.category,
        reasonVi: rule.reasonVi,
      });
    }
  });

  if (wordCount < 25) {
    const grammarErrors = inlineDiffs.filter((d) => d.category === 'Grammar').length;
    const tr = roundHalfBand(2.5 + (wordCount / 25) * 1.5, 2.0, 4.0);
    const cc = roundHalfBand(2.5 + (sentenceCount >= 2 ? 0.5 : 0), 2.0, 4.0);
    const lr = roundHalfBand(3.0 + Math.min(1.0, academicHits * 0.4), 2.0, 4.5);
    const gr = roundHalfBand(3.5 - grammarErrors * 0.5, 2.0, 4.5);
    const overall = roundHalfBand((tr + cc + lr + gr) / 4, 2.0, 4.5);
    return {
      overallBand: overall,
      taskResponse: tr,
      coherenceCohesion: cc,
      lexicalResource: lr,
      grammaticalRange: gr,
      wordCount,
      sentenceCount,
      academicWordRatio,
      cohesiveDeviceCount,
      inlineDiffs,
      coachSummaryVi: `Bài viết hiện mới có ${wordCount} từ (tối thiểu nên viết ${prompt.minWords}+ từ). Chưa đủ dung lượng để đánh giá toàn diện các tiêu chí IELTS.`,
      styleDiagnostics,
      source: 'builtin',
    };
  }

  // 1. Task Response (word coverage + prompt lexicon alignment)
  const coverageRatio = Math.min(1, wordCount / Math.max(80, prompt.minWords));
  const promptKeywordsUsed = prompt.band8Lexicon.filter((item) =>
    matchesCollocationPhrase(lower, item.phrase)
  ).length;
  const taskRaw = 4.5 + coverageRatio * 3.0 + Math.min(1.5, promptKeywordsUsed * 0.4);

  // 2. Coherence & Cohesion
  const avgSentenceLen = sentenceCount > 0 ? wordCount / sentenceCount : 0;
  const cohesionBonus = Math.min(2.0, cohesiveDeviceCount * 0.45);
  const structureBonus = avgSentenceLen >= 13 && avgSentenceLen <= 28 ? 1.0 : 0.4;
  const coherenceRaw = 5.0 + cohesionBonus + structureBonus;

  // 3. Lexical Resource
  const uniqueWords = new Set(words.map((w) => w.toLowerCase().replace(/[^a-z]/g, ''))).size;
  const ttr = uniqueWords / wordCount;
  const lexicalPenalty = inlineDiffs.filter((d) => d.category === 'Lexical Upgrade').length * 0.35;
  const lexicalRaw = 5.2 + Math.min(1.6, academicHits * 0.35) + (ttr > 0.58 ? 1.0 : 0.4) - lexicalPenalty;

  // 4. Grammatical Range & Accuracy
  const grammarErrors = inlineDiffs.filter((d) => d.category === 'Grammar').length;
  const hasComplexClause = /\b(although|while|whereas|which|that|because|not only|had we)\b/i.test(clean);
  const grammarRaw = 5.5 + (hasComplexClause ? 1.5 : 0.4) + (sentenceCount >= 3 ? 0.6 : 0) - grammarErrors * 0.6;

  const taskResponse = roundHalfBand(taskRaw, 4.0, 9.0);
  const coherenceCohesion = roundHalfBand(coherenceRaw, 4.0, 9.0);
  const lexicalResource = roundHalfBand(lexicalRaw, 4.0, 9.0);
  const grammaticalRange = roundHalfBand(grammarRaw, 4.0, 9.0);
  const overallBand = roundHalfBand(
    (taskResponse + coherenceCohesion + lexicalResource + grammaticalRange) / 4,
    4.0,
    9.0
  );

  let coachSummaryVi: string;
  if (wordCount < 60) {
    coachSummaryVi = `Bài viết hiện còn ngắn (${wordCount} từ). Hãy mở rộng đủ ý theo 4 phần dàn ý bên trái (mục tiêu ${prompt.minWords}+ từ) để tăng điểm Task Response.`;
  } else if (inlineDiffs.length > 0) {
    coachSummaryVi = `Phát hiện ${inlineDiffs.length} điểm có thể sửa ngữ pháp hoặc nâng cấp từ vựng ngay bên dưới. Xử lý các In-Line Diff này sẽ giúp tăng thêm 0.5–1.0 Band.`;
  } else {
    coachSummaryVi =
      'Bài viết có cấu trúc mạch lạc và không mắc lỗi ngữ pháp phổ biến. Hãy đối chiếu với Model Band 8.5 để tinh chỉnh thêm sắc thái cụm từ (Collocations).';
  }

  return {
    overallBand,
    taskResponse,
    coherenceCohesion,
    lexicalResource,
    grammaticalRange,
    wordCount,
    sentenceCount,
    academicWordRatio,
    cohesiveDeviceCount,
    inlineDiffs,
    coachSummaryVi,
    styleDiagnostics,
    source: 'builtin',
  };
}

export async function evaluateWritingWithAI(
  text: string,
  prompt: WritingPrompt,
  config: AIConfig,
  tone: WritingTone = 'ielts-academic'
): Promise<WritingEvaluationResult> {
  const local = evaluateWriting(text, prompt, tone);
  if (local.wordCount === 0 || config.provider === 'builtin') {
    return local;
  }

  const toneInstructionMap: Record<WritingTone, string> = {
    'ielts-academic': 'IELTS Academic register (formal, zero contractions, cohesive academic prose)',
    'business-email': 'Executive Business Email register (concise, active voice, clear action items)',
    'tech-rfc': 'Staff Engineer Technical RFC register (crisp tradeoffs, measurable SLOs, zero fluff)',
    conversational: 'Natural Conversational register (idiomatic, approachable, clear rhythm)',
  };

  const sysInstruction =
    `You are an IELTS Writing & Style examiner evaluating in target register: ${toneInstructionMap[tone]}. ` +
    `Grade the essay against prompt "${prompt.title}": "${prompt.promptText}". ` +
    `Return strict JSON with keys: overallBand (number 0-9), taskResponse (number), coherenceCohesion (number), ` +
    `lexicalResource (number), grammaticalRange (number), coachSummaryVi (string), ` +
    `rewrittenBand85 (optional complete Band 8.5 upgraded version matching the requested register while preserving the learner's arguments), ` +
    `inlineDiffs (optional array of {originalSpan, replacement, category: "Grammar"|"Lexical Upgrade"|"Cohesion", reasonVi}).`;

  const completion = await callAIJsonCompletion({
    config,
    systemPrompt: sysInstruction,
    messages: [{ role: 'user', content: text }],
    temperature: 0.3,
    timeoutMs: 30_000,
  });

  if (!completion.ok) {
    return {
      ...local,
      source: 'builtin',
      fallbackReason: completion.reason,
    };
  }

  const parsed = completion.data;
  if (typeof parsed.overallBand !== 'number' || !Number.isFinite(parsed.overallBand)) {
    return {
      ...local,
      source: 'builtin',
      fallbackReason: 'AI Provider trả về thiếu overallBand hợp lệ — đang dùng bộ chấm cục bộ.',
    };
  }

  const mergedDiffs = [...local.inlineDiffs];
  if (Array.isArray(parsed.inlineDiffs)) {
    parsed.inlineDiffs.slice(0, 6).forEach((item, idx) => {
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const originalSpan = typeof obj.originalSpan === 'string' ? obj.originalSpan.trim() : '';
        const replacement = typeof obj.replacement === 'string' ? obj.replacement.trim() : '';
        const reasonVi = typeof obj.reasonVi === 'string' ? obj.reasonVi.trim() : 'Gợi ý nâng cấp từ AI Examiner.';
        if (
          originalSpan &&
          replacement &&
          !mergedDiffs.some((d) => d.originalSpan.toLowerCase() === originalSpan.toLowerCase())
        ) {
          const catRaw = String(obj.category ?? 'Lexical Upgrade');
          const category: WritingInlineDiff['category'] =
            catRaw === 'Grammar' || catRaw === 'Cohesion' ? catRaw : 'Lexical Upgrade';
          mergedDiffs.push({
            id: `ai-diff-${idx}`,
            originalSpan,
            replacement,
            category,
            reasonVi,
          });
        }
      }
    });
  }

  return {
    ...local,
    overallBand: roundHalfBand(parsed.overallBand, 2.0, 9.0),
    taskResponse:
      typeof parsed.taskResponse === 'number' && Number.isFinite(parsed.taskResponse)
        ? roundHalfBand(parsed.taskResponse, 2.0, 9.0)
        : local.taskResponse,
    coherenceCohesion:
      typeof parsed.coherenceCohesion === 'number' && Number.isFinite(parsed.coherenceCohesion)
        ? roundHalfBand(parsed.coherenceCohesion, 2.0, 9.0)
        : local.coherenceCohesion,
    lexicalResource:
      typeof parsed.lexicalResource === 'number' && Number.isFinite(parsed.lexicalResource)
        ? roundHalfBand(parsed.lexicalResource, 2.0, 9.0)
        : local.lexicalResource,
    grammaticalRange:
      typeof parsed.grammaticalRange === 'number' && Number.isFinite(parsed.grammaticalRange)
        ? roundHalfBand(parsed.grammaticalRange, 2.0, 9.0)
        : local.grammaticalRange,
    coachSummaryVi:
      typeof parsed.coachSummaryVi === 'string' && parsed.coachSummaryVi.trim()
        ? parsed.coachSummaryVi.trim()
        : local.coachSummaryVi,
    rewrittenBand85:
      typeof parsed.rewrittenBand85 === 'string' && parsed.rewrittenBand85.trim()
        ? parsed.rewrittenBand85.trim()
        : undefined,
    inlineDiffs: mergedDiffs,
    source: 'live',
  };
}

/**
 * Real-Time Streaming Band 8.5 Rewrite for Writing Studio (SSE / ReadableStream with clean cancellation).
 */
export async function streamBand85Rewrite(params: {
  text: string;
  prompt: WritingPrompt;
  config: AIConfig;
  tone?: WritingTone;
  signal?: AbortSignal;
  onToken: (delta: string, fullText: string) => void;
}): Promise<{ ok: true; text: string } | { ok: false; aborted?: boolean; reason: string }> {
  const { text, prompt, config, tone = 'ielts-academic', signal, onToken } = params;
  const clean = text.trim();
  if (!clean) return { ok: false, reason: 'Vui lòng nhập bài viết trước khi nâng cấp Band 8.5.' };
  if (config.provider === 'builtin') {
    const fallback = prompt.modelBand85;
    onToken(fallback, fallback);
    return { ok: true, text: fallback };
  }

  const toneInstructionMap: Record<WritingTone, string> = {
    'ielts-academic': 'IELTS Academic Band 8.5 register (formal, cohesive academic prose, zero contractions)',
    'business-email': 'Executive Business Email register (crisp active voice, clear recommendations)',
    'tech-rfc': 'Staff Engineer Technical RFC register (measurable SLOs, architectural tradeoffs)',
    conversational: 'Polished C1 Conversational register (idiomatic, clear rhythm)',
  };

  return callAIStreamCompletion({
    config,
    systemPrompt:
      `You are an IELTS Band 8.5 & Executive Style Editor. Rewrite the learner's draft for prompt "${prompt.title}" ` +
      `into ${toneInstructionMap[tone]}, preserving all core arguments while elevating vocabulary, cohesion, and grammar. ` +
      `Output ONLY the upgraded English prose with no markdown fences or preamble.`,
    messages: [{ role: 'user', content: clean }],
    temperature: 0.35,
    timeoutMs: 35_000,
    jsonMode: false,
    signal,
    onToken,
  });
}
