import { hasNativeMacBridge, nativeHttpRequest, nativeHttpStreamRequest } from '../phonetics/speechIO';
import { wordToIpa } from '../phonetics/ipaScorer';
import { lookupCoreLexicon } from '../../data/coreLexicon';

/**
 * Multi-Provider AI Tutor & Linguistic Engine (v4.0)
 * Supports Built-in Offline, OpenAI, Gemini, Claude (Anthropic), OpenAI-Compatible (agy-forge / LM Studio / OpenRouter),
 * and Local Ollama (via native macOS HTTP proxy for zero-CORS reliability).
 */

export type AIProvider = 'builtin' | 'openai' | 'gemini' | 'claude' | 'openai-compatible' | 'ollama';

export interface AIConfig {
  provider: AIProvider;
  apiKey: string;
  model: string;
  ollamaUrl: string;
  baseUrl?: string;
}

export interface MemoryLedgerItem {
  id: string;
  mistakePattern: string;
  targetVocab: string;
  userGoal: string;
  lastPracticedAt: number;
  resolved: boolean;
}

export interface TurnCorrection {
  original: string;
  highlightedIssues: Array<{ text: string; isError: boolean }>;
  corrected: string;
  c1Upgrade: string;
  explainVi: string;
  extractedVocab: string[];
  detectedMistakePattern?: string;
  score: number;
}

export interface TutorReply {
  aiText: string;
  aiTextVi: string;
  correction: TurnCorrection;
  memoryTriggered?: string;
  source: 'live' | 'fallback';
  fallbackReason?: string;
}

export interface SyntaxClause {
  role:
    | 'Main Clause'
    | 'Relative Clause'
    | 'Participle / Adverbial Phrase'
    | 'Conditional Clause'
    | 'Passive Voice Structure'
    | 'Infinitive Purpose Clause'
    | 'Prepositional Phrase';
  text: string;
  explanationVi: string;
}

export interface EnrichedVocabDraft {
  word: string;
  ipa: string;
  pos: string;
  meaningVi: string;
  meaningEn: string;
  clozeSentence: string;
  translationVi: string;
  collocations: string[];
  wordFamily: string[];
  mnemonic: string;
  cefr: 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2';
  source: 'live' | 'lexicon';
}

export interface AIConnectionTestResult {
  ok: boolean;
  provider: AIProvider;
  latencyMs: number;
  message: string;
}

export interface AIModelDiscoveryResult {
  ok: boolean;
  models: string[];
  message: string;
}

function extractBalancedJsonCandidates(input: string): string[] {
  const candidates: string[] = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let startIdx = -1;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) startIdx = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && startIdx !== -1) {
        candidates.push(input.slice(startIdx, i + 1));
        startIdx = -1;
      }
    }
  }
  return candidates;
}

export function parseJsonSafe<T extends Record<string, unknown>>(raw: string): T | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  try {
    const direct = JSON.parse(trimmed) as unknown;
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
      return direct as T;
    }
  } catch {
    // Fall through to fenced / balanced-brace extraction
  }

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const sources = fenceMatch ? [fenceMatch[1].trim(), trimmed] : [trimmed];
  for (const src of sources) {
    for (const candidate of extractBalancedJsonCandidates(src)) {
      try {
        const parsed = JSON.parse(candidate) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as T;
        }
      } catch {
        // try next balanced JSON object
      }
    }
  }
  return null;
}

function extractStreamingJsonStringField(rawJson: string, fieldName: string): string | null {
  const markerRe = new RegExp(`"${fieldName}"\\s*:\\s*"`);
  const m = markerRe.exec(rawJson);
  if (!m) return null;
  let i = m.index + m[0].length;
  let out = '';
  let escaped = false;
  while (i < rawJson.length) {
    const ch = rawJson[i];
    if (escaped) {
      if (ch === 'n') out += '\n';
      else if (ch === 't') out += '\t';
      else if (ch === 'r') out += '\r';
      else if (ch === 'u' && i + 4 < rawJson.length) {
        const hex = rawJson.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
        }
      } else {
        out += ch;
      }
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else if (ch === '"') {
      break;
    } else {
      out += ch;
    }
    i += 1;
  }
  return out;
}

