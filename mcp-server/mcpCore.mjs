import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/**
 * T-English MCP Core Engine (Zero-dependency Node ESM)
 * Provides 10 learning tools, 4 live resources, and 3 coaching prompts over MCP JSON-RPC 2.0,
 * synced two-way with T-English.app via ~/Library/Application Support/T-English/{mcp-state.json, mcp-inbox/}.
 */

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_SERVER_INFO = {
  name: 't-english-mcp',
  version: '4.0.0',
};

let uniqueIdCounter = 0;
function nextUniqueSuffix() {
  uniqueIdCounter += 1;
  return `${uniqueIdCounter}-${Math.random().toString(36).slice(2, 7)}`;
}

function safeFiniteNumber(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return clamp(num, min, max);
}

function todayIsoDate(now = Date.now()) {
  const d = new Date(now);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

const FSRS_WEIGHTS = [
  0.40255, 1.18385, 3.173, 15.69105,
  7.1949, 0.5345, 1.4604, 0.0046,
  1.54575, 0.1192, 1.01925, 1.9395,
  0.11, 0.29605, 2.2698, 0.2315,
  2.9898, 0.51655, 0.6621,
];
const DECAY = -0.5;
const FACTOR = 19 / 81;
const MS_PER_DAY = 86_400_000;

const GRAMMAR_CHECKS = [
  { re: /\bi am agree\b/gi, fix: 'I agree', label: 'I am agree -> I agree', vi: '"Agree" là động từ thường, không dùng với "am".' },
  { re: /\bdiscuss about\b/gi, fix: 'discuss', label: 'discuss about -> discuss', vi: '"Discuss" không đi kèm giới từ "about".' },
  { re: /\bdepend of\b/gi, fix: 'depend on', label: 'depend of -> depend on', vi: 'Cụm chuẩn là "depend on".' },
  { re: /\bin the other hand\b/gi, fix: 'on the other hand', label: 'in the other hand -> on the other hand', vi: 'Thành ngữ chuẩn là "on the other hand".' },
  { re: /\baccording to me\b/gi, fix: 'from my perspective', label: 'according to me -> from my perspective', vi: 'Dùng "from my perspective" hoặc "in my view".' },
  { re: /\bdespite of\b/gi, fix: 'despite', label: 'despite of -> despite', vi: '"Despite" không đi với "of".' },
  { re: /\bmore better\b/gi, fix: 'much better', label: 'more better -> much better', vi: 'Không ghép "more" trước "better".' },
  { re: /\bexplain me\b/gi, fix: 'explain to me', label: 'explain me -> explain to me', vi: 'Dùng "explain something to me".' },
  { re: /\binterested about\b/gi, fix: 'interested in', label: 'interested about -> interested in', vi: 'Cụm chuẩn là "interested in".' },
  { re: /\binformations\b/gi, fix: 'information', label: 'informations -> information', vi: '"Information" là danh từ không đếm được.' },
  { re: /\badvices\b/gi, fix: 'advice', label: 'advices -> advice', vi: '"Advice" là danh từ không đếm được.' },
  { re: /\bmake a research\b/gi, fix: 'conduct research', label: 'make a research -> conduct research', vi: 'Collocation chuẩn là "conduct research".' },
  { re: /\bgo to home\b/gi, fix: 'go home', label: 'go to home -> go home', vi: 'Không dùng giới từ "to" trước "home".' },
  { re: /\bvery important\b/gi, fix: 'paramount', label: 'very important -> paramount (C1)', vi: 'Nâng cấp C1: dùng "paramount" hoặc "pivotal".' },
  { re: /\bvery good\b/gi, fix: 'exceptionally compelling', label: 'very good -> exceptionally compelling (C1)', vi: 'Tránh "very good" trong văn học thuật/IELTS.' },
];

const COLLOCATION_KB = [
  { pattern: 'mitigate * risk', preferred: 'mitigate potential risk', freq: 96, avoid: 'reduce down risk', vi: 'Dùng "mitigate risk / mitigate the impact" chuẩn IELTS & kỹ thuật.' },
  { pattern: 'depend on vs depend of', preferred: 'depend on', freq: 99, avoid: 'depend of', vi: 'Luôn dùng "depend on / rely on".' },
  { pattern: 'discuss vs discuss about', preferred: 'discuss [topic]', freq: 99, avoid: 'discuss about', vi: 'Ngoại động từ "discuss" đứng trực tiếp trước tân ngữ.' },
  { pattern: 'strike a * balance', preferred: 'strike a delicate balance', freq: 94, avoid: 'make a balance', vi: 'Thành ngữ Band 8.0 khi phân tích đánh đổi (tradeoffs).' },
  { pattern: 'conduct * research', preferred: 'conduct empirical research', freq: 95, avoid: 'make a research', vi: 'Dùng "conduct / carry out research".' },
  { pattern: 'iron out * issues', preferred: 'iron out minor issues', freq: 93, avoid: 'fix out issues', vi: 'Phrasal verb bản xứ dùng cho tinh chỉnh chi tiết trước khi phát hành.' },
  { pattern: 'bridge the * gap', preferred: 'bridge the communication gap', freq: 96, avoid: 'connect the gap', vi: 'Collocation chuẩn cho việc thu hẹp khoảng cách.' },
  { pattern: 'boil down to', preferred: 'boil down to consistency', freq: 95, avoid: 'come down into', vi: 'Quy về nguyên nhân cốt lõi — cực tự nhiên trong Speaking Part 3.' },
];

const ROOTS_KB = [
  { root: 'duct / duc', origin: 'Latin (to lead)', words: ['conduct', 'deduce', 'induce', 'productive', 'conducive'] },
  { root: 'mit / miss', origin: 'Latin (to send)', words: ['mitigate', 'intermittent', 'transmit', 'dismiss', 'omission'] },
  { root: 'struct', origin: 'Latin (to build)', words: ['infrastructure', 'constructive', 'obstruct', 'reconstruct'] },
  { root: 'vers / vert', origin: 'Latin (to turn)', words: ['versatile', 'conversely', 'divert', 'controversy', 'revert'] },
  { root: 'spec / spic', origin: 'Latin (to look)', words: ['perspective', 'conspicuous', 'scrutinize', 'retrospective'] },
  { root: 'chron', origin: 'Greek (time)', words: ['asynchronous', 'chronological', 'synchronize', 'chronic'] },
];

export function resolveDataDir(overrideDir, deps = {}) {
  const env = deps.env ?? process.env;
  const trimmedOverride = typeof overrideDir === 'string' ? overrideDir.trim() : '';
  if (trimmedOverride) return trimmedOverride;
  const envDir = typeof env.T_ENGLISH_DATA_DIR === 'string' ? env.T_ENGLISH_DATA_DIR.trim() : '';
  if (envDir) return envDir;

  const getHomedir = deps.homedir ?? homedir;
  const getUserInfo = deps.userInfo ?? userInfo;
  const pathExists = deps.existsSync ?? existsSync;

  const primaryHome = getHomedir();
  const primaryDir = join(primaryHome, 'Library', 'Application Support', 'T-English');
  if (pathExists(join(primaryDir, 'mcp-state.json'))) {
    return primaryDir;
  }

  // Handle sandboxed/profiled HOME (e.g. SwitchAntigravity agy-home) where T-English.app writes to the real user's Library
  try {
    const realHome = getUserInfo()?.homedir;
    if (realHome && resolve(realHome) !== resolve(primaryHome)) {
      const realDir = join(realHome, 'Library', 'Application Support', 'T-English');
      if (pathExists(join(realDir, 'mcp-state.json')) || pathExists(realDir)) {
        return realDir;
      }
    }
  } catch {
    // Ignore environments where os.userInfo() is unavailable
  }

  return primaryDir;
}

const LOCK_SLEEP_BUF = typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;

function sleepSyncMs(ms) {
  if (LOCK_SLEEP_BUF) {
    try {
      Atomics.wait(LOCK_SLEEP_BUF, 0, 0, ms);
      return;
    } catch {
      // Fall back to short spin wait if Atomics.wait is disallowed
    }
  }
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // spin fallback
  }
}

