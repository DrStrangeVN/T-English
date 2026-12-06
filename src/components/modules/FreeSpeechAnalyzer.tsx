import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  analyzeSpokenProsody,
  type SpokenProsodyReport,
} from '../../core/phonetics/speechMetrics';
import {
  startSpeechCapture,
  triggerHaptic,
  type SpeechRecognitionSession,
} from '../../core/phonetics/speechIO';
import { playSuccessSound } from '../../core/phonetics/soundEffects';
import { IconMic, IconPlus, IconSparkles } from '../icons/Icons';

interface FreeSpeechPrompt {
  id: string;
  category: 'IELTS Part 2' | 'Tech Leadership' | 'Business Pitch';
  title: string;
  promptEn: string;
  suggestedSec: 30 | 60 | 90 | 120;
  targetPhrases: string[];
}

const FREE_SPEECH_PROMPTS: FreeSpeechPrompt[] = [
  {
    id: 'fs-ielts-tech',
    category: 'IELTS Part 2',
    title: 'Describe a tool that transformed your productivity',
    promptEn:
      'Describe a software tool or habit that significantly improved how you learn or work. Explain what problem it solved, the tradeoff involved, and why you still rely on it.',
    suggestedSec: 60,
    targetPhrases: ['boils down to', 'strike a delicate balance', 'resilient', 'mitigate'],
  },
  {
    id: 'fs-sys-design',
    category: 'Tech Leadership',
    title: 'Explain a challenging architectural tradeoff',
    promptEn:
      'Walk a principal engineer through a latency bottleneck you diagnosed recently. Explain the root cause, what safeguards you put in place, and how you measured the improvement.',
    suggestedSec: 90,
    targetPhrases: ['latency bottleneck', 'tradeoff', 'mitigate risk', 'from an architectural standpoint'],
  },
  {
    id: 'fs-biz-update',
    category: 'Business Pitch',
    title: '30-Second Executive Status Update',
    promptEn:
      'Give a crisp 30-second update to stakeholders on a product launch: highlight what shipped, flag one risk clearly, and propose the immediate next step.',
    suggestedSec: 30,
    targetPhrases: ['to put it bluntly', 'align on', 'iron out', 'pragmatic'],
  },
  {
    id: 'fs-ielts-remote',
    category: 'IELTS Part 2',
    title: 'Remote work vs. In-person collaboration (2 min)',
    promptEn:
      'Discuss whether remote work makes engineering and creative teams more effective in the long run. Give concrete examples and address one counterargument.',
    suggestedSec: 120,
    targetPhrases: ['that being said', 'on the other hand', 'tend to', 'conducive'],
  },
];

const FILLER_HIGHLIGHT_RE = /(\b(?:um+|uh+|er+|erm+|you know|actually|basically|sort of|kind of|i mean)\b)/gi;

interface FreeSpeechAnalyzerProps {
  onSaveWordToFsrs?: (word: string, contextSentence: string) => void;
  onRecordSpeakingMetrics?: (metrics: {
    wpm: number;
    fillerRate: number;
    overallBand: number;
    score100: number;
  }) => void;
  onShowToast: (msg: string) => void;
}

