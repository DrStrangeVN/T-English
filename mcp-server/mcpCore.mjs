import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/**
 * T-English MCP Core Engine v6.0 (Zero-dependency Node ESM)
 * Provides 23 learning tools (with MCP annotations), 6 live resources, and 4 coaching prompts over MCP JSON-RPC 2.0,
 * synced two-way with T-English.app via ~/Library/Application Support/T-English/{mcp-state.json, mcp-inbox/}.
 */

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_SERVER_INFO = {
  name: 't-english-mcp',
  version: '6.0.0',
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

function computeRealStreakDays(dailyActivityLog, now = Date.now()) {
  if (!dailyActivityLog || typeof dailyActivityLog !== 'object') return 0;
  const base = new Date(now);
  base.setHours(12, 0, 0, 0);
  const keyAtOffset = (daysBack) => {
    const d = new Date(base);
    d.setDate(d.getDate() - daysBack);
    return todayIsoDate(d.getTime());
  };
  let offset = (dailyActivityLog[keyAtOffset(0)] || 0) > 0 ? 0 : 1;
  let streak = 0;
  while (offset < 3650 && (dailyActivityLog[keyAtOffset(offset)] || 0) > 0) {
    streak += 1;
    offset += 1;
  }
  return streak;
}

function csvEscapeCell(val) {
  return `"${String(val ?? '').replace(/"/g, '""')}"`;
}

function ensureClozeSentenceMcp(word, rawCloze) {
  const cleanWord = String(word || '').trim();
  const trimmed = String(rawCloze || '').trim();
  if (!trimmed) {
    return `Using {{${cleanWord}}} naturally elevates technical and everyday fluency.`;
  }
  if (trimmed.includes('{{') && trimmed.includes('}}')) return trimmed;
  const re = new RegExp(`\\b${cleanWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  return re.test(trimmed) ? trimmed.replace(re, `{{${cleanWord}}}`) : `${trimmed} ({{${cleanWord}}})`;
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
  { pattern: 'mitigate * risk', preferred: 'mitigate the risk / mitigate potential risks', freq: 89, avoid: 'reduce down risk', vi: 'Đi sau "mitigate" và trước "risk" phổ biến nhất là "the" hoặc tính từ "potential / systemic / operational".' },
  { pattern: 'depend on vs depend of', preferred: 'depend on / depend upon', freq: 99, avoid: 'depend of', vi: 'Trong tiếng Anh chuẩn, "depend" LUÔN đi với giới từ "on" hoặc "upon", tuyệt đối không dùng "depend of".' },
  { pattern: 'discuss vs discuss about', preferred: 'discuss [something] / hold a discussion about', freq: 97, avoid: 'discuss about', vi: 'Động từ "discuss" là ngoại động từ, không thêm "about" theo sau.' },
  { pattern: 'strike a * balance', preferred: 'strike a delicate / pragmatic / careful balance', freq: 92, avoid: 'make a balance', vi: 'Cụm C1 cực ăn điểm trong IELTS Writing & System Design: "strike a delicate/pragmatic balance between A and B".' },
  { pattern: 'at scale vs in scale', preferred: 'at scale / on a large scale', freq: 95, avoid: 'in scale', vi: 'Khi nói "vận hành ở quy mô lớn", người bản xứ luôn dùng "operate at scale" hoặc "on a global scale".' },
  { pattern: 'play a * role', preferred: 'play a pivotal / paramount / instrumental role', freq: 94, avoid: 'play an important role', vi: 'Nâng cấp từ B1 lên C1: "play a pivotal / instrumental / decisive role in...".' },
  { pattern: 'on the other hand vs in the other hand', preferred: 'on the other hand', freq: 99, avoid: 'in the other hand', vi: 'Thành ngữ chuyển ý đối lập luôn dùng giới từ "on".' },
  { pattern: 'comprise vs compose', preferred: 'comprise [parts] / be composed of [parts]', freq: 91, avoid: 'be comprised of', vi: 'Tổng thể "comprises" các phần (không dùng "of"), hoặc dùng bị động "is composed of".' },
  { pattern: 'at * expense', preferred: 'at the expense of [something]', freq: 96, avoid: 'in the expense of', vi: 'Diễn tả sự đánh đổi "đạt được A nhưng hy sinh B".' },
  { pattern: 'take * into account', preferred: 'take [something] into account / take into consideration', freq: 95, avoid: 'take in account', vi: 'Cụm C1 hữu ích khi phân tích đánh đổi: "cân nhắc đến yếu tố X".' },
  { pattern: 'pose a * threat', preferred: 'pose a serious / existential / direct threat to', freq: 93, avoid: 'make a threat to', vi: 'Trong IELTS Writing & báo chí, "threat" đi chuẩn nhất với động từ "pose".' },
  { pattern: 'shed * light on', preferred: 'shed new / fresh light on [a topic]', freq: 94, avoid: 'give light on', vi: 'Làm sáng tỏ một vấn đề phức tạp (thay cho "explain clearly").' },
  { pattern: 'in terms of vs in term of', preferred: 'in terms of [criteria]', freq: 99, avoid: 'in term of', vi: 'Luôn dùng số nhiều "terms": "In terms of latency and battery life...".' },
  { pattern: 'look forward to *', preferred: 'look forward to + V-ing / Noun', freq: 98, avoid: 'look forward to + V-inf', vi: '"To" ở đây là giới từ nên theo sau bằng V-ing: "I look forward to hearing from you."' },
  { pattern: 'bridge the * gap', preferred: 'bridge the gap / narrow the widening gap', freq: 96, avoid: 'connect the gap', vi: 'Thu hẹp khoảng cách giữa lý thuyết và thực hành hoặc giữa hai nhóm đối tượng.' },
  { pattern: 'raise * awareness', preferred: 'raise public awareness of / heighten awareness about', freq: 94, avoid: 'increase awareness', vi: 'Collocation ăn điểm Band 8.0: "raise awareness of + [issue]".' },
  { pattern: 'effect on vs affect on', preferred: 'have a profound effect on / affect [something] directly', freq: 99, avoid: 'affect on', vi: '"Affect" là động từ đi thẳng với tân ngữ (không "on"); "Effect" là danh từ đi với "on".' },
  { pattern: 'outweigh * drawbacks', preferred: 'far outweigh the drawbacks / outweigh the potential risks', freq: 95, avoid: 'more heavy than drawbacks', vi: 'Cụm đinh cho IELTS Advantage/Disadvantage: lợi ích vượt xa nhược điểm.' },
  { pattern: 'conducive to *', preferred: 'conducive to deep focus / conducive to learning', freq: 97, avoid: 'conducive for', vi: 'Tính từ "conducive" luôn đi với giới từ "to" + Danh từ / V-ing.' },
  { pattern: 'address * root cause', preferred: 'address the root cause / tackle the underlying cause', freq: 93, avoid: 'solve root cause', vi: 'Giải quyết tận gốc vấn đề thay vì chỉ xử lý triệu chứng bề mặt.' },
];

const ROOTS_KB = [
  { root: 'spect / spec', origin: 'Latin (to look, see, observe)', words: ['perspective', 'retrospect', 'circumspect', 'introspection', 'conspicuous', 'speculate'] },
  { root: 'struct', origin: 'Latin (to build or assemble)', words: ['infrastructure', 'obstruct', 'constructive', 'restructure', 'instruct', 'deconstruct'] },
  { root: 'mit / miss', origin: 'Latin (to send or let go)', words: ['mitigate', 'intermittent', 'transmit', 'omit', 'remit', 'emissary', 'premise'] },
  { root: 'tract', origin: 'Latin (to pull, drag, draw)', words: ['intractable', 'protracted', 'extract', 'retract', 'detract', 'abstract'] },
  { root: 'duct / duc', origin: 'Latin (to lead or guide)', words: ['conducive', 'deduce', 'induce', 'abduct', 'productive', 'viaduct'] },
  { root: 'scrib / script', origin: 'Latin (to write or record)', words: ['transcribe', 'prescribe', 'proscribe', 'circumscribe', 'ascribe', 'manuscript'] },
  { root: 'port', origin: 'Latin (to carry or bear)', words: ['comport', 'purport', 'deportment', 'portfolio', 'transportable', 'opportune'] },
  { root: 'dict / dic', origin: 'Latin (to say, speak, declare)', words: ['contradict', 'verdict', 'indict', 'edict', 'predictable', 'diction'] },
  { root: 'ject', origin: 'Latin (to throw or cast)', words: ['conjecture', 'trajectory', 'interject', 'dejected', 'abject', 'objective'] },
  { root: 'vers / vert', origin: 'Latin (to turn or change direction)', words: ['versatile', 'converge', 'diverge', 'inadvertent', 'subvert', 'aversion'] },
  { root: 'ced / ceed / cess', origin: 'Latin (to go, move, yield)', words: ['unprecedented', 'concede', 'recede', 'incessant', 'exceed', 'predecessor'] },
  { root: 'pel / puls', origin: 'Latin (to drive, push, force)', words: ['compelling', 'propel', 'dispel', 'impulsive', 'repel', 'expulsion'] },
];

const MCP_DICTIONARY_KB = [
  { word: 'resilient', ipa: '/rɪˈzɪl.i.ənt/', pos: 'adj', cefr: 'C1', meaningVi: 'kiên cường, phục hồi nhanh sau sự cố', collocation: 'resilient architecture' },
  { word: 'mitigate', ipa: '/ˈmɪt.ɪ.ɡeɪt/', pos: 'verb', cefr: 'C1', meaningVi: 'giảm thiểu, làm dịu rủi ro/tác hại', collocation: 'mitigate systemic risk' },
  { word: 'bottleneck', ipa: '/ˈbɑː.təl.nek/', pos: 'noun', cefr: 'B2', meaningVi: 'điểm nghẽn cổ chai làm chậm quy trình', collocation: 'performance bottleneck' },
  { word: 'pragmatic', ipa: '/præɡˈmæt.ɪk/', pos: 'adj', cefr: 'C1', meaningVi: 'thực tế, thực dụng theo hướng hiệu quả', collocation: 'strike a pragmatic balance' },
  { word: 'latency', ipa: '/ˈleɪ.tən.si/', pos: 'noun', cefr: 'C1', meaningVi: 'độ trễ phản hồi của hệ thống', collocation: 'tail latency' },
  { word: 'ubiquitous', ipa: '/juːˈbɪk.wɪ.təs/', pos: 'adj', cefr: 'C2', meaningVi: 'có mặt khắp nơi, phổ biến rộng khắp', collocation: 'ubiquitous computing' },
  { word: 'conducive', ipa: '/kənˈduː.sɪv/', pos: 'adj', cefr: 'C1', meaningVi: 'tạo điều kiện thuận lợi cho (đi với to)', collocation: 'conducive to deep focus' },
  { word: 'unprecedented', ipa: '/ʌnˈpres.ɪ.den.tɪd/', pos: 'adj', cefr: 'C1', meaningVi: 'chưa từng có tiền lệ', collocation: 'unprecedented scale' },
  { word: 'compelling', ipa: '/kəmˈpel.ɪŋ/', pos: 'adj', cefr: 'C1', meaningVi: 'đầy sức thuyết phục, lôi cuốn', collocation: 'compelling argument' },
  { word: 'intermittent', ipa: '/ˌɪn.tərˈmɪt.ənt/', pos: 'adj', cefr: 'C1', meaningVi: 'chập chờn, gián đoạn từng đợt', collocation: 'intermittent timeout' },
  { word: 'paramount', ipa: '/ˈpær.ə.maʊnt/', pos: 'adj', cefr: 'C2', meaningVi: 'tối quan trọng, đặt lên hàng đầu', collocation: 'of paramount importance' },
  { word: 'pivotal', ipa: '/ˈpɪv.ə.təl/', pos: 'adj', cefr: 'C1', meaningVi: 'then chốt, mang tính bước ngoặt', collocation: 'play a pivotal role' },
  { word: 'substantiate', ipa: '/səbˈstæn.ʃi.eɪt/', pos: 'verb', cefr: 'C2', meaningVi: 'chứng minh bằng bằng chứng cụ thể', collocation: 'substantiate a claim' },
  { word: 'corroborate', ipa: '/kəˈrɑː.bə.reɪt/', pos: 'verb', cefr: 'C2', meaningVi: 'củng cố, xác nhận thêm cho giả thuyết', collocation: 'corroborate findings' },
  { word: 'discrepancy', ipa: '/dɪˈskrep.ən.si/', pos: 'noun', cefr: 'C1', meaningVi: 'sự sai lệch, bất nhất giữa hai số liệu', collocation: 'resolve a discrepancy' },
  { word: 'idempotent', ipa: '/ˌaɪ.demˈpoʊ.tənt/', pos: 'adj', cefr: 'C2', meaningVi: 'lũy đẳng (chạy lặp lại vẫn cho cùng kết quả)', collocation: 'idempotent API retry' },
  { word: 'throughput', ipa: '/ˈθruː.pʊt/', pos: 'noun', cefr: 'C1', meaningVi: 'thông lượng xử lý trên đơn vị thời gian', collocation: 'peak throughput' },
  { word: 'consensus', ipa: '/kənˈsen.səs/', pos: 'noun', cefr: 'C1', meaningVi: 'sự đồng thuận chung', collocation: 'reach a consensus' },
  { word: 'tradeoff', ipa: '/ˈtreɪd.ɔːf/', pos: 'noun', cefr: 'B2', meaningVi: 'sự đánh đổi giữa hai yếu tố cạnh tranh', collocation: 'architectural tradeoff' },
  { word: 'retention', ipa: '/rɪˈten.ʃən/', pos: 'noun', cefr: 'B2', meaningVi: 'khả năng ghi nhớ lâu dài / giữ chân', collocation: 'long-term retention' },
  { word: 'articulate', ipa: '/ɑːrˈtɪk.jə.leɪt/', pos: 'verb', cefr: 'C1', meaningVi: 'diễn đạt mạch lạc, rõ ràng ý tưởng', collocation: 'articulate a vision' },
  { word: 'cohesive', ipa: '/koʊˈhiː.sɪv/', pos: 'adj', cefr: 'C1', meaningVi: 'gắn kết chặt chẽ, mạch lạc', collocation: 'cohesive strategy' },
  { word: 'nuance', ipa: '/ˈnuː.ɑːns/', pos: 'noun', cefr: 'C1', meaningVi: 'sắc thái tinh tế trong nghĩa hoặc giọng điệu', collocation: 'subtle nuance' },
  { word: 'versatile', ipa: '/ˈvɜːr.sə.təl/', pos: 'adj', cefr: 'C1', meaningVi: 'đa năng, linh hoạt trong nhiều tình huống', collocation: 'versatile framework' },
  { word: 'scrutinize', ipa: '/ˈskruː.tə.naɪz/', pos: 'verb', cefr: 'C1', meaningVi: 'xem xét kỹ lưỡng từng chi tiết', collocation: 'scrutinize the metrics' },
  { word: 'intractable', ipa: '/ɪnˈtræk.tə.bəl/', pos: 'adj', cefr: 'C2', meaningVi: 'nan giải, cực kỳ khó giải quyết', collocation: 'intractable problem' },
  { word: 'exacerbate', ipa: '/ɪɡˈzæs.ər.beɪt/', pos: 'verb', cefr: 'C2', meaningVi: 'làm trầm trọng thêm tình hình xấu', collocation: 'exacerbate inequality' },
  { word: 'alleviate', ipa: '/əˈliː.vi.eɪt/', pos: 'verb', cefr: 'C1', meaningVi: 'làm giảm bớt áp lực, đau đớn hay gánh nặng', collocation: 'alleviate congestion' },
  { word: 'trajectory', ipa: '/trəˈdʒek.tər.i/', pos: 'noun', cefr: 'C1', meaningVi: 'quỹ đạo, đà phát triển theo thời gian', collocation: 'upward trajectory' },
  { word: 'concede', ipa: '/kənˈsiːd/', pos: 'verb', cefr: 'C1', meaningVi: 'thừa nhận một phần lập luận đối phương', collocation: 'concede a valid point' },
  { word: 'dispel', ipa: '/dɪˈspel/', pos: 'verb', cefr: 'C1', meaningVi: 'xua tan hiểu lầm, nghi ngờ hoặc nỗi sợ', collocation: 'dispel misconceptions' },
  { word: 'subtle', ipa: '/ˈsʌt.əl/', pos: 'adj', cefr: 'C1', meaningVi: 'tinh tế, kín đáo khó nhận ra ngay', collocation: 'subtle distinction' },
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
    const isSameDay = elapsedDays < 1;
    const isSameDayShortTerm =
      isSameDay && (card.state === 'learning' || card.state === 'relearning' || card.state === 'review');
    if (rVal === 1) {
      if (isSameDay && (card.state === 'learning' || card.state === 'relearning')) {
        nextS = nextShortTermStability(card.stability || 1, rVal);
      } else {
        const sMin = w[11] * Math.pow(card.difficulty || 5, -w[12]) * (Math.pow((card.stability || 1) + 1, w[13]) - 1) * Math.exp((1 - r) * w[14]);
        nextS = Math.max(0.1, Math.min(card.stability || 1, sMin));
      }
      nextState = 'relearning';
      if (card.state === 'review') lapses += 1;
      due = now + 10 * 60_000;
    } else {
      const computeRecallS = (ratingVal) => {
        const hardPen = ratingVal === 2 ? w[15] : 1;
        const easyBonus = ratingVal === 4 ? w[16] : 1;
        const gain = Math.exp(w[8]) * (11 - (card.difficulty || 5)) * Math.pow(card.stability || 1, -w[9]) * (Math.exp((1 - r) * w[10]) - 1) * hardPen * easyBonus;
        return Math.max(0.1, (card.stability || 1) * (1 + gain));
      };
      nextS = isSameDayShortTerm ? nextShortTermStability(card.stability || 1, rVal) : computeRecallS(rVal);
      const rawGoodDays = nextInterval(
        isSameDayShortTerm ? nextShortTermStability(card.stability || 1, 3) : computeRecallS(3),
        desiredRetention
      );
      nextState = 'review';
      scheduledDays = nextInterval(nextS, desiredRetention);
      if (rVal === 2) {
        const hardCap = rawGoodDays > 1
          ? Math.max(1, Math.min(rawGoodDays - 1, Math.round((card.scheduledDays || 1) * 1.2) || 1))
          : 1;
        scheduledDays = Math.max(1, Math.min(scheduledDays, hardCap));
      } else if (rVal === 4) {
        scheduledDays = Math.max(rawGoodDays + 1, scheduledDays + 1, Math.round(scheduledDays * 1.25));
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
  const clozeSentence = ensureClozeSentenceMcp(word, raw.clozeSentence);
  const deck = String(raw.deck || defaultDeck).trim() || defaultDeck;
  const cefr = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].includes(String(raw.cefr || '').toUpperCase())
    ? String(raw.cefr).toUpperCase()
    : 'B2';
  const collocations =
    Array.isArray(raw.collocations) && raw.collocations.length > 0
      ? raw.collocations.map((s) => String(s).trim()).filter(Boolean)
      : [`${word} in context`];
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
    collocations: collocations.length > 0 ? collocations : [`${word} in context`],
    nuance: String(raw.nuance || 'Thẻ được tạo tự động qua giao thức MCP.').trim() || 'Thẻ được tạo tự động qua giao thức MCP.',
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
  if (bodyLines.length === 0) return { items: [], truncatedCount: 0 };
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
  if (rows.length === 0) return { items: [], truncatedCount: 0 };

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
  const iTranslationVi = colIndex('translation_vi', 'translationvi', 'example_vi');
  const iCollocations = colIndex('collocations', 'collocation');
  const iMnemonic = colIndex('mnemonic', 'note');
  const iNuance = colIndex('nuance', 'usage_note');
  const iDeck = colIndex('deck');
  const iCefr = colIndex('cefr', 'level');

  const validRows = dataRows.filter((cols) => cols[iWord] && cols[iWord].length <= 100);
  const parsed = validRows.slice(0, 50).map((cols) => {
    const word = cols[iWord];
    if (isNamedHeader) {
      const rawCol = iCollocations >= 0 ? cols[iCollocations] || '' : '';
      const collocations = rawCol
        ? rawCol.split(/[;|]/).map((s) => s.trim()).filter(Boolean)
        : [];
      return {
        word,
        ipa: iIpa >= 0 ? cols[iIpa] || '' : '',
        pos: iPos >= 0 ? cols[iPos] || 'vocab' : 'vocab',
        meaningVi: (iMeaningVi >= 0 ? cols[iMeaningVi] : cols[1]) || `Từ nhập MCP (${word})`,
        meaningEn: iMeaningEn >= 0 ? cols[iMeaningEn] || '' : '',
        clozeSentence: (iCloze >= 0 ? cols[iCloze] : '') || '',
        translationVi: iTranslationVi >= 0 ? cols[iTranslationVi] || '' : '',
        collocations,
        mnemonic: iMnemonic >= 0 ? cols[iMnemonic] || '' : '',
        nuance: iNuance >= 0 ? cols[iNuance] || '' : '',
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
  return { items: parsed, truncatedCount: Math.max(0, validRows.length - 50) };
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const MUTATING_NON_DESTRUCTIVE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const MUTATING_IDEMPOTENT = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const DESTRUCTIVE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

export const MCP_TOOLS = [
  {
    name: 'get_learning_dashboard',
    description: 'Get a complete snapshot of the learner\'s T-English progress: CEFR level, streak, XP, immersion hours, FSRS deck status, weakest IPA phonemes, and unresolved AI Memory Ledger mistakes.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_due_cards',
    description: 'List FSRS v5 vocabulary flashcards filtered by status (due, new, weak, all), deck name, CEFR level, or search query, including live retrievability R(t, S).',
    annotations: READ_ONLY_ANNOTATIONS,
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
    annotations: MUTATING_NON_DESTRUCTIVE,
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
        nuance: { type: 'string', description: 'Optional usage nuance note' },
      },
    },
  },
  {
    name: 'edit_flashcard',
    description: 'Edit fields of an existing FSRS v5 flashcard by cardId or word (word, ipa, meaningVi, meaningEn, clozeSentence, translationVi, deck, cefr, mnemonic, nuance) and sync two-way with T-English.app.',
    annotations: MUTATING_IDEMPOTENT,
    inputSchema: {
      type: 'object',
      properties: {
        cardId: { type: 'string', description: 'Card ID to edit' },
        wordMatch: { type: 'string', description: 'Existing card word to match (alternative to cardId)' },
        word: { type: 'string', description: 'New word value' },
        ipa: { type: 'string' },
        meaningVi: { type: 'string' },
        meaningEn: { type: 'string' },
        clozeSentence: { type: 'string' },
        translationVi: { type: 'string' },
        deck: { type: 'string' },
        cefr: { type: 'string', enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] },
        mnemonic: { type: 'string' },
        nuance: { type: 'string' },
      },
    },
  },
  {
    name: 'delete_flashcard',
    description: 'Permanently delete a flashcard by cardId or word from T-English FSRS deck and sync deletion to T-English.app.',
    annotations: DESTRUCTIVE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        cardId: { type: 'string', description: 'Card ID to delete' },
        word: { type: 'string', description: 'Card word to delete (alternative to cardId)' },
      },
    },
  },
  {
    name: 'review_flashcard',
    description: 'Record an FSRS v5 review rating (1=Again, 2=Hard, 3=Good, 4=Easy) for a card by id or word, updating stability, streak, due date, and syncing with T-English.app.',
    annotations: MUTATING_NON_DESTRUCTIVE,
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
    name: 'export_anki_csv',
    description: 'Export T-English FSRS flashcards (all or filtered by deck/CEFR) as a lossless 12-column RFC-4180 Anki CSV including Translation_VI and Nuance.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        deck: { type: 'string', description: 'Optional deck filter' },
        cefr: { type: 'string', enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] },
      },
    },
  },
  {
    name: 'list_decks',
    description: 'List every FSRS vocabulary deck with per-deck counts (total, due, new, mastered, leeches, suspended, buried) and average memory stability.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'search_dictionary',
    description: 'Search across synced T-English FSRS cards, built-in B1-C2 academic/tech lexicon, irregular IPA map, and word roots.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'English word, prefix, or Vietnamese meaning' },
        limit: { type: 'number', minimum: 1, maximum: 50, default: 15 },
      },
    },
  },
  {
    name: 'speak_text',
    description: 'Speak English or Vietnamese text live through T-English.app Hybrid TTS / VieNeu 48kHz engine via mcp-inbox.',
    annotations: MUTATING_NON_DESTRUCTIVE,
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: {
        text: { type: 'string', description: 'Text to speak aloud' },
        lang: { type: 'string', enum: ['en', 'vi'], default: 'en' },
        accent: { type: 'string', enum: ['US General', 'UK RP', 'AUS'], default: 'US General' },
        rate: { type: 'number', minimum: 0.5, maximum: 1.8, default: 1.0 },
      },
    },
  },
  {
    name: 'update_vocab_notifications',
    description: 'Update T-English smart vocabulary notification settings (interval, style, quiet hours, daily cap, native HUD, auto-speak) and sync two-way with T-English.app.',
    annotations: MUTATING_IDEMPOTENT,
    inputSchema: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        intervalMinutes: { type: 'number', enum: [5, 15, 30, 60, 120] },
        source: { type: 'string', enum: ['due', 'new', 'weak', 'all'] },
        deckFilter: { type: 'string' },
        style: { type: 'string', enum: ['flash', 'quiz'] },
        autoSpeak: { type: 'boolean' },
        useNativeHud: { type: 'boolean' },
        quietStartHour: { type: 'number', minimum: 0, maximum: 23 },
        quietEndHour: { type: 'number', minimum: 0, maximum: 23 },
        dailyCap: { type: 'number', minimum: 1, maximum: 100 },
      },
    },
  },
  {
    name: 'trigger_vocab_hud',
    description: 'Push an immediate floating Minimal Liquid Glass Vocabulary Notification HUD onto the macOS desktop via T-English.app.',
    annotations: MUTATING_NON_DESTRUCTIVE,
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
    annotations: READ_ONLY_ANNOTATIONS,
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
    annotations: READ_ONLY_ANNOTATIONS,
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
    description: 'Search T-English Ludwig collocation patterns (20 patterns supporting * wildcards and vs comparisons) and 12 Membean Latin/Greek word roots.',
    annotations: READ_ONLY_ANNOTATIONS,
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
    annotations: READ_ONLY_ANNOTATIONS,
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
    annotations: MUTATING_NON_DESTRUCTIVE,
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
    description: 'Batch-add up to 50 flashcards from a JSON array or Anki CSV/TSV string under a single atomic state lock, preserving collocations/translationVi/nuance and reporting truncatedCount.',
    annotations: MUTATING_NON_DESTRUCTIVE,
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
              translationVi: { type: 'string' },
              collocations: { type: 'array', items: { type: 'string' } },
              nuance: { type: 'string' },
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
    description: 'Compute FSRS v5 True Retention analytics (Young <21d vs Mature >=21d, desired retention delta, Hard-vs-Again calibration, 30-day due forecast incl. buried cards, leeches, and suspended count).',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        windowDays: { type: 'number', minimum: 1, maximum: 365, default: 30 },
      },
    },
  },
  {
    name: 'analyze_speaking_transcript',
    description: 'Run 5-pillar spoken prosody analysis (WPM, pace band, filler-word rate, pause ratio, Vietnamese ending-consonant drop audit, collocations, 40+ grammar rules, and 4-band IELTS Speaking estimate).',
    annotations: READ_ONLY_ANNOTATIONS,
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
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'manage_memory_ledger',
    description: 'List, add, resolve, or delete recurring mistake items in the AI Long-Term Memory Ledger (synced two-way via mcp-inbox).',
    annotations: MUTATING_NON_DESTRUCTIVE,
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'resolve', 'delete'] },
        id: { type: 'string', description: 'Ledger item ID (for resolve/delete)' },
        mistakePattern: { type: 'string', description: 'Pattern like "discuss about -> discuss" (for add)' },
        targetVocab: { type: 'string', description: 'Target vocabulary word (for add)' },
        userGoal: { type: 'string', description: 'Learning goal (for add)' },
      },
    },
  },
  {
    name: 'suspend_or_bury_card',
    description: 'Suspend, unsuspend, bury (for 24h), or unbury an FSRS flashcard by cardId or word (synced two-way via mcp-inbox).',
    annotations: MUTATING_IDEMPOTENT,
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
      const clozeSentence = ensureClozeSentenceMcp(word, args.clozeSentence);
      const deck = String(args.deck || 'MCP Mined Deck').trim() || 'MCP Mined Deck';
      const cefr = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].includes(args.cefr) ? args.cefr : 'B2';
      return withStateLock(dataDir, () => {
        const state = readMcpState(dataDir);
        const duplicate = state.cards.find((c) => String(c.word || '').toLowerCase() === word.toLowerCase());
        if (duplicate) {
          return { added: false, duplicate: true, message: `Card "${word}" already exists in deck "${duplicate.deck}".`, card: duplicate };
        }
        const newCard = buildMcpFlashcardObject(
          {
            word,
            ipa,
            meaningVi,
            clozeSentence,
            translationVi: args.translationVi,
            mnemonic: args.mnemonic,
            nuance: args.nuance,
            deck,
            cefr,
          },
          now,
          deck
        );
        const nextState = { ...state, updatedAt: Math.max(now, (state.updatedAt || 0) + 1), cards: [newCard, ...state.cards] };
        atomicWriteJson(join(dataDir, 'mcp-state.json'), nextState);
        enqueueMcpCommand(dataDir, { type: 'add_flashcard', payload: newCard }, now);
        return { added: true, syncedToInbox: true, card: newCard };
      });
    }

    case 'edit_flashcard': {
      const targetId = String(args.cardId || '').trim();
      const wordMatch = String(args.wordMatch || '').trim().toLowerCase();
      if (!targetId && !wordMatch) {
        throw new Error('Provide "cardId" or "wordMatch" to identify the flashcard to edit.');
      }
      return withStateLock(dataDir, () => {
        const state = readMcpState(dataDir);
        const target = state.cards.find(
          (c) => (targetId && c.id === targetId) || (!targetId && wordMatch && String(c.word || '').toLowerCase() === wordMatch)
        );
        if (!target) throw new Error('Flashcard not found in synced T-English state.');
        const patch = {};
        if (typeof args.word === 'string' && args.word.trim()) {
          patch.word = args.word.trim();
          patch.clozeAnswer = patch.word;
        }
        if (typeof args.ipa === 'string' && args.ipa.trim()) patch.ipa = args.ipa.trim();
        if (typeof args.meaningVi === 'string' && args.meaningVi.trim()) patch.meaningVi = args.meaningVi.trim();
        if (typeof args.meaningEn === 'string' && args.meaningEn.trim()) patch.meaningEn = args.meaningEn.trim();
        if (typeof args.clozeSentence === 'string' && args.clozeSentence.trim()) {
          patch.clozeSentence = ensureClozeSentenceMcp(patch.word || target.word, args.clozeSentence);
        }
        if (typeof args.translationVi === 'string' && args.translationVi.trim()) patch.translationVi = args.translationVi.trim();
        if (typeof args.deck === 'string' && args.deck.trim()) patch.deck = args.deck.trim();
        if (typeof args.mnemonic === 'string' && args.mnemonic.trim()) patch.mnemonic = args.mnemonic.trim();
        if (typeof args.nuance === 'string' && args.nuance.trim()) patch.nuance = args.nuance.trim();
        if (typeof args.cefr === 'string' && ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].includes(args.cefr.toUpperCase())) {
          patch.cefr = args.cefr.toUpperCase();
        }
        if (Object.keys(patch).length === 0) {
          throw new Error('Provide at least one editable field to update.');
        }
        const updatedCard = { ...target, ...patch };
        const nextState = {
          ...state,
          updatedAt: Math.max(now, (state.updatedAt || 0) + 1),
          cards: state.cards.map((c) => (c.id === target.id ? updatedCard : c)),
        };
        atomicWriteJson(join(dataDir, 'mcp-state.json'), nextState);
        enqueueMcpCommand(
          dataDir,
          { type: 'edit_flashcard', payload: { cardId: target.id, wordMatch: target.word, patch } },
          now
        );
        return { edited: true, cardId: target.id, updatedFields: Object.keys(patch), card: updatedCard, syncedToInbox: true };
      });
    }

    case 'delete_flashcard': {
      const targetId = String(args.cardId || '').trim();
      const targetWord = String(args.word || '').trim().toLowerCase();
      if (!targetId && !targetWord) {
        throw new Error('Provide "cardId" or "word" to delete.');
      }
      return withStateLock(dataDir, () => {
        const state = readMcpState(dataDir);
        const target = state.cards.find(
          (c) => (targetId && c.id === targetId) || (!targetId && targetWord && String(c.word || '').toLowerCase() === targetWord)
        );
        if (!target) throw new Error('Flashcard not found in synced T-English state.');
        const nextState = {
          ...state,
          updatedAt: Math.max(now, (state.updatedAt || 0) + 1),
          cards: state.cards.filter((c) => c.id !== target.id),
        };
        atomicWriteJson(join(dataDir, 'mcp-state.json'), nextState);
        enqueueMcpCommand(
          dataDir,
          { type: 'delete_flashcard', payload: { cardId: target.id, word: target.word } },
          now
        );
        return { deleted: true, cardId: target.id, word: target.word, remainingCards: nextState.cards.length, syncedToInbox: true };
      });
    }

    case 'review_flashcard': {
      const rawRating = Number(args.rating);
      if (args.rating === undefined || args.rating === null || args.rating === '' || !Number.isInteger(rawRating) || rawRating < 1 || rawRating > 4) {
        throw new Error('rating must be an integer 1, 2, 3, or 4.');
      }
      const rating = rawRating;
      const reviewedAt = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
      return withStateLock(dataDir, () => {
        const state = readMcpState(dataDir);
        const target = state.cards.find(
          (c) =>
            (args.cardId && c.id === args.cardId) ||
            (args.word && String(c.word || '').toLowerCase() === String(args.word).trim().toLowerCase())
        );
        if (!target) throw new Error('Flashcard not found in synced T-English state.');
        const updated = scheduleFsrsCard(target, rating, reviewedAt, state.settings.desiredRetention || 0.9);
        const todayKey = todayIsoDate(reviewedAt);
        const isSameDay = state.stats.lastActiveDate === todayKey;
        const baseDailyMins = isSameDay ? Number(state.stats.dailyMinutesDone || 0) : 0;
        const nextLog = {
          ...(state.stats.dailyActivityLog || {}),
          [todayKey]: Number(state.stats.dailyActivityLog?.[todayKey] || 0) + 1,
        };
        const nextStreakDays = computeRealStreakDays(nextLog, reviewedAt);
        const reviewEntry = {
          id: `rev-${reviewedAt}-${nextUniqueSuffix()}`,
          cardId: target.id,
          rating,
          reviewedAt,
          stabilityBefore: Number(target.stability || 0),
          stateBefore: target.state || 'new',
        };
        const nextState = {
          ...state,
          updatedAt: Math.max(reviewedAt, (state.updatedAt || 0) + 1),
          cards: state.cards.map((c) => (c.id === target.id ? updated : c)),
          reviewHistory: [...(state.reviewHistory || []), reviewEntry].slice(-1000),
          stats: {
            ...state.stats,
            dailyMinutesDone: baseDailyMins + 1,
            immersionMinutes: Number(state.stats.immersionMinutes || 0) + 1,
            xpTotal: Number(state.stats.xpTotal || 0) + (rating >= 3 ? 15 : 5),
            lastActiveDate: todayKey,
            dailyActivityLog: nextLog,
            streakDays: nextStreakDays,
            completedDailySteps: isSameDay ? state.stats.completedDailySteps || [] : [],
          },
        };
        atomicWriteJson(join(dataDir, 'mcp-state.json'), nextState);
        enqueueMcpCommand(dataDir, { type: 'review_flashcard', payload: { cardId: target.id, rating } }, reviewedAt);
        return {
          reviewed: true,
          word: updated.word,
          rating,
          newState: updated.state,
          stabilityDays: updated.stability,
          scheduledDays: updated.scheduledDays,
          streakDays: nextStreakDays,
          dailyMinutesDone: baseDailyMins + 1,
          reviewedAt,
          nextDueIso: new Date(updated.due).toISOString(),
        };
      });
    }

    case 'export_anki_csv': {
      const state = readMcpState(dataDir);
      let pool = state.cards;
      if (args.deck) pool = pool.filter((c) => c.deck === args.deck);
      if (args.cefr) pool = pool.filter((c) => c.cefr === args.cefr);
      const header = 'Word,IPA,POS,Meaning_VI,Meaning_EN,Cloze,Translation_VI,Collocations,Mnemonic,Nuance,Deck,CEFR';
      const rows = pool.map((c) =>
        [
          c.word,
          c.ipa,
          c.pos,
          c.meaningVi,
          c.meaningEn,
          c.clozeSentence,
          c.translationVi ?? c.meaningVi,
          Array.isArray(c.collocations) ? c.collocations.join('; ') : '',
          c.mnemonic,
          c.nuance ?? '',
          c.deck,
          c.cefr,
        ]
          .map(csvEscapeCell)
          .join(',')
      );
      return {
        exportedCount: pool.length,
        csv: [header, ...rows].join('\n'),
      };
    }

    case 'list_decks': {
      const state = readMcpState(dataDir);
      const deckMap = new Map();
      for (const c of state.cards) {
        const name = String(c.deck || 'Uncategorized');
        if (!deckMap.has(name)) {
          deckMap.set(name, {
            deck: name,
            total: 0,
            due: 0,
            newCount: 0,
            mastered: 0,
            leeches: 0,
            suspended: 0,
            buried: 0,
            stabilitySum: 0,
            reviewedCount: 0,
          });
        }
        const entry = deckMap.get(name);
        entry.total += 1;
        if (c.suspended) entry.suspended += 1;
        if (typeof c.buriedUntil === 'number' && c.buriedUntil > now) entry.buried += 1;
        if (Number(c.lapses || 0) >= 6) entry.leeches += 1;
        if (isCardQueueEligible(c, now)) {
          if (c.state === 'new') entry.newCount += 1;
          else if (c.due <= now) entry.due += 1;
        }
        if (c.state === 'review' && Number(c.stability || 0) >= 7) entry.mastered += 1;
        if (c.state !== 'new' && Number(c.stability || 0) > 0) {
          entry.stabilitySum += Number(c.stability || 0);
          entry.reviewedCount += 1;
        }
      }
      const decks = [...deckMap.values()]
        .map((d) => ({
          deck: d.deck,
          total: d.total,
          due: d.due,
          newCount: d.newCount,
          mastered: d.mastered,
          leeches: d.leeches,
          suspended: d.suspended,
          buried: d.buried,
          avgStabilityDays: d.reviewedCount > 0 ? Number((d.stabilitySum / d.reviewedCount).toFixed(2)) : 0,
        }))
        .sort((a, b) => b.due + b.newCount - (a.due + a.newCount) || b.total - a.total);
      return { totalDecks: decks.length, totalCards: state.cards.length, decks };
    }

    case 'search_dictionary': {
      const q = String(args.query || '').trim().toLowerCase();
      if (!q) throw new Error('query is required.');
      const limit = Math.trunc(safeFiniteNumber(args.limit, 15, 1, 50));
      const state = readMcpState(dataDir);
      const seen = new Set();
      const results = [];

      for (const c of state.cards) {
        const w = String(c.word || '').trim();
        const m = String(c.meaningVi || '');
        if (w.toLowerCase().includes(q) || m.toLowerCase().includes(q)) {
          seen.add(w.toLowerCase());
          results.push({
            word: w,
            ipa: c.ipa || estimateRoughIpa(w),
            pos: c.pos || 'vocab',
            cefr: c.cefr || 'B2',
            meaningVi: m,
            collocation: Array.isArray(c.collocations) && c.collocations[0] ? c.collocations[0] : `${w} in context`,
            source: 'fsrs-deck',
            deck: c.deck,
          });
        }
      }
      for (const item of MCP_DICTIONARY_KB) {
        if (seen.has(item.word.toLowerCase())) continue;
        if (
          item.word.toLowerCase().includes(q) ||
          item.meaningVi.toLowerCase().includes(q) ||
          item.collocation.toLowerCase().includes(q)
        ) {
          seen.add(item.word.toLowerCase());
          results.push({ ...item, source: 'core-lexicon' });
        }
      }
      for (const [irrWord, irrIpa] of Object.entries(IRREGULAR_IPA_MAP)) {
        if (seen.has(irrWord.toLowerCase())) continue;
        if (irrWord.toLowerCase().includes(q)) {
          seen.add(irrWord.toLowerCase());
          results.push({
            word: irrWord,
            ipa: irrIpa,
            pos: 'vocab',
            cefr: 'B2',
            meaningVi: `Từ có phát âm đặc biệt (${irrIpa})`,
            collocation: `${irrWord} in context`,
            source: 'irregular-ipa',
          });
        }
      }
      return {
        query: args.query,
        totalMatches: results.length,
        entries: results.slice(0, limit),
      };
    }

    case 'speak_text': {
      const text = String(args.text || '').trim();
      if (!text) throw new Error('text is required.');
      const lang = args.lang === 'vi' ? 'vi' : 'en';
      const accent = ['US General', 'UK RP', 'AUS'].includes(args.accent) ? args.accent : 'US General';
      const rate = safeFiniteNumber(args.rate, 1.0, 0.5, 1.8);
      enqueueMcpCommand(
        dataDir,
        { type: 'speak_text', payload: { text: text.slice(0, 1200), lang, accent, rate } },
        now
      );
      return {
        queued: true,
        lang,
        accent,
        rate,
        textPreview: text.slice(0, 120),
        message: 'Queued live speech command for T-English.app TTS engine.',
      };
    }

    case 'update_vocab_notifications': {
      const patch = {};
      if (typeof args.enabled === 'boolean') patch.enabled = args.enabled;
      if (args.intervalMinutes !== undefined && [5, 15, 30, 60, 120].includes(Number(args.intervalMinutes))) {
        patch.intervalMinutes = Number(args.intervalMinutes);
      }
      if (typeof args.source === 'string' && ['due', 'new', 'weak', 'all'].includes(args.source)) {
        patch.source = args.source;
      }
      if (typeof args.deckFilter === 'string' && args.deckFilter.trim()) {
        patch.deckFilter = args.deckFilter.trim();
      }
      if (typeof args.style === 'string' && ['flash', 'quiz'].includes(args.style)) {
        patch.style = args.style;
      }
      if (typeof args.autoSpeak === 'boolean') patch.autoSpeak = args.autoSpeak;
      if (typeof args.useNativeHud === 'boolean') patch.useNativeHud = args.useNativeHud;
      if (args.quietStartHour !== undefined) {
        patch.quietStartHour = Math.trunc(safeFiniteNumber(args.quietStartHour, 22, 0, 23));
      }
      if (args.quietEndHour !== undefined) {
        patch.quietEndHour = Math.trunc(safeFiniteNumber(args.quietEndHour, 7, 0, 23));
      }
      if (args.dailyCap !== undefined) {
        patch.dailyCap = Math.trunc(safeFiniteNumber(args.dailyCap, 24, 1, 100));
      }
      if (Object.keys(patch).length === 0) {
        throw new Error('Provide at least one valid vocabNotifications setting to update.');
      }
      return withStateLock(dataDir, () => {
        const state = readMcpState(dataDir);
        const nextNotif = {
          ...(state.settings?.vocabNotifications || {}),
          ...patch,
        };
        const nextState = {
          ...state,
          updatedAt: Math.max(now, (state.updatedAt || 0) + 1),
          settings: {
            ...(state.settings || {}),
            vocabNotifications: nextNotif,
          },
        };
        atomicWriteJson(join(dataDir, 'mcp-state.json'), nextState);
        enqueueMcpCommand(dataDir, { type: 'update_vocab_notifications', payload: { patch } }, now);
        return { updated: true, vocabNotifications: nextNotif, syncedToInbox: true };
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
      let incomingRaw = [];
      let truncatedCount = 0;
      if (Array.isArray(args.cards)) {
        truncatedCount = Math.max(0, args.cards.length - 50);
        incomingRaw = args.cards.slice(0, 50);
      } else if (typeof args.csvText === 'string' && args.csvText.trim()) {
        const parsed = parseSimpleCsvOrTsvForMcp(args.csvText, defaultDeck);
        incomingRaw = parsed.items;
        truncatedCount = parsed.truncatedCount;
      }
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
          truncatedCount,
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

      const horizonTs = now + 30 * MS_PER_DAY;
      const dueIn30Days = state.cards.filter(
        (c) =>
          !c.suspended &&
          (!(typeof c.buriedUntil === 'number') || c.buriedUntil <= horizonTs) &&
          (c.state === 'new' || c.due <= horizonTs)
      ).length;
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
      const fallbackPauseRatio = Math.min(0.65, 0.12 + fillerCount * 0.04 + (wpm < 95 ? 0.12 : 0));
      const pauseRatioPct = Math.round(safeFiniteNumber(args.pauseRatio, fallbackPauseRatio, 0, 1) * 100);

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
      if (!['list', 'add', 'resolve', 'delete'].includes(action)) {
        throw new Error('action must be "list", "add", "resolve", or "delete".');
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
        if (!id) throw new Error(`id is required for action="${action}".`);
        const found = state.memoryLedger.find((m) => m.id === id);
        if (!found) throw new Error(`Memory ledger item "${id}" not found.`);
        if (action === 'delete') {
          const nextLedger = state.memoryLedger.filter((m) => m.id !== id);
          const nextState = {
            ...state,
            updatedAt: Math.max(now, (state.updatedAt || 0) + 1),
            memoryLedger: nextLedger,
          };
          atomicWriteJson(join(dataDir, 'mcp-state.json'), nextState);
          enqueueMcpCommand(dataDir, { type: 'manage_memory_ledger', payload: { action: 'delete', id } }, now);
          return { ok: true, action: 'delete', id, remaining: nextLedger.length, syncedToInbox: true };
        }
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