function tryReapStaleLock(lockPath, staleMs, lockToken) {
  const reapPath = `${lockPath}.reap`;
  let reapAcquired = false;
  try {
    writeFileSync(reapPath, lockToken, { flag: 'wx', encoding: 'utf8' });
    reapAcquired = true;
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      // If a prior reaper itself crashed long ago, clean the stale reap guard
      try {
        const reapSt = statSync(reapPath);
        if (Date.now() - reapSt.mtimeMs > staleMs) {
          unlinkSync(reapPath);
        }
      } catch {
        // Another contender already released or cleaned reapPath
      }
    }
    return false;
  }

  try {
    // Re-stat inside exclusive reap guard so a freshly recreated live lock is never unlinked
    const st = statSync(lockPath);
    if (Date.now() - st.mtimeMs > staleMs) {
      unlinkSync(lockPath);
      return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (reapAcquired) {
      try {
        const content = readFileSync(reapPath, 'utf8');
        if (content === lockToken) {
          unlinkSync(reapPath);
        }
      } catch {
        // Already removed
      }
    }
  }
}

export function withStateLock(dataDir, fn, options = {}) {
  if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
  const lockPath = join(dataDir, 'mcp-state.lock');
  const maxWaitMs = options.maxWaitMs ?? 5_000;
  const staleMs = options.staleMs ?? 15_000;
  const deadline = Date.now() + maxWaitMs;
  const lockToken = `${process.pid}-${Date.now()}-${nextUniqueSuffix()}`;
  let acquired = false;

  while (true) {
    try {
      writeFileSync(
        lockPath,
        JSON.stringify({ pid: process.pid, token: lockToken, createdAt: Date.now() }),
        { flag: 'wx', encoding: 'utf8' }
      );
      acquired = true;
      break;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      let reaped = false;
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          reaped = tryReapStaleLock(lockPath, staleMs, lockToken);
          if (reaped) continue;
        }
      } catch {
        // Lock was released between wx and stat — retry immediately
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error('Timed out waiting for mcp-state.lock');
      }
      sleepSyncMs(5 + Math.floor(Math.random() * 12));
    }
  }

  try {
    return fn();
  } finally {
    if (acquired) {
      try {
        const content = readFileSync(lockPath, 'utf8');
        if (content.includes(lockToken)) {
          unlinkSync(lockPath);
        }
      } catch {
        // Already removed
      }
    }
  }
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

export function computeRetrievability(elapsedDays, stability) {
  if (!stability || stability <= 0) return 0;
  const t = Math.max(0, elapsedDays);
  return Math.pow(1 + (FACTOR * t) / stability, DECAY);
}

function nextInterval(stability, desiredRetention = 0.9) {
  const r = clamp(desiredRetention, 0.7, 0.99);
  const raw = (stability / FACTOR) * (Math.pow(r, 1 / DECAY) - 1);
  return clamp(Math.round(raw), 1, 36500);
}

export function nextShortTermStability(s, rating) {
  const w = FSRS_WEIGHTS;
  const nextS = (s || 1) * Math.exp(w[17] * (rating - 3 + w[18]));
  return Math.max(0.1, nextS);
}

