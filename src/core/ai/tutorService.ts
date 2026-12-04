import { hasNativeMacBridge, nativeHttpRequest } from '../phonetics/speechIO';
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

export function parseJsonSafe<T extends Record<string, unknown>>(raw: string): T | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // Strip markdown code fences (```json ... ```) or locate outer JSON object
    const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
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
          model: config.model || 'gpt-4o-mini',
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
      const model = config.model || 'gemini-2.0-flash';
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
      const resp = await postJson(
        'https://api.anthropic.com/v1/messages',
        {
          'x-api-key': config.apiKey.trim(),
          'anthropic-version': '2023-06-01',
        },
        {
          model: config.model || 'claude-3-5-sonnet-latest',
          max_tokens: 900,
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

export async function testAIConnection(config: AIConfig): Promise<AIConnectionTestResult> {
  const started = Date.now();
  if (config.provider === 'builtin') {
    return {
      ok: true,
      provider: 'builtin',
      latencyMs: 1,
      message: 'Built-in Offline Linguistic Engine (24 quy tắc ngữ pháp + C1 Upgrade) luôn sẵn sàng 0ms.',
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
      message: 'Built-in Offline Engine (24 quy tắc ngữ pháp) chạy trực tiếp, không cần nạp model ngoài.',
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

export async function generateTutorReply(params: {
  scenarioTitle: string;
  scenarioPrompt: string;
  userText: string;
  history?: Array<{ sender: 'ai' | 'user'; text: string }>;
  memoryLedger: MemoryLedgerItem[];
  config: AIConfig;
}): Promise<TutorReply> {
  const { scenarioTitle, scenarioPrompt, userText, history = [], memoryLedger, config } = params;
  const localCorrection = analyzeUtteranceLocally(userText);

  const activeMemory = memoryLedger.find((m) => !m.resolved);
  const memoryCue = activeMemory
    ? `By the way, try using "${activeMemory.targetVocab}" in your next answer so we reinforce what we practiced earlier.`
    : '';

  const recentHistory = history.slice(-8);
  const systemPrompt =
    `You are T-English AI Tutor in scenario "${scenarioTitle}" (${scenarioPrompt}). ` +
    `Return strict JSON with keys: aiText, aiTextVi, corrected, c1Upgrade, explainVi, score (0-100). ` +
    (activeMemory ? `Remind learner to reuse target word "${activeMemory.targetVocab}".` : '');

  let fallbackReason: string | undefined;

  if (config.provider !== 'builtin') {
    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [
      ...recentHistory.map((h) => ({
        role: (h.sender === 'ai' ? 'assistant' : 'user') as 'user' | 'assistant',
        content: h.text,
      })),
      { role: 'user', content: userText },
    ];

    const completion = await callAIJsonCompletion({
      config,
      systemPrompt,
      messages,
      temperature: 0.4,
      timeoutMs: 15_000,
    });

    if (completion.ok) {
      const parsed = completion.data;
      if (typeof parsed.aiText === 'string' && parsed.aiText.trim()) {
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
            score: typeof parsed.score === 'number' ? parsed.score : localCorrection.score,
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

  // Built-in context-aware Linguistic Tutor fallback
  const lower = userText.toLowerCase();
  let aiText: string;
  let aiTextVi: string;

  if (lower.includes('latency') || lower.includes('scale') || lower.includes('cache') || lower.includes('system')) {
    aiText = `That makes a lot of sense. What tradeoff would you accept between write consistency and p99 latency under heavy load? ${memoryCue}`.trim();
    aiTextVi = `Rất hợp lý. Bạn sẵn sàng đánh đổi điều gì giữa tính nhất quán khi ghi và độ trễ p99 khi hệ thống chịu tải cao?`;
  } else if (lower.includes('ielts') || lower.includes('opinion') || lower.includes('technology') || lower.includes('agree')) {
    aiText = `Good point. Could you support that argument with a concrete real-world example and mention one potential drawback? ${memoryCue}`.trim();
    aiTextVi = `Luận điểm tốt đấy. Bạn có thể củng cố ý kiến đó bằng một ví dụ thực tế cụ thể và nêu thêm một nhược điểm tiềm ẩn không?`;
  } else {
    aiText = `I hear you—and notice how clean "${localCorrection.c1Upgrade}" sounds! How would you elaborate on the next step in this situation? ${memoryCue}`.trim();
    aiTextVi = `Mình hiểu ý bạn rồi — hãy để ý cách diễn đạt nâng cấp rất tự nhiên ở thẻ bên cạnh! Bạn sẽ triển khai bước tiếp theo trong tình huống này như thế nào?`;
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