export const GRAMMAR_RULES: Array<{
  pattern: RegExp;
  fix: (m: string) => string;
  explainVi: string;
  issueSnippet: string;
  memoryLabel: string;
}> = [
  {
    pattern: /\bi am agree\b/gi,
    fix: () => 'I agree',
    issueSnippet: 'am agree',
    memoryLabel: 'I am agree -> I agree',
    explainVi: '"Agree" là động từ thường, KHÔNG đi kèm động từ to-be "am/is/are". Hãy dùng trực tiếp "I agree" hoặc "I completely agree".',
  },
  {
    pattern: /\bdiscuss about\b/gi,
    fix: () => 'discuss',
    issueSnippet: 'discuss about',
    memoryLabel: 'discuss about -> discuss',
    explainVi: 'Động từ "discuss" mang nghĩa "thảo luận về..." nên là ngoại động từ, không dùng giới từ "about" phía sau.',
  },
  {
    pattern: /\bdepend of\b/gi,
    fix: () => 'depend on',
    issueSnippet: 'depend of',
    memoryLabel: 'depend of -> depend on',
    explainVi: 'Cụm cố định trong tiếng Anh là "depend on" (hoặc "rely on"), không dùng "of".',
  },
  {
    pattern: /\bin the other hand\b/gi,
    fix: () => 'on the other hand',
    issueSnippet: 'in the other hand',
    memoryLabel: 'in the other hand -> on the other hand',
    explainVi: 'Thành ngữ chuyển ý chuẩn luôn dùng giới từ "on": "On the other hand" (Mặt khác).',
  },
  {
    pattern: /\bmore better\b/gi,
    fix: () => 'much better',
    issueSnippet: 'more better',
    memoryLabel: 'more better -> much better',
    explainVi: '"Better" đã là dạng so sánh hơn của "good", không ghép thêm "more". Muốn nhấn mạnh hãy dùng "much better" hoặc "far better".',
  },
  {
    pattern: /\bmore easier\b/gi,
    fix: () => 'much easier',
    issueSnippet: 'more easier',
    memoryLabel: 'more easier -> much easier',
    explainVi: '"Easier" đã ở dạng so sánh hơn, không dùng thêm "more". Hãy dùng "much easier" hoặc "far simpler".',
  },
  {
    pattern: /\byesterday i go\b/gi,
    fix: () => 'yesterday I went',
    issueSnippet: 'yesterday I go',
    memoryLabel: 'yesterday I go -> yesterday I went',
    explainVi: 'Có trạng từ chỉ quá khứ "yesterday" nên động từ "go" phải chia ở thì quá khứ đơn là "went".',
  },
  {
    pattern: /\bhave many experience\b/gi,
    fix: () => 'have extensive experience',
    issueSnippet: 'many experience',
    memoryLabel: 'many experience -> extensive experience',
    explainVi: '"Experience" (kinh nghiệm) là danh từ không đếm được, không dùng "many". Hãy dùng "a lot of experience" hoặc cấp C1 "extensive experience".',
  },
  {
    pattern: /\baccording to me\b/gi,
    fix: () => 'in my opinion / from my perspective',
    issueSnippet: 'according to me',
    memoryLabel: 'according to me -> from my perspective',
    explainVi: 'Người bản xứ không dùng "according to me". Hãy thay bằng "In my view" hoặc "From my perspective".',
  },
  {
    pattern: /\bdespite of\b/gi,
    fix: () => 'despite',
    issueSnippet: 'despite of',
    memoryLabel: 'despite of -> despite',
    explainVi: 'Dùng "despite" (không có "of") hoặc "in spite of", tuyệt đối không ghép "despite of".',
  },
  {
    pattern: /\bexplain me\b/gi,
    fix: () => 'explain to me',
    issueSnippet: 'explain me',
    memoryLabel: 'explain me -> explain to me',
    explainVi: 'Động từ "explain" luôn cần giới từ "to" trước người nghe: "explain something to me".',
  },
  {
    pattern: /\binterested about\b/gi,
    fix: () => 'interested in',
    issueSnippet: 'interested about',
    memoryLabel: 'interested about -> interested in',
    explainVi: 'Cụm chuẩn là "interested in" (quan tâm đến), không dùng "interested about".',
  },
  {
    pattern: /\bmarried with\b/gi,
    fix: () => 'married to',
    issueSnippet: 'married with',
    memoryLabel: 'married with -> married to',
    explainVi: 'Kết hôn với ai luôn dùng giới từ "to": "be married to someone".',
  },
  {
    pattern: /\bgo to home\b/gi,
    fix: () => 'go home',
    issueSnippet: 'go to home',
    memoryLabel: 'go to home -> go home',
    explainVi: '"Home" ở đây là trạng từ chỉ hướng nên không dùng giới từ "to" trước "home".',
  },
  {
    pattern: /\bat the morning\b/gi,
    fix: () => 'in the morning',
    issueSnippet: 'at the morning',
    memoryLabel: 'at the morning -> in the morning',
    explainVi: 'Buổi trong ngày dùng "in the morning / afternoon / evening" (chỉ dùng "at night").',
  },
  {
    pattern: /\binformations\b/gi,
    fix: () => 'information',
    issueSnippet: 'informations',
    memoryLabel: 'informations -> information',
    explainVi: '"Information" là danh từ không đếm được, không thêm "s". Dùng "pieces of information" nếu muốn đếm.',
  },
  {
    pattern: /\badvices\b/gi,
    fix: () => 'advice',
    issueSnippet: 'advices',
    memoryLabel: 'advices -> advice',
    explainVi: '"Advice" là danh từ không đếm được. Dùng "a piece of advice" hoặc "valuable advice".',
  },
  {
    pattern: /\bequipments\b/gi,
    fix: () => 'equipment',
    issueSnippet: 'equipments',
    memoryLabel: 'equipments -> equipment',
    explainVi: '"Equipment" là danh từ không đếm được trong tiếng Anh, không dùng dạng số nhiều "equipments".',
  },
  {
    pattern: /\bfeedbacks\b/gi,
    fix: () => 'feedback',
    issueSnippet: 'feedbacks',
    memoryLabel: 'feedbacks -> feedback',
    explainVi: '"Feedback" là danh từ không đếm được. Dùng "constructive feedback" hoặc "comments".',
  },
  {
    pattern: /\bsuggest to ([a-z]+)\b/gi,
    fix: (m) => {
      const verb = m.replace(/^suggest to /i, '');
      const ing = verb.endsWith('e') && !verb.endsWith('ee') ? `${verb.slice(0, -1)}ing` : `${verb}ing`;
      return `suggest ${ing}`;
    },
    issueSnippet: 'suggest to',
    memoryLabel: 'suggest to V -> suggest V-ing',
    explainVi: 'Sau "suggest" dùng V-ing hoặc mệnh đề "suggest that + S + V", không dùng "suggest to V".',
  },
  {
    pattern: /\blook forward to (see|hear|meet|work)\b/gi,
    fix: (m) => {
      const verb = m.split(' ').pop() ?? 'hearing';
      return `look forward to ${verb}ing`;
    },
    issueSnippet: 'look forward to',
    memoryLabel: 'look forward to V -> look forward to V-ing',
    explainVi: 'Trong "look forward to", "to" là giới từ nên động từ phía sau phải chia ở dạng V-ing (seeing/hearing/working).',
  },
  {
    pattern: /\bmake a research\b/gi,
    fix: () => 'conduct research',
    issueSnippet: 'make a research',
    memoryLabel: 'make a research -> conduct research',
    explainVi: '"Research" không đếm được và đi với động từ "conduct / carry out / do", không dùng "make a research".',
  },
  {
    pattern: /\balthough\b[^.!?]{2,80}\bbut\b/gi,
    fix: (m) => m.replace(/,?\s*\bbut\b/i, ','),
    issueSnippet: 'although ... but',
    memoryLabel: 'although ... but -> although ...',
    explainVi: 'Trong tiếng Anh đã dùng "Although / Even though" thì KHÔNG dùng thêm "but" ở mệnh đề sau.',
  },
  {
    pattern: /\bbecause\b[^.!?]{2,80}\bso\b/gi,
    fix: (m) => m.replace(/,?\s*\bso\b/i, ','),
    issueSnippet: 'because ... so',
    memoryLabel: 'because ... so -> because ...',
    explainVi: 'Không dùng đồng thời cả "because" và "so" trong cùng một câu ghép — chỉ giữ một liên từ.',
  },
  {
    pattern: /\bi very like\b/gi,
    fix: () => 'I really like',
    issueSnippet: 'very like',
    memoryLabel: 'I very like -> I really like',
    explainVi: 'Không dùng "very" đứng trước động từ thường "like". Dùng "I really like" hoặc "I thoroughly enjoy".',
  },
  {
    pattern: /\blisten music\b/gi,
    fix: () => 'listen to music',
    issueSnippet: 'listen music',
    memoryLabel: 'listen music -> listen to music',
    explainVi: 'Động từ "listen" là nội động từ, bắt buộc đi kèm giới từ "to" trước tân ngữ: "listen to music / podcasts".',
  },
  {
    pattern: /\bwait (me|you|him|her|us|them)\b/gi,
    fix: (m) => `wait for ${m.split(' ')[1]}`,
    issueSnippet: 'wait + object',
    memoryLabel: 'wait someone -> wait for someone',
    explainVi: 'Cụm chuẩn là "wait for someone/something", không bỏ giới từ "for".',
  },
  {
    pattern: /\bgraduate university\b/gi,
    fix: () => 'graduate from university',
    issueSnippet: 'graduate university',
    memoryLabel: 'graduate university -> graduate from university',
    explainVi: 'Cụm chuẩn là "graduate from university / college" (tốt nghiệp từ trường).',
  },
  {
    pattern: /\benjoy to ([a-z]+)\b/gi,
    fix: (m) => {
      const v = m.replace(/^enjoy to /i, '');
      const ing = v.endsWith('e') && !v.endsWith('ee') ? `${v.slice(0, -1)}ing` : `${v}ing`;
      return `enjoy ${ing}`;
    },
    issueSnippet: 'enjoy to V',
    memoryLabel: 'enjoy to V -> enjoy V-ing',
    explainVi: 'Sau "enjoy" bắt buộc dùng danh động từ V-ing (enjoy learning/working), không dùng "to V".',
  },
  {
    pattern: /\bavoid to ([a-z]+)\b/gi,
    fix: (m) => {
      const v = m.replace(/^avoid to /i, '');
      const ing = v.endsWith('e') && !v.endsWith('ee') ? `${v.slice(0, -1)}ing` : `${v}ing`;
      return `avoid ${ing}`;
    },
    issueSnippet: 'avoid to V',
    memoryLabel: 'avoid to V -> avoid V-ing',
    explainVi: 'Sau "avoid" luôn dùng V-ing (avoid making mistakes), không dùng "to V".',
  },
  {
    pattern: /\bmost of people\b/gi,
    fix: () => 'most people',
    issueSnippet: 'most of people',
    memoryLabel: 'most of people -> most people',
    explainVi: 'Nói chung dùng "most people" (không có "of"). Chỉ dùng "most of the people" khi có mạo từ xác định "the".',
  },
  {
    pattern: /\bcontact with (me|us|them|the|our)\b/gi,
    fix: (m) => m.replace(/\bcontact with\b/i, 'contact'),
    issueSnippet: 'contact with',
    memoryLabel: 'contact with -> contact',
    explainVi: 'Động từ "contact" là ngoại động từ đi trực tiếp với tân ngữ ("contact us"), chỉ dùng "in contact with" khi là danh từ.',
  },
  {
    pattern: /\bemphasize on\b/gi,
    fix: () => 'emphasize',
    issueSnippet: 'emphasize on',
    memoryLabel: 'emphasize on -> emphasize',
    explainVi: 'Động từ "emphasize" không đi kèm "on" ("emphasize the point"). Chỉ dùng "place emphasis on" khi là danh từ.',
  },
  {
    pattern: /\bcomprise of\b/gi,
    fix: () => 'comprise',
    issueSnippet: 'comprise of',
    memoryLabel: 'comprise of -> comprise / consist of',
    explainVi: 'Dùng "comprise" (không có "of") hoặc "consist of / be composed of".',
  },
  {
    pattern: /\breply (me|him|her|us|them)\b/gi,
    fix: (m) => `reply to ${m.split(' ')[1]}`,
    issueSnippet: 'reply + person',
    memoryLabel: 'reply me -> reply to me',
    explainVi: 'Động từ "reply" cần giới từ "to" trước người nhận: "reply to me / reply to the email".',
  },
  {
    pattern: /\bcan able to\b/gi,
    fix: () => 'am able to',
    issueSnippet: 'can able to',
    memoryLabel: 'can able to -> can / be able to',
    explainVi: 'Không ghép đồng thời "can" và "able to" vì trùng nghĩa khả năng — chỉ dùng một trong hai.',
  },
  {
    pattern: /\bdid not went\b/gi,
    fix: () => 'did not go',
    issueSnippet: 'did not went',
    memoryLabel: 'did not went -> did not go',
    explainVi: 'Sau trợ động từ quá khứ "did / did not", động từ chính trở về dạng nguyên mẫu ("go", không chia "went").',
  },
  {
    pattern: /\bdoesn't has\b/gi,
    fix: () => "doesn't have",
    issueSnippet: "doesn't has",
    memoryLabel: "doesn't has -> doesn't have",
    explainVi: 'Sau trợ động từ "doesn\'t", động từ phải ở dạng nguyên mẫu "have".',
  },
  {
    pattern: /\bborrow me\b/gi,
    fix: () => 'lend me',
    issueSnippet: 'borrow me',
    memoryLabel: 'borrow me -> lend me',
    explainVi: '"Borrow" là đi mượn (borrow from), còn cho ai mượn phải dùng "lend me" (hoặc "Could I borrow...?").',
  },
  {
    pattern: /\bopen the light\b/gi,
    fix: () => 'turn on the light',
    issueSnippet: 'open the light',
    memoryLabel: 'open the light -> turn on the light',
    explainVi: 'Bật/tắt thiết bị điện dùng "turn on / turn off" (không dịch từng chữ tiếng Việt thành "open the light").',
  },
];

function upgradeSentenceToC1(text: string): string {
  return text
    .replace(/\bvery good\b/gi, 'exceptionally compelling')
    .replace(/\bvery important\b/gi, 'paramount')
    .replace(/\bvery hard\b/gi, 'particularly demanding')
    .replace(/\bvery big\b/gi, 'substantial')
    .replace(/\bvery bad\b/gi, 'severely detrimental')
    .replace(/\bi think\b/gi, 'From my perspective,')
    .replace(/\bbecause\b/gi, 'primarily due to the fact that')
    .replace(/\bmake it better\b/gi, 'elevate its overall quality')
    .replace(/\bhelp\b/gi, 'facilitate')
    .replace(/\buse\b/gi, 'leverage')
    .replace(/\bproblem\b/gi, 'bottleneck')
    .replace(/\bfix\b/gi, 'address and remediate')
    .replace(/\bget better\b/gi, 'improve markedly');
}

