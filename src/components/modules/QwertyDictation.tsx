import React, { useEffect, useMemo, useRef, useState } from 'react';
import { QWERTY_DICTIONARY_PACKS } from '../../data/dictionaries';
import { SHADOWING_TRACKS } from '../../data/shadowingMedia';
import { isCardQueueEligible, type FsrsCard } from '../../core/fsrs/fsrsEngine';
import { speakEnglish, triggerHaptic } from '../../core/phonetics/speechIO';
import { playErrorSound, playKeyClickSound, playSuccessSound } from '../../core/phonetics/soundEffects';
import { IconVolume } from '../icons/Icons';

export interface DictationAlignmentResult {
  matchPct: number;
  wordComparison: Array<{ expected: string; got: string; match: boolean }>;
}

/**
 * DP / Longest Common Subsequence (LCS) word-alignment diff for Dictation checking.
 * Prevents a single missing or extra word from cascading false mismatches across the rest of the sentence.
 */
export function alignDictationWords(targetText: string, userText: string): DictationAlignmentResult {
  const normalize = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z'\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);

  const targetWords = normalize(targetText);
  const userWords = normalize(userText);
  const m = targetWords.length;
  const n = userWords.length;

  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (targetWords[i] === userWords[j]) {
        dp[i][j] = 1 + dp[i + 1][j + 1];
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const matchedUserForTarget = new Map<number, string>();
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (targetWords[i] === userWords[j]) {
      matchedUserForTarget.set(i, userWords[j]);
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }

  let hits = 0;
  const wordComparison = targetWords.map((expected, idx) => {
    const matched = matchedUserForTarget.has(idx);
    if (matched) hits += 1;
    return {
      expected,
      got: matched ? matchedUserForTarget.get(idx)! : '',
      match: matched,
    };
  });

  const matchPct = Math.round((hits / Math.max(1, targetWords.length)) * 100);
  return { matchPct, wordComparison };
}

interface QwertyDictationProps {
  bestWpm: number;
  soundEffectsEnabled: boolean;
  cards?: FsrsCard[];
  onUpdateBestWpm: (wpm: number) => void;
  onRecordDictationScore?: (scorePct: number) => void;
  onShowToast: (msg: string) => void;
}

function buildInitialLetterHint(sentence: string): string {
  return sentence
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => {
      const clean = w.replace(/[^a-zA-Z']/g, '');
      if (clean.length <= 2) return w;
      return `${clean[0]}${'_'.repeat(Math.min(6, clean.length - 1))}`;
    })
    .join(' ');
}

export const QwertyDictation: React.FC<QwertyDictationProps> = ({
  bestWpm,
  soundEffectsEnabled,
  cards = [],
  onUpdateBestWpm,
  onRecordDictationScore,
  onShowToast,
}) => {
  const [mode, setMode] = useState<'typing' | 'dictation' | 'fsrs-dictation'>('typing');
  const [packIdx, setPackIdx] = useState(0);
  const [itemIdx, setItemIdx] = useState(0);
  const [typed, setTyped] = useState('');
  const [hadError, setHadError] = useState(false);
  const hadErrorTimerRef = useRef<number | null>(null);
  const [zenMode, setZenMode] = useState(false);
  const [completedCount, setCompletedCount] = useState(0);
  const [totalKeystrokes, setTotalKeystrokes] = useState(0);
  const [correctKeystrokes, setCorrectKeystrokes] = useState(0);
  const startTimeRef = useRef<number | null>(null);
  const lastKeyTimeRef = useRef<number | null>(null);
  const [wpm, setWpm] = useState(0);
  const [wpmHistory, setWpmHistory] = useState<number[]>(() => (bestWpm > 0 ? [bestWpm] : []));

  // Audio Dictation state
  const [dictIdx, setDictIdx] = useState(0);
  const [dictInput, setDictInput] = useState('');
  const [showHint, setShowHint] = useState(false);
  const [dictChecked, setDictChecked] = useState<null | {
    matchPct: number;
    wordComparison: Array<{ expected: string; got: string; match: boolean }>;
  }>(null);

  // FSRS Auto-Dictation state
  const [fsrsDictIdx, setFsrsDictIdx] = useState(0);
  const [fsrsDictInput, setFsrsDictInput] = useState('');
  const [fsrsShowHint, setFsrsShowHint] = useState(false);
  const [fsrsDictChecked, setFsrsDictChecked] = useState<null | DictationAlignmentResult>(null);

  const fsrsDictationPool = useMemo(() => {
    const now = Date.now();
    return cards
      .filter((c) => isCardQueueEligible(c, now) && c.clozeSentence.trim().length > 0)
      .sort((a, b) => {
        const aDue = a.state !== 'new' && a.due <= now ? 0 : 1;
        const bDue = b.state !== 'new' && b.due <= now ? 0 : 1;
        if (aDue !== bDue) return aDue - bDue;
        if (b.lapses !== a.lapses) return b.lapses - a.lapses;
        return a.stability - b.stability;
      });
  }, [cards]);

  const activeFsrsCard =
    fsrsDictationPool.length > 0 ? fsrsDictationPool[fsrsDictIdx % fsrsDictationPool.length] : null;
  const activeFsrsSentence = activeFsrsCard
    ? activeFsrsCard.clozeSentence.replace(/\{\{|\}\}/g, '').trim()
    : '';

  useEffect(() => {
    return () => {
      if (hadErrorTimerRef.current !== null) {
        window.clearTimeout(hadErrorTimerRef.current);
        hadErrorTimerRef.current = null;
      }
    };
  }, []);

  const pack = QWERTY_DICTIONARY_PACKS[packIdx];
  const currentItem = pack.items[itemIdx % pack.items.length];
  const dictTrack = SHADOWING_TRACKS[dictIdx % SHADOWING_TRACKS.length];

  useEffect(() => {
    if (mode === 'typing') {
      speakEnglish(currentItem.word);
    }
  }, [itemIdx, packIdx, mode, currentItem.word]);

  const handleTypingChange = (val: string) => {
    const now = Date.now();
    const shouldResetRun =
      !startTimeRef.current || (lastKeyTimeRef.current !== null && now - lastKeyTimeRef.current > 15_000);
    if (shouldResetRun) {
      startTimeRef.current = now;
      setCorrectKeystrokes(0);
      setTotalKeystrokes(0);
    }
    lastKeyTimeRef.current = now;
    const target = currentItem.word.toLowerCase();
    const clean = val.toLowerCase();
    const baseCorrect = shouldResetRun ? 0 : correctKeystrokes;

    if (clean.length > typed.length) {
      const addedLen = clean.length - typed.length;
      setTotalKeystrokes((n) => (shouldResetRun ? addedLen : n + addedLen));
      if (!target.startsWith(clean)) {
        if (soundEffectsEnabled) playErrorSound();
        setHadError(true);
        setTyped('');
        triggerHaptic('warning');
        if (hadErrorTimerRef.current !== null) window.clearTimeout(hadErrorTimerRef.current);
        hadErrorTimerRef.current = window.setTimeout(() => {
          hadErrorTimerRef.current = null;
          setHadError(false);
        }, 360);
        return;
      }
      if (soundEffectsEnabled) playKeyClickSound();
      setCorrectKeystrokes((n) => (shouldResetRun ? addedLen : n + addedLen));
    }

    setTyped(clean);

    if (clean === target) {
      const nextDone = completedCount + 1;
      setCompletedCount(nextDone);
      const elapsedMin = Math.max(0.05, (now - (startTimeRef.current ?? now)) / 60_000);
      const addedLen = Math.max(1, clean.length - typed.length);
      const calcWpm = Math.min(180, Math.round((baseCorrect + addedLen) / 5 / elapsedMin));
      setWpm(calcWpm);
      setWpmHistory((prev) => [...prev.slice(-11), calcWpm]);
      if (calcWpm > bestWpm) onUpdateBestWpm(calcWpm);
      if (soundEffectsEnabled) playSuccessSound();
      triggerHaptic('success');
      setTyped('');
      setItemIdx((i) => (i + 1) % pack.items.length);
    }
  };

  const accuracy =
    totalKeystrokes > 0 ? Math.min(100, Math.round((correctKeystrokes / totalKeystrokes) * 100)) : 100;

  const checkDictation = () => {
    if (!dictInput.trim()) {
      onShowToast('Hãy nghe và gõ câu trả lời trước khi kiểm tra.');
      return;
    }
    const aligned = alignDictationWords(dictTrack.text, dictInput);
    setDictChecked(aligned);
    onRecordDictationScore?.(aligned.matchPct);
    if (aligned.matchPct >= 85 && soundEffectsEnabled) playSuccessSound();
    onShowToast(`Độ chính xác chính tả (LCS): ${aligned.matchPct}% (+${aligned.matchPct >= 80 ? 20 : 10} XP)`);
  };

  const checkFsrsDictation = () => {
    if (!activeFsrsCard || !activeFsrsSentence) return;
    if (!fsrsDictInput.trim()) {
      onShowToast('Hãy nghe câu ví dụ FSRS và gõ lại trước khi kiểm tra.');
      return;
    }
    const aligned = alignDictationWords(activeFsrsSentence, fsrsDictInput);
    setFsrsDictChecked(aligned);
    onRecordDictationScore?.(aligned.matchPct);
    if (aligned.matchPct >= 85 && soundEffectsEnabled) playSuccessSound();
    onShowToast(
      `FSRS Auto Dictation ("${activeFsrsCard.word}"): ${aligned.matchPct}% (+${aligned.matchPct >= 80 ? 20 : 10} XP)`
    );
  };

  const maxWpmHist = Math.max(80, ...wpmHistory);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div className="seg seg-wrap">
          <button type="button" className={mode === 'typing' ? 'on' : ''} onClick={() => setMode('typing')}>
            Monkeytype Speed Vocabulary (60 từ)
          </button>
          <button type="button" className={mode === 'dictation' ? 'on' : ''} onClick={() => setMode('dictation')}>
            DailyDictation Nghe Chép ({SHADOWING_TRACKS.length} bài)
          </button>
          <button type="button" className={mode === 'fsrs-dictation' ? 'on' : ''} onClick={() => setMode('fsrs-dictation')}>
            FSRS Auto Dictation ({fsrsDictationPool.length} thẻ)
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {mode === 'typing' && (
            <button type="button" className={`gb sm ${zenMode ? 'hl' : ''}`} onClick={() => setZenMode((z) => !z)}>
              {zenMode ? 'Thoát Zen Mode' : 'Zen Focus Mode'}
            </button>
          )}
          <span className="tag">WPM: {wpm || bestWpm}</span>
          <span className="tag" style={{ color: 'var(--green)', background: 'var(--green-s)' }}>
            Accuracy: {accuracy}%
          </span>
          <span className="tag">Đã gõ: {completedCount} từ</span>
        </div>
      </div>

      {mode === 'typing' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {!zenMode && (
            <div className="filters" style={{ marginBottom: 0 }}>
              {QWERTY_DICTIONARY_PACKS.map((p, idx) => (
                <button
                  key={p.id}
                  type="button"
                  className={`fp ${idx === packIdx ? 'on' : ''}`}
                  onClick={() => {
                    setPackIdx(idx);
                    setItemIdx(0);
                    setTyped('');
                    startTimeRef.current = null;
                    lastKeyTimeRef.current = null;
                    setCorrectKeystrokes(0);
                    setTotalKeystrokes(0);
                  }}
                >
                  <span>{p.name}</span>
                  <span className="tag">{p.level}</span>
                </button>
              ))}
            </div>
          )}

          <div
            className="panel"
            style={{
              maxWidth: 740,
              width: '100%',
              margin: '0 auto',
              padding: zenMode ? '46px 24px' : '30px 24px',
              textAlign: 'center',
              borderColor: hadError ? 'var(--rose)' : undefined,
            }}
          >
            {!zenMode && (
              <div style={{ display: 'flex', justifyContent: 'center', gap: 8, marginBottom: 14 }}>
                <span className="tag">{pack.name}</span>
                <span className="tag">
                  {(itemIdx % pack.items.length) + 1}/{pack.items.length}
                </span>
              </div>
            )}

            <div className="mono" style={{ fontSize: 36, fontWeight: 700, letterSpacing: '0.09em', marginBottom: 8 }}>
              {currentItem.word.split('').map((ch, idx) => {
                const isDone = idx < typed.length;
                const isCaret = idx === typed.length;
                return (
                  <span
                    key={idx}
                    style={{
                      color: hadError ? 'var(--rose)' : isDone ? 'var(--green)' : 'var(--dim)',
                      borderBottom: isCaret ? '2px solid var(--cyan)' : '2px solid transparent',
                    }}
                  >
                    {ch}
                  </span>
                );
              })}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, marginBottom: 6 }}>
              <span className="mono" style={{ color: 'var(--cyan)', fontSize: 13 }}>{currentItem.ipa}</span>
              <button
                type="button"
                className="ib sm"
                aria-label={`Nghe phát âm từ ${currentItem.word}`}
                onClick={() => speakEnglish(currentItem.word)}
              >
                <IconVolume size={15} />
              </button>
            </div>

            <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 6 }}>{currentItem.meaningVi}</div>
            {!zenMode && (
              <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 18 }}>{currentItem.example}</div>
            )}

            <input
              id="qwerty-typing-input"
              name="qwertyTyped"
              aria-label="Gõ chính xác từ vựng tiếng Anh"
              autoFocus
              className="input-field mono"
              style={{
                width: '100%',
                maxWidth: 380,
                height: 40,
                textAlign: 'center',
                fontSize: 16,
                letterSpacing: '0.06em',
              }}
              value={typed}
              onChange={(e) => handleTypingChange(e.target.value)}
              placeholder="Gõ chính xác từng ký tự..."
            />

            {!zenMode && (
              <div style={{ marginTop: 22, paddingTop: 14, borderTop: '1px solid var(--line)' }}>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 8 }}>
                  Biểu đồ Tốc độ Gõ (Live WPM Sparkline)
                </div>
                <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'center', gap: 6, height: 48 }}>
                  {wpmHistory.length === 0 ? (
                    <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                      Hoàn thành từ đầu tiên để vẽ biểu đồ WPM thực tế của bạn.
                    </span>
                  ) : (
                    wpmHistory.map((val, idx) => (
                      <div
                        key={idx}
                        title={`${val} WPM`}
                        style={{
                          width: 14,
                          height: Math.max(8, Math.round((val / maxWpmHist) * 42)),
                          borderRadius: 4,
                          background: idx === wpmHistory.length - 1 ? 'var(--cyan)' : 'var(--indigo)',
                          opacity: idx === wpmHistory.length - 1 ? 1 : 0.65,
                        }}
                      />
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : mode === 'dictation' ? (
        <div className="panel" style={{ maxWidth: 800, width: '100%', margin: '0 auto', padding: 22, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="ph" style={{ marginBottom: 0 }}>
            <div>
              <b>{dictTrack.source}</b>
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                Nghe câu mẫu và chép lại chính xác từng từ · Bài {dictIdx + 1}/{SHADOWING_TRACKS.length}
              </div>
            </div>
            <button
              type="button"
              className="gb sm"
              onClick={() => {
                setDictIdx((i) => (i + 1) % SHADOWING_TRACKS.length);
                setDictInput('');
                setDictChecked(null);
              }}
            >
              Bài tiếp theo
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="pb" onClick={() => speakEnglish(dictTrack.text, { accent: dictTrack.accent, rate: 0.9 })}>
              <IconVolume size={14} />
              <span>Nghe câu ({dictTrack.accent})</span>
            </button>
            <button type="button" className="gb" onClick={() => speakEnglish(dictTrack.text, { accent: dictTrack.accent, rate: 0.75 })}>
              Nghe chậm (0.75x)
            </button>
            <button type="button" className="gb" onClick={() => setShowHint((h) => !h)}>
              {showHint ? 'Ẩn gợi ý chữ cái đầu' : 'Gợi ý chữ cái đầu'}
            </button>
          </div>

          {showHint && (
            <div className="mono" style={{ padding: 10, borderRadius: 10, background: 'var(--raised)', fontSize: 12.5, color: 'var(--cyan)' }}>
              {dictTrack.dictationHint}
            </div>
          )}

          <textarea
            id="dictation-answer-input"
            name="dictationInput"
            aria-label="Nhập nội dung nghe chép chính tả"
            className="textarea-field"
            rows={3}
            value={dictInput}
            onChange={(e) => setDictInput(e.target.value)}
            placeholder="Nhập lại toàn bộ câu bạn vừa nghe được..."
          />

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <button type="button" className="pb" onClick={checkDictation}>
              Kiểm tra &amp; Giải phẫu Connected Speech
            </button>
            {dictChecked && (
              <div style={{ fontSize: 13, fontWeight: 650 }}>
                Kết quả:{' '}
                <span className={dictChecked.matchPct >= 85 ? 'ok' : dictChecked.matchPct >= 60 ? 'warn' : 'low'}>
                  {dictChecked.matchPct}% chính xác
                </span>
              </div>
            )}
          </div>

          {dictChecked && (
            <div style={{ padding: 12, borderRadius: 10, background: 'var(--raised)', border: '1px solid var(--line)', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {dictChecked.wordComparison.map((wc, idx) => (
                  <span
                    key={idx}
                    className="tag"
                    style={{
                      fontSize: 12,
                      color: wc.match ? 'var(--green)' : 'var(--rose)',
                      background: wc.match ? 'var(--green-s)' : 'var(--rose-s)',
                    }}
                  >
                    {wc.expected}
                  </span>
                ))}
              </div>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>{dictTrack.translationVi}</div>

              <div style={{ borderTop: '1px solid var(--line)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontSize: 11, fontWeight: 650 }}>Chú ý nuốt âm / nối âm (Coach Notes):</div>
                {dictTrack.connectedSpeechBreakdown.map((cs, i) => (
                  <div key={i} style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    <b>{cs.raw}</b> <span className="mono" style={{ color: 'var(--cyan)' }}>{cs.naturalIpa}</span> — {cs.ruleVi}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="panel" style={{ maxWidth: 800, width: '100%', margin: '0 auto', padding: 22, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {activeFsrsCard ? (
            <>
              <div className="ph" style={{ marginBottom: 0 }}>
                <div>
                  <b>FSRS Auto Dictation · Bộ {activeFsrsCard.deck}</b>
                  <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                    Ưu tiên thẻ đến hạn &amp; thẻ hay quên · Thẻ {(fsrsDictIdx % fsrsDictationPool.length) + 1}/{fsrsDictationPool.length} · CEFR {activeFsrsCard.cefr}
                  </div>
                </div>
                <button
                  type="button"
                  className="gb sm"
                  onClick={() => {
                    setFsrsDictIdx((i) => (i + 1) % Math.max(1, fsrsDictationPool.length));
                    setFsrsDictInput('');
                    setFsrsDictChecked(null);
                  }}
                >
                  Thẻ tiếp theo
                </button>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="pb"
                  onClick={() => speakEnglish(activeFsrsSentence, { rate: 0.92 })}
                >
                  <IconVolume size={14} />
                  <span>Nghe câu ví dụ FSRS</span>
                </button>
                <button
                  type="button"
                  className="gb"
                  onClick={() => speakEnglish(activeFsrsSentence, { rate: 0.75 })}
                >
                  Nghe chậm (0.75x)
                </button>
                <button
                  type="button"
                  className="gb"
                  onClick={() => setFsrsShowHint((h) => !h)}
                >
                  {fsrsShowHint ? 'Ẩn gợi ý' : 'Gợi ý chữ cái đầu & Nghĩa'}
                </button>
              </div>

              {fsrsShowHint && (
                <div style={{ padding: 10, borderRadius: 10, background: 'var(--raised)', border: '1px solid var(--line)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div className="mono" style={{ fontSize: 12.5, color: 'var(--cyan)' }}>
                    {buildInitialLetterHint(activeFsrsSentence)}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    Từ khóa mục tiêu: <b>{activeFsrsCard.meaningVi}</b> ({activeFsrsCard.ipa})
                  </div>
                </div>
              )}

              <textarea
                id="fsrs-dictation-input"
                name="fsrsDictationInput"
                aria-label="Gõ lại câu ví dụ của thẻ FSRS"
                className="textarea-field"
                rows={3}
                value={fsrsDictInput}
                onChange={(e) => setFsrsDictInput(e.target.value)}
                placeholder="Nghe câu ví dụ chứa từ vựng FSRS của bạn và gõ lại chính xác..."
              />

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                <button type="button" className="pb" onClick={checkFsrsDictation}>
                  Kiểm tra FSRS Dictation
                </button>
                {fsrsDictChecked && (
                  <div style={{ fontSize: 13, fontWeight: 650 }}>
                    Kết quả:{' '}
                    <span className={fsrsDictChecked.matchPct >= 85 ? 'ok' : fsrsDictChecked.matchPct >= 60 ? 'warn' : 'low'}>
                      {fsrsDictChecked.matchPct}% chính xác
                    </span>
                  </div>
                )}
              </div>

              {fsrsDictChecked && (
                <div style={{ padding: 12, borderRadius: 10, background: 'var(--raised)', border: '1px solid var(--line)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {fsrsDictChecked.wordComparison.map((wc, idx) => (
                      <span
                        key={idx}
                        className="tag"
                        style={{
                          fontSize: 12,
                          color: wc.match ? 'var(--green)' : 'var(--rose)',
                          background: wc.match ? 'var(--green-s)' : 'var(--rose-s)',
                        }}
                      >
                        {wc.expected}
                      </span>
                    ))}
                  </div>
                  <div style={{ fontSize: 12.5 }}>
                    Từ trọng tâm: <b>{activeFsrsCard.word}</b>{' '}
                    <span className="mono" style={{ color: 'var(--cyan)' }}>{activeFsrsCard.ipa}</span> — {activeFsrsCard.meaningVi}
                  </div>
                  {activeFsrsCard.translationVi && (
                    <div style={{ fontSize: 12, color: 'var(--muted)' }}>{activeFsrsCard.translationVi}</div>
                  )}
                </div>
              )}
            </>
          ) : (
            <div style={{ fontSize: 13, color: 'var(--muted)', textAlign: 'center', padding: 16 }}>
              Chưa có thẻ FSRS nào sẵn sàng để luyện nghe chép tự động. Hãy thêm thẻ ở mục FSRS &amp; Từ vựng.
            </div>
          )}
        </div>
      )}
    </div>
  );
};
