import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ROLEPLAY_SCENARIOS, type RoleplayScenario } from '../../data/roleplayScenarios';
import { PATTERN_DRILLS } from '../../data/patternDrills';
import {
  generateTutorReply,
  rescueVietnamesePhrase,
  type AIConfig,
  type BilingualRescueResult,
  type MemoryLedgerItem,
} from '../../core/ai/tutorService';
import { mapScoreToIeltsBand } from '../../core/phonetics/ipaScorer';
import type { SavedChatTurn, SavedTutorSession } from '../../core/storage/db';
import { speakEnglish, speakVietnamese, startSpeechCapture, triggerHaptic, type SpeechRecognitionSession } from '../../core/phonetics/speechIO';
import { playErrorSound, playSuccessSound } from '../../core/phonetics/soundEffects';
import { IconCheck, IconMic, IconPlus, IconSend, IconSparkles, IconStop, IconVolume, IconX } from '../icons/Icons';

interface AITutorViewProps {
  aiConfig: AIConfig;
  memoryLedger: MemoryLedgerItem[];
  savedSessions: Record<string, SavedTutorSession>;
  customScenarios?: RoleplayScenario[];
  initialTopicPrompt?: string | null;
  onConsumeTopicPrompt?: () => void;
  onAddCustomScenario?: (scenario: RoleplayScenario) => void;
  onDeleteCustomScenario?: (scenarioId: string) => void;
  onResolveLedgerItem?: (id: string) => void;
  onDeleteLedgerItem?: (id: string) => void;
  onSaveSession: (scenarioId: string, session: SavedTutorSession) => void;
  onTutorOutcome: (payload: { usedText: string; detectedMistakePattern?: string }) => void;
  onSaveWordToFsrs: (word: string, contextSentence: string) => void;
  onRecordPracticeMinutes: (mins: number) => void;
  onShowToast: (msg: string) => void;
}

function defaultSessionFor(sc: RoleplayScenario): SavedTutorSession {
  return {
    turns: [
      {
        id: `init-${sc.id}`,
        sender: 'ai',
        text: sc.openingLine,
        textVi: sc.openingLineVi,
      },
    ],
    completedMissions: [],
  };
}