export function normalizeConversationMessages(
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
): { leadingContext: string; messages: Array<{ role: 'user' | 'assistant'; content: string }> } {
  const cleaned = messages
    .map((m) => ({ role: m.role, content: String(m.content || '').trim() }))
    .filter((m) => m.content.length > 0);

  const leadingAssistant: string[] = [];
  let startIdx = 0;
  while (startIdx < cleaned.length && cleaned[startIdx].role === 'assistant') {
    leadingAssistant.push(cleaned[startIdx].content);
    startIdx += 1;
  }

  const merged: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (let i = startIdx; i < cleaned.length; i += 1) {
    const item = cleaned[i];
    const prev = merged[merged.length - 1];
    if (prev && prev.role === item.role) {
      prev.content = `${prev.content}\n\n${item.content}`;
    } else {
      merged.push({ ...item });
    }
  }

  if (merged.length === 0) {
    merged.push({ role: 'user', content: 'Let us begin the conversation.' });
  }

  return {
    leadingContext:
      leadingAssistant.length > 0
        ? ` Previous assistant opening already delivered to learner: "${leadingAssistant.join(' ')}".`
        : '',
    messages: merged,
  };
}

export function analyzeUtteranceLocally(userText: string): TurnCorrection {
  const trimmed = userText.trim() || 'I think this system design is very important.';
  let corrected = trimmed;
  const explanations: string[] = [];
  const matchedSpans: Array<{ start: number; end: number }> = [];
  let detectedMistakePattern: string | undefined;

  for (const rule of GRAMMAR_RULES) {
    rule.pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.pattern.exec(trimmed)) !== null) {
      if (m[0].length === 0) break;
      matchedSpans.push({ start: m.index, end: m.index + m[0].length });
      if (!rule.pattern.global) break;
    }

    rule.pattern.lastIndex = 0;
    if (rule.pattern.test(corrected)) {
      rule.pattern.lastIndex = 0;
      corrected = corrected.replace(rule.pattern, rule.fix);
      explanations.push(rule.explainVi);
      if (!detectedMistakePattern) detectedMistakePattern = rule.memoryLabel;
    }
  }

  corrected = corrected.charAt(0).toUpperCase() + corrected.slice(1);
  if (!/[.!?]$/.test(corrected)) corrected += '.';

  let c1Upgrade = upgradeSentenceToC1(corrected);
  if (c1Upgrade === corrected) {
    c1Upgrade = `From an analytical standpoint, ${corrected.charAt(0).toLowerCase()}${corrected.slice(1)}`;
  }

  const highlightedIssues: Array<{ text: string; isError: boolean }> = [];
  if (matchedSpans.length > 0) {
    matchedSpans.sort((a, b) => a.start - b.start || b.end - a.end);
    const mergedSpans: Array<{ start: number; end: number }> = [];
    for (const sp of matchedSpans) {
      const last = mergedSpans[mergedSpans.length - 1];
      if (last && sp.start <= last.end) {
        last.end = Math.max(last.end, sp.end);
      } else {
        mergedSpans.push({ ...sp });
      }
    }
    let cursor = 0;
    for (const sp of mergedSpans) {
      if (sp.start > cursor) {
        highlightedIssues.push({ text: trimmed.slice(cursor, sp.start), isError: false });
      }
      highlightedIssues.push({ text: trimmed.slice(sp.start, sp.end), isError: true });
      cursor = sp.end;
    }
    if (cursor < trimmed.length) {
      highlightedIssues.push({ text: trimmed.slice(cursor), isError: false });
    }
  } else {
    highlightedIssues.push({ text: trimmed, isError: false });
  }

  const words = corrected
    .replace(/[^a-zA-Z\s]/g, '')
    .split(/\s+/)
    .filter((w) => w.length >= 6)
    .slice(0, 3);

  const score = Math.max(62, 95 - explanations.length * 14);
  const explainVi =
    explanations.length > 0
      ? explanations.join(' ')
      : 'Cấu trúc ngữ pháp của bạn đã chính xác. Để tự nhiên và đạt band C1/IELTS 7.5+ hơn, hãy nâng cấp động từ và cụm nối ý như phần gợi ý Idiomatic Upgrade.';

  return {
    original: trimmed,
    highlightedIssues,
    corrected,
    c1Upgrade,
    explainVi,
    extractedVocab: words.length > 0 ? words : ['perspective', 'articulate'],
    detectedMistakePattern,
    score,
  };
}

function decodeHttpText(resp: { text: string; buffer: ArrayBuffer }): string {
  if (resp.text) return resp.text;
  if (resp.buffer && resp.buffer.byteLength > 0) {
    try {
      return new TextDecoder().decode(resp.buffer);
    } catch {
      return '';
    }
  }
  return '';
}

function normalizeOpenAiCompatibleBase(baseUrl?: string): string {
  const raw = (baseUrl ?? 'http://127.0.0.1:24180/v1').trim().replace(/\/+$/, '');
  if (!raw) return '';
  return raw.replace(/\/chat\/completions$/i, '').replace(/\/models$/i, '');
}

