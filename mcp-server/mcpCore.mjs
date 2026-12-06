import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/**
 * T-English MCP Core Engine v5.0 (Zero-dependency Node ESM)
 * Provides 16 learning tools, 6 live resources, and 4 coaching prompts over MCP JSON-RPC 2.0,
 * synced two-way with T-English.app via ~/Library/Application Support/T-English/{mcp-state.json, mcp-inbox/}.
 */

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_SERVER_INFO = {
  name: 't-english-mcp',
  version: '5.0.0',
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

export const GRAMMAR_CHECKS = [
  { re: /\bi am agree\b/gi, fix: 'I agree', label: 'I am agree -> I agree', vi: '"Agree" là động từ thường, không dùng với "am".' },
  { re: /\bdiscuss about\b/gi, fix: 'discuss', label: 'discuss about -> discuss', vi: '"Discuss" không đi kèm giới từ "about".' },
  { re: /\bdepend of\b/gi, fix: 'depend on', label: 'depend of -> depend on', vi: 'Cụm chuẩn là "depend on".' },
  { re: /\bin the other hand\b/gi, fix: 'on the other hand', label: 'in the other hand -> on the other hand', vi: 'Thành ngữ chuẩn là "on the other hand".' },
  { re: /\bmore better\b/gi, fix: 'much better', label: 'more better -> much better', vi: 'Không ghép "more" trước "better".' },
  { re: /\bmore easier\b/gi, fix: 'much easier', label: 'more easier -> much easier', vi: 'Không ghép "more" trước "easier".' },
  { re: /\byesterday i go\b/gi, fix: 'yesterday I went', label: 'yesterday I go -> yesterday I went', vi: 'Có "yesterday" phải chia quá khứ đơn "went".' },
  { re: /\bhave many experience\b/gi, fix: 'have extensive experience', label: 'many experience -> extensive experience', vi: '"Experience" không đếm được, không dùng "many".' },
  { re: /\baccording to me\b/gi, fix: 'from my perspective', label: 'according to me -> from my perspective', vi: 'Dùng "from my perspective" hoặc "in my view".' },
  { re: /\bdespite of\b/gi, fix: 'despite', label: 'despite of -> despite', vi: '"Despite" không đi với "of".' },
  { re: /\bexplain me\b/gi, fix: 'explain to me', label: 'explain me -> explain to me', vi: 'Dùng "explain something to me".' },
  { re: /\binterested about\b/gi, fix: 'interested in', label: 'interested about -> interested in', vi: 'Cụm chuẩn là "interested in".' },
  { re: /\bmarried with\b/gi, fix: 'married to', label: 'married with -> married to', vi: 'Dùng "married to someone".' },
  { re: /\bgo to home\b/gi, fix: 'go home', label: 'go to home -> go home', vi: 'Không dùng giới từ "to" trước "home".' },
  { re: /\bat the morning\b/gi, fix: 'in the morning', label: 'at the morning -> in the morning', vi: 'Buổi trong ngày dùng "in the morning / afternoon / evening".' },
  { re: /\binformations\b/gi, fix: 'information', label: 'informations -> information', vi: '"Information" là danh từ không đếm được.' },
  { re: /\badvices\b/gi, fix: 'advice', label: 'advices -> advice', vi: '"Advice" là danh từ không đếm được.' },
  { re: /\bequipments\b/gi, fix: 'equipment', label: 'equipments -> equipment', vi: '"Equipment" là danh từ không đếm được.' },
  { re: /\bfeedbacks\b/gi, fix: 'feedback', label: 'feedbacks -> feedback', vi: '"Feedback" là danh từ không đếm được.' },
  { re: /\bsuggest to ([a-z]+)\b/gi, fix: (_, v) => `suggest ${v.endsWith('e') && !v.endsWith('ee') ? v.slice(0, -1) : v}ing`, label: 'suggest to V -> suggest V-ing', vi: 'Sau "suggest" dùng V-ing hoặc mệnh đề that.' },
  { re: /\blook forward to (see|hear|meet|work)\b/gi, fix: (_, v) => `look forward to ${v}ing`, label: 'look forward to V -> look forward to V-ing', vi: 'Sau "look forward to" dùng V-ing.' },
  { re: /\bmake a research\b/gi, fix: 'conduct research', label: 'make a research -> conduct research', vi: 'Collocation chuẩn là "conduct research".' },
  { re: /\balthough\b[^.!?]{2,80}\bbut\b/gi, fix: (m) => m.replace(/,?\s*\bbut\b/i, ','), label: 'although ... but -> although ...', vi: 'Không dùng đồng thời "although" và "but".' },
  { re: /\bbecause\b[^.!?]{2,80}\bso\b/gi, fix: (m) => m.replace(/,?\s*\bso\b/i, ','), label: 'because ... so -> because ...', vi: 'Không dùng đồng thời "because" và "so".' },
  { re: /\bi very like\b/gi, fix: 'I really like', label: 'I very like -> I really like', vi: 'Không dùng "very" trước động từ "like".' },
  { re: /\blisten music\b/gi, fix: 'listen to music', label: 'listen music -> listen to music', vi: 'Động từ "listen" cần giới từ "to".' },
  { re: /\bwait (me|you|him|her|us|them)\b/gi, fix: (_, p) => `wait for ${p}`, label: 'wait someone -> wait for someone', vi: 'Cụm chuẩn là "wait for someone".' },
  { re: /\bgraduate university\b/gi, fix: 'graduate from university', label: 'graduate university -> graduate from university', vi: 'Cụm chuẩn là "graduate from university".' },
  { re: /\benjoy to ([a-z]+)\b/gi, fix: (_, v) => `enjoy ${v.endsWith('e') && !v.endsWith('ee') ? v.slice(0, -1) : v}ing`, label: 'enjoy to V -> enjoy V-ing', vi: 'Sau "enjoy" luôn dùng V-ing.' },
  { re: /\bavoid to ([a-z]+)\b/gi, fix: (_, v) => `avoid ${v.endsWith('e') && !v.endsWith('ee') ? v.slice(0, -1) : v}ing`, label: 'avoid to V -> avoid V-ing', vi: 'Sau "avoid" luôn dùng V-ing.' },
  { re: /\bmost of people\b/gi, fix: 'most people', label: 'most of people -> most people', vi: 'Nói chung dùng "most people" (không có "of").' },
  { re: /\bcontact with (me|us|them|the|our)\b/gi, fix: (m) => m.replace(/\bcontact with\b/i, 'contact'), label: 'contact with -> contact', vi: 'Động từ "contact" không cần "with".' },
  { re: /\bemphasize on\b/gi, fix: 'emphasize', label: 'emphasize on -> emphasize', vi: 'Động từ "emphasize" không dùng với "on".' },
  { re: /\bcomprise of\b/gi, fix: 'comprise', label: 'comprise of -> comprise', vi: 'Dùng "comprise" (không "of") hoặc "consist of".' },
  { re: /\breply (me|him|her|us|them)\b/gi, fix: (_, p) => `reply to ${p}`, label: 'reply me -> reply to me', vi: 'Động từ "reply" đi với giới từ "to".' },
  { re: /\bcan able to\b/gi, fix: 'am able to', label: 'can able to -> can / be able to', vi: 'Không ghép đồng thời "can" và "able to".' },
  { re: /\bdid not went\b/gi, fix: 'did not go', label: 'did not went -> did not go', vi: 'Sau "did not" động từ phải ở nguyên mẫu "go".' },
  { re: /\bdoesn't has\b/gi, fix: "doesn't have", label: "doesn't has -> doesn't have", vi: 'Sau "doesn\'t" động từ phải là "have".' },
  { re: /\bborrow me\b/gi, fix: 'lend me', label: 'borrow me -> lend me', vi: 'Cho ai mượn dùng "lend me", không dùng "borrow me".' },
  { re: /\bopen the light\b/gi, fix: 'turn on the light', label: 'open the light -> turn on the light', vi: 'Bật đèn dùng "turn on the light".' },
  { re: /\bvery important\b/gi, fix: 'paramount', label: 'very important -> paramount (C1)', vi: 'Nâng cấp C1: dùng "paramount" hoặc "pivotal".' },
  { re: /\bvery good\b/gi, fix: 'exceptionally compelling', label: 'very good -> exceptionally compelling (C1)', vi: 'Tránh "very good" trong văn học thuật/IELTS.' },
];

const IRREGULAR_IPA_MAP = {
  island: '/ˈaɪ.lənd/',
  queue: '/kjuː/',
  subtle: '/ˈsʌt.əl/',
  debt: '/det/',
  receipt: '/rɪˈsiːt/',
  chaos: '/ˈkeɪ.ɑːs/',
  colonel: '/ˈkɜːr.nəl/',
  genre: '/ˈʒɑːn.rə/',
  gauge: '/ɡeɪdʒ/',
  hierarchy: '/ˈhaɪə.rɑːr.ki/',
  epitome: '/ɪˈpɪt.ə.mi/',
  schedule: '/ˈskedʒ.uːl/',
  architecture: '/ˈɑːr.kɪ.tek.tʃər/',
  resilient: '/rɪˈzɪl.i.ənt/',
  latency: '/ˈleɪ.tən.si/',
  bottleneck: '/ˈbɑː.təl.nek/',
  through: '/θruː/',
  thought: '/θɔːt/',
  pronunciation: '/prəˌnʌn.siˈeɪ.ʃən/',
  language: '/ˈlæŋ.ɡwɪdʒ/',
};

export function isCardQueueEligible(card, now = Date.now()) {
  if (!card) return false;
  if (card.suspended) return false;
  if (typeof card.buriedUntil === 'number' && card.buriedUntil > now) return false;
  return true;
}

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
    writingHistory: {},
    customArticles: [],
    notificationHistory: [],
    reviewHistory: [],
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
      writingHistory: candidate.writingHistory && typeof candidate.writingHistory === 'object' ? candidate.writingHistory : {},
      customArticles: Array.isArray(candidate.customArticles) ? candidate.customArticles : [],
      notificationHistory: Array.isArray(candidate.notificationHistory) ? candidate.notificationHistory : [],
      reviewHistory: Array.isArray(candidate.reviewHistory) ? candidate.reviewHistory : [],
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
  if (IRREGULAR_IPA_MAP[clean]) return IRREGULAR_IPA_MAP[clean];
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

function buildMcpFlashcardObject(raw, now, defaultDeck = 'MCP Mined Deck') {
  const word = String(raw.word || '').trim();
  const meaningVi = String(raw.meaningVi || '').trim();
  const ipa = String(raw.ipa || '').trim() || estimateRoughIpa(word);
  const rawCloze = String(raw.clozeSentence || '').trim();
  const clozeSentence = rawCloze
    ? rawCloze.includes('{{')
      ? rawCloze
      : rawCloze.replace(new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'), `{{${word}}}`)
    : `Using {{${word}}} naturally elevates technical and everyday fluency.`;
  const deck = String(raw.deck || defaultDeck).trim() || defaultDeck;
  const cefr = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].includes(String(raw.cefr || '').toUpperCase())
    ? String(raw.cefr).toUpperCase()
    : 'B2';
  return {
    id: `mcp-card-${now}-${nextUniqueSuffix()}`,
    word,
    ipa,
    pos: String(raw.pos || 'vocab').trim() || 'vocab',
    meaningVi,
    meaningEn: String(raw.meaningEn || 'Captured via T-English MCP'),
    clozeSentence,
    clozeAnswer: word,
    translationVi: String(raw.translationVi || meaningVi),
    wordFamily: [word],
    collocations: [`${word} in context`],
    nuance: 'Thẻ được tạo tự động qua giao thức MCP.',
    mnemonic: String(raw.mnemonic || `Gắn "${word}" với ngữ cảnh: ${clozeSentence.replace(/\{\{|\}\}/g, '')}`),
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
}

function stripHtmlSafelyMcp(raw) {
  return String(raw || '')
    .replace(/<\s*br\s*\/?>/gi, ' ')
    .replace(/<\/?(?:div|p|li|tr)[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function parseSimpleCsvOrTsvForMcp(rawText, defaultDeck = 'MCP Anki Import') {
  const withoutBom = String(rawText || '').replace(/^\uFEFF/, '');
  let explicitSep = null;
  let inHeaderComments = true;
  const bodyLines = [];
  for (const line of withoutBom.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (bodyLines.length > 0) bodyLines.push('');
      continue;
    }
    if (inHeaderComments && trimmed.startsWith('#')) {
      const m = trimmed.match(/^#separator\s*:\s*(.+)$/i);
      if (m) explicitSep = m[1].trim().toLowerCase();
      continue;
    }
    inHeaderComments = false;
    bodyLines.push(line);
  }
  if (bodyLines.length === 0) return [];
  const text = bodyLines.join('\n');

  const firstSample = bodyLines.filter((l) => l.trim()).slice(0, 5).join('\n');
  let delim = '\t';
  if (explicitSep === 'comma' || explicitSep === ',') delim = ',';
  else if (explicitSep === 'tab' || explicitSep === '\t') delim = '\t';
  else if (explicitSep === 'semicolon' || explicitSep === ';') delim = ';';
  else {
    const tabScore = (firstSample.match(/\t/g) || []).length;
    const commaScore = (firstSample.match(/,/g) || []).length;
    const semiScore = (firstSample.match(/;/g) || []).length;
    if (tabScore >= commaScore && tabScore > 0) delim = '\t';
    else if (commaScore >= semiScore && commaScore > 0) delim = ',';
    else if (semiScore > 0) delim = ';';
  }

  // RFC-4180 full-text state machine supporting multiline quoted cells
  const rows = [];
  let row = [];
  let field = '';
  let inQ = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQ = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === delim) {
      row.push(stripHtmlSafelyMcp(field));
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(stripHtmlSafelyMcp(field));
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(stripHtmlSafelyMcp(field));
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(stripHtmlSafelyMcp(field));
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  if (rows.length === 0) return [];

  const headerLower = rows[0].map((c) => c.toLowerCase());
  const isNamedHeader =
    ['word', 'front', 'term', 'english', 'expression'].includes(headerLower[0]) &&
    headerLower.length >= 2 &&
    ['meaning', 'meaning_vi', 'back', 'definition', 'ipa', 'cloze', 'translation'].some((k) =>
      headerLower.slice(1).some((h) => h.includes(k))
    );
  const dataRows = isNamedHeader ? rows.slice(1) : rows;
  const colIndex = (...names) => {
    if (!isNamedHeader) return -1;
    for (const n of names) {
      const idx = headerLower.indexOf(n);
      if (idx >= 0) return idx;
    }
    return -1;
  };
  const iWord = Math.max(0, colIndex('word', 'front', 'term', 'english', 'expression'));
  const iIpa = colIndex('ipa');
  const iPos = colIndex('pos');
  const iMeaningVi = colIndex('meaning_vi', 'meaning', 'back', 'vietnamese', 'translation');
  const iMeaningEn = colIndex('meaning_en', 'definition');
  const iCloze = colIndex('cloze', 'clozesentence', 'example', 'sentence');
  const iMnemonic = colIndex('mnemonic', 'note');
  const iDeck = colIndex('deck');
  const iCefr = colIndex('cefr', 'level');

  return dataRows
    .filter((cols) => cols[iWord] && cols[iWord].length <= 100)
    .slice(0, 50)
    .map((cols) => {
      const word = cols[iWord];
      if (isNamedHeader) {
        return {
          word,
          ipa: iIpa >= 0 ? cols[iIpa] || '' : '',
          pos: iPos >= 0 ? cols[iPos] || 'vocab' : 'vocab',
          meaningVi: (iMeaningVi >= 0 ? cols[iMeaningVi] : cols[1]) || `Từ nhập MCP (${word})`,
          meaningEn: iMeaningEn >= 0 ? cols[iMeaningEn] || '' : '',
          clozeSentence: (iCloze >= 0 ? cols[iCloze] : '') || '',
          mnemonic: iMnemonic >= 0 ? cols[iMnemonic] || '' : '',
          deck: (iDeck >= 0 ? cols[iDeck] : '') || defaultDeck,
          cefr: (iCefr >= 0 ? cols[iCefr] : '') || 'B2',
        };
      }
      return {
        word,
        meaningVi: cols[1] || `Từ nhập MCP (${word})`,
        clozeSentence: cols[2] || '',
        deck: defaultDeck,
        cefr: 'B2',
      };
    });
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
  {
    name: 'batch_add_flashcards',
    description: 'Batch-add up to 50 flashcards from a JSON array or Anki CSV/TSV string under a single atomic state lock, syncing immediately to T-English.app.',
    inputSchema: {
      type: 'object',
      properties: {
        cards: {
          type: 'array',
          maxItems: 50,
          items: {
            type: 'object',
            required: ['word', 'meaningVi'],
            properties: {
              word: { type: 'string' },
              meaningVi: { type: 'string' },
              ipa: { type: 'string' },
              clozeSentence: { type: 'string' },
              deck: { type: 'string' },
              cefr: { type: 'string', enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] },
            },
          },
        },
        csvText: { type: 'string', description: 'Optional Anki TSV or T-English CSV text (max 50 cards)' },
        defaultDeck: { type: 'string', default: 'MCP Batch Deck' },
      },
    },
  },
  {
    name: 'get_retention_analytics',
    description: 'Compute FSRS v5 True Retention analytics (Young <21d vs Mature >=21d, desired retention delta, Hard-vs-Again calibration, 30-day due forecast, leeches, and suspended count).',
    inputSchema: {
      type: 'object',
      properties: {
        windowDays: { type: 'number', minimum: 1, maximum: 365, default: 30 },
      },
    },
  },
  {
    name: 'analyze_speaking_transcript',
    description: 'Run 5-pillar spoken prosody analysis (WPM, pace band, filler-word rate, pause ratio, Vietnamese ending-consonant drop audit, collocations, 40 grammar rules, and 4-band IELTS Speaking estimate).',
    inputSchema: {
      type: 'object',
      required: ['transcript'],
      properties: {
        transcript: { type: 'string', description: 'Spoken English transcript' },
        durationSec: { type: 'number', minimum: 1, maximum: 3600 },
        targetText: { type: 'string', description: 'Optional reference sentence for ending-consonant alignment' },
        pauseRatio: { type: 'number', minimum: 0, maximum: 1 },
      },
    },
  },
  {
    name: 'get_known_words_stats',
    description: 'Return LingQ-style Known/Learning/New word counts and CEFR vocabulary distribution across tracked words and mastered FSRS cards.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'manage_memory_ledger',
    description: 'List, add, or resolve recurring mistake items in the AI Long-Term Memory Ledger (synced two-way via mcp-inbox).',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'resolve'] },
        id: { type: 'string', description: 'Ledger item ID (for resolve)' },
        mistakePattern: { type: 'string', description: 'Pattern like "discuss about -> discuss" (for add)' },
        targetVocab: { type: 'string', description: 'Target vocabulary word (for add)' },
        userGoal: { type: 'string', description: 'Learning goal (for add)' },
      },
    },
  },
  {
    name: 'suspend_or_bury_card',
    description: 'Suspend, unsuspend, bury (for 24h), or unbury an FSRS flashcard by cardId or word (synced two-way via mcp-inbox).',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['suspend', 'unsuspend', 'bury', 'unbury'] },
        cardId: { type: 'string' },
        word: { type: 'string' },
        buryHours: { type: 'number', minimum: 1, maximum: 168, default: 24 },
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
  {
    uri: 't-english://fsrs/leeches',
    name: 'FSRS Leech Cards (High-Lapse Words)',
    description: 'Flashcards with >= 6 lapses needing fresh mnemonics, clozes, or suspension.',
    mimeType: 'application/json',
  },
  {
    uri: 't-english://writing/history',
    name: 'IELTS Writing Revision & Band History',
    description: 'Historical writing drafts, revision band deltas, and band progression.',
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
  {
    name: 'speaking_prosody_coach',
    description: 'Analyze a spoken English transcript for WPM pacing, filler words, ending-consonant drops, and IELTS 4-band coaching.',
    arguments: [
      { name: 'transcript', description: 'Spoken English transcript to evaluate', required: true },
      { name: 'durationSec', description: 'Recording duration in seconds', required: false },
    ],
  },
];

export function executeTool(name, args = {}, options = {}) {
  const dataDir = resolveDataDir(options.dataDir);
  const now = options.now ?? Date.now();

  switch (name) {
    case 'get_learning_dashboard': {
      const state = readMcpState(dataDir);
      const eligible = state.cards.filter((c) => isCardQueueEligible(c, now));
      const dueCount = eligible.filter((c) => c.state !== 'new' && c.due <= now).length;
      const newCount = eligible.filter((c) => c.state === 'new').length;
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
        fsrs: {
          total: state.cards.length,
          due: dueCount,
          new: newCount,
          mastered: masteredCount,
          suspended: state.cards.filter((c) => Boolean(c.suspended)).length,
          leeches: state.cards.filter((c) => Number(c.lapses || 0) >= 6).length,
        },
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
      let pool = filter === 'all' ? state.cards : state.cards.filter((c) => isCardQueueEligible(c, now));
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
        const reviewEntry = {
          id: `rev-${now}-${nextUniqueSuffix()}`,
          cardId: target.id,
          rating,
          reviewedAt: now,
          stabilityBefore: Number(target.stability || 0),
          stateBefore: target.state || 'new',
        };
        const nextState = {
          ...state,
          updatedAt: Math.max(now, (state.updatedAt || 0) + 1),
          cards: state.cards.map((c) => (c.id === target.id ? updated : c)),
          reviewHistory: [...(state.reviewHistory || []), reviewEntry].slice(-1000),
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
      const eligible = state.cards.filter((c) => isCardQueueEligible(c, now));
      const card = args.word
        ? state.cards.find((c) => String(c.word || '').toLowerCase() === String(args.word).trim().toLowerCase())
        : eligible.find((c) => c.state === 'new' || c.due <= now) || eligible[0];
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
        .replace(/\bvery important\b/gi, 'paramount')
        .replace(/\bvery good\b/gi, 'exceptionally compelling')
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

    case 'batch_add_flashcards': {
      const defaultDeck = String(args.defaultDeck || 'MCP Batch Deck').trim() || 'MCP Batch Deck';
      const incomingRaw = Array.isArray(args.cards)
        ? args.cards.slice(0, 50)
        : typeof args.csvText === 'string' && args.csvText.trim()
          ? parseSimpleCsvOrTsvForMcp(args.csvText, defaultDeck)
          : [];
      if (incomingRaw.length === 0) {
        throw new Error('Provide non-empty "cards" array (max 50) or "csvText".');
      }
      return withStateLock(dataDir, () => {
        const state = readMcpState(dataDir);
        const existingWords = new Set(state.cards.map((c) => String(c.word || '').toLowerCase()));
        const freshCards = [];
        let skipped = 0;
        for (const item of incomingRaw) {
          const w = String(item?.word || '').trim();
          const m = String(item?.meaningVi || '').trim();
          if (!w || !m || existingWords.has(w.toLowerCase())) {
            skipped += 1;
            continue;
          }
          existingWords.add(w.toLowerCase());
          freshCards.push(buildMcpFlashcardObject({ ...item, word: w, meaningVi: m }, now, defaultDeck));
        }
        if (freshCards.length > 0) {
          const nextState = {
            ...state,
            updatedAt: Math.max(now, (state.updatedAt || 0) + 1),
            cards: [...freshCards, ...state.cards],
          };
          atomicWriteJson(join(dataDir, 'mcp-state.json'), nextState);
          enqueueMcpCommand(dataDir, { type: 'batch_add_flashcards', payload: { cards: freshCards } }, now);
        }
        return {
          addedCount: freshCards.length,
          skippedCount: skipped,
          syncedToInbox: freshCards.length > 0,
          cards: freshCards.map((c) => ({ id: c.id, word: c.word, ipa: c.ipa, deck: c.deck })),
        };
      });
    }

    case 'get_retention_analytics': {
      const state = readMcpState(dataDir);
      const windowDays = Math.trunc(safeFiniteNumber(args.windowDays, 30, 1, 365));
      const cutoff = now - windowDays * MS_PER_DAY;
      const history = Array.isArray(state.reviewHistory) ? state.reviewHistory : [];
      const recent = history.filter((h) => h.reviewedAt >= cutoff && h.reviewedAt <= now);
      const reviewEntries = recent.filter((h) => h.stateBefore === 'review');
      const young = reviewEntries.filter((h) => Number(h.stabilityBefore || 0) < 21);
      const mature = reviewEntries.filter((h) => Number(h.stabilityBefore || 0) >= 21);
      const pct = (arr) => (arr.length ? Math.round((arr.filter((e) => e.rating >= 2).length / arr.length) * 1000) / 10 : null);
      const desiredPct = Math.round(clamp(Number(state.settings?.desiredRetention || 0.9), 0.7, 0.99) * 1000) / 10;
      const overallPct = pct(reviewEntries);
      const hardCount = recent.filter((h) => h.rating === 2).length;
      const hardRatioPct = recent.length ? Math.round((hardCount / recent.length) * 1000) / 10 : 0;

      const eligible = state.cards.filter((c) => isCardQueueEligible(c, now));
      const dueIn30Days = eligible.filter((c) => c.state === 'new' || c.due <= now + 30 * MS_PER_DAY).length;
      const leeches = state.cards
        .filter((c) => Number(c.lapses || 0) >= 6)
        .sort((a, b) => Number(b.lapses || 0) - Number(a.lapses || 0))
        .map((c) => ({ id: c.id, word: c.word, lapses: c.lapses, deck: c.deck, suspended: Boolean(c.suspended) }));

      return {
        windowDays,
        desiredRetentionPct: desiredPct,
        overallRetentionPct: overallPct,
        youngRetentionPct: pct(young),
        matureRetentionPct: pct(mature),
        deltaPct: overallPct !== null ? Math.round((overallPct - desiredPct) * 10) / 10 : null,
        totalReviewsInWindow: recent.length,
        reviewStageSamples: reviewEntries.length,
        hardRatioPct,
        hardNotAgainWarning: recent.length >= 4 && hardRatioPct >= 25,
        dueIn30Days,
        leechCount: leeches.length,
        leeches: leeches.slice(0, 10),
        suspendedCount: state.cards.filter((c) => Boolean(c.suspended)).length,
        buriedCount: state.cards.filter((c) => typeof c.buriedUntil === 'number' && c.buriedUntil > now).length,
      };
    }

    case 'analyze_speaking_transcript': {
      const transcript = String(args.transcript || '').trim();
      if (!transcript) throw new Error('transcript is required.');
      const words = transcript.split(/\s+/).map((w) => w.replace(/[^a-zA-Z'-]/g, '')).filter(Boolean);
      const durationSec = safeFiniteNumber(args.durationSec, Math.max(5, Math.round(words.length / 2.2)), 1, 3600);
      if (words.length === 0) {
        return {
          wordCount: 0,
          durationSec,
          wpm: 0,
          paceBand: 'slow',
          fillers: [],
          fillerCount: 0,
          fillerRatePerMin: 0,
          pauseRatioPct: 100,
          droppedEndings: [],
          naturalnessHits: [],
          grammarIssues: [],
          ieltsSpeaking: { fluency: 0, pronunciation: 0, lexical: 0, grammar: 0, overall: 0 },
        };
      }
      const wpm = Math.round((words.length / durationSec) * 60);
      const paceBand = wpm < 110 ? 'slow' : wpm <= 165 ? 'optimal' : 'fast';

      const fillerDefs = [
        { label: 'um', re: /\b(?:um+|umm+)\b/gi },
        { label: 'uh', re: /\b(?:uh+|uhh+)\b/gi },
        { label: 'er', re: /\b(?:er+|erm+)\b/gi },
        { label: 'you know', re: /\byou know\b/gi },
        { label: 'actually', re: /\bactually\b/gi },
        { label: 'basically', re: /\bbasically\b/gi },
        { label: 'sort of', re: /\bsort of\b/gi },
        { label: 'kind of', re: /\bkind of\b/gi },
        { label: 'like', re: /(?:^|,\s*|\s)like(?=,|\s+(?:i|we|they|he|she|it|the|a|um|uh|you))/gi },
      ];
      const fillers = [];
      let fillerCount = 0;
      for (const fd of fillerDefs) {
        fd.re.lastIndex = 0;
        const m = transcript.match(fd.re);
        if (m && m.length > 0) {
          fillers.push({ filler: fd.label, count: m.length });
          fillerCount += m.length;
        }
      }
      const fillerRatePerMin = Math.round((fillerCount / Math.max(durationSec / 60, 0.1)) * 10) / 10;
      const pauseRatioPct =
        args.pauseRatio !== undefined
          ? Math.round(clamp(Number(args.pauseRatio), 0, 1) * 100)
          : Math.round(Math.min(0.65, 0.12 + fillerCount * 0.04 + (wpm < 95 ? 0.12 : 0)) * 100);

      const spokenLower = words.map((w) => w.toLowerCase());
      const droppedEndings = [];
      if (typeof args.targetText === 'string' && args.targetText.trim()) {
        const targetToks = args.targetText.split(/\s+/).map((w) => w.replace(/[^a-zA-Z']/g, '')).filter(Boolean);
        targetToks.forEach((rawT, idx) => {
          const t = rawT.toLowerCase();
          const m = t.match(/(ed|s|z|t|d|k|p)$/);
          if (!m || t.length < 3) return;
          const end = m[1];
          const win = spokenLower.slice(Math.max(0, idx - 2), idx + 3);
          if (win.includes(t)) return;
          const stem = t.slice(0, -end.length);
          if (win.includes(stem)) {
            droppedEndings.push({ target: rawT, spoken: stem, missingEnding: `-${end}` });
          }
        });
      }

      const grammar = executeTool('analyze_english_text', { text: transcript }, options);
      const lower = transcript.toLowerCase();
      const naturalnessHits = COLLOCATION_KB.map((c) => c.preferred.replace(/\[.*?\]/g, '').trim())
        .filter((pref) => pref.length >= 6 && lower.includes(pref.toLowerCase()));
      const roundHalf = (v) => Math.round(clamp(v, 4.0, 9.0) * 2) / 2;
      const fluency = roundHalf(5.4 + (paceBand === 'optimal' ? 1.5 : 0.6) - Math.min(1.5, fillerRatePerMin * 0.18));
      const pronunciation = roundHalf(6.5 - droppedEndings.length * 0.55);
      const lexical = roundHalf(5.6 + Math.min(2.0, naturalnessHits.length * 0.6 + grammar.suggestedFlashcardWords.length * 0.25));
      const grammarBand = roundHalf(6.2 + (/\b(although|whereas|while|which|because)\b/i.test(transcript) ? 1.0 : 0) - grammar.issues.length * 0.6);

      return {
        wordCount: words.length,
        durationSec,
        wpm,
        paceBand,
        fillers,
        fillerCount,
        fillerRatePerMin,
        pauseRatioPct,
        droppedEndings,
        naturalnessHits,
        grammarIssues: grammar.issues,
        ieltsSpeaking: {
          fluency,
          pronunciation,
          lexical,
          grammar: grammarBand,
          overall: roundHalf((fluency + pronunciation + lexical + grammarBand) / 4),
        },
      };
    }

    case 'get_known_words_stats': {
      const state = readMcpState(dataDir);
      const fam = state.stats?.wordFamiliarity || {};
      const knownSet = new Set();
      const learningSet = new Set();
      const newSet = new Set();

      for (const [w, lv] of Object.entries(fam)) {
        const clean = String(w).toLowerCase().trim();
        if (!clean) continue;
        if (Number(lv) >= 4) knownSet.add(clean);
        else if (Number(lv) >= 2) learningSet.add(clean);
        else newSet.add(clean);
      }
      for (const c of state.cards) {
        const clean = String(c.word || '').toLowerCase().trim();
        if (!clean) continue;
        if (c.state === 'review' && Number(c.stability || 0) >= 7) {
          knownSet.add(clean);
          learningSet.delete(clean);
          newSet.delete(clean);
        }
      }
      const cefrDistribution = { A1: 0, A2: 0, B1: 0, B2: 0, C1: 0, C2: 0 };
      for (const c of state.cards) {
        if (cefrDistribution[c.cefr] !== undefined) cefrDistribution[c.cefr] += 1;
      }
      const nextMilestone = knownSet.size < 100 ? 100 : knownSet.size < 500 ? 500 : knownSet.size < 1000 ? 1000 : knownSet.size < 3000 ? 3000 : 5000;
      return {
        knownCount: knownSet.size,
        learningCount: learningSet.size,
        newCount: newSet.size,
        totalTracked: knownSet.size + learningSet.size + newSet.size,
        nextMilestone,
        cefrDistribution,
      };
    }

    case 'manage_memory_ledger': {
      const action = String(args.action || '').trim();
      if (!['list', 'add', 'resolve'].includes(action)) {
        throw new Error('action must be "list", "add", or "resolve".');
      }
      if (action === 'list') {
        const state = readMcpState(dataDir);
        return {
          total: state.memoryLedger.length,
          unresolvedCount: state.memoryLedger.filter((m) => !m.resolved).length,
          items: state.memoryLedger,
        };
      }
      return withStateLock(dataDir, () => {
        const state = readMcpState(dataDir);
        if (action === 'add') {
          const mistakePattern = String(args.mistakePattern || '').trim();
          const targetVocab = String(args.targetVocab || '').trim();
          if (!mistakePattern) throw new Error('mistakePattern is required for action="add".');
          const item = {
            id: `mem-${now}-${nextUniqueSuffix()}`,
            mistakePattern,
            targetVocab: targetVocab || mistakePattern.split('->').pop().trim(),
            userGoal: String(args.userGoal || 'Cải thiện chính xác ngữ pháp & diễn đạt').trim(),
            lastPracticedAt: now,
            resolved: false,
          };
          const nextState = {
            ...state,
            updatedAt: Math.max(now, (state.updatedAt || 0) + 1),
            memoryLedger: [item, ...state.memoryLedger],
          };
          atomicWriteJson(join(dataDir, 'mcp-state.json'), nextState);
          enqueueMcpCommand(dataDir, { type: 'manage_memory_ledger', payload: { action: 'add', item } }, now);
          return { ok: true, action: 'add', item, syncedToInbox: true };
        }
        const id = String(args.id || '').trim();
        if (!id) throw new Error('id is required for action="resolve".');
        const found = state.memoryLedger.find((m) => m.id === id);
        if (!found) throw new Error(`Memory ledger item "${id}" not found.`);
        const nextLedger = state.memoryLedger.map((m) =>
          m.id === id ? { ...m, resolved: true, lastPracticedAt: now } : m
        );
        const nextState = {
          ...state,
          updatedAt: Math.max(now, (state.updatedAt || 0) + 1),
          memoryLedger: nextLedger,
        };
        atomicWriteJson(join(dataDir, 'mcp-state.json'), nextState);
        enqueueMcpCommand(dataDir, { type: 'manage_memory_ledger', payload: { action: 'resolve', id } }, now);
        return { ok: true, action: 'resolve', id, syncedToInbox: true };
      });
    }

    case 'suspend_or_bury_card': {
      const action = String(args.action || '').trim();
      if (!['suspend', 'unsuspend', 'bury', 'unbury'].includes(action)) {
        throw new Error('action must be "suspend", "unsuspend", "bury", or "unbury".');
      }
      const buryHours = safeFiniteNumber(args.buryHours, 24, 1, 168);
      return withStateLock(dataDir, () => {
        const state = readMcpState(dataDir);
        const target = state.cards.find(
          (c) =>
            (args.cardId && c.id === args.cardId) ||
            (args.word && String(c.word || '').toLowerCase() === String(args.word).trim().toLowerCase())
        );
        if (!target) throw new Error('Flashcard not found in synced T-English state.');
        const buriedUntil = action === 'bury' ? now + buryHours * 3_600_000 : undefined;
        const updatedCard = {
          ...target,
          suspended: action === 'suspend' ? true : action === 'unsuspend' ? false : target.suspended,
          buriedUntil: action === 'bury' ? buriedUntil : action === 'unbury' ? undefined : target.buriedUntil,
        };
        const nextState = {
          ...state,
          updatedAt: Math.max(now, (state.updatedAt || 0) + 1),
          cards: state.cards.map((c) => (c.id === target.id ? updatedCard : c)),
        };
        atomicWriteJson(join(dataDir, 'mcp-state.json'), nextState);
        enqueueMcpCommand(
          dataDir,
          { type: 'suspend_or_bury_card', payload: { cardId: target.id, action, buriedUntil } },
          now
        );
        return {
          ok: true,
          cardId: target.id,
          word: target.word,
          action,
          suspended: Boolean(updatedCard.suspended),
          buriedUntil: updatedCard.buriedUntil ?? null,
          syncedToInbox: true,
        };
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
  if (uri === 't-english://fsrs/leeches') {
    const state = readMcpState(dataDir);
    return state.cards
      .filter((c) => Number(c.lapses || 0) >= 6)
      .sort((a, b) => Number(b.lapses || 0) - Number(a.lapses || 0))
      .map((c) => ({
        id: c.id,
        word: c.word,
        ipa: c.ipa,
        meaningVi: c.meaningVi,
        lapses: c.lapses,
        deck: c.deck,
        suspended: Boolean(c.suspended),
      }));
  }
  if (uri === 't-english://writing/history') {
    const state = readMcpState(dataDir);
    return {
      bandHistory: Array.isArray(state.stats?.writingBandHistory) ? state.stats.writingBandHistory : [],
      revisionsByPrompt: state.writingHistory || {},
    };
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
  if (name === 'speaking_prosody_coach') {
    const transcript = String(args.transcript || '').trim();
    const dur = args.durationSec ? ` (${args.durationSec}s)` : '';
    return {
      description: 'Coach speaking prosody across WPM, fillers, pauses, ending consonants, and IELTS 4 bands.',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Analyze this English speaking transcript${dur} using analyze_speaking_transcript, then coach me in Vietnamese on WPM pacing, filler reduction, dropped ending consonants (-s/-ed/-t/-d), and give a Band 8.0 native rephrase:\n\n${transcript}`,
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