export const FreeSpeechAnalyzer: React.FC<FreeSpeechAnalyzerProps> = ({
  onSaveWordToFsrs,
  onRecordSpeakingMetrics,
  onShowToast,
}) => {
  const [promptIdx, setPromptIdx] = useState(0);
  const [targetSec, setTargetSec] = useState<30 | 60 | 90 | 120>(60);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [isRecording, setIsRecording] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [rmsLevel, setRmsLevel] = useState(0);
  const [livePauseRatio, setLivePauseRatio] = useState<number | undefined>(undefined);
  const [micMessage, setMicMessage] = useState('');
  const [report, setReport] = useState<SpokenProsodyReport | null>(null);

  const mountedRef = useRef(true);
  const sessionRef = useRef<SpeechRecognitionSession | null>(null);
  const startMsRef = useRef<number>(0);
  const timerRef = useRef<number | null>(null);
  const transcriptRef = useRef(transcript);
  transcriptRef.current = transcript;
  const pauseRatioRef = useRef(livePauseRatio);
  pauseRatioRef.current = livePauseRatio;

  const prompt = FREE_SPEECH_PROMPTS[promptIdx] ?? FREE_SPEECH_PROMPTS[0];

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current) window.clearInterval(timerRef.current);
      sessionRef.current?.stop();
      sessionRef.current = null;
    };
  }, []);

  const finalizeAnalysis = (textToAnalyze: string, durationOverride?: number, pauseOverride?: number) => {
    const clean = textToAnalyze.trim();
    if (!clean) {
      onShowToast('Chưa có transcript bài nói — hãy nói vào micro hoặc dán đoạn nói để phân tích.');
      return;
    }
    const dur = Math.max(
      1,
      durationOverride ?? (elapsedSec > 0 ? elapsedSec : Math.round(clean.split(/\s+/).length / 2.2))
    );
    const res = analyzeSpokenProsody({
      transcript: clean,
      durationSec: dur,
      pauseRatio: pauseOverride ?? pauseRatioRef.current,
    });
    setReport(res);
    const score100 = Math.min(99, Math.max(45, Math.round((res.ieltsBreakdown.overall / 9) * 100)));
    onRecordSpeakingMetrics?.({
      wpm: res.wpm,
      fillerRate: res.fillerRatePerMin,
      overallBand: res.ieltsBreakdown.overall,
      score100,
    });
    playSuccessSound();
    triggerHaptic('success');
    onShowToast(
      `Speech Analyzer: ${res.wpm} WPM · IELTS Speaking ${res.ieltsBreakdown.overall.toFixed(1)}`
    );
  };

  const stopRecording = (finalText?: string, pauseFromSession?: number) => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    sessionRef.current?.stop();
    sessionRef.current = null;
    setIsRecording(false);
    setRmsLevel(0);

    const measuredSec =
      startMsRef.current > 0 ? Math.max(1, Math.round((Date.now() - startMsRef.current) / 1000)) : elapsedSec;
    if (measuredSec > 0) setElapsedSec(measuredSec);
    const text = (finalText ?? transcriptRef.current).trim();
    if (text) {
      finalizeAnalysis(text, measuredSec, pauseFromSession ?? pauseRatioRef.current);
    }
  };

  const handleToggleRecord = () => {
    if (isRecording) {
      stopRecording();
      return;
    }
    setMicMessage('');
    setReport(null);
    setElapsedSec(0);
    setLivePauseRatio(undefined);
    startMsRef.current = Date.now();
    setIsRecording(true);

    timerRef.current = window.setInterval(() => {
      if (!mountedRef.current) return;
      const secs = Math.round((Date.now() - startMsRef.current) / 1000);
      setElapsedSec(secs);
      if (secs >= targetSec) {
        stopRecording();
      }
    }, 500);

    const session = startSpeechCapture({
      locale: 'en-US',
      onInterim: (txt) => {
        if (!mountedRef.current) return;
        transcriptRef.current = txt;
        setTranscript(txt);
      },
      onRms: (rms, pause) => {
        if (!mountedRef.current) return;
        setRmsLevel(rms);
        pauseRatioRef.current = pause;
        setLivePauseRatio(pause);
      },
      onFinal: (txt, meta) => {
        if (!mountedRef.current) return;
        transcriptRef.current = txt;
        setTranscript(txt);
        if (meta?.pauseRatio !== undefined) {
          pauseRatioRef.current = meta.pauseRatio;
          setLivePauseRatio(meta.pauseRatio);
        }
      },
      onError: (err) => {
        if (mountedRef.current) {
          setMicMessage(`Micro / Speech: ${err} — bạn vẫn có thể nhập hoặc dán transcript để chấm 5 trụ cột.`);
        }
      },
      onEnd: () => {
        if (timerRef.current) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        sessionRef.current = null;
        if (mountedRef.current) {
          setIsRecording(false);
          setRmsLevel(0);
        }
      },
    });
    sessionRef.current = session;
    if (!session) {
      if (timerRef.current) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setIsRecording(false);
    }
  };

  const highlightedTranscript = useMemo(() => {
    if (!transcript.trim()) return null;
    return transcript.split(FILLER_HIGHLIGHT_RE).map((part, idx) => {
      if (idx % 2 === 1) {
        return (
          <mark
            key={idx}
            style={{
              background: 'var(--amber-s)',
              color: 'var(--amber)',
              padding: '0 4px',
              borderRadius: 4,
              fontWeight: 650,
            }}
          >
            {part}
          </mark>
        );
      }
      return <span key={idx}>{part}</span>;
    });
  }, [transcript]);

  const remainingSec = Math.max(0, targetSec - elapsedSec);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="compact-picker">
        <div className="compact-picker-scroll">
          {FREE_SPEECH_PROMPTS.map((p, idx) => (
            <button
              key={p.id}
              type="button"
              className={`fp ${idx === promptIdx ? 'on' : ''}`}
              onClick={() => {
                setPromptIdx(idx);
                setTargetSec(p.suggestedSec);
                setReport(null);
              }}
            >
              <span>{p.category}: {p.title.slice(0, 26)}…</span>
            </button>
          ))}
        </div>
        <div className="seg">
          {([30, 60, 90, 120] as const).map((sec) => (
            <button
              key={sec}
              type="button"
              className={targetSec === sec ? 'on' : ''}
              onClick={() => setTargetSec(sec)}
            >
              {sec}s
            </button>
          ))}
        </div>
      </div>

      <div className="split-2">
        <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="ph" style={{ marginBottom: 0 }}>
            <div>
              <b>{prompt.title}</b>
              <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                {prompt.category} · Mục tiêu {targetSec} giây · Khung tốc độ vàng 110–165 WPM
              </div>
            </div>
            <span className="pill-stat cyan mono">
              {String(Math.floor(remainingSec / 60)).padStart(2, '0')}:
              {String(remainingSec % 60).padStart(2, '0')}
            </span>
          </div>

          <div
            style={{
              padding: 12,
              borderRadius: 12,
              background: 'var(--raised)',
              border: '1px solid var(--line)',
              fontSize: 13,
              lineHeight: 1.55,
            }}
          >
            {prompt.promptEn}
          </div>

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={{ fontSize: 11, color: 'var(--muted)' }}>Gợi ý cụm bản xứ:</span>
            {prompt.targetPhrases.map((tp) => (
              <span key={tp} className="tag">{tp}</span>
            ))}
          </div>

          {/* Live Audio RMS & Pause Gauge */}
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 12,
              background: 'var(--raised)',
              border: '1px solid var(--line)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--muted)' }}>
              <span>Âm lượng Micro (Live RMS)</span>
              <span className="mono">
                {isRecording
                  ? `Đang thu · Pause ${Math.round((livePauseRatio ?? 0) * 100)}%`
                  : 'Sẵn sàng thu âm on-device'}
              </span>
            </div>
            <div className="bar" style={{ height: 7 }}>
              <div
                style={{
                  width: `${Math.max(isRecording ? 8 : 0, Math.round(rmsLevel * 100))}%`,
                  background: rmsLevel > 0.25 ? 'var(--green)' : 'var(--cyan)',
                }}
              />
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="pb"
              style={isRecording ? { background: 'var(--rose)' } : undefined}
              onClick={handleToggleRecord}
            >
              <IconMic size={14} />
              <span>{isRecording ? 'Dừng & Phân tích 5 Trụ cột' : 'Bắt đầu nói tự do'}</span>
            </button>
            <button
              type="button"
              className="gb"
              onClick={() => finalizeAnalysis(transcript, elapsedSec || targetSec)}
            >
              <IconSparkles size={14} />
              <span>Chấm Prosody &amp; IELTS</span>
            </button>
            <button
              type="button"
              className="gb sm"
              onClick={() => {
                const demo =
                  'From my perspective, um, this tool really boils down to daily consistency. Yesterday I work on many project and actually, you know, we need to strike a delicate balance to mitigate risk.';
                setTranscript(demo);
                setElapsedSec(18);
                finalizeAnalysis(demo, 18, 0.22);
              }}
            >
              Thử mẫu nói demo
            </button>
          </div>

          {micMessage && <div style={{ fontSize: 11.5, color: 'var(--amber)' }}>{micMessage}</div>}

          <textarea
            id="free-speech-transcript"
            name="freeSpeechTranscript"
            aria-label="Bản chép lời bài nói tự do"
            className="textarea-field"
            rows={4}
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
            placeholder="Lời nói của bạn sẽ hiện trực tiếp tại đây (hoặc dán transcript để phân tích WPM, filler, nuốt âm cuối -s/-ed)..."
          />

          {highlightedTranscript && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 11,
                background: 'var(--raised)',
                border: '1px solid var(--line)',
                fontSize: 12.5,
                lineHeight: 1.6,
              }}
            >
              <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>
                Soi từ đệm (Filler Highlights):
              </div>
              <div>{highlightedTranscript}</div>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {report ? (
            <>
              <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="ph" style={{ marginBottom: 0 }}>
                  <b>4-Band IELTS Speaking Breakdown</b>
                  <span className="pill-stat cyan mono">
                    Overall {report.ieltsBreakdown.overall.toFixed(1)}
                  </span>
                </div>
                <div className="u-box" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))' }}>
                  <div className="u-col">
                    <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>Fluency</div>
                    <div className="kpi-val mono" style={{ fontSize: 18 }}>
                      {report.ieltsBreakdown.fluency.toFixed(1)}
                    </div>
                  </div>
                  <div className="u-col">
                    <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>Pronunc.</div>
                    <div className="kpi-val mono" style={{ fontSize: 18 }}>
                      {report.ieltsBreakdown.pronunciation.toFixed(1)}
                    </div>
                  </div>
                  <div className="u-col">
                    <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>Lexical</div>
                    <div className="kpi-val mono" style={{ fontSize: 18 }}>
                      {report.ieltsBreakdown.lexical.toFixed(1)}
                    </div>
                  </div>
                  <div className="u-col">
                    <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>Grammar</div>
                    <div className="kpi-val mono" style={{ fontSize: 18 }}>
                      {report.ieltsBreakdown.grammar.toFixed(1)}
                    </div>
                  </div>
                </div>
              </div>

              <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="ph" style={{ marginBottom: 0 }}>
                  <b>5 Trụ cột Prosody &amp; Sửa lỗi người Việt</b>
                </div>
                <div className="grid2">
                  <div style={{ padding: 10, borderRadius: 11, background: 'var(--raised)', border: '1px solid var(--line)' }}>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>1. Tốc độ nói (WPM)</div>
                    <div
                      className="mono"
                      style={{
                        fontSize: 18,
                        fontWeight: 740,
                        color:
                          report.paceBand === 'optimal'
                            ? 'var(--green)'
                            : report.paceBand === 'slow'
                              ? 'var(--amber)'
                              : 'var(--rose)',
                      }}
                    >
                      {report.wpm} WPM
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>{report.paceLabelVi}</div>
                  </div>

                  <div style={{ padding: 10, borderRadius: 11, background: 'var(--raised)', border: '1px solid var(--line)' }}>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>2. Từ đệm (Fillers)</div>
                    <div
                      className="mono"
                      style={{
                        fontSize: 18,
                        fontWeight: 740,
                        color: report.fillerCount === 0 ? 'var(--green)' : 'var(--amber)',
                      }}
                    >
                      {report.fillerCount} ({report.fillerRatePerMin}/p)
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                      {report.fillers.length > 0
                        ? report.fillers.map((f) => `${f.filler}×${f.count}`).join(', ')
                        : 'Sạch từ đệm!'}
                    </div>
                  </div>

                  <div style={{ padding: 10, borderRadius: 11, background: 'var(--raised)', border: '1px solid var(--line)' }}>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>3. Tỷ lệ ngắt nghỉ (Pause)</div>
                    <div className="mono" style={{ fontSize: 18, fontWeight: 740, color: 'var(--cyan)' }}>
                      {report.pauseRatioPct}%
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                      {report.pauseRatioPct <= 25 ? 'Mạch lạc tự nhiên' : 'Hơi ngập ngừng'}
                    </div>
                  </div>

                  <div style={{ padding: 10, borderRadius: 11, background: 'var(--raised)', border: '1px solid var(--line)' }}>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>4. Độ tự nhiên (Collocations)</div>
                    <div className="mono" style={{ fontSize: 18, fontWeight: 740, color: 'var(--indigo)' }}>
                      {report.naturalnessScore}/100
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                      {report.naturalnessHits.length > 0
                        ? report.naturalnessHits.slice(0, 3).join(', ')
                        : 'Chưa ghi nhận cụm cố định'}
                    </div>
                  </div>
                </div>

                {/* Pillar 5: Vietnamese Ending-Consonant Drop Audit */}
                <div style={{ padding: 10, borderRadius: 11, background: 'var(--raised)', border: '1px solid var(--line)' }}>
                  <div style={{ fontSize: 11.5, fontWeight: 650, marginBottom: 4 }}>
                    5. Kiểm toán Nuốt âm cuối (-s / -ed / -t / -d / -k / -p)
                  </div>
                  {report.droppedEndings.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--green)' }}>
                      Không phát hiện lỗi nuốt âm cuối phổ biến trong đoạn nói này.
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {report.droppedEndings.map((d, i) => (
                        <div key={i} style={{ fontSize: 12 }}>
                          <span style={{ color: 'var(--rose)', textDecoration: 'line-through' }}>{d.spoken}</span>{' '}
                          → <b style={{ color: 'var(--green)' }}>{d.target}</b>{' '}
                          <span className="tag mono">{d.missingEnding}</span>
                          <div style={{ fontSize: 11, color: 'var(--muted)' }}>{d.tipVi}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {report.coachTipsVi.map((tip, idx) => (
                    <div key={idx} style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.5 }}>
                      • {tip}
                    </div>
                  ))}
                </div>

                {onSaveWordToFsrs && report.suggestedSaveWords.length > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', paddingTop: 6, borderTop: '1px solid var(--line)' }}>
                    <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>Lưu từ yếu/hay vào FSRS:</span>
                    {report.suggestedSaveWords.map((w) => (
                      <button
                        key={w}
                        type="button"
                        className="gb sm"
                        onClick={() => onSaveWordToFsrs(w, transcript)}
                      >
                        <IconPlus size={11} />
                        <span>{w}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <b>Phòng Lab Phân tích Nói Tự Do (ELSA Pro / Stimuler Grade)</b>
              <div style={{ fontSize: 12.5, color: 'var(--muted)', lineHeight: 1.55 }}>
                Thu âm 30–120 giây hoặc bấm <b>Thử mẫu nói demo</b> để đo đồng thời 5 trụ cột: Tốc độ WPM (110–165), Từ đệm (um/uh/like/actually), Tỷ lệ ngắt nghỉ (Pause %), Nuốt âm cuối (-s/-ed/-t/-d), Độ tự nhiên cụm từ và ước tính 4 Band IELTS Speaking.
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