function normalizeOllamaBase(ollamaUrl?: string): string {
  const raw = (ollamaUrl ?? '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  return raw.replace(/\/api\/chat$/i, '').replace(/\/api\/tags$/i, '');
}

/**
 * Shared low-level JSON completion helper across OpenAI, Gemini, Claude, OpenAI-Compatible, and Ollama.
 * Automatically routes localhost / Claude / OpenAI-compatible calls through macOS native HTTP bridge when available.
 */
export async function callAIJsonCompletion(params: {
  config: AIConfig;
  systemPrompt: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  temperature?: number;
  timeoutMs?: number;
}): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; reason: string }> {
  const { config, systemPrompt, messages, temperature = 0.35, timeoutMs = 15_000 } = params;
  if (config.provider === 'builtin') {
    return { ok: false, reason: 'Đang dùng Built-in Offline Engine' };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const postJson = async (
    url: string,
    headers: Record<string, string>,
    bodyObj: unknown,
    preferNative = false
  ): Promise<{ ok: boolean; status: number; text: string; error?: string }> => {
    const body = JSON.stringify(bodyObj);
    if (preferNative && hasNativeMacBridge()) {
      const nr = await nativeHttpRequest({
        url,
        method: 'POST',
        headers,
        body,
        timeoutMs: timeoutMs + 2000,
        eventChannel: 'http',
      });
      return { ok: nr.ok, status: nr.status, text: decodeHttpText(nr), error: nr.error };
    }
    const res = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
    });
    let text = '';
    if (typeof res.text === 'function') {
      text = await res.text();
    } else if (typeof res.json === 'function') {
      const j = await res.json();
      text = typeof j === 'string' ? j : JSON.stringify(j);
    }
    return { ok: res.ok, status: res.status, text };
  };

  const formatHttpError = (providerLabel: string, resp: { status: number; error?: string }): string => {
    if (resp.status > 0) return `${providerLabel} HTTP ${resp.status}`;
    return resp.error ? `${providerLabel}: ${resp.error}` : `${providerLabel} HTTP Network`;
  };

  try {
    if (config.provider === 'openai') {
      if (!config.apiKey.trim()) return { ok: false, reason: 'Chưa nhập OpenAI API Key' };
      const resp = await postJson(
        'https://api.openai.com/v1/chat/completions',
        { Authorization: `Bearer ${config.apiKey.trim()}` },
        {
          model: config.model || 'gpt-4.1-mini',
          temperature,
          response_format: { type: 'json_object' },
          messages: [{ role: 'system', content: systemPrompt }, ...messages],
        },
        true
      );
      if (!resp.ok) return { ok: false, reason: formatHttpError('OpenAI', resp) };
      const outer = parseJsonSafe<{ choices?: Array<{ message?: { content?: string } }> }>(resp.text);
      const parsed = parseJsonSafe<Record<string, unknown>>(outer?.choices?.[0]?.message?.content ?? '');
      return parsed ? { ok: true, data: parsed } : { ok: false, reason: 'OpenAI trả về JSON không hợp lệ' };
    }

    if (config.provider === 'openai-compatible') {
      const base = normalizeOpenAiCompatibleBase(config.baseUrl);
      if (!base) return { ok: false, reason: 'Chưa cấu hình Base URL (VD: http://127.0.0.1:24180/v1)' };
      const headers: Record<string, string> = {};
      if (config.apiKey.trim()) headers.Authorization = `Bearer ${config.apiKey.trim()}`;
      const endpoint = `${base}/chat/completions`;
      const resp = await postJson(
        endpoint,
        headers,
        {
          model: config.model || 'codex-gpt-6.1-terra',
          temperature,
          messages: [{ role: 'system', content: systemPrompt }, ...messages],
        },
        true
      );
      if (!resp.ok) return { ok: false, reason: formatHttpError('Gateway', resp) };
      const outer = parseJsonSafe<{ choices?: Array<{ message?: { content?: string } }> }>(resp.text);
      const parsed = parseJsonSafe<Record<string, unknown>>(outer?.choices?.[0]?.message?.content ?? '');
      return parsed ? { ok: true, data: parsed } : { ok: false, reason: 'Gateway trả về JSON không hợp lệ' };
    }

    if (config.provider === 'gemini') {
      if (!config.apiKey.trim()) return { ok: false, reason: 'Chưa nhập Gemini API Key' };
      const model = config.model || 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const normalized = normalizeConversationMessages(messages);
      const resp = await postJson(
        url,
        { 'x-goog-api-key': config.apiKey.trim() },
        {
          system_instruction: { parts: [{ text: `${systemPrompt}${normalized.leadingContext}` }] },
          contents: normalized.messages.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }],
          })),
          generationConfig: { responseMimeType: 'application/json' },
        },
        true
      );
      if (!resp.ok) return { ok: false, reason: formatHttpError('Gemini', resp) };
      const outer = parseJsonSafe<{ candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }>(
        resp.text
      );
      const parsed = parseJsonSafe<Record<string, unknown>>(
        outer?.candidates?.[0]?.content?.parts?.[0]?.text ?? ''
      );
      return parsed ? { ok: true, data: parsed } : { ok: false, reason: 'Gemini trả về JSON không hợp lệ' };
    }

    if (config.provider === 'claude') {
      if (!config.apiKey.trim()) return { ok: false, reason: 'Chưa nhập Anthropic Claude API Key' };
      const normalized = normalizeConversationMessages(messages);
      const claudeHeaders: Record<string, string> = {
        'x-api-key': config.apiKey.trim(),
        'anthropic-version': '2023-06-01',
      };
      if (!hasNativeMacBridge()) {
        claudeHeaders['anthropic-dangerous-direct-browser-access'] = 'true';
      }
      const resp = await postJson(
        'https://api.anthropic.com/v1/messages',
        claudeHeaders,
        {
          model: config.model || 'claude-sonnet-4-6',
          max_tokens: 2400,
          temperature,
          system: `${systemPrompt}${normalized.leadingContext} Always return valid JSON only with no extra text.`,
          messages: normalized.messages,
        },
        true
      );
      if (!resp.ok) return { ok: false, reason: formatHttpError('Claude', resp) };
      const outer = parseJsonSafe<{ content?: Array<{ text?: string }> }>(resp.text);
      const parsed = parseJsonSafe<Record<string, unknown>>(outer?.content?.[0]?.text ?? '');
      return parsed ? { ok: true, data: parsed } : { ok: false, reason: 'Claude trả về JSON không hợp lệ' };
    }

    if (config.provider === 'ollama') {
      const base = normalizeOllamaBase(config.ollamaUrl);
      if (!base) return { ok: false, reason: 'Chưa cấu hình Ollama URL' };
      const endpoint = `${base}/api/chat`;
      const resp = await postJson(
        endpoint,
        {},
        {
          model: config.model || 'llama3.2',
          stream: false,
          format: 'json',
          messages: [{ role: 'system', content: systemPrompt }, ...messages],
        },
        true
      );
      if (!resp.ok) return { ok: false, reason: formatHttpError('Ollama', resp) };
      const outer = parseJsonSafe<{ message?: { content?: string } }>(resp.text);
      const parsed = parseJsonSafe<Record<string, unknown>>(outer?.message?.content ?? '');
      return parsed ? { ok: true, data: parsed } : { ok: false, reason: 'Ollama trả về JSON không hợp lệ' };
    }

    return { ok: false, reason: 'AI Provider không được hỗ trợ' };
  } catch (err) {
    const reason =
      err instanceof Error && err.name === 'AbortError'
        ? `Hết thời gian chờ phản hồi AI (${Math.round(timeoutMs / 1000)}s)`
        : 'Lỗi mạng hoặc CORS khi gọi AI Provider';
    return { ok: false, reason };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Real-Time Streaming AI Completion (SSE / NDJSON) across OpenAI, OpenAI-Compatible, Gemini, Claude & Ollama.
 * Uses NSURLSessionDataDelegate via native macOS bridge when available, or browser fetch ReadableStream fallback.
 */
export async function callAIStreamCompletion(params: {
  config: AIConfig;
  systemPrompt: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  temperature?: number;
  timeoutMs?: number;
  jsonMode?: boolean;
  signal?: AbortSignal;
  onToken: (delta: string, fullText: string) => void;
}): Promise<{ ok: true; text: string } | { ok: false; aborted?: boolean; reason: string }> {
  const {
    config,
    systemPrompt,
    messages,
    temperature = 0.35,
    timeoutMs = 35_000,
    jsonMode = false,
    signal,
    onToken,
  } = params;

  if (config.provider === 'builtin') {
    return { ok: false, reason: 'Đang dùng Built-in Offline Engine' };
  }

  let url = '';
  const headers: Record<string, string> = {};
  let bodyObj: Record<string, unknown> = {};
  let mode: 'sse-openai' | 'sse-claude' | 'sse-gemini' | 'ndjson-ollama' = 'sse-openai';

  if (config.provider === 'openai') {
    if (!config.apiKey.trim()) return { ok: false, reason: 'Chưa nhập OpenAI API Key' };
    url = 'https://api.openai.com/v1/chat/completions';
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
    bodyObj = {
      model: config.model || 'gpt-4.1-mini',
      temperature,
      stream: true,
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      messages: [{ role: 'system', content: systemPrompt }, ...messages],
    };
    mode = 'sse-openai';
  } else if (config.provider === 'openai-compatible') {
    const base = normalizeOpenAiCompatibleBase(config.baseUrl);
    if (!base) return { ok: false, reason: 'Chưa cấu hình Base URL (VD: http://127.0.0.1:24180/v1)' };
    url = `${base}/chat/completions`;
    if (config.apiKey.trim()) headers.Authorization = `Bearer ${config.apiKey.trim()}`;
    bodyObj = {
      model: config.model || 'codex-gpt-6.1-terra',
      temperature,
      stream: true,
      messages: [{ role: 'system', content: systemPrompt }, ...messages],
    };
    mode = 'sse-openai';
  } else if (config.provider === 'gemini') {
    if (!config.apiKey.trim()) return { ok: false, reason: 'Chưa nhập Gemini API Key' };
    const model = config.model || 'gemini-2.5-flash';
    url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    headers['x-goog-api-key'] = config.apiKey.trim();
    const normalized = normalizeConversationMessages(messages);
    bodyObj = {
      system_instruction: { parts: [{ text: `${systemPrompt}${normalized.leadingContext}` }] },
      contents: normalized.messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      ...(jsonMode ? { generationConfig: { responseMimeType: 'application/json' } } : {}),
    };
    mode = 'sse-gemini';
  } else if (config.provider === 'claude') {
    if (!config.apiKey.trim()) return { ok: false, reason: 'Chưa nhập Anthropic Claude API Key' };
    url = 'https://api.anthropic.com/v1/messages';
    headers['x-api-key'] = config.apiKey.trim();
    headers['anthropic-version'] = '2023-06-01';
    if (!hasNativeMacBridge()) {
      headers['anthropic-dangerous-direct-browser-access'] = 'true';
    }
    const normalized = normalizeConversationMessages(messages);
    bodyObj = {
      model: config.model || 'claude-sonnet-4-6',
      max_tokens: 2400,
      temperature,
      stream: true,
      system: `${systemPrompt}${normalized.leadingContext}`,
      messages: normalized.messages,
    };
    mode = 'sse-claude';
  } else if (config.provider === 'ollama') {
    const base = normalizeOllamaBase(config.ollamaUrl);
    if (!base) return { ok: false, reason: 'Chưa cấu hình Ollama URL' };
    url = `${base}/api/chat`;
    bodyObj = {
      model: config.model || 'llama3.2',
      stream: true,
      ...(jsonMode ? { format: 'json' } : {}),
      messages: [{ role: 'system', content: systemPrompt }, ...messages],
    };
    mode = 'ndjson-ollama';
  } else {
    return { ok: false, reason: 'AI Provider không được hỗ trợ' };
  }

  let lineBuf = '';
  let fullText = '';

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line) return;
    if (mode === 'ndjson-ollama') {
      try {
        const obj = JSON.parse(line) as { message?: { content?: string } };
        const delta = obj.message?.content ?? '';
        if (delta) {
          fullText += delta;
          onToken(delta, fullText);
        }
      } catch {
        // ignore partial/malformed line
      }
      return;
    }

    if (!line.startsWith('data:')) return;
    const payloadStr = line.slice(5).trim();
    if (!payloadStr || payloadStr === '[DONE]') return;
    try {
      const parsed = JSON.parse(payloadStr) as Record<string, unknown>;
      let delta = '';
      if (mode === 'sse-openai') {
        const choices = parsed.choices as Array<{ delta?: { content?: string }; message?: { content?: string } }> | undefined;
        delta = choices?.[0]?.delta?.content ?? choices?.[0]?.message?.content ?? '';
      } else if (mode === 'sse-claude') {
        const deltaObj = parsed.delta as { text?: string } | undefined;
        if (parsed.type === 'content_block_delta' && typeof deltaObj?.text === 'string') {
          delta = deltaObj.text;
        }
      } else if (mode === 'sse-gemini') {
        const candidates = parsed.candidates as Array<{ content?: { parts?: Array<{ text?: string }> } }> | undefined;
        delta = candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      }
      if (delta) {
        fullText += delta;
        onToken(delta, fullText);
      }
    } catch {
      // ignore non-JSON SSE keepalive lines
    }
  };

  const resp = await nativeHttpStreamRequest({
    url,
    method: 'POST',
    headers,
    body: JSON.stringify(bodyObj),
    timeoutMs,
    signal,
    onChunk: (chunk) => {
      lineBuf += chunk;
      const lines = lineBuf.split(/\r?\n/);
      lineBuf = lines.pop() ?? '';
      for (const l of lines) processLine(l);
    },
  });

  if (lineBuf.trim()) processLine(lineBuf);

  if (resp.aborted) {
    return { ok: false, aborted: true, reason: 'Đã dừng phản hồi AI' };
  }
  if (!resp.ok) {
    return { ok: false, reason: resp.error || `${config.provider.toUpperCase()} HTTP ${resp.status}` };
  }

  // Handle providers/mocks that returned a single non-SSE JSON body instead of SSE chunks
  if (!fullText && resp.text.trim()) {
    const fallbackObj = parseJsonSafe<Record<string, unknown>>(resp.text);
    const extracted =
      (fallbackObj?.choices as Array<{ message?: { content?: string } }> | undefined)?.[0]?.message?.content ??
      (fallbackObj?.content as Array<{ text?: string }> | undefined)?.[0]?.text ??
      (fallbackObj?.candidates as Array<{ content?: { parts?: Array<{ text?: string }> } }> | undefined)?.[0]?.content?.parts?.[0]?.text ??
      (fallbackObj?.message as { content?: string } | undefined)?.content ??
      '';
    if (extracted) {
      fullText = extracted;
      onToken(extracted, fullText);
    }
  }

  return fullText
    ? { ok: true, text: fullText }
    : { ok: false, reason: `${config.provider.toUpperCase()} không trả về nội dung stream` };
}