export const AITutorView: React.FC<AITutorViewProps> = ({
  aiConfig,
  memoryLedger,
  savedSessions,
  customScenarios = [],
  initialTopicPrompt,
  onConsumeTopicPrompt,
  onAddCustomScenario,
  onDeleteCustomScenario,
  onResolveLedgerItem,
  onDeleteLedgerItem,
  onSaveSession,
  onTutorOutcome,
  onSaveWordToFsrs,
  onRecordPracticeMinutes,
  onShowToast,
}) => {
  const allScenarios = [...customScenarios, ...ROLEPLAY_SCENARIOS];
  const customScenarioIds = useMemo(() => new Set(customScenarios.map((s) => s.id)), [customScenarios]);
  const [tutorMode, setTutorMode] = useState<'roleplay' | 'drills'>('roleplay');
  const [scenario, setScenario] = useState<RoleplayScenario>(allScenarios[0]);
  const [showCustomBuilder, setShowCustomBuilder] = useState(false);
  const [customTitle, setCustomTitle] = useState('');
  const [customRoleAi, setCustomRoleAi] = useState('Interviewer / Partner');
  const [customOpening, setCustomOpening] = useState('');
  const [scenarioFilter, setScenarioFilter] = useState<'All' | RoleplayScenario['category']>('All');
  const currentSession = savedSessions[scenario.id] ?? defaultSessionFor(scenario);
  const turns = currentSession.turns;
  const completedMissions = currentSession.completedMissions;

  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [streamingAiText, setStreamingAiText] = useState('');
  const [expandedExplainId, setExpandedExplainId] = useState<string | null>(null);
  const [showScorecard, setShowScorecard] = useState(false);

  // Praktika-style Bilingual Rescue drawer state
  const [showRescue, setShowRescue] = useState(false);
  const [rescueInput, setRescueInput] = useState('');
  const [rescueLoading, setRescueLoading] = useState(false);
  const [rescueResult, setRescueResult] = useState<BilingualRescueResult | null>(null);

  // Speak Pattern Drills state
  const [drillIdx, setDrillIdx] = useState(0);
  const [drillStepIdx, setDrillStepIdx] = useState<0 | 1 | 2>(0);
  const [drillInput, setDrillInput] = useState('');
  const [drillCombo, setDrillCombo] = useState(0);
  const [drillFeedback, setDrillFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  const recognitionRef = useRef<SpeechRecognitionSession | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const sendSeqRef = useRef(0);
  const activeScenarioIdRef = useRef(scenario.id);
  activeScenarioIdRef.current = scenario.id;
  const scenarioRef = useRef(scenario);
  scenarioRef.current = scenario;
  const currentSessionRef = useRef(currentSession);
  currentSessionRef.current = currentSession;
  const handleSendRef = useRef<(overrideText?: string) => Promise<void>>(async () => undefined);
  const handleVoiceMicRef = useRef<() => void>(() => undefined);

  const [listening, setListening] = useState(false);
  const [handsFreeCall, setHandsFreeCall] = useState(false);
  const handsFreeRef = useRef(handsFreeCall);
  handsFreeRef.current = handsFreeCall;
  const [ieltsSeconds, setIeltsSeconds] = useState(60);
  const [timerRunning, setTimerRunning] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sendSeqRef.current += 1;
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      recognitionRef.current?.stop();
      recognitionRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (initialTopicPrompt) {
      setDraft(initialTopicPrompt);
      onConsumeTopicPrompt?.();
    }
  }, [initialTopicPrompt, onConsumeTopicPrompt]);

  useEffect(() => {
    if (!timerRunning) return;
    const id = window.setInterval(() => {
      setIeltsSeconds((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [timerRunning]);

  useEffect(() => {
    if (timerRunning && ieltsSeconds === 0) {
      setTimerRunning(false);
      onShowToast('Hết giờ đồng hồ IELTS Part 2 (00:00)!');
    }
  }, [timerRunning, ieltsSeconds, onShowToast]);

  const handleSelectScenario = (sc: RoleplayScenario) => {
    sendSeqRef.current += 1;
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    setLoading(false);
    setStreamingAiText('');
    setScenario(sc);
    setExpandedExplainId(null);
    setShowScorecard(false);
    setTimerRunning(false);
    setIeltsSeconds(60);
  };

  const handleResetScenario = () => {
    sendSeqRef.current += 1;
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    setLoading(false);
    setStreamingAiText('');
    onSaveSession(scenario.id, defaultSessionFor(scenario));
    setExpandedExplainId(null);
    setShowScorecard(false);
    onShowToast(`Đã khởi tạo lại hội thoại "${scenario.title}"`);
  };

  const handleVoiceMic = () => {
    if (!mountedRef.current) return;
    if (recognitionRef.current) {
      recognitionRef.current.stop();
      recognitionRef.current = null;
      setListening(false);
      return;
    }
    setListening(true);
    recognitionRef.current = startSpeechCapture({
      onInterim: (txt) => { if (mountedRef.current) setDraft(txt); },
      onFinal: (txt) => {
        if (!mountedRef.current) return;
        recognitionRef.current = null;
        setListening(false);
        setDraft(txt);
        if (handsFreeRef.current && txt.trim()) {
          void handleSendRef.current(txt);
        }
      },
      onError: (err) => {
        if (!mountedRef.current) return;
        recognitionRef.current = null;
        setListening(false);
        onShowToast(`Voice capture: ${err}`);
      },
      onEnd: () => {
        recognitionRef.current = null;
        if (mountedRef.current) setListening(false);
      },
    });
    if (!recognitionRef.current) setListening(false);
  };
  handleVoiceMicRef.current = handleVoiceMic;

  const handleSend = async (overrideText?: string) => {
    const content = (overrideText ?? draft).trim();
    if (!content || loading) return;

    const requestSeq = ++sendSeqRef.current;
    const capturedScenario = scenarioRef.current;
    const latestSession = currentSessionRef.current;
    const capturedTurns = latestSession.turns;
    const capturedMissions = latestSession.completedMissions;

    streamAbortRef.current?.abort();
    const abortCtrl = new AbortController();
    streamAbortRef.current = abortCtrl;

    setDraft('');
    setLoading(true);
    setStreamingAiText('');
    const userTurnId = `u-${Date.now()}`;

    const lowerContent = content.toLowerCase();
    const newlyCompleted: string[] = [];
    capturedScenario.missions.forEach((m) => {
      if (
        !capturedMissions.includes(m.id) &&
        m.checkKeywords.some((kw) => lowerContent.includes(kw.toLowerCase()))
      ) {
        newlyCompleted.push(m.id);
      }
    });
    const updatedMissions = [...capturedMissions, ...newlyCompleted];
    if (newlyCompleted.length > 0) {
      playSuccessSound();
      if (updatedMissions.length === capturedScenario.missions.length) {
        onShowToast('Tuyệt vời! Bạn đã đạt đủ 3/3 Nhiệm vụ của kịch bản này!');
      }
    }

    const reply = await generateTutorReply({
      scenarioTitle: capturedScenario.title,
      scenarioPrompt: `${capturedScenario.roleAi} talking to ${capturedScenario.roleUser}`,
      userText: content,
      history: capturedTurns.map((t) => ({ sender: t.sender, text: t.text })),
      memoryLedger,
      config: aiConfig,
      scenarioMissions: capturedScenario.missions,
      completedMissions: updatedMissions,
      targetVocab: capturedScenario.targetVocab,
      signal: abortCtrl.signal,
      onStreamToken: (partial) => {
        if (mountedRef.current && requestSeq === sendSeqRef.current) {
          setStreamingAiText(partial);
        }
      },
    });

    if (!mountedRef.current || requestSeq !== sendSeqRef.current || activeScenarioIdRef.current !== capturedScenario.id) {
      return;
    }
    if (streamAbortRef.current === abortCtrl) {
      streamAbortRef.current = null;
    }
    setStreamingAiText('');

    if (reply.source === 'fallback' && reply.fallbackReason) {
      onShowToast(`AI fallback (${reply.fallbackReason})`);
    }

    const userTurn: SavedChatTurn = {
      id: userTurnId,
      sender: 'user',
      text: content,
      correction: reply.correction,
    };

    const aiTurn: SavedChatTurn = {
      id: `a-${Date.now() + 1}`,
      sender: 'ai',
      text: reply.aiText,
      textVi: reply.aiTextVi,
      memoryTriggered: reply.memoryTriggered,
      source: reply.source,
      fallbackReason: reply.fallbackReason,
    };

    const nextSession: SavedTutorSession = {
      turns: [...capturedTurns, userTurn, aiTurn].slice(-30),
      completedMissions: updatedMissions,
    };
    currentSessionRef.current = nextSession;
    onSaveSession(capturedScenario.id, nextSession);
    onTutorOutcome({
      usedText: content,
      detectedMistakePattern: reply.correction.detectedMistakePattern,
    });
    setExpandedExplainId(userTurnId);
    setLoading(false);
    onRecordPracticeMinutes(3);
    speakEnglish(reply.aiText, {
      onEnd: () => {
        if (mountedRef.current && handsFreeRef.current && activeScenarioIdRef.current === capturedScenario.id) {
          handleVoiceMicRef.current();
        }
      },
    });
    triggerHaptic('light');
  };
  handleSendRef.current = handleSend;

  const handleRunRescue = async () => {
    if (!rescueInput.trim() || rescueLoading) return;
    setRescueLoading(true);
    try {
      const res = await rescueVietnamesePhrase(rescueInput.trim(), scenario.title, aiConfig);
      if (mountedRef.current) setRescueResult(res);
    } finally {
      if (mountedRef.current) setRescueLoading(false);
    }
  };

  const scorecard = useMemo(() => {
    const userTurns = turns.filter((t) => t.sender === 'user' && t.correction);
    if (userTurns.length < 2) return null;
    const avgScore = Math.round(
      userTurns.reduce((acc, t) => acc + (t.correction?.score ?? 80), 0) / userTurns.length
    );
    const vocabPool = Array.from(
      new Set([
        ...scenario.targetVocab,
        ...userTurns.flatMap((t) => t.correction?.extractedVocab ?? []),
      ])
    ).slice(0, 3);
    const resolvedLedger = memoryLedger.filter((m) => m.resolved);
    return {
      turnCount: userTurns.length,
      avgScore,
      ieltsBand: mapScoreToIeltsBand(avgScore),
      missionsDone: completedMissions.length,
      missionsTotal: scenario.missions.length,
      resolvedLedgerCount: resolvedLedger.length,
      topVocab: vocabPool,
      sampleContext: userTurns[userTurns.length - 1]?.correction?.c1Upgrade ?? scenario.openingLine,
    };
  }, [turns, scenario, completedMissions, memoryLedger]);

  const activeDrill = PATTERN_DRILLS[drillIdx] ?? PATTERN_DRILLS[0];
  const activeDrillStep = activeDrill.steps[drillStepIdx];

  const handleCheckDrill = () => {
    const clean = drillInput.trim().toLowerCase();
    if (!clean) return;
    const hits = activeDrillStep.requiredChunks.filter((chunk) => clean.includes(chunk.toLowerCase()));
    const passed = hits.length >= Math.max(1, activeDrillStep.requiredChunks.length) && clean.split(/\s+/).length >= 4;
    if (passed) {
      playSuccessSound();
      setDrillCombo((c) => c + 1);
      onRecordPracticeMinutes(2);
      setDrillFeedback({
        ok: true,
        msg:
          drillStepIdx < 2
            ? 'Chuẩn xác! Khung câu tự nhiên như người bản xứ — chuyển tiếp sang bước kế nhé!'
            : 'Hoàn thành trọn vẹn 3 bước Speak Pattern Drill! Bạn đã biến khung câu thành phản xạ tự nhiên.',
      });
      if (drillStepIdx < 2) {
        setDrillStepIdx((s) => (s < 2 ? ((s + 1) as 0 | 1 | 2) : s));
        setDrillInput('');
      }
    } else {
      playErrorSound();
      setDrillCombo(0);
      setDrillFeedback({
        ok: false,
        msg: `Hãy đảm bảo câu có chứa cụm khung: ${activeDrillStep.requiredChunks.map((c) => `"${c}"`).join(', ')}.`,
      });
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div className="seg seg-wrap">
          <button type="button" className={tutorMode === 'roleplay' ? 'on' : ''} onClick={() => setTutorMode('roleplay')}>
            Hội thoại Roleplay ({allScenarios.length})
          </button>
          <button type="button" className={tutorMode === 'drills' ? 'on' : ''} onClick={() => setTutorMode('drills')}>
            Speak Pattern Drills ({PATTERN_DRILLS.length} khung)
          </button>
        </div>
        {tutorMode === 'roleplay' && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`gb sm ${showRescue ? 'hl' : ''}`}
              onClick={() => setShowRescue((v) => !v)}
            >
              <IconSparkles size={12} />
              <span>Bí từ? Gõ tiếng Việt → Casual + C1</span>
            </button>
            {scorecard && (
              <button
                type="button"
                className={`gb sm ${showScorecard ? 'hl' : ''}`}
                onClick={() => setShowScorecard((v) => !v)}
              >
                Tổng kết Phiên ({scorecard.avgScore}/100 · IELTS {scorecard.ieltsBand})
              </button>
            )}
          </div>
        )}
      </div>

      {tutorMode === 'drills' ? (
        <div className="split-2">
          <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="ph" style={{ marginBottom: 0 }}>
              <div>
                <b>Speak Pattern Drills · {activeDrill.category}</b>
                <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>{activeDrill.meaningVi}</div>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <span className="pill-stat amber">Combo {drillCombo}x</span>
                <span className="tag">{activeDrill.cefr}</span>
              </div>
            </div>

            <div
              style={{
                padding: '12px 14px',
                borderRadius: 12,
                background: 'var(--raised)',
                border: '1px solid var(--cyan)',
                fontSize: 15,
                fontWeight: 700,
              }}
            >
              {activeDrill.frame}
            </div>

            <div className="seg seg-wrap">
              {activeDrill.steps.map((st, idx) => (
                <button
                  key={st.stage}
                  type="button"
                  className={drillStepIdx === idx ? 'on' : ''}
                  onClick={() => {
                    setDrillStepIdx(idx as 0 | 1 | 2);
                    setDrillFeedback(null);
                  }}
                >
                  {idx + 1}. {st.stage === 'model' ? 'Model' : st.stage === 'swap' ? 'Guided Swap' : 'Free Production'}
                </button>
              ))}
            </div>

            <div style={{ padding: 12, borderRadius: 12, background: 'var(--raised)', border: '1px solid var(--line)', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 12.5, fontWeight: 650, color: 'var(--cyan)' }}>{activeDrillStep.labelVi}</div>
              <div style={{ fontSize: 12.5 }}>{activeDrillStep.promptVi}</div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                  Mẫu: &ldquo;{activeDrillStep.targetExample}&rdquo;
                </span>
                <button
                  type="button"
                  className="ib sm"
                  aria-label="Nghe câu mẫu Pattern Drill"
                  onClick={() => speakEnglish(activeDrillStep.targetExample)}
                >
                  <IconVolume size={14} />
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="ib"
                aria-label="Nói câu Pattern Drill bằng Micro"
                style={{ border: '1px solid var(--line)', background: listening ? 'var(--rose-s)' : 'var(--raised)' }}
                onClick={() => {
                  if (recognitionRef.current) {
                    recognitionRef.current.stop();
                    recognitionRef.current = null;
                    setListening(false);
                    return;
                  }
                  setListening(true);
                  const session = startSpeechCapture({
                    onInterim: (txt) => { if (mountedRef.current) setDrillInput(txt); },
                    onFinal: (txt) => {
                      if (!mountedRef.current) return;
                      setDrillInput(txt);
                      setListening(false);
                      recognitionRef.current = null;
                    },
                    onError: (e) => {
                      recognitionRef.current = null;
                      if (mountedRef.current) {
                        onShowToast(`Voice: ${e}`);
                        setListening(false);
                      }
                    },
                    onEnd: () => {
                      recognitionRef.current = null;
                      if (mountedRef.current) setListening(false);
                    },
                  });
                  recognitionRef.current = session;
                  if (!session) setListening(false);
                }}
              >
                <IconMic size={15} />
              </button>
              <input
                aria-label="Nhập hoặc nói câu theo khung Pattern Drill"
                className="input-field"
                style={{ flex: 1 }}
                value={drillInput}
                onChange={(e) => setDrillInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleCheckDrill();
                }}
                placeholder={activeDrillStep.hintEn}
              />
              <button type="button" className="pb" onClick={handleCheckDrill}>
                Kiểm tra
              </button>
            </div>

            {drillFeedback && (
              <div
                style={{
                  padding: '9px 12px',
                  borderRadius: 10,
                  background: drillFeedback.ok ? 'var(--green-s)' : 'var(--rose-s)',
                  color: drillFeedback.ok ? 'var(--green)' : 'var(--rose)',
                  fontSize: 12.5,
                  fontWeight: 560,
                }}
              >
                {drillFeedback.msg}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                className="gb sm"
                onClick={() => setDrillInput(activeDrillStep.targetExample)}
              >
                Điền mẫu thử
              </button>
              <button
                type="button"
                className="gb sm hl"
                onClick={() =>
                  onSaveWordToFsrs(activeDrillStep.requiredChunks[0] ?? activeDrill.frame.slice(0, 24), activeDrillStep.targetExample)
                }
              >
                <IconPlus size={12} />
                <span>Lưu khung câu vào FSRS</span>
              </button>
            </div>
          </div>

          <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <b>12 Khung Câu Phản xạ Bản xứ (Speak AI Style)</b>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7, maxHeight: 460, overflowY: 'auto' }}>
              {PATTERN_DRILLS.map((pd, idx) => (
                <button
                  key={pd.id}
                  type="button"
                  onClick={() => {
                    setDrillIdx(idx);
                    setDrillStepIdx(0);
                    setDrillInput('');
                    setDrillFeedback(null);
                  }}
                  style={{
                    textAlign: 'left',
                    padding: '9px 11px',
                    borderRadius: 11,
                    border: `1px solid ${idx === drillIdx ? 'var(--cyan)' : 'var(--line)'}`,
                    background: idx === drillIdx ? 'var(--sel)' : 'var(--raised)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <b style={{ fontSize: 12.5 }}>{pd.frame}</b>
                    <span className="tag">{pd.cefr}</span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                    {pd.category} · {pd.meaningVi}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <>
          {showRescue && (
            <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 10, borderColor: 'var(--cyan)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div>
                  <b style={{ fontSize: 13.5 }}>Bilingual Rescue (Praktika Style) — Bí từ tiếng Anh? Gõ tiếng Việt!</b>
                  <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    Nhận ngay 2 phiên bản tự nhiên (Casual &amp; C1/IELTS 8.0) để nghe và chèn thẳng vào cuộc hội thoại
                  </div>
                </div>
                <button type="button" className="gb sm" onClick={() => setShowRescue(false)}>Đóng</button>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  aria-label="Nhập ý muốn nói bằng tiếng Việt"
                  className="input-field"
                  style={{ flex: 1 }}
                  value={rescueInput}
                  onChange={(e) => setRescueInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleRunRescue();
                  }}
                  placeholder="VD: Tôi muốn nói thẳng là lịch này hơi gấp, hoặc cần cân bằng tốc độ và chất lượng..."
                />
                <button type="button" className="pb sm" disabled={rescueLoading} onClick={() => void handleRunRescue()}>
                  {rescueLoading ? 'Đang cứu...' : 'Gợi ý Casual + C1'}
                </button>
              </div>
              {rescueResult && (
                <div className="u-box">
                  <div className="u-col" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ fontSize: 11, fontWeight: 650, color: 'var(--green)' }}>Casual Native (Tự nhiên)</div>
                    <div style={{ fontSize: 13 }}>{rescueResult.casual}</div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" className="gb sm" onClick={() => speakEnglish(rescueResult.casual)}>
                        <IconVolume size={12} /> Nghe
                      </button>
                      <button type="button" className="gb sm hl" onClick={() => setDraft(rescueResult.casual)}>
                        Chèn vào chat
                      </button>
                    </div>
                  </div>
                  <div className="u-col" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ fontSize: 11, fontWeight: 650, color: 'var(--indigo)' }}>C1 / IELTS 8.0 Upgrade</div>
                    <div style={{ fontSize: 13 }}>{rescueResult.c1}</div>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>{rescueResult.tipVi}</div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button type="button" className="gb sm" onClick={() => speakEnglish(rescueResult.c1)}>
                        <IconVolume size={12} /> Nghe
                      </button>
                      <button type="button" className="pb sm" onClick={() => setDraft(rescueResult.c1)}>
                        Chèn bản C1
                      </button>
                      <button type="button" className="gb sm" onClick={() => onSaveWordToFsrs(rescueResult.keyPhrase, rescueResult.c1)}>
                        + FSRS
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {showScorecard && scorecard && (
            <div className="bento-card" style={{ borderColor: 'var(--green)', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <b style={{ fontSize: 14.5 }}>End-of-Session Roleplay Scorecard</b>
                  <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    Tổng kết {scorecard.turnCount} lượt nói trong &ldquo;{scenario.title}&rdquo;
                  </div>
                </div>
                <span className="pill-stat cyan mono">IELTS ~ {scorecard.ieltsBand}</span>
              </div>
              <div className="u-box" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))' }}>
                <div className="u-col">
                  <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>Điểm TB</div>
                  <div className="kpi-val ok mono" style={{ fontSize: 18 }}>{scorecard.avgScore}/100</div>
                </div>
                <div className="u-col">
                  <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>Nhiệm vụ</div>
                  <div className="kpi-val mono" style={{ fontSize: 18 }}>
                    {scorecard.missionsDone}/{scorecard.missionsTotal}
                  </div>
                </div>
                <div className="u-col">
                  <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>Lỗi đã sửa (Ledger)</div>
                  <div className="kpi-val mono" style={{ fontSize: 18 }}>{scorecard.resolvedLedgerCount}</div>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>Top 3 Từ nên đào:</span>
                  {scorecard.topVocab.map((w) => (
                    <span key={w} className="tag">{w}</span>
                  ))}
                </div>
                <button
                  type="button"
                  className="pb sm"
                  onClick={() => {
                    scorecard.topVocab.forEach((w) => onSaveWordToFsrs(w, scorecard.sampleContext));
                    onShowToast(`Đã lưu Top ${scorecard.topVocab.length} từ vựng từ phiên Roleplay vào FSRS!`);
                  }}
                >
                  <IconPlus size={12} />
                  <span>Mine Top 3 Vocab</span>
                </button>
              </div>
            </div>
          )}

          <div className="split-2">
      <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 560 }}>
        <div className="ph" style={{ marginBottom: 0 }}>
          <div style={{ minWidth: 0 }}>
            <b>{scenario.title}</b>
            <div style={{ fontSize: 11, color: 'var(--muted)' }}>
              AI: {scenario.roleAi} · Bạn: {scenario.roleUser} · {aiConfig.provider.toUpperCase()}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`gb sm ${handsFreeCall ? 'hl' : ''}`}
              onClick={() => setHandsFreeCall((v) => !v)}
              title="Tự động bật mic nghe tiếp sau khi AI trả lời xong"
            >
              <IconMic size={12} />
              <span>{handsFreeCall ? 'Live Call: Bật' : 'Live Call'}</span>
            </button>
            <button type="button" className="gb sm" onClick={handleResetScenario}>
              Làm mới
            </button>
            <span className="tag">{scenario.level}</span>
          </div>
        </div>

        <div
          style={{
            padding: '10px 12px',
            borderRadius: 12,
            border: '1px solid var(--line)',
            background: 'var(--raised)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <span style={{ fontSize: 11, fontWeight: 650, color: 'var(--cyan)' }}>
              3-Star Roleplay Missions ({completedMissions.length}/{scenario.missions.length})
            </span>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              {scenario.targetVocab.map((tv) => (
                <span key={tv} className="tag">{tv}</span>
              ))}
            </div>
          </div>
          {scenario.missions.map((m) => {
            const done = completedMissions.includes(m.id);
            return (
              <div
                key={m.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 11.5,
                  color: done ? 'var(--green)' : 'var(--muted)',
                }}
              >
                <span className={`chk ${done ? 'on' : ''}`} style={{ width: 14, height: 14 }}>
                  {done && <IconCheck size={10} />}
                </span>
                <span style={{ textDecoration: done ? 'line-through' : 'none' }}>{m.labelVi}</span>
              </div>
            );
          })}
        </div>

        {scenario.ieltsPart2Cue && (
          <div
            style={{
              padding: 12,
              borderRadius: 12,
              border: '1px solid var(--line)',
              background: 'var(--cyan-s)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
              <b style={{ fontSize: 12.5 }}>IELTS Speaking Part 2 Cue Card</b>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="tag mono">
                  {String(Math.floor(ieltsSeconds / 60)).padStart(2, '0')}:
                  {String(ieltsSeconds % 60).padStart(2, '0')}
                </span>
                <button type="button" className="gb sm" onClick={() => setTimerRunning((r) => !r)}>
                  {timerRunning ? 'Tạm dừng' : 'Chuẩn bị 1p'}
                </button>
                <button
                  type="button"
                  className="gb sm"
                  onClick={() => {
                    setIeltsSeconds(120);
                    setTimerRunning(true);
                  }}
                >
                  Nói 2p
                </button>
              </div>
            </div>
            <div style={{ fontWeight: 600, fontSize: 12.5 }}>{scenario.ieltsPart2Cue.topic}</div>
            <ul style={{ paddingLeft: 18, marginTop: 4, fontSize: 11.5, color: 'var(--muted)' }}>
              {scenario.ieltsPart2Cue.bullets.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
          </div>
        )}

        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10, paddingRight: 4, maxHeight: 340 }}>
          {turns.map((t) => (
            <div key={t.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div
                style={{
                  alignSelf: t.sender === 'user' ? 'flex-end' : 'flex-start',
                  maxWidth: '92%',
                  padding: '10px 13px',
                  borderRadius: 13,
                  border: '1px solid var(--line)',
                  background: t.sender === 'user' ? 'var(--sel)' : 'var(--raised)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontSize: 10.5, fontWeight: 650, color: t.sender === 'ai' ? 'var(--cyan)' : 'var(--muted)' }}>
                      {t.sender === 'ai' ? scenario.roleAi : 'Bạn'}
                    </span>
                    {t.source && (
                      <span className="tag" style={{ fontSize: 9.5 }}>
                        {t.source === 'live' ? 'Live AI' : 'Offline Tutor'}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="ib sm"
                    aria-label="Nghe lại lời thoại"
                    onClick={() => speakEnglish(t.text)}
                    title="Nghe lại"
                  >
                    <IconVolume size={13} />
                  </button>
                </div>
                <div style={{ fontSize: 13 }}>{t.text}</div>
                {t.textVi && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>{t.textVi}</span>
                    <button
                      type="button"
                      className="ib sm"
                      aria-label="Nghe bản dịch tiếng Việt"
                      title="Nghe bản dịch tiếng Việt"
                      onClick={() => speakVietnamese(t.textVi!)}
                    >
                      <IconVolume size={12} />
                    </button>
                  </div>
                )}
                {t.fallbackReason && (
                  <div style={{ fontSize: 10.5, color: 'var(--amber)', marginTop: 4 }}>
                    Ghi chú API: {t.fallbackReason} (đã chuyển sang Offline Linguistic Engine)
                  </div>
                )}
                {t.memoryTriggered && (
                  <div style={{ marginTop: 6 }}>
                    <span className="tag" style={{ color: 'var(--indigo)', background: 'var(--indigo-s)' }}>
                      AI Memory nhắc từ: {t.memoryTriggered}
                    </span>
                  </div>
                )}
              </div>

              {t.correction && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 12,
                    border: '1px solid var(--line)',
                    background: 'var(--panel)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 11, fontWeight: 650, color: 'var(--muted)' }}>
                      Phân tích &amp; Nâng cấp C1 · Điểm: <b className="ok">{t.correction.score}/100</b>
                    </span>
                    <button
                      type="button"
                      className="gb sm hl"
                      onClick={() => setExpandedExplainId((cur) => (cur === t.id ? null : t.id))}
                    >
                      Explain My Mistake
                    </button>
                  </div>

                  <div style={{ fontSize: 12 }}>
                    <span style={{ color: 'var(--muted)' }}>Câu gốc: </span>
                    {t.correction.highlightedIssues.map((seg, i) => (
                      <span
                        key={i}
                        style={
                          seg.isError
                            ? { color: 'var(--rose)', textDecoration: 'underline wavy var(--rose)', fontWeight: 620 }
                            : undefined
                        }
                      >
                        {seg.text}
                      </span>
                    ))}
                  </div>

                  <div style={{ fontSize: 12, color: 'var(--green)' }}>
                    <b>Sửa chuẩn:</b> {t.correction.corrected}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--indigo)' }}>
                    <b>Nâng cấp C1/Native:</b> {t.correction.c1Upgrade}
                  </div>

                  {expandedExplainId === t.id && (
                    <div
                      style={{
                        padding: '8px 10px',
                        borderRadius: 9,
                        background: 'var(--raised)',
                        fontSize: 11.5,
                        color: 'var(--muted)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div>{t.correction.explainVi}</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span>Lưu nhanh vào FSRS:</span>
                        {t.correction.extractedVocab.map((w) => (
                          <button
                            key={w}
                            type="button"
                            className="gb sm"
                            onClick={() => onSaveWordToFsrs(w, t.correction!.c1Upgrade)}
                          >
                            <IconPlus size={11} />
                            <span>{w}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
          {loading && streamingAiText && (
            <div
              style={{
                alignSelf: 'flex-start',
                maxWidth: '92%',
                padding: '10px 13px',
                borderRadius: 13,
                border: '1px solid var(--cyan)',
                background: 'var(--raised)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
                <span style={{ fontSize: 10.5, fontWeight: 650, color: 'var(--cyan)' }}>
                  {scenario.roleAi} · Đang phản hồi trực tiếp...
                </span>
                <button
                  type="button"
                  className="gb sm"
                  onClick={() => {
                    streamAbortRef.current?.abort();
                    streamAbortRef.current = null;
                    sendSeqRef.current += 1;
                    setLoading(false);
                    setStreamingAiText('');
                  }}
                >
                  <IconStop size={11} />
                  <span>Dừng</span>
                </button>
              </div>
              <div style={{ fontSize: 13 }}>{streamingAiText}</div>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid var(--line)', paddingTop: 10 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {scenario.suggestedExpressions.map((expr) => (
              <button
                key={expr}
                type="button"
                className="gb sm"
                style={{
                  whiteSpace: 'normal',
                  textAlign: 'left',
                  height: 'auto',
                  padding: '5px 10px',
                  maxWidth: '100%',
                }}
                onClick={() => setDraft((prev) => (prev ? `${prev} ${expr}` : expr))}
              >
                + {expr}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="ib"
              style={{
                border: '1px solid var(--line)',
                color: listening ? 'var(--rose)' : undefined,
                background: listening ? 'var(--rose-s)' : 'var(--raised)',
              }}
              onClick={handleVoiceMic}
              aria-pressed={listening}
              aria-label="Thu âm bằng Micro"
              title="Nói bằng Micro"
            >
              <IconMic size={15} />
            </button>
            <input
              id="ai-tutor-input"
              name="ai-tutor-input"
              aria-label="Nhập câu trả lời tiếng Anh cho AI Tutor"
              className="input-field"
              style={{ flex: 1, height: 34, minWidth: 0 }}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleSend();
              }}
              placeholder="Nhập hoặc nói câu trả lời tiếng Anh để hoàn thành 3 nhiệm vụ..."
            />
            <button type="button" className="pb" disabled={loading} onClick={() => void handleSend()}>
              <IconSend size={13} />
              <span>{loading ? 'Đang phân tích...' : 'Gửi'}</span>
            </button>
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="panel">
          <div className="ph" style={{ marginBottom: 8 }}>
            <b>Kịch bản Roleplay ({allScenarios.length})</b>
            {onAddCustomScenario && (
              <button
                type="button"
                className="gb sm hl"
                onClick={() => setShowCustomBuilder((v) => !v)}
              >
                <IconPlus size={12} />
                <span>Tự tạo tình huống</span>
              </button>
            )}
          </div>

          {showCustomBuilder && onAddCustomScenario && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!customTitle.trim()) return;
                const created: RoleplayScenario = {
                  id: `custom-sc-${Date.now()}`,
                  category: 'Daily Life',
                  title: customTitle.trim(),
                  level: 'B2',
                  roleAi: customRoleAi.trim() || 'AI Conversation Partner',
                  roleUser: 'Bạn',
                  openingLine:
                    customOpening.trim() ||
                    `Hi! Let's start our roleplay about "${customTitle.trim()}". How would you like to begin?`,
                  openingLineVi: `Chào bạn! Hãy bắt đầu nhập vai tình huống "${customTitle.trim()}". Bạn muốn mở đầu thế nào?`,
                  suggestedExpressions: [
                    'From my perspective, I would like to clarify the main goal first...',
                    'Could you share more details about the options available?',
                  ],
                  targetVocab: ['perspective', 'clarify', 'recommend'],
                  missions: [
                    { id: 'm1', labelVi: 'Mở đầu tình huống tự nhiên và rõ ý', checkKeywords: ['hello', 'hi', 'would like', 'perspective', 'could'] },
                    { id: 'm2', labelVi: 'Đặt ít nhất 1 câu hỏi mở để duy trì hội thoại', checkKeywords: ['what', 'how', 'could', 'would', 'why', '?'] },
                    { id: 'm3', labelVi: 'Đưa ra đề xuất hoặc kết luận rõ ràng', checkKeywords: ['propose', 'agree', 'plan', 'thank', 'summary', 'decide'] },
                  ],
                };
                onAddCustomScenario(created);
                handleSelectScenario(created);
                setCustomTitle('');
                setCustomOpening('');
                setShowCustomBuilder(false);
              }}
              style={{
                padding: 10,
                borderRadius: 12,
                background: 'var(--raised)',
                border: '1px solid var(--cyan)',
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
                marginBottom: 10,
              }}
            >
              <input
                className="input-field"
                required
                aria-label="Tên tình huống tự tạo"
                placeholder="VD: Phỏng vấn Visa Mỹ / Đàm phán hợp đồng..."
                value={customTitle}
                onChange={(e) => setCustomTitle(e.target.value)}
              />
              <input
                className="input-field"
                aria-label="Vai diễn của AI"
                placeholder="Vai AI (VD: Visa Officer / Client CEO)"
                value={customRoleAi}
                onChange={(e) => setCustomRoleAi(e.target.value)}
              />
              <input
                className="input-field"
                aria-label="Câu mở đầu tùy chọn"
                placeholder="Câu mở đầu của AI (bỏ trống để tự sinh)"
                value={customOpening}
                onChange={(e) => setCustomOpening(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                <button type="button" className="gb sm" onClick={() => setShowCustomBuilder(false)}>Hủy</button>
                <button type="submit" className="pb sm">Tạo &amp; Bắt đầu</button>
              </div>
            </form>
          )}

          <div className="compact-picker-scroll" style={{ marginBottom: 8 }}>
            {(['All', 'Daily Life', 'Tech & Work', 'IELTS Speaking', 'Pattern Drill'] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                className={`fp ${scenarioFilter === cat ? 'on' : ''}`}
                onClick={() => setScenarioFilter(cat)}
              >
                {cat}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 7, maxHeight: 340, overflowY: 'auto' }}>
            {allScenarios
              .filter((sc) => scenarioFilter === 'All' || sc.category === scenarioFilter)
              .map((sc) => {
              const active = sc.id === scenario.id;
              const isCustom = customScenarioIds.has(sc.id);
              return (
                <div
                  key={sc.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '9px 11px',
                    borderRadius: 11,
                    border: `1px solid ${active ? 'var(--cyan)' : 'var(--line)'}`,
                    background: active ? 'var(--sel)' : 'var(--raised)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectScenario(sc)}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      textAlign: 'left',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 620, fontSize: 12.5 }}>{sc.title}</div>
                      <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {sc.category} · {sc.roleAi}
                      </div>
                    </div>
                    <span className="tag">{sc.level}</span>
                  </button>
                  {isCustom && onDeleteCustomScenario && (
                    <button
                      type="button"
                      className="ib sm"
                      aria-label={`Xóa kịch bản ${sc.title}`}
                      title="Xóa kịch bản tự tạo"
                      onClick={() => {
                        onDeleteCustomScenario(sc.id);
                        if (active) {
                          const nextSc = ROLEPLAY_SCENARIOS[0];
                          if (nextSc) handleSelectScenario(nextSc);
                        }
                      }}
                    >
                      <IconX size={12} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="panel">
          <div className="ph">
            <div>
              <b>AI Long-Term Memory Ledger</b>
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                Tự động ghi nhận lỗi sai &amp; cho phép đánh dấu hoặc xóa trực tiếp
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {memoryLedger.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                Chưa có mục lỗi nào trong Memory Ledger.
              </div>
            ) : (
              memoryLedger.map((m) => (
                <div
                  key={m.id}
                  style={{
                    padding: '9px 11px',
                    borderRadius: 10,
                    border: '1px solid var(--line)',
                    background: 'var(--raised)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 620, fontSize: 12 }}>Mục tiêu: {m.targetVocab}</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <span className="tag" style={{ color: m.resolved ? 'var(--green)' : 'var(--amber)' }}>
                        {m.resolved ? 'Đã khắc phục' : 'Đang theo dõi'}
                      </span>
                      {!m.resolved && onResolveLedgerItem && (
                        <button
                          type="button"
                          className="gb sm"
                          aria-label={`Đánh dấu đã khắc phục ${m.mistakePattern}`}
                          onClick={() => onResolveLedgerItem(m.id)}
                        >
                          <IconCheck size={11} />
                        </button>
                      )}
                      {onDeleteLedgerItem && (
                        <button
                          type="button"
                          className="ib sm"
                          aria-label={`Xóa mục ${m.mistakePattern}`}
                          title="Xóa khỏi Memory Ledger"
                          onClick={() => onDeleteLedgerItem(m.id)}
                        >
                          <IconX size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 3 }}>
                    Mẫu lỗi cần tránh: <span className="mono">{m.mistakePattern}</span>
                  </div>
                  <div style={{ fontSize: 10.5, color: 'var(--dim)', marginTop: 2 }}>{m.userGoal}</div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
        </>
      )}
    </div>
  );
};
