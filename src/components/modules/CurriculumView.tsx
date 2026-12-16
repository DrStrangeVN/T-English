import React, { useDeferredValue, useMemo, useState } from 'react';
import {
  CURRICULUM_UNITS,
  evaluatePlacementScore,
  PLACEMENT_TEST_QUESTIONS,
} from '../../data/curriculumData';
import { PHRASAL_VERBS_VAULT, type PhrasalVerbItem } from '../../data/phrasalVerbs';
import type { MemoryLedgerItem } from '../../core/ai/tutorService';
import { speakBilingual, speakEnglish, triggerHaptic } from '../../core/phonetics/speechIO';
import { playErrorSound, playSuccessSound } from '../../core/phonetics/soundEffects';
import { IconCheck, IconHeadphones, IconPlus, IconVolume } from '../icons/Icons';

interface CurriculumViewProps {
  completedUnitIds: string[];
  cefrLevel: string;
  memoryLedger?: MemoryLedgerItem[];
  onResolveLedgerItem?: (id: string) => void;
  onDeleteLedgerItem?: (id: string) => void;
  onCompleteUnit: (unitId: string) => void;
  onSavePlacementLevel: (cefr: string) => void;
  onSavePhraseToFsrs?: (input: {
    word: string;
    ipa: string;
    meaningVi: string;
    clozeSentence: string;
    translationVi: string;
    deck: string;
  }) => void;
  onShowToast: (msg: string) => void;
}

const FALLBACK_SMART_DRILLS: Array<{
  id: string;
  mistakePattern: string;
  badSentence: string;
  expectedFix: string;
  tipVi: string;
}> = [
  {
    id: 'fb-smart-1',
    mistakePattern: 'discuss about -> discuss',
    badSentence: 'Let us discuss about the architecture roadmap today.',
    expectedFix: 'discuss the architecture roadmap',
    tipVi: 'Động từ "discuss" là ngoại động từ, không dùng giới từ "about" phía sau.',
  },
  {
    id: 'fb-smart-2',
    mistakePattern: 'I am agree -> I agree',
    badSentence: 'I am agree that local-first caching improves speed.',
    expectedFix: 'i agree',
    tipVi: 'Không dùng to-be "am/is/are" trước động từ thường "agree".',
  },
  {
    id: 'fb-smart-3',
    mistakePattern: 'despite of -> despite',
    badSentence: 'Despite of the tight deadline, we shipped on time.',
    expectedFix: 'despite the tight deadline',
    tipVi: 'Chỉ dùng "despite" (không "of") hoặc "in spite of".',
  },
];