export async function testAIConnection(config: AIConfig): Promise<AIConnectionTestResult> {
  const started = Date.now();
  if (config.provider === 'builtin') {
    return {
      ok: true,
      provider: 'builtin',
      latencyMs: 1,
      message: `Built-in Offline Linguistic Engine (${GRAMMAR_RULES.length} quy tắc ngữ pháp + C1 Upgrade) luôn sẵn sàng 0ms.`,
    };
  }

  const res = await callAIJsonCompletion({
    config,
    systemPrompt: 'Return strict JSON {"status":"ok","greeting":"ready"} only.',
    messages: [{ role: 'user', content: 'ping' }],
    temperature: 0,
    timeoutMs: 10_000,
  });
  const latencyMs = Math.max(1, Date.now() - started);
  if (res.ok) {
    return {
      ok: true,
      provider: config.provider,
      latencyMs,
      message: `Kết nối ${config.provider.toUpperCase()} (${config.model || 'default'}) thành công trong ${latencyMs}ms.`,
    };
  }
  return {
    ok: false,
    provider: config.provider,
    latencyMs,
    message: res.reason,
  };
}

function dedupeModelIds(ids: Array<string | undefined | null>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * Discovers live model IDs from OpenAI-Compatible gateways (agy-forge :24180, LM Studio, OpenRouter, DeepSeek, Groq),
 * Local Ollama (/api/tags), OpenAI, Gemini, and Claude via nativeHttpRequest (zero-CORS on macOS).
 */
export async function fetchAvailableAiModels(config: AIConfig): Promise<AIModelDiscoveryResult> {
  if (config.provider === 'builtin') {
    return {
      ok: true,
      models: [],
      message: `Built-in Offline Engine (${GRAMMAR_RULES.length} quy tắc ngữ pháp) chạy trực tiếp, không cần nạp model ngoài.`,
    };
  }

  let url = '';
  const headers: Record<string, string> = {};
  let label = config.provider.toUpperCase();

  if (config.provider === 'openai-compatible') {
    const cleanBase = normalizeOpenAiCompatibleBase(config.baseUrl);
    if (!cleanBase) {
      return { ok: false, models: [], message: 'Chưa cấu hình Base URL (VD: http://127.0.0.1:24180/v1)' };
    }
    url = `${cleanBase}/models`;
    if (config.apiKey.trim()) headers.Authorization = `Bearer ${config.apiKey.trim()}`;
    label = 'Gateway';
  } else if (config.provider === 'ollama') {
    const cleanBase = normalizeOllamaBase(config.ollamaUrl);
    if (!cleanBase) {
      return { ok: false, models: [], message: 'Chưa cấu hình Ollama Endpoint (VD: http://127.0.0.1:11434)' };
    }
    url = `${cleanBase}/api/tags`;
    label = 'Ollama';
  } else if (config.provider === 'openai') {
    if (!config.apiKey.trim()) {
      return { ok: false, models: [], message: 'Chưa nhập OpenAI API Key' };
    }
    url = 'https://api.openai.com/v1/models';
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
    label = 'OpenAI';
  } else if (config.provider === 'gemini') {
    if (!config.apiKey.trim()) {
      return { ok: false, models: [], message: 'Chưa nhập Gemini API Key' };
    }
    url = 'https://generativelanguage.googleapis.com/v1beta/models';
    headers['x-goog-api-key'] = config.apiKey.trim();
    label = 'Gemini';
  } else if (config.provider === 'claude') {
    if (!config.apiKey.trim()) {
      return { ok: false, models: [], message: 'Chưa nhập Anthropic Claude API Key' };
    }
    url = 'https://api.anthropic.com/v1/models';
    headers['x-api-key'] = config.apiKey.trim();
    headers['anthropic-version'] = '2023-06-01';
    if (!hasNativeMacBridge()) {
      headers['anthropic-dangerous-direct-browser-access'] = 'true';
    }
    label = 'Claude';
  } else {
    return { ok: false, models: [], message: 'AI Provider không được hỗ trợ' };
  }

  const resp = await nativeHttpRequest({
    url,
    method: 'GET',
    headers,
    timeoutMs: 8_000,
    eventChannel: 'http',
  });

  if (!resp.ok) {
    const reason =
      resp.status > 0
        ? `${label} HTTP ${resp.status}`
        : resp.error
          ? `${label}: ${resp.error}`
          : `Không thể kết nối tới ${label}`;
    return { ok: false, models: [], message: reason };
  }

  const bodyText = decodeHttpText(resp);
  try {
    const parsed = JSON.parse(bodyText) as
      | {
          data?: Array<string | { id?: string; name?: string }>;
          models?: Array<string | { id?: string; name?: string; model?: string; supportedGenerationMethods?: string[] }>;
        }
      | Array<string | { id?: string; name?: string }>;

    let models: string[] = [];
    if (config.provider === 'ollama') {
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.models) ? parsed.models : [];
      models = dedupeModelIds(
        list.map((item) => (typeof item === 'string' ? item : item?.name || (item as { model?: string })?.model || item?.id))
      );
    } else if (config.provider === 'gemini') {
      const list = !Array.isArray(parsed) && Array.isArray(parsed?.models) ? parsed.models : [];
      const usable = list.filter((item) => {
        if (typeof item === 'string') return true;
        if (!Array.isArray(item?.supportedGenerationMethods)) return true;
        return item.supportedGenerationMethods.includes('generateContent');
      });
      models = dedupeModelIds(
        usable.map((item) => {
          const raw = typeof item === 'string' ? item : item?.name || item?.id || '';
          return raw.replace(/^models\//, '');
        })
      );
    } else {
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.data)
          ? parsed.data
          : Array.isArray(parsed?.models)
            ? parsed.models
            : [];
      models = dedupeModelIds(
        list.map((item) => (typeof item === 'string' ? item : item?.id || item?.name))
      );
    }

    if (models.length === 0) {
      return {
        ok: true,
        models: [],
        message: `${label} kết nối thành công nhưng chưa có model nào khả dụng.`,
      };
    }

    return {
      ok: true,
      models,
      message: `Đã nạp ${models.length} model từ ${label}.`,
    };
  } catch {
    return { ok: false, models: [], message: `${label} trả về danh sách model JSON không hợp lệ.` };
  }
}

/**
 * Smart Flashcard Auto-Enricher: given any English word or phrase, fills IPA, Vietnamese meaning,
 * English definition, Cloze context sentence, collocations, word family, and mnemonic.
 */
