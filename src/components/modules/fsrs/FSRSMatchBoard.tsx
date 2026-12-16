import React, { useEffect, useMemo, useRef, useState } from 'react';
import { isCardQueueEligible, type FsrsCard, type FsrsRating } from '../../../core/fsrs/fsrsEngine';
import { speakEnglish } from '../../../core/phonetics/speechIO';
import { playErrorSound, playSuccessSound } from '../../../core/phonetics/soundEffects';
import { IconCheck, IconClock } from '../../icons/Icons';

interface FSRSMatchBoardProps {
  cards: FsrsCard[];
  matchRound: number;
  matchBoardIds: string[];
  persistedBestSec?: number | null;
  quizScore: number;
  quizStreak: number;
  onScoreIncrement: () => void;
  onStreakReset: () => void;
  onRateCard: (cardId: string, rating: FsrsRating) => void;
  onStartRound: (nextRound: number) => void;
  onRoundComplete?: () => void;
  onUpdateBestSec?: (sec: number) => void;
  onShowToast: (msg: string) => void;
}

export const FSRSMatchBoard: React.FC<FSRSMatchBoardProps> = ({
  cards,
  matchRound,
  matchBoardIds,
  persistedBestSec = null,
  quizScore,
  quizStreak,
  onScoreIncrement,
  onStreakReset,
  onRateCard,
  onStartRound,
  onRoundComplete,
  onUpdateBestSec,
  onShowToast,
}) => {
  const [selectedMatchWordId, setSelectedMatchWordId] = useState<string | null>(null);
  const [matchedIds, setMatchedIds] = useState<string[]>([]);
  const [matchWrongId, setMatchWrongId] = useState<string | null>(null);
  const [matchMistakes, setMatchMistakes] = useState(0);
  const [matchSeconds, setMatchSeconds] = useState(0);
  const [localBestSec, setLocalBestSec] = useState<number | null>(persistedBestSec);
  const [sprint5Min, setSprint5Min] = useState(false);
  const [sprintRemaining, setSprintRemaining] = useState(300);
  const [sprintBoardsCleared, setSprintBoardsCleared] = useState(0);
  const matchWrongTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (persistedBestSec !== null && (localBestSec === null || persistedBestSec < localBestSec)) {
      setLocalBestSec(persistedBestSec);
    }
  }, [persistedBestSec, localBestSec]);

  useEffect(() => {
    setMatchedIds([]);
    setSelectedMatchWordId(null);
    setMatchWrongId(null);
    setMatchMistakes(0);
    setMatchSeconds(0);
  }, [matchRound, matchBoardIds]);

  useEffect(() => {
    return () => {
      if (matchWrongTimerRef.current) window.clearTimeout(matchWrongTimerRef.current);
    };
  }, []);

  const matchBoardCards = useMemo(() => {
    if (matchBoardIds.length > 0) {
      const byId = new Map(cards.map((c) => [c.id, c]));
      const resolved = matchBoardIds.map((id) => byId.get(id)).filter((c): c is FsrsCard => !!c && isCardQueueEligible(c));
      return resolved;
    }
    const eligible = cards.filter((c) => isCardQueueEligible(c));
    if (eligible.length === 0) return [];
    const offset = (matchRound * 6) % eligible.length;
    const rotated = [...eligible.slice(offset), ...eligible.slice(0, offset)];
    return rotated.slice(0, Math.min(6, rotated.length));
  }, [cards, matchBoardIds, matchRound]);

  const shuffledMatchMeanings = useMemo(() => {
    const arr = [...matchBoardCards];
    if (arr.length <= 1) return arr;
    let seed = (matchRound + 1) * 2654435761;
    for (let i = arr.length - 1; i > 0; i -= 1) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const j = seed % (i + 1);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    if (arr.every((c, idx) => c.id === matchBoardCards[idx]?.id)) {
      const first = arr.shift();
      if (first) arr.push(first);
    }
    return arr;
  }, [matchBoardCards, matchRound]);

  const activeMatchedCount = useMemo(
    () => matchBoardCards.filter((c) => matchedIds.includes(c.id)).length,
    [matchBoardCards, matchedIds]
  );

  const sprintExpired = sprint5Min && sprintRemaining <= 0;

  useEffect(() => {
    if (activeMatchedCount >= matchBoardCards.length) return;
    if (sprintExpired) return;
    const id = window.setInterval(() => {
      setMatchSeconds((s) => s + 1);
      if (sprint5Min) {
        setSprintRemaining((r) => (r > 0 ? r - 1 : 0));
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [activeMatchedCount, matchBoardCards.length, sprint5Min, sprintExpired]);

  if (matchBoardCards.length === 0) {
    return (
      <div className="bento-card" style={{ padding: 28, textAlign: 'center', alignItems: 'center' }}>
        <div style={{ fontSize: 15, fontWeight: 680 }}>Kho thẻ đang trống</div>
        <div style={{ fontSize: 13, color: 'var(--muted)' }}>Thêm thẻ từ vựng mới vào FSRS để chơi Speed Match Board.</div>
      </div>
    );
  }

  const sprintMm = String(Math.floor(sprintRemaining / 60)).padStart(2, '0');
  const sprintSs = String(sprintRemaining % 60).padStart(2, '0');

  return (
    <div className="bento-card-hero" style={{ maxWidth: 780, width: '100%', margin: '0 auto', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <span className="pill-stat cyan">
          Speed Match Board · {activeMatchedCount}/{matchBoardCards.length} cặp
        </span>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="pill-stat green">Đúng: {quizScore}</span>
          <span className="pill-stat amber">Combo: {quizStreak}x</span>
          <span className="pill-stat cyan mono">{matchSeconds}s</span>
          {localBestSec !== null && <span className="tag mono">Kỷ lục: {localBestSec}s</span>}
          <button
            type="button"
            className={`gb sm ${sprint5Min ? 'hl' : ''}`}
            onClick={() => {
              const next = !sprint5Min;
              setSprint5Min(next);
              setSprintRemaining(300);
              setSprintBoardsCleared(0);
              if (next && matchBoardCards.length > 0 && activeMatchedCount >= matchBoardCards.length) {
                onStartRound(matchRound + 1);
              }
              onShowToast(next ? 'Đã bật Chế độ Sprint 5 phút (Drops Style)!' : 'Đã tắt Sprint 5 phút');
            }}
          >
            <IconClock size={12} />
            <span className="mono">{sprint5Min ? `Sprint ${sprintMm}:${sprintSs}` : 'Sprint 5p'}</span>
          </button>
          <button
            type="button"
            className="gb sm"
            onClick={() => onStartRound(matchRound + 1)}
          >
            Đổi bộ thẻ
          </button>
        </div>
      </div>

      {sprint5Min && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '8px 12px',
            borderRadius: 11,
            background: 'var(--raised)',
            border: '1px solid var(--cyan)',
            fontSize: 12,
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <span>
            <b>5-Minute Countdown Sprint:</b> Đã dọn <b>{sprintBoardsCleared} bảng</b> · Combo hiện tại{' '}
            <b style={{ color: 'var(--amber)' }}>{quizStreak}x</b>
          </span>
          <span className="mono" style={{ color: sprintRemaining <= 30 ? 'var(--rose)' : 'var(--cyan)', fontWeight: 700 }}>
            {sprintRemaining === 0 ? 'Hết giờ!' : `Còn ${sprintMm}:${sprintSs}`}
          </span>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
          Chọn 1 từ tiếng Anh bên trái rồi ghép với nghĩa tiếng Việt tương ứng bên phải ({activeMatchedCount}/{matchBoardCards.length} cặp).
        </div>
        <div className="grid2">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {matchBoardCards.map((c) => {
              const isMatched = matchedIds.includes(c.id);
              const isSel = selectedMatchWordId === c.id;
              return (
                <button
                  key={`mw-${c.id}`}
                  type="button"
                  disabled={isMatched || (sprint5Min && sprintRemaining <= 0)}
                  className={`vocab-choice-btn ${isMatched ? 'is-correct' : ''}`}
                  style={{
                    borderColor: isSel ? 'var(--cyan)' : undefined,
                    background: isSel ? 'var(--cyan-s)' : undefined,
                    opacity: isMatched ? 0.55 : 1,
                  }}
                  onClick={() => {
                    setSelectedMatchWordId(c.id);
                    speakEnglish(c.word);
                  }}
                >
                  <span style={{ fontWeight: 680 }}>{c.word}</span>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--cyan)' }}>{c.ipa}</span>
                </button>
              );
            })}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {shuffledMatchMeanings.map((c) => {
              const isMatched = matchedIds.includes(c.id);
              const isWrong = matchWrongId === c.id;
              return (
                <button
                  key={`mm-${c.id}`}
                  type="button"
                  disabled={isMatched || (sprint5Min && sprintRemaining <= 0)}
                  className={`vocab-choice-btn ${isMatched ? 'is-correct' : isWrong ? 'is-wrong' : ''}`}
                  style={{ opacity: isMatched ? 0.55 : 1 }}
                  onClick={() => {
                    if (!selectedMatchWordId) {
                      onShowToast('Chọn một từ tiếng Anh bên trái trước nhé!');
                      return;
                    }
                    if (selectedMatchWordId === c.id) {
                      playSuccessSound();
                      const nextMatched = matchedIds.includes(c.id) ? matchedIds : [...matchedIds, c.id];
                      const nextActiveMatched = matchBoardCards.filter((card) => nextMatched.includes(card.id)).length;
                      setMatchedIds(nextMatched);
                      setSelectedMatchWordId(null);
                      onScoreIncrement();
                      onRateCard(c.id, 3);
                      if (nextActiveMatched >= matchBoardCards.length && matchBoardCards.length > 0) {
                        if (sprint5Min) setSprintBoardsCleared((n) => n + 1);
                        const best = localBestSec === null ? matchSeconds : Math.min(localBestSec, matchSeconds);
                        setLocalBestSec(best);
                        if (persistedBestSec === null || matchSeconds < persistedBestSec) {
                          onUpdateBestSec?.(matchSeconds);
                        }
                        onRoundComplete?.();
                      }
                    } else {
                      playErrorSound();
                      onStreakReset();
                      setMatchMistakes((m) => m + 1);
                      setMatchWrongId(c.id);
                      if (matchWrongTimerRef.current) window.clearTimeout(matchWrongTimerRef.current);
                      matchWrongTimerRef.current = window.setTimeout(() => setMatchWrongId(null), 450);
                    }
                  }}
                >
                  <span>{c.meaningVi}</span>
                  {isMatched && <IconCheck size={14} />}
                </button>
              );
            })}
          </div>
        </div>
        {matchBoardCards.length > 0 && activeMatchedCount >= matchBoardCards.length && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '12px 14px',
              borderRadius: 12,
              background: 'var(--green-s)',
              color: 'var(--green)',
              fontWeight: 640,
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <span>
              Xuất sắc! Hoàn thành bảng ghép cặp trong {matchSeconds} giây
              {matchMistakes === 0 ? ' (0 lỗi · Chuẩn xác!)' : ` (${matchMistakes} lần nhầm)`}
            </span>
            <button
              type="button"
              className="pb sm"
              onClick={() => onStartRound(matchRound + 1)}
            >
              Chơi ván mới →
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