export function scheduleFsrsCard(card, rating, now = Date.now(), desiredRetention = 0.9) {
  const rawRating = Number(rating);
  if (!Number.isInteger(rawRating) || rawRating < 1 || rawRating > 4) {
    throw new Error('rating must be an integer 1, 2, 3, or 4.');
  }
  const rVal = rawRating;
  const w = FSRS_WEIGHTS;
  const elapsedDays = card.lastReview ? Math.max(0, (now - card.lastReview) / MS_PER_DAY) : 0;
  let nextS;
  let nextD;
  let nextState;
  let lapses = Number(card.lapses || 0);
  let scheduledDays = 0;
  let due = now;

  if (card.state === 'new') {
    nextS = Math.max(0.1, w[rVal - 1]);
    nextD = clamp(w[4] - Math.exp(w[5] * (rVal - 1)) + 1, 1, 10);
    if (rVal === 1) {
      nextState = 'learning';
      due = now + 5 * 60_000;
    } else if (rVal === 2) {
      nextState = 'learning';
      due = now + 10 * 60_000;
    } else {
      nextState = 'review';
      scheduledDays = rVal === 4 ? Math.max(4, nextInterval(nextS, desiredRetention)) : nextInterval(nextS, desiredRetention);
      due = now + scheduledDays * MS_PER_DAY;
    }
  } else {
    const r = computeRetrievability(elapsedDays, card.stability || 1);
    const deltaD = -w[6] * (rVal - 3);
    const rawD = (card.difficulty || 5) + deltaD * ((10 - (card.difficulty || 5)) / 9);
    const initD4 = clamp(w[4] - Math.exp(w[5] * 3) + 1, 1, 10);
    nextD = clamp(w[7] * initD4 + (1 - w[7]) * rawD, 1, 10);
    const isSameDayShortTerm =
      elapsedDays < 1 && (card.state === 'learning' || card.state === 'relearning');
    if (rVal === 1) {
      if (isSameDayShortTerm) {
        nextS = nextShortTermStability(card.stability || 1, rVal);
      } else {
        const sMin = w[11] * Math.pow(card.difficulty || 5, -w[12]) * (Math.pow((card.stability || 1) + 1, w[13]) - 1) * Math.exp((1 - r) * w[14]);
        nextS = Math.max(0.1, Math.min(card.stability || 1, sMin));
      }
      nextState = 'relearning';
      if (card.state === 'review') lapses += 1;
      due = now + 10 * 60_000;
    } else {
      if (isSameDayShortTerm) {
        nextS = nextShortTermStability(card.stability || 1, rVal);
      } else {
        const hardPen = rVal === 2 ? w[15] : 1;
        const easyBonus = rVal === 4 ? w[16] : 1;
        const gain = Math.exp(w[8]) * (11 - (card.difficulty || 5)) * Math.pow(card.stability || 1, -w[9]) * (Math.exp((1 - r) * w[10]) - 1) * hardPen * easyBonus;
        nextS = Math.max(0.1, (card.stability || 1) * (1 + gain));
      }
      nextState = 'review';
      scheduledDays = nextInterval(nextS, desiredRetention);
      if (rVal === 2) scheduledDays = Math.max(1, Math.min(scheduledDays, Math.round((card.scheduledDays || 1) * 1.2) || 1));
      if (rVal === 4) scheduledDays = Math.max(scheduledDays + 1, Math.round(scheduledDays * 1.25));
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
    reps: Number(card.reps || 0) + 1,
    lapses,
    lastReview: now,
    due,
  };
}

function atomicWriteJson(filePath, data) {
  const dir = dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}-${nextUniqueSuffix()}.tmp`;
  try {
    writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

function defaultMcpState() {
  return {
    updatedAt: Date.now(),
    cards: [],
    settings: { desiredRetention: 0.9, dailyGoalMinutes: 25 },
    stats: {
      immersionMinutes: 0,
      streakDays: 0,
      dailyMinutesDone: 0,
      cefrLevel: 'B2',
      xpTotal: 0,
      typingWpmBest: 0,
      pronunciationScores: [],
      phonemeMastery: { 'θ': 64, 'ð': 68, 'ʒ': 70, 'æ': 71, 'ʃ': 73 },
      completedDailySteps: [],
      completedUnitIds: [],
      wordFamiliarity: {},
      dailyActivityLog: {},
    },
    memoryLedger: [],
    customArticles: [],
    notificationHistory: [],
  };
}

export function readMcpState(dataDir) {
  const statePath = join(dataDir, 'mcp-state.json');
  if (!existsSync(statePath)) return defaultMcpState();
  try {
    const raw = JSON.parse(readFileSync(statePath, 'utf8'));
    const candidate = raw && typeof raw === 'object' && raw.data ? raw.data : raw;
    if (!candidate || typeof candidate !== 'object') return defaultMcpState();
    return {
      ...defaultMcpState(),
      ...candidate,
      cards: Array.isArray(candidate.cards) ? candidate.cards : [],
      stats: { ...defaultMcpState().stats, ...(candidate.stats || {}) },
      memoryLedger: Array.isArray(candidate.memoryLedger) ? candidate.memoryLedger : [],
      customArticles: Array.isArray(candidate.customArticles) ? candidate.customArticles : [],
      notificationHistory: Array.isArray(candidate.notificationHistory) ? candidate.notificationHistory : [],
    };
  } catch {
    return defaultMcpState();
  }
}

export function enqueueMcpCommand(dataDir, command, now = Date.now()) {
  const inboxDir = join(dataDir, 'mcp-inbox');
  if (!existsSync(inboxDir)) mkdirSync(inboxDir, { recursive: true });
  const suffix = nextUniqueSuffix();
  const cmdId = `cmd-${now}-${suffix}`;
  const entry = { id: cmdId, createdAt: now, ...command };
  const fileName = `${String(now).padStart(15, '0')}-${process.pid}-${suffix}.json`;
  atomicWriteJson(join(inboxDir, fileName), entry);
  return entry;
}

export function readPendingMcpInbox(dataDir) {
  const items = [];
  const inboxDir = join(dataDir, 'mcp-inbox');
  if (existsSync(inboxDir)) {
    const files = readdirSync(inboxDir)
      .filter((f) => f.endsWith('.json') && !f.endsWith('.tmp'))
      .sort();
    for (const f of files) {
      try {
        const parsed = JSON.parse(readFileSync(join(inboxDir, f), 'utf8'));
        if (parsed && typeof parsed === 'object') items.push(parsed);
      } catch {
        // skip corrupted file
      }
    }
  }
  const legacyPath = join(dataDir, 'mcp-inbox.json');
  if (existsSync(legacyPath)) {
    try {
      const legacy = JSON.parse(readFileSync(legacyPath, 'utf8'));
      if (Array.isArray(legacy)) items.push(...legacy);
    } catch {
      // ignore corrupted legacy file
    }
  }
  return items;
}

function estimateRoughIpa(word) {
  const clean = String(word || '').trim().toLowerCase();
  if (!clean) return '//';
  const mapped = clean
    .replace(/tion$/g, 'ʃən')
    .replace(/th/g, 'θ')
    .replace(/sh/g, 'ʃ')
    .replace(/ch/g, 'tʃ')
    .replace(/ng/g, 'ŋ')
    .replace(/ee|ea/g, 'iː')
    .replace(/oo/g, 'uː');
  return `/${mapped}/`;
}

export const MCP_TOOLS = [
  {
    name: 'get_learning_dashboard',
    description: 'Get a complete snapshot of the learner\'s T-English progress: CEFR level, streak, XP, immersion hours, FSRS deck status, weakest IPA phonemes, and unresolved AI Memory Ledger mistakes.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_due_cards',
    description: 'List FSRS v5 vocabulary flashcards filtered by status (due, new, weak, all), deck name, CEFR level, or search query, including live retrievability R(t, S).',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', enum: ['due', 'new', 'weak', 'all'], default: 'due' },
        deck: { type: 'string', description: 'Optional deck filter' },
        cefr: { type: 'string', enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] },
        query: { type: 'string', description: 'Optional word or Vietnamese meaning search term' },
        limit: { type: 'number', minimum: 1, maximum: 100, default: 20 },
      },
    },
  },
  {
    name: 'add_flashcard',
    description: 'Add a new vocabulary flashcard to T-English FSRS v5 deck and immediately sync it into the running macOS app.',
    inputSchema: {
      type: 'object',
      required: ['word', 'meaningVi'],
      properties: {
        word: { type: 'string', description: 'English word or phrase' },
        meaningVi: { type: 'string', description: 'Concise Vietnamese meaning' },
        ipa: { type: 'string', description: 'Optional IPA transcription (auto-estimated if omitted)' },
        clozeSentence: { type: 'string', description: 'Optional English example sentence with {{word}} cloze syntax' },
        translationVi: { type: 'string', description: 'Optional Vietnamese translation of example sentence' },
        deck: { type: 'string', default: 'MCP Mined Deck' },
        cefr: { type: 'string', enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'], default: 'B2' },
        mnemonic: { type: 'string', description: 'Optional Vietnamese memory tip' },
      },
    },
  },
  {
    name: 'review_flashcard',
    description: 'Record an FSRS v5 review rating (1=Again, 2=Hard, 3=Good, 4=Easy) for a card by id or word, updating stability, due date, and syncing with T-English.app.',
    inputSchema: {
      type: 'object',
      required: ['rating'],
      properties: {
        cardId: { type: 'string', description: 'Card ID' },
        word: { type: 'string', description: 'Card word (alternative to cardId)' },
        rating: { type: 'number', enum: [1, 2, 3, 4], description: '1=Again, 2=Hard, 3=Good, 4=Easy' },
      },
    },
  },
  {
    name: 'trigger_vocab_hud',
    description: 'Push an immediate floating Minimal Liquid Glass Vocabulary Notification HUD onto the macOS desktop via T-English.app.',
    inputSchema: {
      type: 'object',
      properties: {
        word: { type: 'string', description: 'Optional specific word from the FSRS deck; defaults to highest-priority due card' },
        style: { type: 'string', enum: ['quiz', 'flash'], default: 'quiz' },
      },
    },
  },
  {
    name: 'analyze_english_text',
    description: 'Analyze an English sentence or paragraph for Vietnamese-English interference grammar mistakes, C1 lexical upgrades, syntactic clauses, and extracted study vocabulary.',
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: {
        text: { type: 'string', description: 'English text to analyze' },
      },
    },
  },
  {
    name: 'grade_ielts_writing',
    description: 'Grade an English essay or technical RFC across the 4 IELTS criteria (Task Response, Coherence & Cohesion, Lexical Resource, Grammatical Range) with actionable inline diffs.',
    inputSchema: {
      type: 'object',
      required: ['essay'],
      properties: {
        essay: { type: 'string', description: 'Essay or technical document text' },
        minWords: { type: 'number', default: 150 },
      },
    },
  },
  {
    name: 'lookup_collocations_and_roots',
    description: 'Search T-English Ludwig collocation patterns (supports * wildcards and vs comparisons) and Membean Latin/Greek word roots.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Word, root, or collocation pattern (e.g. "mitigate * risk", "duct", "depend on vs depend of")' },
      },
    },
  },
  {
    name: 'generate_study_plan',
    description: 'Generate a personalized English study session plan based on the learner\'s live due FSRS cards, weakest IPA phonemes, and unresolved Memory Ledger patterns.',
    inputSchema: {
      type: 'object',
      properties: {
        minutes: { type: 'number', minimum: 5, maximum: 120, default: 25 },
        focus: { type: 'string', enum: ['balanced', 'speaking', 'vocab', 'writing', 'pronunciation'], default: 'balanced' },
      },
    },
  },
  {
    name: 'import_reading_article',
    description: 'Import an English article, technical doc, or transcript directly into T-English Engoo 5-Step Dual-Sub Reader.',
    inputSchema: {
      type: 'object',
      required: ['title', 'body'],
      properties: {
        title: { type: 'string' },
        body: { type: 'string', description: 'English paragraphs or sentences' },
        cefr: { type: 'string', enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'], default: 'B2' },
        source: { type: 'string', default: 'Imported via MCP' },
      },
    },
  },
];

export const MCP_RESOURCES = [
  {
    uri: 't-english://state/summary',
    name: 'T-English Learner Progress Summary',
    description: 'Live JSON summary of streak, XP, CEFR level, immersion hours, and FSRS counts.',
    mimeType: 'application/json',
  },
  {
    uri: 't-english://fsrs/due',
    name: 'Due FSRS Flashcards Queue',
    description: 'Top due and new flashcards sorted by FSRS retrievability.',
    mimeType: 'application/json',
  },
  {
    uri: 't-english://phonetics/weak',
    name: 'Weakest IPA Phonemes Report',
    description: 'Lowest-mastery IPA phonemes needing Shadowing and Minimal Pairs practice.',
    mimeType: 'application/json',
  },
  {
    uri: 't-english://memory/ledger',
    name: 'AI Long-Term Memory Ledger',
    description: 'Recurring mistake patterns and target vocabulary tracked across sessions.',
    mimeType: 'application/json',
  },
];

export const MCP_PROMPTS = [
  {
    name: 'daily_coach_briefing',
    description: 'Generate a concise Vietnamese+English daily coaching briefing from current T-English stats.',
    arguments: [{ name: 'minutes', description: 'Available study minutes today', required: false }],
  },
  {
    name: 'roleplay_from_weak_words',
    description: 'Start an interactive English roleplay forcing natural use of the learner\'s weakest FSRS words.',
    arguments: [{ name: 'topic', description: 'Optional scenario topic', required: false }],
  },
  {
    name: 'mine_vocab_from_text',
    description: 'Extract 5 high-value B2–C2 vocabulary cards from a given English text and prepare add_flashcard calls.',
    arguments: [{ name: 'text', description: 'Source English text', required: true }],
  },
];

export function executeTool(name, args = {}, options = {}) {
  const dataDir = resolveDataDir(options.dataDir);
  const now = options.now ?? Date.now();

  switch (name) {
    case 'get_learning_dashboard': {
      const state = readMcpState(dataDir);
      const dueCount = state.cards.filter((c) => c.state !== 'new' && c.due <= now).length;
      const newCount = state.cards.filter((c) => c.state === 'new').length;
      const masteredCount = state.cards.filter((c) => c.state === 'review' && (c.stability || 0) >= 7).length;
      const weakPhonemes = Object.entries(state.stats.phonemeMastery || {})
        .sort((a, b) => a[1] - b[1])
        .slice(0, 5)
        .map(([symbol, score]) => ({ symbol: `/${symbol}/`, score }));
      return {
        cefrLevel: state.stats.cefrLevel,
        streakDays: state.stats.streakDays,
        xpTotal: state.stats.xpTotal,
        immersionHours: Number(((state.stats.immersionMinutes || 0) / 60).toFixed(1)),
        dailyProgressMinutes: `${state.stats.dailyMinutesDone || 0}/${state.settings.dailyGoalMinutes || 25}`,
        fsrs: { total: state.cards.length, due: dueCount, new: newCount, mastered: masteredCount },
        weakestPhonemes: weakPhonemes,
        unresolvedMistakes: state.memoryLedger.filter((m) => !m.resolved),
        recentNotifications: state.notificationHistory.slice(0, 5),
        stateUpdatedAt: state.updatedAt,
      };
    }

    case 'list_due_cards': {
      const state = readMcpState(dataDir);
      const filter = args.filter || 'due';
      const limit = Math.trunc(safeFiniteNumber(args.limit, 20, 1, 100));
      const q = String(args.query || '').trim().toLowerCase();
      let pool = state.cards;
      if (filter === 'due') pool = pool.filter((c) => c.state === 'new' || c.due <= now);
      else if (filter === 'new') pool = pool.filter((c) => c.state === 'new');
      else if (filter === 'weak') pool = pool.filter((c) => (c.lapses || 0) > 0 || (c.difficulty || 0) >= 6 || c.state === 'relearning');
      if (args.deck) pool = pool.filter((c) => c.deck === args.deck);
      if (args.cefr) pool = pool.filter((c) => c.cefr === args.cefr);
      if (q) {
        pool = pool.filter(
          (c) =>
            String(c.word || '').toLowerCase().includes(q) ||
            String(c.meaningVi || '').toLowerCase().includes(q) ||
            String(c.deck || '').toLowerCase().includes(q)
        );
      }
      const cards = pool
        .map((c) => {
          const elapsed = c.lastReview ? (now - c.lastReview) / MS_PER_DAY : 0;
          const r = c.state === 'new' ? 0 : Math.round(computeRetrievability(elapsed, c.stability || 0) * 1000) / 10;
          return {
            id: c.id,
            word: c.word,
            ipa: c.ipa,
            meaningVi: c.meaningVi,
            clozeSentence: c.clozeSentence,
            deck: c.deck,
            cefr: c.cefr,
            state: c.state,
            stabilityDays: c.stability,
            retrievabilityPct: r,
            lapses: c.lapses,
          };
        })
        .sort((a, b) => a.retrievabilityPct - b.retrievabilityPct)
        .slice(0, limit);
      return { totalMatched: pool.length, returned: cards.length, cards };
    }

    case 'add_flashcard': {
      const word = String(args.word || '').trim();
      const meaningVi = String(args.meaningVi || '').trim();
      if (!word || !meaningVi) {
        throw new Error('Both "word" and "meaningVi" are required.');
      }
      const ipa = String(args.ipa || '').trim() || estimateRoughIpa(word);
      const rawCloze = String(args.clozeSentence || '').trim();
      const clozeSentence = rawCloze
        ? rawCloze.includes('{{')
          ? rawCloze
          : rawCloze.replace(new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'), `{{${word}}}`)
        : `Using {{${word}}} naturally elevates technical and everyday fluency.`;
      const deck = String(args.deck || 'MCP Mined Deck').trim() || 'MCP Mined Deck';
      const cefr = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].includes(args.cefr) ? args.cefr : 'B2';
      return withStateLock(dataDir, () => {
        const state = readMcpState(dataDir);
        const duplicate = state.cards.find((c) => String(c.word || '').toLowerCase() === word.toLowerCase());
        if (duplicate) {
          return { added: false, duplicate: true, message: `Card "${word}" already exists in deck "${duplicate.deck}".`, card: duplicate };
        }
        const newCard = {
          id: `mcp-card-${now}-${nextUniqueSuffix()}`,
          word,
          ipa,
          pos: 'vocab',
          meaningVi,
          meaningEn: 'Captured via T-English MCP',
          clozeSentence,
          clozeAnswer: word,
          translationVi: String(args.translationVi || meaningVi),
          wordFamily: [word],
          collocations: [`${word} in context`],
          nuance: 'Thẻ được tạo tự động qua giao thức MCP.',
          mnemonic: String(args.mnemonic || `Gắn "${word}" với ngữ cảnh: ${clozeSentence.replace(/\{\{|\}\}/g, '')}`),
          deck,
          cefr,
          state: 'new',
          stability: 0,
          difficulty: 0,
          elapsedDays: 0,
          scheduledDays: 0,
          reps: 0,
          lapses: 0,
          lastReview: null,
          due: now - 1000,
        };
        const nextState = { ...state, updatedAt: Math.max(now, (state.updatedAt || 0) + 1), cards: [newCard, ...state.cards] };
        atomicWriteJson(join(dataDir, 'mcp-state.json'), nextState);
        enqueueMcpCommand(dataDir, { type: 'add_flashcard', payload: newCard }, now);
        return { added: true, syncedToInbox: true, card: newCard };
      });
    }

    case 'review_flashcard': {
      const rawRating = Number(args.rating);
      if (args.rating === undefined || args.rating === null || args.rating === '' || !Number.isInteger(rawRating) || rawRating < 1 || rawRating > 4) {
        throw new Error('rating must be an integer 1, 2, 3, or 4.');
      }
      const rating = rawRating;
      return withStateLock(dataDir, () => {
        const state = readMcpState(dataDir);
        const target = state.cards.find(
          (c) =>
            (args.cardId && c.id === args.cardId) ||
            (args.word && String(c.word || '').toLowerCase() === String(args.word).trim().toLowerCase())
        );
        if (!target) throw new Error('Flashcard not found in synced T-English state.');
        const updated = scheduleFsrsCard(target, rating, now, state.settings.desiredRetention || 0.9);
        const todayKey = todayIsoDate(now);
        const nextLog = {
          ...(state.stats.dailyActivityLog || {}),
          [todayKey]: Number(state.stats.dailyActivityLog?.[todayKey] || 0) + 1,
        };
        const nextState = {
          ...state,
          updatedAt: Math.max(now, (state.updatedAt || 0) + 1),
          cards: state.cards.map((c) => (c.id === target.id ? updated : c)),
          stats: {
            ...state.stats,
            dailyMinutesDone: Number(state.stats.dailyMinutesDone || 0) + 1,
            immersionMinutes: Number(state.stats.immersionMinutes || 0) + 1,
            xpTotal: Number(state.stats.xpTotal || 0) + (rating >= 3 ? 15 : 5),
            lastActiveDate: todayKey,
            dailyActivityLog: nextLog,
          },
        };
        atomicWriteJson(join(dataDir, 'mcp-state.json'), nextState);
        enqueueMcpCommand(dataDir, { type: 'review_flashcard', payload: { cardId: target.id, rating } }, now);
        return {
          reviewed: true,
          word: updated.word,
          rating,
          newState: updated.state,
          stabilityDays: updated.stability,
          scheduledDays: updated.scheduledDays,
          nextDueIso: new Date(updated.due).toISOString(),
        };
      });
    }

    case 'trigger_vocab_hud': {
      const state = readMcpState(dataDir);
      const card = args.word
        ? state.cards.find((c) => String(c.word || '').toLowerCase() === String(args.word).trim().toLowerCase())
        : state.cards.find((c) => c.state === 'new' || c.due <= now) || state.cards[0];
      enqueueMcpCommand(
        dataDir,
        {
          type: 'trigger_vocab_hud',
          payload: {
            cardId: card?.id || '',
            word: card?.word || args.word || '',
            style: args.style === 'flash' ? 'flash' : 'quiz',
          },
        },
        now
      );
      return {
        queued: true,
        targetWord: card?.word || args.word || 'next-due-card',
        message: 'Queued floating macOS Liquid Glass Vocab HUD command for T-English.app.',
      };
    }

    case 'analyze_english_text': {
      const text = String(args.text || '').trim();
      if (!text) throw new Error('text is required.');
      let corrected = text;
      const issues = [];
      for (const rule of GRAMMAR_CHECKS) {
        rule.re.lastIndex = 0;
        if (rule.re.test(corrected)) {
          rule.re.lastIndex = 0;
          corrected = corrected.replace(rule.re, rule.fix);
          issues.push({ pattern: rule.label, explanationVi: rule.vi });
        }
      }
      const c1Upgrade = corrected
        .replace(/\bvery hard\b/gi, 'particularly demanding')
        .replace(/\bi think\b/gi, 'From my perspective,')
        .replace(/\bproblem\b/gi, 'bottleneck')
        .replace(/\buse\b/gi, 'leverage')
        .replace(/\bhelp\b/gi, 'facilitate');
      const vocab = Array.from(
        new Set(
          corrected
            .replace(/[^a-zA-Z\s]/g, ' ')
            .split(/\s+/)
            .filter((w) => w.length >= 7)
            .map((w) => w.toLowerCase())
        )
      ).slice(0, 6);
      return {
        original: text,
        corrected,
        c1Upgrade,
        score: Math.max(60, 96 - issues.length * 10),
        issues,
        suggestedFlashcardWords: vocab,
      };
    }

    case 'grade_ielts_writing': {
      const essay = String(args.essay || '').trim();
      const minWords = Math.trunc(safeFiniteNumber(args.minWords, 150, 50, 2000));
      const words = essay ? essay.split(/\s+/).filter(Boolean) : [];
      if (words.length === 0) throw new Error('essay cannot be empty.');
      const analysis = executeTool('analyze_english_text', { text: essay }, options);
      const sentences = essay.split(/[.!?]+/).filter((s) => s.trim().length > 2);
      const lower = essay.toLowerCase();
      const cohesiveHits = ['however', 'moreover', 'furthermore', 'consequently', 'although', 'whereas', 'therefore', 'overall'].filter((d) => lower.includes(d)).length;
      const roundHalf = (v) => Math.round(clamp(v, 2.5, 9.0) * 2) / 2;
      const tr = roundHalf(4.5 + Math.min(1, words.length / minWords) * 3.2);
      const cc = roundHalf(5.0 + Math.min(2.2, cohesiveHits * 0.55) + (sentences.length >= 3 ? 0.6 : 0));
      const lr = roundHalf(5.5 + Math.min(2.0, analysis.suggestedFlashcardWords.length * 0.35));
      const gr = roundHalf(6.0 + (/\b(although|whereas|which|while|not only)\b/i.test(essay) ? 1.2 : 0) - analysis.issues.length * 0.5);
      const overallBand = roundHalf((tr + cc + lr + gr) / 4);
      return {
        overallBand,
        criteria: { taskResponse: tr, coherenceCohesion: cc, lexicalResource: lr, grammaticalRange: gr },
        wordCount: words.length,
        sentenceCount: sentences.length,
        cohesiveDevicesFound: cohesiveHits,
        inlineDiffs: analysis.issues,
      };
    }

    case 'lookup_collocations_and_roots': {
      const q = String(args.query || '').trim().toLowerCase();
      if (!q) throw new Error('query is required.');
      const tokens = q.split(/[\s*]+/).filter((t) => t && t !== 'vs');
      const collocations = COLLOCATION_KB.filter((c) => {
        const hay = `${c.pattern} ${c.preferred} ${c.avoid}`.toLowerCase();
        return tokens.some((tok) => hay.includes(tok));
      });
      const roots = ROOTS_KB.filter((r) => {
        const hay = `${r.root} ${r.origin} ${r.words.join(' ')}`.toLowerCase();
        return tokens.some((tok) => hay.includes(tok));
      });
      return { query: args.query, collocations, wordRoots: roots };
    }

    case 'generate_study_plan': {
      const minutes = Math.trunc(safeFiniteNumber(args.minutes, 25, 5, 120));
      const focus = args.focus || 'balanced';
      const dash = executeTool('get_learning_dashboard', {}, options);
      const topWeak = dash.weakestPhonemes.slice(0, 2).map((p) => p.symbol).join(', ') || '/θ/, /ð/';
      const topMistake = dash.unresolvedMistakes[0]?.mistakePattern || 'Nâng cấp collocation C1';
      const blocks = [
        { step: 1, module: 'FSRS & Quiz Sprint', minutes: Math.max(3, Math.round(minutes * 0.25)), goal: `Ôn ${Math.min(12, dash.fsrs.due + dash.fsrs.new)} thẻ FSRS ưu tiên` },
        { step: 2, module: 'Shadowing IPA', minutes: Math.max(3, Math.round(minutes * 0.25)), goal: `Luyện khẩu hình âm yếu ${topWeak} theo Speed Ladder 0.75x → 1.0x` },
        { step: 3, module: focus === 'writing' ? 'Writing Studio' : 'AI Roleplay', minutes: Math.max(4, Math.round(minutes * 0.3)), goal: `Sửa thói quen "${topMistake}" trong ngữ cảnh thực tế` },
        { step: 4, module: 'Engoo Reader', minutes: Math.max(2, minutes - Math.round(minutes * 0.8)), goal: 'Đọc song ngữ 1 bài ngắn và đào 2 câu sang FSRS' },
      ];
      return { totalMinutes: minutes, focus, cefrLevel: dash.cefrLevel, blocks };
    }

    case 'import_reading_article': {
      const title = String(args.title || '').trim();
      const body = String(args.body || '').trim();
      if (!title || !body) throw new Error('Both "title" and "body" are required.');
      const lines = body
        .split(/(?<=[.!?])\s+|\n+/)
        .map((l) => l.trim())
        .filter((l) => l.length > 4);
      if (lines.length === 0) throw new Error('body must contain at least one sentence.');
      const article = {
        id: `mcp-art-${now}-${nextUniqueSuffix()}`,
        kind: 'YouTube Transcript',
        title,
        source: String(args.source || 'Imported via MCP'),
        cefr: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].includes(args.cefr) ? args.cefr : 'B2',
        minutes: Math.max(2, Math.ceil(lines.length / 3)),
        vocabPreview: [],
        sentences: lines.map((line, i) => ({
          id: `mcp-s-${i}`,
          timestamp: `${String(Math.floor((i * 12) / 60)).padStart(2, '0')}:${String((i * 12) % 60).padStart(2, '0')}`,
          en: line,
          vi: 'Bấm vào từng từ để tra Core Lexicon & đào câu sang FSRS v5.',
        })),
        comprehensionQuiz: [],
        discussionQuestions: [`What is the main takeaway from "${title}"?`],
      };
      return withStateLock(dataDir, () => {
        const state = readMcpState(dataDir);
        const nextState = {
          ...state,
          updatedAt: Math.max(now, (state.updatedAt || 0) + 1),
          customArticles: [article, ...state.customArticles].slice(0, 30),
        };
        atomicWriteJson(join(dataDir, 'mcp-state.json'), nextState);
        enqueueMcpCommand(dataDir, { type: 'import_article', payload: article }, now);
        return { imported: true, articleId: article.id, sentenceCount: article.sentences.length };
      });
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export function readResource(uri, options = {}) {
  const dataDir = resolveDataDir(options.dataDir);
  if (uri === 't-english://state/summary') {
    return executeTool('get_learning_dashboard', {}, options);
  }
  if (uri === 't-english://fsrs/due') {
    return executeTool('list_due_cards', { filter: 'due', limit: 25 }, options);
  }
  if (uri === 't-english://phonetics/weak') {
    const state = readMcpState(dataDir);
    return Object.entries(state.stats.phonemeMastery || {})
      .sort((a, b) => a[1] - b[1])
      .slice(0, 10)
      .map(([symbol, score]) => ({ symbol: `/${symbol}/`, score }));
  }
  if (uri === 't-english://memory/ledger') {
    const state = readMcpState(dataDir);
    return state.memoryLedger;
  }
  throw new Error(`Unknown resource URI: ${uri}`);
}

export function getPromptMessages(name, args = {}, options = {}) {
  const dash = executeTool('get_learning_dashboard', {}, options);
  if (name === 'daily_coach_briefing') {
    const mins = Math.trunc(safeFiniteNumber(args.minutes, 25, 5, 120));
    return {
      description: 'Daily English coaching briefing grounded in live T-English metrics.',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Create a motivating ${mins}-minute Vietnamese+English coaching briefing for CEFR ${dash.cefrLevel}. Due cards: ${dash.fsrs.due}, weak phonemes: ${dash.weakestPhonemes.map((p) => p.symbol).join(', ')}, streak: ${dash.streakDays}d.`,
          },
        },
      ],
    };
  }
  if (name === 'roleplay_from_weak_words') {
    const due = executeTool('list_due_cards', { filter: 'due', limit: 5 }, options);
    const words = due.cards.map((c) => c.word).join(', ') || 'resilient, bottleneck, pragmatic';
    return {
      description: 'Interactive roleplay incorporating due FSRS cards.',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Start a realistic English roleplay (${args.topic || 'Tech Leadership & Daily Life'}) where I must naturally use these target words: ${words}. Correct my mistakes gently in Vietnamese after each turn.`,
          },
        },
      ],
    };
  }
  if (name === 'mine_vocab_from_text') {
    return {
      description: 'Mine 5 high-value flashcards from English text.',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Extract the 5 most useful B2–C2 expressions from the text below and call add_flashcard for each with IPA, Vietnamese meaning, and natural cloze sentence:\n\n${args.text || ''}`,
          },
        },
      ],
    };
  }
  throw new Error(`Unknown prompt: ${name}`);
}