export async function enrichVocabCardWithAI(
  rawWord: string,
  config?: AIConfig
): Promise<EnrichedVocabDraft> {
  const word = rawWord.trim();
  const cleanKey = word.toLowerCase().replace(/[^a-z\s'-]/g, '').trim();
  const lex = lookupCoreLexicon(cleanKey);
  const localIpa = lex?.ipa ?? `/${wordToIpa(word)}/`;

  const fallbackDraft: EnrichedVocabDraft = {
    word,
    ipa: localIpa,
    pos: lex?.pos ?? 'vocab',
    meaningVi: lex?.meaningVi ?? `Từ vựng học thuật / ngữ cảnh (${word})`,
    meaningEn: lex?.meaningEn ?? `Contextual English vocabulary: ${word}`,
    clozeSentence: lex
      ? `In real-world discussions, {{${word}}} is often paired with "${lex.collocation}".`
      : `Practicing {{${word}}} in daily speaking makes recall effortless.`,
    translationVi: lex?.meaningVi ?? `Sử dụng "${word}" tự nhiên trong giao tiếp hằng ngày.`,
    collocations: lex ? [lex.collocation, `${word} effectively`] : [`use ${word} naturally`],
    wordFamily: [word],
    mnemonic: lex
      ? `Liên tưởng cụm cố định "${lex.collocation}" (${lex.meaningVi}).`
      : `Đọc to "${word}" (${localIpa}) 3 lần cùng câu ví dụ để ghi nhớ âm thanh.`,
    cefr: word.length >= 9 ? 'C1' : word.length >= 6 ? 'B2' : 'B1',
    source: 'lexicon',
  };

  if (!config || config.provider === 'builtin') {
    return fallbackDraft;
  }

  const res = await callAIJsonCompletion({
    config,
    systemPrompt:
      'You are an English lexicographer for Vietnamese learners. Return strict JSON with keys: ' +
      'ipa (string in /.../), pos (string), meaningVi (concise Vietnamese meaning), meaningEn (concise English definition), ' +
      'clozeSentence (1 natural English sentence wrapping the target word in {{word}}), translationVi (Vietnamese translation of clozeSentence), ' +
      'collocations (array of 2-3 strings), wordFamily (array of 2-4 strings), mnemonic (short Vietnamese memory hook), cefr (A1|A2|B1|B2|C1|C2).',
    messages: [{ role: 'user', content: `Create a flashcard entry for: "${word}"` }],
    temperature: 0.3,
    timeoutMs: 12_000,
  });

  if (!res.ok) return fallbackDraft;
  const d = res.data;
  const cefrVal = String(d.cefr ?? fallbackDraft.cefr).toUpperCase();
  const safeCefr: EnrichedVocabDraft['cefr'] =
    cefrVal === 'A1' || cefrVal === 'A2' || cefrVal === 'B1' || cefrVal === 'B2' || cefrVal === 'C1' || cefrVal === 'C2'
      ? cefrVal
      : fallbackDraft.cefr;

  const rawCloze = typeof d.clozeSentence === 'string' && d.clozeSentence.trim() ? d.clozeSentence.trim() : fallbackDraft.clozeSentence;
  const clozeSentence = rawCloze.includes('{{') ? rawCloze : rawCloze.replace(new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'), `{{${word}}}`);

  return {
    word,
    ipa: typeof d.ipa === 'string' && d.ipa.trim() ? d.ipa.trim() : fallbackDraft.ipa,
    pos: typeof d.pos === 'string' && d.pos.trim() ? d.pos.trim() : fallbackDraft.pos,
    meaningVi: typeof d.meaningVi === 'string' && d.meaningVi.trim() ? d.meaningVi.trim() : fallbackDraft.meaningVi,
    meaningEn: typeof d.meaningEn === 'string' && d.meaningEn.trim() ? d.meaningEn.trim() : fallbackDraft.meaningEn,
    clozeSentence,
    translationVi:
      typeof d.translationVi === 'string' && d.translationVi.trim() ? d.translationVi.trim() : fallbackDraft.translationVi,
    collocations:
      Array.isArray(d.collocations) && d.collocations.length > 0
        ? d.collocations.map(String).slice(0, 4)
        : fallbackDraft.collocations,
    wordFamily:
      Array.isArray(d.wordFamily) && d.wordFamily.length > 0
        ? d.wordFamily.map(String).slice(0, 5)
        : fallbackDraft.wordFamily,
    mnemonic: typeof d.mnemonic === 'string' && d.mnemonic.trim() ? d.mnemonic.trim() : fallbackDraft.mnemonic,
    cefr: safeCefr,
    source: 'live',
  };
}

export interface BilingualRescueResult {
  viOriginal: string;
  casual: string;
  c1: string;
  tipVi: string;
  keyPhrase: string;
  source: 'live' | 'phrasebook';
}

const BILINGUAL_RESCUE_PHRASEBOOK: Array<{
  keywords: string[];
  casual: string;
  c1: string;
  tipVi: string;
  keyPhrase: string;
}> = [
  { keywords: ['đánh đổi', 'cân bằng', 'tradeoff', 'ưu nhược'], casual: 'There is a tradeoff between speed and quality.', c1: 'We have to strike a delicate balance between rapid delivery and architectural integrity.', tipVi: 'Dùng "strike a delicate balance" để ghi điểm Band 8.0+ khi bàn về ưu nhược điểm.', keyPhrase: 'strike a delicate balance' },
  { keywords: ['nói thẳng', 'thẳng thắn', 'thật lòng'], casual: 'To be honest, this plan feels too risky.', c1: 'To put it bluntly, this approach exposes us to unnecessary operational risk.', tipVi: '"To put it bluntly" sắc nét và chuyên nghiệp hơn "Honestly" trong công việc.', keyPhrase: 'to put it bluntly' },
  { keywords: ['tắc nghẽn', 'chậm', 'độ trễ', 'nghẽn'], casual: 'The database is slowing everything down.', c1: 'The unindexed query has become our primary latency bottleneck.', tipVi: 'Thay "slow down" bằng "latency bottleneck" chuẩn System Design.', keyPhrase: 'latency bottleneck' },
  { keywords: ['hoãn', 'dời lịch', 'đổi lịch', 'hẹn lại'], casual: 'Can we move the meeting to tomorrow?', c1: 'Would it be possible to reschedule our sync to tomorrow afternoon?', tipVi: 'Dùng "Would it be possible to reschedule..." cực kỳ lịch sự với khách hàng/sếp.', keyPhrase: 'reschedule our sync' },
  { keywords: ['cốt lõi', 'tóm lại', 'quy về', 'chủ yếu'], casual: 'Basically, it is all about consistency.', c1: 'Ultimately, it boils down to sustained consistency rather than intensity.', tipVi: '"Boils down to" là phrasal verb bản xứ rất tự nhiên khi chốt ý.', keyPhrase: 'boils down to' },
  { keywords: ['đồng ý', 'nhất trí', 'tán thành'], casual: 'I totally agree with your point.', c1: 'I completely concur with your assessment, particularly regarding scalability.', tipVi: 'Tránh lỗi "I am agree"; dùng "I completely agree / concur with".', keyPhrase: 'concur with' },
  { keywords: ['không đồng ý', 'phản đối', 'khác ý', 'góc nhìn khác'], casual: 'I see your point, but I look at it differently.', c1: 'I appreciate your perspective; that being said, I have reservations about the timeline.', tipVi: '"Have reservations about" giúp phản biện lịch sự kiểu executive.', keyPhrase: 'have reservations about' },
  { keywords: ['giảm thiểu', 'rủi ro', 'phòng ngừa'], casual: 'We should lower the risk before launching.', c1: 'We should implement safeguards to mitigate potential rollout risks.', tipVi: 'Collocation vàng: "mitigate risk" (không dùng "reduce down risk").', keyPhrase: 'mitigate potential risks' },
  { keywords: ['giải thích', 'làm rõ', 'chưa hiểu'], casual: 'Could you explain that part again?', c1: 'Could you elaborate on the rationale behind that decision?', tipVi: 'Dùng "elaborate on" (giải thích sâu thêm) chuẩn C1.', keyPhrase: 'elaborate on' },
  { keywords: ['bận', 'quá tải', 'nhiều việc'], casual: 'I have a lot on my plate this week.', c1: 'My bandwidth is fairly constrained this sprint due to competing priorities.', tipVi: '"Have a lot on my plate" (tự nhiên) vs "bandwidth is constrained" (chuyên nghiệp).', keyPhrase: 'a lot on my plate' },
  { keywords: ['bắt đầu', 'triển khai', 'xắn tay'], casual: 'Let us get the ball rolling today.', c1: 'Let us initiate the rollout and establish clear milestones.', tipVi: '"Get the ball rolling" là idiom thông dụng khi khởi động dự án.', keyPhrase: 'get the ball rolling' },
  { keywords: ['kiểm tra lại', 'xem kỹ', 'rà soát'], casual: 'Let me double-check the numbers first.', c1: 'Allow me to scrutinize the telemetry before finalizing the proposal.', tipVi: 'Dùng "double-check" trong chat nhanh và "scrutinize" khi cần sự chặt chẽ.', keyPhrase: 'scrutinize the telemetry' },
  { keywords: ['phụ thuộc', 'tùy thuộc', 'tùy vào'], casual: 'It really depends on our budget.', c1: 'The optimal path is largely contingent upon our resource constraints.', tipVi: 'Tránh "depend of" → dùng "depend on" (casual) hoặc "contingent upon" (C1).', keyPhrase: 'contingent upon' },
  { keywords: ['cải thiện', 'tốt hơn', 'nâng cấp'], casual: 'We can make the user flow much smoother.', c1: 'We can substantially streamline the user journey to boost retention.', tipVi: '"Streamline" diễn đạt cực chuẩn cho việc tối ưu quy trình gọn mượt.', keyPhrase: 'streamline' },
  { keywords: ['thảo luận', 'bàn bạc', 'trao đổi'], casual: 'Let us discuss the launch plan.', c1: 'Let us align on the strategic roadmap before diving into tactics.', tipVi: 'Không dùng "discuss about"; dùng trực tiếp "discuss [topic]" hoặc "align on".', keyPhrase: 'align on' },
  { keywords: ['xin lỗi', 'trễ', 'muộn'], casual: 'Sorry I am running a few minutes late.', c1: 'My apologies for the brief delay—thank you for your patience.', tipVi: '"Thank you for your patience" tích cực hơn việc lặp lại "sorry" nhiều lần.', keyPhrase: 'running a few minutes late' },
  { keywords: ['theo tôi', 'ý kiến', 'quan điểm'], casual: 'In my view, simpler is better.', c1: 'From my perspective, minimalism is far more conducive to sustained focus.', tipVi: 'Không nói "According to me"; dùng "From my perspective" hoặc "In my view".', keyPhrase: 'from my perspective' },
  { keywords: ['trầm trọng', 'tệ hơn', 'nặng hơn'], casual: 'Ignoring the bug will only make things worse.', c1: 'Deferring this fix will inevitably exacerbate technical debt.', tipVi: '"Exacerbate" là động từ C2 ăn điểm cao trong IELTS và RFC.', keyPhrase: 'exacerbate' },
  { keywords: ['linh hoạt', 'thích nghi', 'bền bỉ'], casual: 'The system bounces back quickly from errors.', c1: 'The architecture is remarkably resilient under intermittent network failures.', tipVi: '"Resilient" là tính từ vàng cho cả công nghệ và chủ đề xã hội.', keyPhrase: 'resilient' },
  { keywords: ['khả thi', 'thực tế', 'áp dụng được'], casual: 'That sounds like a practical solution.', c1: 'That appears to be a highly pragmatic and viable approach.', tipVi: '"Pragmatic and viable" thể hiện tư duy giải quyết vấn đề thực tế.', keyPhrase: 'pragmatic and viable' },
  { keywords: ['tác động', 'ảnh hưởng', 'hệ quả'], casual: 'This change will have a big effect on users.', c1: 'This policy shift will have far-reaching ramifications for end users.', tipVi: '"Far-reaching ramifications" thay thế hoàn hảo cho "big effect".', keyPhrase: 'far-reaching ramifications' },
  { keywords: ['chú ý', 'bỏ sót', 'quên mất'], casual: 'Do not forget about mobile users.', c1: 'We should be careful not to overlook edge cases on mobile viewports.', tipVi: '"Overlook" mang sắc thái bỏ sót do thiếu chú ý, tự nhiên hơn "forget".', keyPhrase: 'overlook' },
  { keywords: ['mở rộng', 'quy mô', 'tăng trưởng'], casual: 'We need it to handle ten times more traffic.', c1: 'We must ensure the platform scales seamlessly under a tenfold surge in demand.', tipVi: '"Scale seamlessly" là collocation cực chuẩn cho phỏng vấn kỹ thuật.', keyPhrase: 'scales seamlessly' },
  { keywords: ['gọi món', 'nhà hàng', 'cà phê', 'đặt bàn'], casual: 'Could I grab an iced latte with oat milk, please?', c1: 'I would appreciate a table near the window if one is available.', tipVi: 'Trong quán cà phê, người bản xứ dùng "Could I grab..." hoặc "I will have...".', keyPhrase: 'could I grab' },
  { keywords: ['cảm ơn', 'giúp đỡ', 'hỗ trợ'], casual: 'Thanks a ton for jumping in to help!', c1: 'I truly appreciate your prompt support in unblocking the team.', tipVi: '"Jumping in to help" thân thiện; "unblocking the team" chuẩn môi trường tech.', keyPhrase: 'truly appreciate' },
];

function stripViDiacritics(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

/**
 * Praktika-style Bilingual Rescue: user types what they want to say in Vietnamese
 * and gets both a natural Casual version and a polished C1 version.
 */
export async function rescueVietnamesePhrase(
  viText: string,
  context = 'General English conversation',
  aiConfig?: AIConfig
): Promise<BilingualRescueResult> {
  const clean = viText.trim();
  const normInput = stripViDiacritics(clean);

  let bestMatch = BILINGUAL_RESCUE_PHRASEBOOK[0];
  let bestHits = 0;
  for (const entry of BILINGUAL_RESCUE_PHRASEBOOK) {
    let hits = 0;
    for (const kw of entry.keywords) {
      if (clean.toLowerCase().includes(kw) || normInput.includes(stripViDiacritics(kw))) {
        hits += kw.length;
      }
    }
    if (hits > bestHits) {
      bestHits = hits;
      bestMatch = entry;
    }
  }

  const fallback: BilingualRescueResult =
    bestHits > 0
      ? {
          viOriginal: clean,
          casual: bestMatch.casual,
          c1: bestMatch.c1,
          tipVi: bestMatch.tipVi,
          keyPhrase: bestMatch.keyPhrase,
          source: 'phrasebook',
        }
      : {
          viOriginal: clean,
          casual: `What I want to say is that "${clean}" matters a lot in this situation.`,
          c1: `From my perspective, addressing "${clean}" is paramount to moving forward effectively.`,
          tipVi: 'Mẹo: Bật Live AI Provider trong Cài đặt để dịch sắc thái mọi câu tiếng Việt tự do theo đúng bối cảnh hội thoại.',
          keyPhrase: 'from my perspective',
          source: 'phrasebook',
        };

  if (!aiConfig || aiConfig.provider === 'builtin' || !clean) {
    return fallback;
  }

  const res = await callAIJsonCompletion({
    config: aiConfig,
    systemPrompt:
      `You are a bilingual Vietnamese-English speaking coach in context: "${context}". ` +
      'Given what the learner wants to express in Vietnamese, return strict JSON with keys: ' +
      'casual (natural everyday spoken English), c1 (idiomatic C1/IELTS 8.0 English), ' +
      'tipVi (1 short Vietnamese usage nuance tip), keyPhrase (the best 2-4 word English expression to save).',
    messages: [{ role: 'user', content: clean }],
    temperature: 0.35,
    timeoutMs: 10_000,
  });

  if (!res.ok) return fallback;
  const d = res.data;
  if (typeof d.casual !== 'string' || typeof d.c1 !== 'string') return fallback;
  return {
    viOriginal: clean,
    casual: d.casual.trim() || fallback.casual,
    c1: d.c1.trim() || fallback.c1,
    tipVi: typeof d.tipVi === 'string' && d.tipVi.trim() ? d.tipVi.trim() : fallback.tipVi,
    keyPhrase: typeof d.keyPhrase === 'string' && d.keyPhrase.trim() ? d.keyPhrase.trim() : fallback.keyPhrase,
    source: 'live',
  };
}

export async function explainWordNuanceWithAI(
  phrase: string,
  sentenceEn: string,
  aiConfig?: AIConfig
): Promise<{ nuanceVi: string; registerVi: string; nativeExample: string; source: 'live' | 'local' }> {
  const clean = phrase.trim();
  const lex = lookupCoreLexicon(clean.toLowerCase());
  const localFallback = {
    nuanceVi: lex
      ? `"${clean}" (${lex.pos}) mang nghĩa "${lex.meaningVi}" — thường xuất hiện trong cụm "${lex.collocation}". Trong câu này nó nhấn mạnh ý chính theo mạch ngữ cảnh.`
      : `"${clean}" đang đóng vai trò biểu đạt trọng tâm trong câu "${sentenceEn.slice(0, 72)}...". Nên ghi nhớ theo cả cụm thay vì học từ rời.`,
    registerVi: clean.length >= 9 ? 'Học thuật / Chuyên nghiệp (B2–C1)' : 'Tự nhiên hằng ngày & Công việc (B1–B2)',
    nativeExample: lex
      ? `In practice, strong teams use ${lex.collocation} to keep communication clear.`
      : sentenceEn,
    source: 'local' as const,
  };

  if (!aiConfig || aiConfig.provider === 'builtin' || !clean) {
    return localFallback;
  }

  const res = await callAIJsonCompletion({
    config: aiConfig,
    systemPrompt:
      'You are an English nuance coach for Vietnamese learners. Explain the exact contextual nuance of the target word/phrase in the sentence. ' +
      'Return strict JSON with keys: nuanceVi (2 concise Vietnamese sentences explaining exact tone/nuance), registerVi (register label in Vietnamese), nativeExample (1 fresh natural English example).',
    messages: [{ role: 'user', content: `Target: "${clean}"\nSentence: "${sentenceEn}"` }],
    temperature: 0.35,
    timeoutMs: 10_000,
  });

  if (!res.ok) return localFallback;
  const d = res.data;
  return {
    nuanceVi: typeof d.nuanceVi === 'string' && d.nuanceVi.trim() ? d.nuanceVi.trim() : localFallback.nuanceVi,
    registerVi: typeof d.registerVi === 'string' && d.registerVi.trim() ? d.registerVi.trim() : localFallback.registerVi,
    nativeExample: typeof d.nativeExample === 'string' && d.nativeExample.trim() ? d.nativeExample.trim() : localFallback.nativeExample,
    source: 'live',
  };
}

export async function generateTutorReply(params: {
  scenarioTitle: string;
  scenarioPrompt: string;
  userText: string;
  history?: Array<{ sender: 'ai' | 'user'; text: string }>;
  memoryLedger: MemoryLedgerItem[];
  config: AIConfig;
  scenarioMissions?: Array<{ id: string; labelVi: string; checkKeywords: string[] }>;
  completedMissions?: string[];
  targetVocab?: string[];
  onStreamToken?: (partialAiText: string) => void;
  signal?: AbortSignal;
}): Promise<TutorReply> {
  const {
    scenarioTitle,
    scenarioPrompt,
    userText,
    history = [],
    memoryLedger,
    config,
    scenarioMissions = [],
    completedMissions = [],
    targetVocab = [],
    onStreamToken,
    signal,
  } = params;
  const localCorrection = analyzeUtteranceLocally(userText);

  const activeMemory = memoryLedger.find((m) => !m.resolved);
  const memoryCue = activeMemory
    ? `By the way, try using "${activeMemory.targetVocab}" in your next answer so we reinforce what we practiced earlier.`
    : '';

  const recentHistory = history.slice(-8);
  const remainingMissions = scenarioMissions.filter((m) => !completedMissions.includes(m.id));
  const missionCtx =
    remainingMissions.length > 0
      ? ` Active uncompleted learner missions to guide toward: ${remainingMissions.map((m) => m.labelVi).join(' | ')}.`
      : '';
  const vocabCtx =
    targetVocab.length > 0
      ? ` Target scenario vocabulary to encourage: ${targetVocab.join(', ')}.`
      : '';
  const systemPrompt =
    `You are T-English AI Tutor in scenario "${scenarioTitle}" (${scenarioPrompt}).` +
    missionCtx +
    vocabCtx +
    ` Return strict JSON with keys: aiText (first key), aiTextVi, corrected, c1Upgrade, explainVi, score (integer 0-100).` +
    (activeMemory ? ` Remind learner to reuse target word "${activeMemory.targetVocab}".` : '');

  let fallbackReason: string | undefined;

  if (config.provider !== 'builtin') {
    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [
      ...recentHistory.map((h) => ({
        role: (h.sender === 'ai' ? 'assistant' : 'user') as 'user' | 'assistant',
        content: h.text,
      })),
      { role: 'user', content: userText },
    ];

    let completion: { ok: true; data: Record<string, unknown> } | { ok: false; reason: string };
    if (onStreamToken) {
      let lastEmitted = '';
      const streamRes = await callAIStreamCompletion({
        config,
        systemPrompt,
        messages,
        temperature: 0.4,
        timeoutMs: 25_000,
        jsonMode: true,
        signal,
        onToken: (_delta, fullRaw) => {
          const partial = extractStreamingJsonStringField(fullRaw, 'aiText');
          if (partial && partial !== lastEmitted) {
            lastEmitted = partial;
            onStreamToken(partial);
          }
        },
      });
      if (streamRes.ok) {
        const parsedStream = parseJsonSafe<Record<string, unknown>>(streamRes.text);
        if (parsedStream) {
          completion = { ok: true, data: parsedStream };
        } else {
          const recoveredAiText = extractStreamingJsonStringField(streamRes.text, 'aiText')?.trim();
          const trimmedRaw = streamRes.text.trim();
          if (recoveredAiText) {
            completion = {
              ok: true,
              data: {
                aiText: recoveredAiText,
                aiTextVi: extractStreamingJsonStringField(streamRes.text, 'aiTextVi')?.trim() || undefined,
                corrected: extractStreamingJsonStringField(streamRes.text, 'corrected')?.trim() || undefined,
                c1Upgrade: extractStreamingJsonStringField(streamRes.text, 'c1Upgrade')?.trim() || undefined,
                explainVi: extractStreamingJsonStringField(streamRes.text, 'explainVi')?.trim() || undefined,
              },
            };
          } else if (trimmedRaw && !trimmedRaw.startsWith('{') && !trimmedRaw.startsWith('```')) {
            completion = { ok: true, data: { aiText: trimmedRaw } };
          } else {
            completion = { ok: false, reason: `${config.provider.toUpperCase()} trả về stream JSON bị cắt ngang` };
          }
        }
      } else if (streamRes.aborted) {
        completion = { ok: false, reason: streamRes.reason };
      } else {
        completion = await callAIJsonCompletion({
          config,
          systemPrompt,
          messages,
          temperature: 0.4,
          timeoutMs: 15_000,
        });
      }
    } else {
      completion = await callAIJsonCompletion({
        config,
        systemPrompt,
        messages,
        temperature: 0.4,
        timeoutMs: 15_000,
      });
    }

    if (completion.ok) {
      const parsed = completion.data;
      if (typeof parsed.aiText === 'string' && parsed.aiText.trim()) {
        const safeScore =
          typeof parsed.score === 'number' && Number.isFinite(parsed.score)
            ? Math.min(100, Math.max(0, Math.round(parsed.score)))
            : localCorrection.score;
        return {
          aiText: parsed.aiText,
          aiTextVi:
            typeof parsed.aiTextVi === 'string' && parsed.aiTextVi.trim()
              ? parsed.aiTextVi
              : `Phản hồi trực tiếp từ ${config.provider.toUpperCase()} Tutor.`,
          correction: {
            ...localCorrection,
            corrected:
              typeof parsed.corrected === 'string' && parsed.corrected.trim()
                ? parsed.corrected
                : localCorrection.corrected,
            c1Upgrade:
              typeof parsed.c1Upgrade === 'string' && parsed.c1Upgrade.trim()
                ? parsed.c1Upgrade
                : localCorrection.c1Upgrade,
            explainVi:
              typeof parsed.explainVi === 'string' && parsed.explainVi.trim()
                ? parsed.explainVi
                : localCorrection.explainVi,
            score: safeScore,
          },
          memoryTriggered: activeMemory?.targetVocab,
          source: 'live',
        };
      }
      fallbackReason = `${config.provider.toUpperCase()} trả về JSON thiếu aiText`;
    } else {
      fallbackReason = completion.reason;
    }
  }

  // Built-in scenario-aware Linguistic Tutor fallback (references remaining missions & targetVocab)
  const lower = userText.toLowerCase();
  const nextMission = scenarioMissions.find((m) => !completedMissions.includes(m.id));
  const unusedTarget = targetVocab.find((v) => !lower.includes(v.toLowerCase()));
  let aiText: string;
  let aiTextVi: string;

  if (nextMission) {
    const vocabHint = unusedTarget ? ` Try weaving in "${unusedTarget}" as you respond.` : '';
    const kwSample = nextMission.checkKeywords.slice(0, 2).join('" or "');
    aiText = `Good progress in "${scenarioTitle}"! To move forward, could you address the next step—perhaps using "${kwSample}"?${vocabHint} ${memoryCue}`.trim();
    aiTextVi = `Tiến độ rất tốt trong "${scenarioTitle}"! Bước tiếp theo bạn hãy hoàn thành nhiệm vụ: "${nextMission.labelVi}"${unusedTarget ? ` (thử lồng thêm từ "${unusedTarget}")` : ''}.`;
  } else if (lower.includes('latency') || lower.includes('scale') || lower.includes('cache') || lower.includes('system')) {
    aiText = `That makes a lot of sense. What tradeoff would you accept between write consistency and p99 latency under heavy load? ${memoryCue}`.trim();
    aiTextVi = `Rất hợp lý. Bạn sẵn sàng đánh đổi điều gì giữa tính nhất quán khi ghi và độ trễ p99 khi hệ thống chịu tải cao?`;
  } else if (lower.includes('ielts') || lower.includes('opinion') || lower.includes('technology') || lower.includes('agree')) {
    aiText = `Good point. Could you support that argument with a concrete real-world example and mention one potential drawback? ${memoryCue}`.trim();
    aiTextVi = `Luận điểm tốt đấy. Bạn có thể củng cố ý kiến đó bằng một ví dụ thực tế cụ thể và nêu thêm một nhược điểm tiềm ẩn không?`;
  } else {
    const vocabPrompt = unusedTarget ? ` How might "${unusedTarget}" fit into your next step?` : '';
    aiText = `I hear you—and notice how clean "${localCorrection.c1Upgrade}" sounds in "${scenarioTitle}"!${vocabPrompt} ${memoryCue}`.trim();
    aiTextVi = `Mình hiểu ý bạn rồi — hãy để ý cách diễn đạt nâng cấp rất tự nhiên ở thẻ bên cạnh cho tình huống "${scenarioTitle}"!`;
  }

  return {
    aiText,
    aiTextVi,
    correction: localCorrection,
    memoryTriggered: activeMemory?.targetVocab,
    source: 'fallback',
    fallbackReason,
  };
}

/**
 * Grammar X-Ray (v4.0): Splits a complex English sentence into syntactic clauses & flags structural patterns.
 */
export function analyzeSentenceSyntax(sentence: string): SyntaxClause[] {
  const clean = sentence.trim();
  if (!clean) return [];

  const clauses: SyntaxClause[] = [];
  const condMatch = clean.match(/\b(if|unless|provided that|had we|were we)\b[^,.;]*/i);
  const advMatch = clean.match(/\b(although|even though|because|while|since|whereas|when|before|after)\b[^,.;]*/i);
  const relMatch = clean.match(/\b(which|that|who|whose|where)\b[^,.;]*/i);
  const purposeMatch = clean.match(/\b(in order to|so as to|to [a-z]{3,})\b[^,.;]*/i);
  const passiveMatch = clean.match(/\b(is|are|was|were|been|be)\s+[a-z]+(ed|en|built|made|done|known|seen|shown)\b/i);

  if (advMatch && advMatch.index !== undefined) {
    const before = clean.slice(0, advMatch.index).trim();
    const after = clean.slice(advMatch.index + advMatch[0].length).replace(/^,\s*/, '').trim();
    clauses.push({
      role: 'Participle / Adverbial Phrase',
      text: advMatch[0].trim(),
      explanationVi: 'Mệnh đề trạng ngữ bổ sung nguyên nhân, thời gian hoặc sự tương phản nhượng bộ.',
    });
    const mainText = before || after;
    if (mainText) {
      clauses.push({
        role: 'Main Clause',
        text: mainText.replace(/,$/, ''),
        explanationVi: 'Mệnh đề chính truyền đạt thông điệp cốt lõi của cả câu.',
      });
    }
  } else if (condMatch && condMatch.index !== undefined) {
    const before = clean.slice(0, condMatch.index).trim();
    const after = clean.slice(condMatch.index + condMatch[0].length).replace(/^,\s*/, '').trim();
    clauses.push({
      role: 'Conditional Clause',
      text: condMatch[0].trim(),
      explanationVi: 'Mệnh đề điều kiện (loại 1/2/3 hoặc đảo ngữ điều kiện chuẩn C1).',
    });
    const mainText = before || after;
    if (mainText) {
      clauses.push({
        role: 'Main Clause',
        text: mainText.replace(/,$/, ''),
        explanationVi: 'Mệnh đề kết quả gắn với điều kiện nêu trên.',
      });
    }
  } else if (relMatch && relMatch.index !== undefined) {
    const before = clean.slice(0, relMatch.index).trim();
    if (before) {
      clauses.push({
        role: 'Main Clause',
        text: before.replace(/,$/, ''),
        explanationVi: 'Mệnh đề chính xác định chủ thể và hành động trung tâm.',
      });
    }
    clauses.push({
      role: 'Relative Clause',
      text: relMatch[0].trim(),
      explanationVi: 'Mệnh đề quan hệ bổ nghĩa trực tiếp cho danh từ đứng trước.',
    });
  } else {
    const parts = clean.split(/,\s+/).filter(Boolean);
    if (parts.length > 1) {
      clauses.push({
        role: 'Main Clause',
        text: parts[0],
        explanationVi: 'Mệnh đề mở đầu xác lập khung ngữ nghĩa chính.',
      });
      parts.slice(1).forEach((p) =>
        clauses.push({
          role: 'Prepositional Phrase',
          text: p,
          explanationVi: 'Cụm bổ sung ngữ cảnh, kết quả hoặc chi tiết mở rộng.',
        })
      );
    } else {
      clauses.push({
        role: 'Main Clause',
        text: clean,
        explanationVi: 'Câu đơn hoàn chỉnh gồm Chủ ngữ – Động từ – Tân ngữ rõ ràng.',
      });
    }
  }

  if (passiveMatch && clauses.length < 4) {
    clauses.push({
      role: 'Passive Voice Structure',
      text: passiveMatch[0],
      explanationVi: 'Cấu trúc câu bị động (be + V3/ed) — thường dùng trong văn học thuật IELTS & báo cáo kỹ thuật.',
    });
  }
  if (purposeMatch && !clauses.some((c) => c.text === purposeMatch[0].trim()) && clauses.length < 4) {
    clauses.push({
      role: 'Infinitive Purpose Clause',
      text: purposeMatch[0].trim(),
      explanationVi: 'Cụm động từ nguyên mẫu chỉ mục đích (to V / in order to V).',
    });
  }

  return clauses;
}