export const CurriculumView: React.FC<CurriculumViewProps> = ({
  completedUnitIds,
  cefrLevel,
  memoryLedger = [],
  onResolveLedgerItem,
  onDeleteLedgerItem,
  onCompleteUnit,
  onSavePlacementLevel,
  onSavePhraseToFsrs,
  onShowToast,
}) => {
  const [mode, setMode] = useState<'units' | 'placement' | 'phrases' | 'smart'>('units');
  const [smartAnswers, setSmartAnswers] = useState<Record<string, string>>({});
  const [smartStatus, setSmartStatus] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const [unitIdx, setUnitIdx] = useState(0);
  const [drillInput, setDrillInput] = useState('');
  const [drillResult, setDrillResult] = useState<null | boolean>(null);
  const [quizChoices, setQuizChoices] = useState<Record<number, number>>({});
  const [phraseCategory, setPhraseCategory] = useState<'All' | PhrasalVerbItem['category']>('All');
  const [phraseQuery, setPhraseQuery] = useState('');
  const deferredPhraseQuery = useDeferredValue(phraseQuery);

  const [placementAnswers, setPlacementAnswers] = useState<Record<string, number>>({});
  const [placementSubmitted, setPlacementSubmitted] = useState(false);

  const unit = CURRICULUM_UNITS[unitIdx] ?? CURRICULUM_UNITS[0];

  const filteredPhrases = useMemo(() => {
    const q = deferredPhraseQuery.trim().toLowerCase();
    return PHRASAL_VERBS_VAULT.filter((p) => {
      const catOk = phraseCategory === 'All' || p.category === phraseCategory;
      const qOk =
        !q ||
        p.phrase.toLowerCase().includes(q) ||
        p.meaningVi.toLowerCase().includes(q) ||
        p.example.toLowerCase().includes(q);
      return catOk && qOk;
    });
  }, [phraseCategory, deferredPhraseQuery]);

  const answeredCount = Object.keys(placementAnswers).length;
  const allPlacementAnswered = answeredCount === PLACEMENT_TEST_QUESTIONS.length;

  const placementResult = useMemo(() => {
    let correct = 0;
    PLACEMENT_TEST_QUESTIONS.forEach((q) => {
      if (placementAnswers[q.id] === q.correctIdx) correct += 1;
    });
    return {
      correct,
      total: PLACEMENT_TEST_QUESTIONS.length,
      ...evaluatePlacementScore(correct, PLACEMENT_TEST_QUESTIONS.length),
    };
  }, [placementAnswers]);

  const handleCheckDrill = () => {
    const norm = (s: string) => s.trim().toLowerCase().replace(/[.!?]+$/g, '');
    const ok =
      unit.transformationDrill.acceptedAnswers.some((a) => norm(a) === norm(drillInput)) ||
      norm(drillInput).includes(norm(unit.transformationDrill.hintKeyword));
    setDrillResult(ok);
    if (ok) {
      playSuccessSound();
      triggerHaptic('success');
      onShowToast('Chính xác! Cấu trúc câu đã chuẩn bản xứ.');
    }
  };

  const unresolvedLedger = useMemo(
    () => memoryLedger.filter((m) => !m.resolved),
    [memoryLedger]
  );

  const allQuizCorrect = unit.quiz.every((q, idx) => quizChoices[idx] === q.answerIdx);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div className="seg seg-wrap">
          <button type="button" className={mode === 'units' ? 'on' : ''} onClick={() => setMode('units')}>
            Lộ trình CEFR A1 → C2 ({completedUnitIds.length}/{CURRICULUM_UNITS.length} Units)
          </button>
          <button type="button" className={mode === 'placement' ? 'on' : ''} onClick={() => setMode('placement')}>
            Kiểm tra Xếp lớp (12 câu)
          </button>
          <button type="button" className={mode === 'phrases' ? 'on' : ''} onClick={() => setMode('phrases')}>
            Phrasal Verbs &amp; Idioms ({PHRASAL_VERBS_VAULT.length})
          </button>
          <button type="button" className={mode === 'smart' ? 'on' : ''} onClick={() => setMode('smart')}>
            Ôn Lỗi Yếu (Smart Review{unresolvedLedger.length > 0 ? ` · ${unresolvedLedger.length}` : ''})
          </button>
        </div>

        <span className="tag" style={{ color: 'var(--cyan)', background: 'var(--cyan-s)' }}>
          Trình độ hiện tại: CEFR {cefrLevel}
        </span>
      </div>

      {mode === 'units' ? (
        <div className="split-2">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
            <div className="filters" style={{ marginBottom: 0 }}>
              {CURRICULUM_UNITS.map((u, idx) => {
                const done = completedUnitIds.includes(u.id);
                return (
                  <button
                    key={u.id}
                    type="button"
                    className={`fp ${idx === unitIdx ? 'on' : ''}`}
                    onClick={() => {
                      setUnitIdx(idx);
                      setDrillInput('');
                      setDrillResult(null);
                      setQuizChoices({});
                    }}
                  >
                    <span>Unit {u.unitNumber}: {u.cefr}</span>
                    {done && <IconCheck size={12} />}
                  </button>
                );
              })}
            </div>

            <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="ph" style={{ marginBottom: 0 }}>
                <div>
                  <b>Unit {unit.unitNumber}: {unit.title}</b>
                  <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>{unit.subtitleVi}</div>
                </div>
                <span className="tag">{unit.cefr} · {unit.estimatedMin}p</span>
              </div>

              <div style={{ padding: 12, borderRadius: 12, background: 'var(--raised)', border: '1px solid var(--line)' }}>
                <div style={{ fontSize: 10.5, fontWeight: 650, color: 'var(--cyan)', textTransform: 'uppercase', marginBottom: 4 }}>
                  Grammar Blueprint Formula
                </div>
                <div className="mono" style={{ fontSize: 12.5, fontWeight: 650, marginBottom: 6 }}>
                  {unit.grammarBlueprint.formula}
                </div>
                <div style={{ fontSize: 12 }}>{unit.grammarBlueprint.usageVi}</div>
                <div style={{ fontSize: 11.5, color: 'var(--amber)', marginTop: 6 }}>
                  <b>Lỗi hay gặp:</b> {unit.grammarBlueprint.commonMistakeVi}
                </div>
              </div>

              <div>
                <div style={{ fontSize: 11.5, fontWeight: 620, color: 'var(--muted)', marginBottom: 6 }}>
                  Mẫu câu trọng tâm (bấm để nghe phát âm chuẩn):
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {unit.keyPatterns.map((pat, i) => (
                    <div
                      key={i}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '8px 10px',
                        borderRadius: 10,
                        border: '1px solid var(--line)',
                        background: 'var(--raised)',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600, fontSize: 12.5 }}>{pat.en}</div>
                        <div style={{ fontSize: 11, color: 'var(--muted)' }}>{pat.vi}</div>
                      </div>
                      <button
                        type="button"
                        className="ib sm"
                        aria-label={`Nghe mẫu câu: ${pat.en}`}
                        onClick={() => speakEnglish(pat.en)}
                      >
                        <IconVolume size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
            <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <label htmlFor="curriculum-drill-input" style={{ fontWeight: 650 }}>
                Bài tập Viết lại câu (Sentence Transformation)
              </label>
              <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                {unit.transformationDrill.promptEn}
              </div>
              <input
                id="curriculum-drill-input"
                name="curriculum-drill"
                className="input-field"
                value={drillInput}
                onChange={(e) => setDrillInput(e.target.value)}
                placeholder={`Gợi ý từ khóa: ${unit.transformationDrill.hintKeyword}...`}
              />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="pb sm" onClick={handleCheckDrill}>
                  Kiểm tra câu
                </button>
                {drillResult !== null && (
                  <span style={{ fontSize: 12, fontWeight: 620, color: drillResult ? 'var(--green)' : 'var(--rose)' }}>
                    {drillResult ? 'Chuẩn xác!' : `Đáp án mẫu: "${unit.transformationDrill.acceptedAnswers[0]}"`}
                  </span>
                )}
              </div>
              {drillResult !== null && (
                <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  {unit.transformationDrill.explanationVi}
                </div>
              )}
            </div>

            <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="ph" style={{ marginBottom: 0 }}>
                <b>Kiểm tra Hoàn thành Unit {unit.unitNumber}</b>
              </div>
              {unit.quiz.map((q, qIdx) => {
                const picked = quizChoices[qIdx];
                return (
                  <div
                    key={qIdx}
                    style={{
                      padding: 10,
                      borderRadius: 10,
                      border: '1px solid var(--line)',
                      background: 'var(--raised)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ fontWeight: 600, fontSize: 12.5 }}>{q.q}</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {q.options.map((opt, oIdx) => {
                        const isPicked = picked === oIdx;
                        const isRight = oIdx === q.answerIdx;
                        return (
                          <button
                            key={oIdx}
                            type="button"
                            className="gb sm"
                            style={{
                              justifyContent: 'flex-start',
                              height: 'auto',
                              padding: '6px 10px',
                              textAlign: 'left',
                              borderColor: isPicked ? (isRight ? 'var(--green)' : 'var(--rose)') : undefined,
                              color: isPicked ? (isRight ? 'var(--green)' : 'var(--rose)') : undefined,
                            }}
                            onClick={() => setQuizChoices((prev) => ({ ...prev, [qIdx]: oIdx }))}
                          >
                            {opt}
                          </button>
                        );
                      })}
                    </div>
                    {picked !== undefined && (
                      <div style={{ fontSize: 11, color: 'var(--muted)' }}>{q.explainVi}</div>
                    )}
                  </div>
                );
              })}

              <button
                type="button"
                className="pb"
                disabled={!allQuizCorrect}
                style={{ opacity: allQuizCorrect ? 1 : 0.55 }}
                onClick={() => {
                  onCompleteUnit(unit.id);
                  playSuccessSound();
                }}
              >
                <IconCheck size={14} />
                <span>
                  {completedUnitIds.includes(unit.id)
                    ? `Đã hoàn thành Unit ${unit.unitNumber}`
                    : `Hoàn thành Unit ${unit.unitNumber}`}
                </span>
              </button>
            </div>
          </div>
        </div>
      ) : mode === 'placement' ? (
        /* Adaptive Placement Test View */
        <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="ph" style={{ marginBottom: 0 }}>
            <div>
              <b>Bài Kiểm Tra Xếp Lớp CEFR A1 → C2 (12 Câu)</b>
              <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                Hoàn thành đầy đủ 12 câu để đánh giá chính xác Ngữ pháp, Từ vựng, Phát âm và Đọc hiểu
              </div>
            </div>
            <span className="tag">
              Đã chọn {answeredCount}/{PLACEMENT_TEST_QUESTIONS.length}
            </span>
          </div>

          <div className="cards">
            {PLACEMENT_TEST_QUESTIONS.map((q, idx) => {
              const picked = placementAnswers[q.id];
              return (
                <div key={q.id} className="card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="tag">Câu {idx + 1} · {q.skill}</span>
                    <span className="tag">{q.cefrWeight}</span>
                  </div>
                  <div style={{ fontWeight: 600, fontSize: 12.5 }}>{q.question}</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {q.options.map((opt, oIdx) => {
                      const isPicked = picked === oIdx;
                      const showCheck = placementSubmitted && oIdx === q.correctIdx;
                      const showWrong = placementSubmitted && isPicked && oIdx !== q.correctIdx;
                      return (
                        <button
                          key={oIdx}
                          type="button"
                          className={`gb sm ${isPicked && !placementSubmitted ? 'hl' : ''}`}
                          style={{
                            justifyContent: 'flex-start',
                            height: 'auto',
                            padding: '6px 10px',
                            textAlign: 'left',
                            borderColor: showCheck ? 'var(--green)' : showWrong ? 'var(--rose)' : undefined,
                            color: showCheck ? 'var(--green)' : showWrong ? 'var(--rose)' : undefined,
                          }}
                          onClick={() =>
                            !placementSubmitted &&
                            setPlacementAnswers((prev) => ({ ...prev, [q.id]: oIdx }))
                          }
                        >
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                  {placementSubmitted && (
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>{q.explanationVi}</div>
                  )}
                </div>
              );
            })}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, borderTop: '1px solid var(--line)', paddingTop: 12 }}>
            {!placementSubmitted ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="pb"
                  disabled={!allPlacementAnswered}
                  style={{ opacity: allPlacementAnswered ? 1 : 0.5, cursor: allPlacementAnswered ? 'pointer' : 'not-allowed' }}
                  onClick={() => {
                    if (!allPlacementAnswered) return;
                    setPlacementSubmitted(true);
                    onSavePlacementLevel(placementResult.cefr);
                    playSuccessSound();
                  }}
                >
                  Nộp bài &amp; Xếp hạng CEFR
                </button>
                {!allPlacementAnswered && (
                  <span style={{ fontSize: 11.5, color: 'var(--amber)' }}>
                    Còn thiếu {PLACEMENT_TEST_QUESTIONS.length - answeredCount} câu chưa chọn đáp án.
                  </span>
                )}
              </div>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--green)' }}>
                    Kết quả: {placementResult.correct}/{placementResult.total} câu đúng → CEFR {placementResult.cefr} (IELTS ~ {placementResult.ieltsEstimate})
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
                    {placementResult.recommendationVi}
                  </div>
                </div>
                <button
                  type="button"
                  className="gb"
                  onClick={() => {
                    setPlacementSubmitted(false);
                    setPlacementAnswers({});
                  }}
                >
                  Làm lại bài test
                </button>
              </div>
            )}
          </div>
        </div>
      ) : mode === 'smart' ? (
        /* Busuu-style Weak-Grammar Smart Review turning Memory Ledger mistakes into interactive correction drills */
        <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="ph" style={{ marginBottom: 0 }}>
            <div>
              <b>Ôn Lỗi Yếu Thông minh (Busuu Smart Grammar Review)</b>
              <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                {unresolvedLedger.length > 0
                  ? `Tự động biến ${unresolvedLedger.length} lỗi chưa khắc phục trong AI Memory Ledger thành bài tập sửa câu — vượt qua để tự đánh dấu Đã khắc phục!`
                  : 'Tuyệt vời! Bạn đã xử lý sạch toàn bộ lỗi trong Memory Ledger — luyện thêm 3 bài ôn củng cố bên dưới nhé.'}
              </div>
            </div>
            <span className="pill-stat amber">{unresolvedLedger.length} lỗi chờ sửa</span>
          </div>

          {unresolvedLedger.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {unresolvedLedger.map((item) => {
                const [wrongPartRaw = item.mistakePattern, rightPartRaw = ''] = item.mistakePattern.split('->');
                const wrongPart = wrongPartRaw.trim();
                const rightPart = rightPartRaw.trim();
                const val = smartAnswers[item.id] ?? '';
                const status = smartStatus[item.id];
                return (
                  <div
                    key={item.id}
                    style={{
                      padding: 12,
                      borderRadius: 12,
                      background: 'var(--raised)',
                      border: '1px solid var(--line)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                      <div>
                        <span className="tag" style={{ color: 'var(--rose)', background: 'var(--rose-s)', marginRight: 6 }}>
                          Mẫu lỗi: {wrongPart}
                        </span>
                        <span className="tag">Mục tiêu: {item.targetVocab}</span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 11, color: 'var(--muted)' }}>{item.userGoal}</span>
                        {onResolveLedgerItem && (
                          <button
                            type="button"
                            className="gb sm"
                            aria-label={`Hoàn tất mục ${item.mistakePattern}`}
                            onClick={() => {
                              onResolveLedgerItem(item.id);
                              onShowToast(`Đã đánh dấu khắc phục "${item.mistakePattern}"`);
                            }}
                          >
                            Đánh dấu xong
                          </button>
                        )}
                        {onDeleteLedgerItem && (
                          <button
                            type="button"
                            className="gb sm"
                            style={{ color: 'var(--rose)' }}
                            aria-label={`Xóa mục lỗi ${item.mistakePattern}`}
                            onClick={() => {
                              onDeleteLedgerItem(item.id);
                              onShowToast(`Đã xóa mục "${item.mistakePattern}" khỏi Memory Ledger`);
                            }}
                          >
                            Xóa
                          </button>
                        )}
                      </div>
                    </div>

                    <div style={{ fontSize: 12.5 }}>
                      Hãy viết lại câu đúng không mắc lỗi <b style={{ color: 'var(--rose)' }}>&ldquo;{wrongPart}&rdquo;</b>
                      {rightPart ? ` (gợi ý dùng "${rightPart}")` : ''}:
                    </div>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <input
                        aria-label={`Sửa lỗi ${item.mistakePattern}`}
                        className="input-field"
                        style={{ flex: '1 1 240px' }}
                        value={val}
                        onChange={(e) => setSmartAnswers((prev) => ({ ...prev, [item.id]: e.target.value }))}
                        placeholder={rightPart ? `VD: We need to ${rightPart}...` : `Nhập câu đúng với "${item.targetVocab}"...`}
                      />
                      <button
                        type="button"
                        className="pb sm"
                        onClick={() => {
                          const norm = val.trim().toLowerCase();
                          const stillWrong = wrongPart.length >= 4 && norm.includes(wrongPart.toLowerCase());
                          const hasRight = rightPart
                            ? norm.includes(rightPart.toLowerCase())
                            : norm.includes(item.targetVocab.toLowerCase());
                          if (norm.length >= 4 && !stillWrong && hasRight) {
                            playSuccessSound();
                            triggerHaptic('success');
                            setSmartStatus((prev) => ({
                              ...prev,
                              [item.id]: { ok: true, msg: 'Chuẩn xác! Đã tự động đánh dấu lỗi này là Đã khắc phục trong Memory Ledger.' },
                            }));
                            onResolveLedgerItem?.(item.id);
                            onShowToast(`Đã khắc phục lỗi "${item.mistakePattern}"!`);
                          } else {
                            playErrorSound();
                            setSmartStatus((prev) => ({
                              ...prev,
                              [item.id]: {
                                ok: false,
                                msg: `Chưa đạt — hãy bỏ "${wrongPart}" và dùng đúng "${rightPart || item.targetVocab}".`,
                              },
                            }));
                          }
                        }}
                      >
                        Kiểm tra &amp; Đánh dấu Đã sửa
                      </button>
                    </div>

                    {status && (
                      <div style={{ fontSize: 12, color: status.ok ? 'var(--green)' : 'var(--rose)', fontWeight: 560 }}>
                        {status.msg}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {FALLBACK_SMART_DRILLS.map((fb) => {
                const val = smartAnswers[fb.id] ?? '';
                const status = smartStatus[fb.id];
                return (
                  <div
                    key={fb.id}
                    style={{
                      padding: 12,
                      borderRadius: 12,
                      background: 'var(--raised)',
                      border: '1px solid var(--line)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 7,
                    }}
                  >
                    <div style={{ fontSize: 12.5 }}>
                      Sửa câu sai: <span style={{ color: 'var(--rose)' }}>&ldquo;{fb.badSentence}&rdquo;</span>
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <input
                        aria-label={`Ôn củng cố ${fb.mistakePattern}`}
                        className="input-field"
                        style={{ flex: '1 1 220px' }}
                        value={val}
                        onChange={(e) => setSmartAnswers((prev) => ({ ...prev, [fb.id]: e.target.value }))}
                        placeholder="Viết lại câu chuẩn ngữ pháp..."
                      />
                      <button
                        type="button"
                        className="gb sm hl"
                        onClick={() => {
                          const ok = val.trim().toLowerCase().includes(fb.expectedFix);
                          if (ok) playSuccessSound();
                          else playErrorSound();
                          setSmartStatus((prev) => ({
                            ...prev,
                            [fb.id]: { ok, msg: ok ? `Chuẩn xác! ${fb.tipVi}` : `Gợi ý: ${fb.tipVi}` },
                          }));
                        }}
                      >
                        Kiểm tra
                      </button>
                    </div>
                    {status && (
                      <div style={{ fontSize: 12, color: status.ok ? 'var(--green)' : 'var(--amber)' }}>
                        {status.msg}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* Native Phrasal Verbs & Business/Tech Idioms Vault */
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="compact-picker">
            <div className="compact-picker-scroll">
              {(['All', 'Tech & Work', 'Daily Native', 'IELTS Speaking', 'Negotiation'] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={`fp ${phraseCategory === cat ? 'on' : ''}`}
                  onClick={() => setPhraseCategory(cat)}
                >
                  {cat}
                </button>
              ))}
            </div>
            <input
              aria-label="Tìm cụm động từ và thành ngữ bản xứ"
              className="f-q"
              value={phraseQuery}
              onChange={(e) => setPhraseQuery(e.target.value)}
              placeholder="Tìm phrasal verb, nghĩa..."
            />
          </div>

          <div className="cards">
            {filteredPhrases.map((pv) => (
              <div key={pv.id} className="card">
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                  <div>
                    <div style={{ fontSize: 16, fontWeight: 720, letterSpacing: '-0.015em' }}>{pv.phrase}</div>
                    <div className="mono" style={{ fontSize: 11.5, color: 'var(--cyan)' }}>
                      {pv.ipa} · {pv.category}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <span className="tag">{pv.cefr}</span>
                    <button
                      type="button"
                      className="ib sm"
                      aria-label={`Nghe cụm từ ${pv.phrase}`}
                      onClick={() => speakEnglish(`${pv.phrase}. ${pv.example}`)}
                    >
                      <IconVolume size={14} />
                    </button>
                    <button
                      type="button"
                      className="ib sm"
                      aria-label={`Nghe song ngữ ${pv.phrase}`}
                      title="Đọc song ngữ EN + VieNeu VI"
                      onClick={() => speakBilingual(pv.example, pv.exampleVi)}
                    >
                      <IconHeadphones size={13} />
                    </button>
                  </div>
                </div>

                <div style={{ fontSize: 13.5, fontWeight: 620 }}>{pv.meaningVi}</div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>{pv.meaningEn}</div>

                <div
                  style={{
                    padding: '9px 11px',
                    borderRadius: 11,
                    background: 'var(--raised)',
                    border: '1px solid var(--line)',
                    fontSize: 12.5,
                    lineHeight: 1.5,
                  }}
                >
                  <div>&ldquo;{pv.example}&rdquo;</div>
                  <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 3 }}>{pv.exampleVi}</div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 'auto' }}>
                  <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>{pv.nuanceVi}</span>
                  {onSavePhraseToFsrs && (
                    <button
                      type="button"
                      className="gb sm hl"
                      style={{ flexShrink: 0 }}
                      onClick={() => {
                        const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                        const parts = pv.phrase.trim().split(/\s+/);
                        const head = parts[0] ?? pv.phrase;
                        const tail = parts.slice(1).map(escape).join('\\s+');
                        const stem = head.endsWith('e') ? head.slice(0, -1) : head;
                        const headFlex = `${escape(head)}(?:s|es|ed|ing)?|${escape(stem)}(?:ed|ing|es|s)|${escape(head)}[a-z](?:ed|ing)`;
                        const flexRe = tail
                          ? new RegExp(`\\b(?:${headFlex})\\s+${tail}\\b`, 'i')
                          : new RegExp(`\\b(?:${headFlex})\\b`, 'i');
                        const exactRe = new RegExp(escape(pv.phrase), 'i');
                        const cloze = exactRe.test(pv.example)
                          ? pv.example.replace(exactRe, (m) => `{{${m}}}`)
                          : flexRe.test(pv.example)
                            ? pv.example.replace(flexRe, (m) => `{{${m}}}`)
                            : `${pv.example} ({{${pv.phrase}}})`;
                        onSavePhraseToFsrs({
                          word: pv.phrase,
                          ipa: pv.ipa,
                          meaningVi: pv.meaningVi,
                          clozeSentence: cloze,
                          translationVi: pv.exampleVi,
                          deck: 'Phrasal Verbs & Idioms',
                        });
                      }}
                    >
                      <IconPlus size={12} />
                      <span>Lưu FSRS</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
