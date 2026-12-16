import React, { useEffect, useMemo, useRef, useState } from 'react';
import { isCardQueueEligible, type FsrsCard } from '../../core/fsrs/fsrsEngine';
import { speakBilingual, speakEnglish, speakVietnamese, stopSpeaking } from '../../core/phonetics/speechIO';
import { IconClock, IconHeadphones, IconPlay, IconRepeat, IconVolume } from '../icons/Icons';

interface FloatingMiniDockProps {
  cards: FsrsCard[];
  onAddStudyMinutes: (mins: number) => void;
  onShowToast: (msg: string) => void;
}

export const FloatingMiniDock: React.FC<FloatingMiniDockProps> = ({
  cards,
  onAddStudyMinutes,
  onShowToast,
}) => {
  const eligibleCards = useMemo(() => {
    const now = Date.now();
    const eligible = cards.filter((c) => isCardQueueEligible(c, now));
    const dueFirst = eligible.filter((c) => c.state === 'new' || c.due <= now);
    const rest = eligible.filter((c) => c.state !== 'new' && c.due > now);
    return [...dueFirst, ...rest];
  }, [cards]);
  const eligibleCardsRef = useRef(eligibleCards);
  eligibleCardsRef.current = eligibleCards;

  const [secondsLeft, setSecondsLeft] = useState(25 * 60);
  const [timerRunning, setTimerRunning] = useState(false);
  const [audioLooping, setAudioLooping] = useState(false);
  const [bilingualLoop, setBilingualLoop] = useState(true);
  const [commuteMode, setCommuteMode] = useState(false);
  const [loopIndex, setLoopIndex] = useState(0);
  const wasLoopingRef = useRef(false);

  // Pure countdown tick (zero side effects inside state updater)
  useEffect(() => {
    if (!timerRunning) return;
    const id = window.setInterval(() => {
      setSecondsLeft((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [timerRunning]);

  useEffect(() => {
    if (!timerRunning || secondsLeft > 0) return;
    setTimerRunning(false);
    setSecondsLeft(25 * 60);
    onAddStudyMinutes(25);
    onShowToast('Hoàn thành phiên Pomodoro 25 phút (+25m & +250 XP)');
  }, [timerRunning, secondsLeft, onAddStudyMinutes, onShowToast]);

  // Stop active playback cleanly if all eligible cards are suspended/buried/deleted mid-session
  useEffect(() => {
    if (audioLooping && eligibleCards.length === 0) {
      if (wasLoopingRef.current) {
        wasLoopingRef.current = false;
        stopSpeaking();
      }
      setAudioLooping(false);
    }
  }, [audioLooping, eligibleCards.length]);

  // Hands-free FSRS Audio Loop & Bilingual Audio Commute Mode (EN word -> pause -> EN example -> VI meaning -> auto-advance)
  useEffect(() => {
    const currentCards = eligibleCardsRef.current;
    if (!audioLooping || currentCards.length === 0) {
      if (wasLoopingRef.current) {
        wasLoopingRef.current = false;
        stopSpeaking();
      }
      return;
    }
    wasLoopingRef.current = true;
    const card = currentCards[loopIndex % currentCards.length];
    let cancelled = false;
    const timers: number[] = [];

    const after = (ms: number, fn: () => void) => {
      const t = window.setTimeout(() => {
        if (!cancelled) fn();
      }, ms);
      timers.push(t);
    };

    const cleanSentence = card.clozeSentence.replace(/\{\{|\}\}/g, '').trim();
    const meaningVi = card.meaningVi.trim();
    const scheduleNext = () => {
      after(commuteMode ? 1200 : 900, () => {
        setLoopIndex((i) => i + 1);
      });
    };

    if (commuteMode) {
      // Bilingual Audio Commute Sequence: EN word -> 650ms pause -> EN example -> 500ms pause -> VI meaning (when bilingualLoop ON) -> auto-advance
      const speakMeaningOrNext = () => {
        if (cancelled) return;
        if (bilingualLoop && meaningVi) {
          after(500, () => {
            speakVietnamese(meaningVi, {
              onEnd: scheduleNext,
            });
          });
        } else {
          scheduleNext();
        }
      };

      speakEnglish(card.word, {
        rate: 0.92,
        onEnd: () => {
          if (cancelled) return;
          if (cleanSentence) {
            after(650, () => {
              speakEnglish(cleanSentence, {
                rate: 0.94,
                onEnd: speakMeaningOrNext,
              });
            });
          } else {
            speakMeaningOrNext();
          }
        },
      });
    } else if (bilingualLoop && meaningVi) {
      speakBilingual(cleanSentence ? `${card.word}. ${cleanSentence}` : card.word, meaningVi, {
        rate: 0.94,
        onEnd: scheduleNext,
      });
    } else {
      speakEnglish(cleanSentence ? `${card.word}. ${cleanSentence}` : card.word, {
        rate: 0.94,
        onEnd: scheduleNext,
      });
    }

    return () => {
      cancelled = true;
      timers.forEach((t) => window.clearTimeout(t));
      if (wasLoopingRef.current) {
        wasLoopingRef.current = false;
        stopSpeaking();
      }
    };
  }, [audioLooping, bilingualLoop, commuteMode, loopIndex]);

  const mm = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
  const ss = String(secondsLeft % 60).padStart(2, '0');
  const currentCard = eligibleCards[loopIndex % Math.max(1, eligibleCards.length)];

  return (
    <div className="floating-mini-dock hide-mobile">
      <button
        type="button"
        className={`gb sm ${timerRunning ? 'hl' : ''}`}
        onClick={() => setTimerRunning((r) => !r)}
        title="Bật/tắt đồng hồ tập trung Pomodoro 25 phút"
      >
        <IconClock size={12} />
        <span className="mono">{mm}:{ss}</span>
      </button>

      <div style={{ width: 1, height: 16, background: 'var(--line)' }} />

      <button
        type="button"
        className={`gb sm ${audioLooping ? 'hl' : ''}`}
        disabled={eligibleCards.length === 0}
        onClick={() => {
          if (audioLooping) stopSpeaking();
          setAudioLooping((v) => !v);
        }}
        title={commuteMode ? 'Nghe rảnh tay Commute (Từ EN → Câu ví dụ → Nghĩa VI)' : 'Nghe lặp thụ động từ vựng FSRS'}
      >
        {audioLooping ? <IconRepeat size={12} /> : <IconPlay size={12} />}
        <span>{audioLooping && currentCard ? currentCard.word : commuteMode ? 'Phát Commute' : 'Audio Loop'}</span>
      </button>

      <button
        type="button"
        className={`gb sm ${commuteMode ? 'hl' : ''}`}
        aria-pressed={commuteMode}
        onClick={() => {
          const next = !commuteMode;
          setCommuteMode(next);
          if (next) {
            setBilingualLoop(true);
            if (eligibleCards.length > 0) {
              setAudioLooping(true);
              onShowToast('Chế độ Bilingual Audio Commute: Từ EN → Nghỉ → Ví dụ EN → Nghĩa VI → Tự chuyển');
            } else {
              onShowToast('Chưa có thẻ đủ điều kiện để phát Audio Commute.');
            }
          } else if (audioLooping) {
            stopSpeaking();
            setAudioLooping(false);
          }
        }}
        title="Bật/tắt Chế độ Audio Commute song ngữ (EN từ → nghỉ → EN ví dụ → VI nghĩa)"
      >
        <span>Commute</span>
      </button>

      <button
        type="button"
        className={`ib sm ${bilingualLoop ? 'active' : ''}`}
        aria-pressed={bilingualLoop}
        onClick={() => setBilingualLoop((v) => !v)}
        title={bilingualLoop ? 'Đang bật Podcast song ngữ (EN + VieNeu VI)' : 'Đang phát chỉ tiếng Anh'}
        aria-label="Bật tắt phát lặp song ngữ"
      >
        <IconHeadphones size={13} />
      </button>

      {currentCard && (
        <button
          type="button"
          className="ib sm"
          onClick={() => speakEnglish(currentCard.word)}
          title="Đọc từ hiện tại"
          aria-label={`Đọc từ ${currentCard.word}`}
        >
          <IconVolume size={13} />
        </button>
      )}
    </div>
  );
};