/**
 * Handles a single MCP JSON-RPC 2.0 request object and returns a JSON-RPC response (or null for notifications).
 */
export function handleMcpRequest(msg, options = {}) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0') {
    return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' } };
  }

  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
  const id = msg.id;
  const method = msg.method;
  const params = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? msg.params : {};

  // JSON-RPC 2.0 notifications omit "id" and must never receive a response
  if (!hasId) {
    return null;
  }

  if (typeof method !== 'string' || !method) {
    return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 method' } };
  }

  try {
    if (method === 'initialize') {
      const requestedVersion = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      const negotiatedVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
        ? requestedVersion
        : MCP_PROTOCOL_VERSION;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: negotiatedVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: MCP_SERVER_INFO,
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
    }

    if (method === 'tools/call') {
      const toolName = params.name;
      const toolArgs =
        params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? params.arguments
          : {};
      try {
        const result = executeTool(toolName, toolArgs, options);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          },
        };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
          },
        };
      }
    }

    if (method === 'resources/list') {
      return { jsonrpc: '2.0', id, result: { resources: MCP_RESOURCES } };
    }

    if (method === 'resources/templates/list') {
      return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } };
    }

    if (method === 'resources/read') {
      const uri = params.uri;
      const data = readResource(uri, options);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
        },
      };
    }

    if (method === 'prompts/list') {
      return { jsonrpc: '2.0', id, result: { prompts: MCP_PROMPTS } };
    }

    if (method === 'prompts/get') {
      const promptArgs =
        params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? params.arguments
          : {};
      const promptRes = getPromptMessages(params.name, promptArgs, options);
      return { jsonrpc: '2.0', id, result: promptRes };
    }

    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32602, message: err instanceof Error ? err.message : String(err) },
    };
  }
}
