import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { READER_ARTICLES, READER_GLOSSARY, type ReaderArticle } from '../../data/readerArticles';
import { lookupCoreLexicon } from '../../data/coreLexicon';
import { LUDWIG_CORPUS } from '../../data/ludwigCorpus';
import { PHRASAL_VERBS_VAULT } from '../../data/phrasalVerbs';
import {
  analyzeSentenceSyntax,
  explainWordNuanceWithAI,
  type AIConfig,
  type SyntaxClause,
} from '../../core/ai/tutorService';
import type { FsrsCard } from '../../core/fsrs/fsrsEngine';
import {
  buildMasteredCardWordSet,
  computeArticleComprehension,
  extractUnmarkedNewWords,
  getWordFamiliarity,
} from '../../core/reader/familiarity';
import { isSubtitleContent, parseSubtitleText } from '../../core/reader/subtitleParser';
import { wordToIpa } from '../../core/phonetics/ipaScorer';
import { speakBilingual, speakEnglish, speakVietnamese, stopSpeaking } from '../../core/phonetics/speechIO';
import { playSuccessSound } from '../../core/phonetics/soundEffects';
import { IconCheck, IconHeadphones, IconPlay, IconPlus, IconRepeat, IconSparkChat, IconSparkles, IconStop, IconUpload, IconVolume } from '../icons/Icons';

interface ImmersiveReaderProps {
  wordFamiliarity: Record<string, 1 | 2 | 3 | 4 | 5>;
  cards?: FsrsCard[];
  aiConfig?: AIConfig;
  customArticles?: ReaderArticle[];
  onAddCustomArticle?: (article: ReaderArticle) => void;
  onDeleteCustomArticle?: (articleId: string) => void;
  onSetWordFamiliarity: (word: string, level: 1 | 2 | 3 | 4 | 5) => void;
  onBatchSetWordFamiliarity?: (updates: Record<string, 1 | 2 | 3 | 4 | 5>) => void;
  onMineSentence: (payload: {
    word: string;
    ipa: string;
    meaningVi: string;
    clozeSentence: string;
    translationVi: string;
    sourceTitle: string;
  }) => void;
  onDiscussWithTutor: (question: string) => void;
  onShowToast: (msg: string) => void;
}

const READER_SPEEDS = [0.75, 1.0, 1.25, 1.5] as const;

export const ImmersiveReader: React.FC<ImmersiveReaderProps> = ({
  wordFamiliarity,
  cards = [],
  aiConfig,
  customArticles = [],
  onAddCustomArticle,
  onDeleteCustomArticle,
  onSetWordFamiliarity,
  onBatchSetWordFamiliarity,
  onMineSentence,
  onDiscussWithTutor,
  onShowToast,
}) => {
  const [localAddedArticles, setLocalAddedArticles] = useState<ReaderArticle[]>([]);
  const articles = useMemo(() => {
    const merged = [...customArticles, ...localAddedArticles, ...READER_ARTICLES];
    const seen = new Set<string>();
    return merged.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }, [customArticles, localAddedArticles]);

  const [activeId, setActiveId] = useState(articles[0]?.id ?? READER_ARTICLES[0].id);
  const [cefrFilter, setCefrFilter] = useState<'All' | 'A1-A2' | 'B1-B2' | 'C1-C2'>('All');
  const [lessonStep, setLessonStep] = useState<1 | 2 | 3 | 4 | 5>(2);
  const [activeSentenceIdx, setActiveSentenceIdx] = useState(0);
  const [blurVi, setBlurVi] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importTitle, setImportTitle] = useState('');
  const [importBody, setImportBody] = useState('');
  const [retellDraft, setRetellDraft] = useState('');
  const [retellFeedback, setRetellFeedback] = useState<string | null>(null);

  // Karaoke Mode & Language Reactor Auto-Pause / Speed
  const [karaokePlaying, setKaraokePlaying] = useState(false);
  const [karaokeRate, setKaraokeRate] = useState<(typeof READER_SPEEDS)[number]>(1.0);
  const [autoPauseSentences, setAutoPauseSentences] = useState(false);
  const [karaokeCharRange, setKaraokeCharRange] = useState<{ sentenceIdx: number; start: number; end: number } | null>(null);
  const karaokePlayingRef = useRef(false);
  const karaokeGenRef = useRef(0);
  const autoPauseRef = useRef(autoPauseSentences);
  autoPauseRef.current = autoPauseSentences;
  const karaokeRateRef = useRef(karaokeRate);
  karaokeRateRef.current = karaokeRate;
  const sentenceRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const subtitleFileRef = useRef<HTMLInputElement>(null);

  // Shift+Click Multi-Word Phrase Mining + AI Nuance state
  const [phraseAnchor, setPhraseAnchor] = useState<{ sentenceIdx: number; tokenIdx: number } | null>(null);
  const [aiNuanceLoading, setAiNuanceLoading] = useState(false);
  const mountedRef = useRef(true);
  const nuanceSeqRef = useRef(0);
  const [aiNuanceResult, setAiNuanceResult] = useState<{
    phrase: string;
    nuanceVi: string;
    registerVi: string;
    nativeExample: string;
    source: 'live' | 'local';
  } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      nuanceSeqRef.current += 1;
    };
  }, []);

  const visibleArticles = useMemo(() => {
    if (cefrFilter === 'All') return articles;
    if (cefrFilter === 'A1-A2') return articles.filter((a) => a.cefr === 'A1' || a.cefr === 'A2');
    if (cefrFilter === 'B1-B2') return articles.filter((a) => a.cefr === 'B1' || a.cefr === 'B2');
    return articles.filter((a) => a.cefr === 'C1' || a.cefr === 'C2');
  }, [articles, cefrFilter]);

  const [inspectedWord, setInspectedWord] = useState<{
    word: string;
    sentenceEn: string;
    sentenceVi: string;
    isPhrase?: boolean;
  } | null>(null);

  const [xraySentence, setXraySentence] = useState<string | null>(null);
  const [xrayClauses, setXrayClauses] = useState<SyntaxClause[]>([]);
  const [quizAnswers, setQuizAnswers] = useState<Record<number, number>>({});

  const article = useMemo(
    () => articles.find((a) => a.id === activeId) ?? articles[0],
    [articles, activeId]
  );

  const masteredSet = useMemo(() => buildMasteredCardWordSet(cards), [cards]);
  const builtInArticleIdSet = useMemo(() => new Set(READER_ARTICLES.map((a) => a.id)), []);
  const isCustomActiveArticle = Boolean(article && !builtInArticleIdSet.has(article.id));

  const handleDeleteActiveCustomArticle = () => {
    if (!article || !isCustomActiveArticle) return;
    stopKaraoke();
    const deletedId = article.id;
    const deletedTitle = article.title;
    setLocalAddedArticles((prev) => prev.filter((a) => a.id !== deletedId));
    onDeleteCustomArticle?.(deletedId);
    const fallback = articles.find((a) => a.id !== deletedId) ?? READER_ARTICLES[0];
    setActiveId(fallback.id);
    setActiveSentenceIdx(0);
    setInspectedWord(null);
    onShowToast(`Đã xóa bài đọc tùy chỉnh "${deletedTitle}"`);
  };
  const fullArticleText = useMemo(
    () => article.sentences.map((s) => s.en).join(' '),
    [article.sentences]
  );
  const comprehension = useMemo(
    () => computeArticleComprehension(fullArticleText, wordFamiliarity, cards),
    [fullArticleText, wordFamiliarity, cards]
  );
  const unmarkedNewWords = useMemo(
    () => extractUnmarkedNewWords(fullArticleText, wordFamiliarity, cards),
    [fullArticleText, wordFamiliarity, cards]
  );

  const stopKaraoke = useCallback(() => {
    karaokeGenRef.current += 1;
    karaokePlayingRef.current = false;
    setKaraokePlaying(false);
    setKaraokeCharRange(null);
    stopSpeaking();
  }, []);

  const playKaraokeFrom = useCallback(
    (startIdx: number) => {
      const sent = article.sentences[startIdx];
      if (!sent) {
        stopKaraoke();
        return;
      }
      const gen = ++karaokeGenRef.current;
      karaokePlayingRef.current = true;
      setKaraokePlaying(true);
      setActiveSentenceIdx(startIdx);
      const node = sentenceRefs.current[startIdx];
      if (node && typeof node.scrollIntoView === 'function') {
        node.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      speakEnglish(sent.en, {
        rate: karaokeRateRef.current,
        onWordBoundary: (charIdx, charLen) => {
          if (gen !== karaokeGenRef.current) return;
          setKaraokeCharRange({ sentenceIdx: startIdx, start: charIdx, end: charIdx + charLen });
        },
        onEnd: () => {
          if (gen !== karaokeGenRef.current || !karaokePlayingRef.current) return;
          setKaraokeCharRange(null);
          if (autoPauseRef.current) {
            karaokePlayingRef.current = false;
            setKaraokePlaying(false);
            return;
          }
          if (startIdx + 1 < article.sentences.length) {
            playKaraokeFrom(startIdx + 1);
          } else {
            karaokePlayingRef.current = false;
            setKaraokePlaying(false);
          }
        },
      });
    },
    [article.sentences, stopKaraoke]
  );

  useEffect(() => () => stopKaraoke(), [stopKaraoke]);

  // Language Reactor & Speechify keyboard shortcuts: A (prev), S (speak), D (next), R (repeat), Space (Karaoke play/pause)
  useEffect(() => {
    if (lessonStep !== 2) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const k = e.key.toLowerCase();
      if (k === 'a') {
        e.preventDefault();
        setActiveSentenceIdx((i) => Math.max(0, i - 1));
      } else if (k === 'd') {
        e.preventDefault();
        setActiveSentenceIdx((i) => Math.min(article.sentences.length - 1, i + 1));
      } else if (k === 's' || k === 'r') {
        e.preventDefault();
        playKaraokeFrom(activeSentenceIdx);
      } else if (e.code === 'Space') {
        e.preventDefault();
        if (karaokePlayingRef.current) {
          stopKaraoke();
        } else {
          playKaraokeFrom(activeSentenceIdx);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lessonStep, article.sentences, activeSentenceIdx, playKaraokeFrom, stopKaraoke]);

  const inspectedGloss = useMemo(() => {
    if (!inspectedWord) return null;
    const rawClean = inspectedWord.word.trim().replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '');
    const key = inspectedWord.isPhrase
      ? rawClean.toLowerCase().replace(/\s+/g, ' ')
      : rawClean.toLowerCase().replace(/[^a-z]/g, '');
    if (!key) return null;

    if (inspectedWord.isPhrase) {
      const pv = PHRASAL_VERBS_VAULT.find(
        (p) => p.phrase.toLowerCase() === key || key.includes(p.phrase.toLowerCase())
      );
      const ludwig = LUDWIG_CORPUS.find((l) =>
        l.preferredPhrase.toLowerCase().includes(key) || key.includes(l.preferredPhrase.split('/')[0].toLowerCase().trim())
      );
      return {
        key,
        ipa: pv?.ipa ?? `/${key.split(' ').map((w) => wordToIpa(w)).join(' ')}/`,
        pos: pv ? 'phrasal verb / idiom' : 'phrase',
        meaningVi: pv?.meaningVi ?? ludwig?.explanationVi ?? `Cụm diễn đạt ngữ cảnh trong bài (${key})`,
        meaningEn: pv?.meaningEn ?? ludwig?.preferredPhrase ?? 'Multi-word phrase mined from reader',
        collocation: pv?.example ?? ludwig?.preferredPhrase ?? key,
        level: wordFamiliarity[key] ?? (1 as const),
      };
    }

    const known = READER_GLOSSARY[key] ?? lookupCoreLexicon(key);
    return {
      key,
      ipa: known?.ipa ?? `/${wordToIpa(key)}/`,
      pos: known?.pos ?? 'vocab',
      meaningVi: known?.meaningVi ?? `Từ vựng ngữ cảnh trong bài (${key})`,
      meaningEn: known?.meaningEn ?? 'Contextual vocabulary item mined from reader',
      collocation: known?.collocation ?? `${key} in context`,
      level: getWordFamiliarity(key, wordFamiliarity, masteredSet),
    };
  }, [inspectedWord, wordFamiliarity, masteredSet]);

  const buildImportedArticle = (rawTitle: string, rawBody: string): ReaderArticle | null => {
    const isSub = isSubtitleContent(rawBody);
    const cues = isSub ? parseSubtitleText(rawBody) : [];
    const lines = isSub
      ? cues.map((c) => c.text)
      : rawBody
          .split(/(?<=[.!?])\s+|\n+/)
          .map((l) => l.trim())
          .filter((l) => l.length > 6);
    if (lines.length === 0) return null;

    const tokens = Array.from(
      new Set(
        lines
          .join(' ')
          .toLowerCase()
          .split(/[^a-z]+/)
          .filter((w) => w.length >= 3)
      )
    );
    const matchedVocab = tokens
      .map((w) => ({ w, info: READER_GLOSSARY[w] ?? lookupCoreLexicon(w) }))
      .filter((x) => Boolean(x.info))
      .slice(0, 8)
      .map(({ w, info }) => ({
        word: w,
        ipa: info!.ipa,
        pos: info!.pos,
        meaningVi: info!.meaningVi,
      }));

    return {
      id: `custom-${Date.now()}`,
      kind: isSub ? 'YouTube Transcript' : 'Engoo Daily News',
      title: rawTitle.trim() || (isSub ? 'Phụ đề SRT/VTT vừa nạp' : 'Ngữ liệu nhập tùy chỉnh'),
      source: isSub ? 'Imported SRT/VTT Subtitles' : 'Imported Article / Transcript',
      cefr: 'B2',
      minutes: Math.max(2, Math.ceil(lines.length / 3)),
      vocabPreview: matchedVocab,
      sentences: isSub
        ? cues.map((cue, i) => ({
            id: `cs-${i}`,
            timestamp: cue.timestamp,
            en: cue.text,
            vi: 'Bấm từ đơn hoặc Shift+Click cụm từ để tra Core Lexicon & đào sang FSRS v5.',
          }))
        : lines.map((line, i) => {
            const totalSec = i * 12;
            const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
            const ss = String(totalSec % 60).padStart(2, '0');
            return {
              id: `cs-${i}`,
              timestamp: `${mm}:${ss}`,
              en: line,
              vi: 'Bấm vào từng từ tiếng Anh phía trên để tra từ điển Core Lexicon & đào câu sang FSRS.',
            };
          }),
      comprehensionQuiz: [],
      discussionQuestions: ['What is the key takeaway from this imported text?'],
    };
  };

  const commitImportedArticle = (custom: ReaderArticle) => {
    if (onAddCustomArticle) {
      onAddCustomArticle(custom);
    } else {
      setLocalAddedArticles((prev) => [custom, ...prev]);
    }
    setActiveId(custom.id);
    setActiveSentenceIdx(0);
    setLessonStep(2);
    setImportTitle('');
    setImportBody('');
    setShowImport(false);
    onShowToast(`Đã nạp "${custom.title}" (${custom.sentences.length} câu) vào Reader!`);
  };

  const handleImportSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const custom = buildImportedArticle(importTitle, importBody);
    if (!custom) return;
    commitImportedArticle(custom);
  };

  const handleSubtitleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const baseTitle = file.name.replace(/\.(srt|vtt|txt)$/i, '') || 'Phụ đề nhập';
      const custom = buildImportedArticle(importTitle || baseTitle, text);
      if (!custom) {
        onShowToast('Tệp phụ đề .srt/.vtt không có câu thoại hợp lệ.');
        return;
      }
      commitImportedArticle(custom);
    } catch {
      onShowToast('Không thể đọc tệp phụ đề.');
    }
  };

  const handleMarkUnmarkedKnown = () => {
    if (unmarkedNewWords.length === 0) {
      onShowToast('Toàn bộ từ trong bài đã được đánh dấu hoặc thuộc sẵn!');
      return;
    }
    const updates: Record<string, 1 | 2 | 3 | 4 | 5> = {};
    unmarkedNewWords.forEach((w) => {
      updates[w] = 5;
    });
    if (onBatchSetWordFamiliarity) {
      onBatchSetWordFamiliarity(updates);
    } else {
      unmarkedNewWords.forEach((w) => onSetWordFamiliarity(w, 5));
    }
    playSuccessSound();
    onShowToast(`Hoàn thành bài đọc! Đã cộng +${unmarkedNewWords.length} Known Words (LingQ)!`);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Compact 1-Row Article Selector + CEFR Filter */}
      <div className="compact-picker">
        <div className="seg">
          {(['All', 'A1-A2', 'B1-B2', 'C1-C2'] as const).map((lvl) => (
            <button
              key={lvl}
              type="button"
              className={cefrFilter === lvl ? 'on' : ''}
              onClick={() => setCefrFilter(lvl)}
            >
              {lvl}
            </button>
          ))}
        </div>

        <div className="compact-picker-scroll">
          {visibleArticles.map((a) => (
            <button
              key={a.id}
              type="button"
              className={`fp ${a.id === article.id ? 'on' : ''}`}
              onClick={() => {
                stopKaraoke();
                nuanceSeqRef.current += 1;
                setAiNuanceLoading(false);
                setAiNuanceResult(null);
                setPhraseAnchor(null);
                setActiveId(a.id);
                setActiveSentenceIdx(0);
                setInspectedWord(null);
                setQuizAnswers({});
                setRetellDraft('');
                setRetellFeedback(null);
              }}
            >
              <span>{a.title.slice(0, 26)}{a.title.length > 26 ? '…' : ''}</span>
              <span className="tag">{a.cefr}</span>
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {isCustomActiveArticle && (
            <button
              type="button"
              className="gb sm"
              style={{ color: 'var(--rose)', borderColor: 'var(--rose)' }}
              aria-label={`Xóa bài đọc tùy chỉnh ${article.title}`}
              onClick={handleDeleteActiveCustomArticle}
            >
              Xóa bài này
            </button>
          )}
          <button type="button" className={`gb sm ${blurVi ? 'hl' : ''}`} onClick={() => setBlurVi((v) => !v)}>
            {blurVi ? 'Hiện Việt' : 'Mờ Việt'}
          </button>
          <button type="button" className="pb sm" onClick={() => setShowImport((v) => !v)}>
            <IconPlus size={13} />
            <span>Nhập bài</span>
          </button>
        </div>
      </div>

      {/* True Engoo 5-Step Lesson Stepper */}
      <div className="seg" style={{ alignSelf: 'flex-start', flexWrap: 'wrap' }}>
        <button type="button" className={lessonStep === 1 ? 'on' : ''} onClick={() => setLessonStep(1)}>
          1. Từ khóa ({article.vocabPreview.length})
        </button>
        <button type="button" className={lessonStep === 2 ? 'on' : ''} onClick={() => setLessonStep(2)}>
          2. Đọc &amp; Nghe (A/S/D)
        </button>
        <button type="button" className={lessonStep === 3 ? 'on' : ''} onClick={() => setLessonStep(3)}>
          3. Quiz ({article.comprehensionQuiz.length})
        </button>
        <button type="button" className={lessonStep === 4 ? 'on' : ''} onClick={() => setLessonStep(4)}>
          4. Thảo luận AI ({article.discussionQuestions.length})
        </button>
        <button type="button" className={lessonStep === 5 ? 'on' : ''} onClick={() => setLessonStep(5)}>
          5. Tóm tắt Retell
        </button>
      </div>

      {showImport && (
        <form onSubmit={handleImportSubmit} className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ fontWeight: 650 }}>Dán văn bản hoặc Nạp Phụ đề .SRT / .VTT (YouTube / Netflix)</div>
            <div>
              <input
                ref={subtitleFileRef}
                type="file"
                accept=".srt,.vtt,.txt"
                aria-label="Chọn tệp phụ đề SRT hoặc VTT"
                style={{ display: 'none' }}
                onChange={(e) => void handleSubtitleFileChange(e)}
              />
              <button type="button" className="gb sm hl" onClick={() => subtitleFileRef.current?.click()}>
                <IconUpload size={12} />
                <span>Tải file .SRT / .VTT</span>
              </button>
            </div>
          </div>
          <input
            id="reader-import-title"
            name="importTitle"
            aria-label="Tiêu đề bài đọc hoặc video"
            className="input-field"
            placeholder="Tiêu đề bài đọc / Video..."
            value={importTitle}
            onChange={(e) => setImportTitle(e.target.value)}
          />
          <textarea
            id="reader-import-body"
            name="importBody"
            aria-label="Nội dung đoạn văn tiếng Anh để nạp vào Reader"
            className="textarea-field"
            rows={4}
            required
            placeholder="Dán đoạn văn tiếng Anh hoặc nội dung phụ đề SRT/VTT (00:00:01,000 --> 00:00:04,000) tại đây..."
            value={importBody}
            onChange={(e) => setImportBody(e.target.value)}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="gb" onClick={() => setShowImport(false)}>Đóng</button>
            <button type="submit" className="pb">Phân tích ngữ liệu</button>
          </div>
        </form>
      )}

      {lessonStep === 1 && (
        <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="ph" style={{ marginBottom: 0, flexWrap: 'wrap', gap: 8 }}>
            <div>
              <b>Bước 1 (Engoo Method): Nắm trước Từ vựng Trọng tâm</b>
              <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                Nghe và làm quen trước các từ khóa học thuật xuất hiện trong bài &ldquo;{article.title}&rdquo;
              </div>
            </div>
            <button type="button" className="pb sm" onClick={() => setLessonStep(2)}>
              Sang Bước 2: Đọc bài →
            </button>
          </div>

          {article.vocabPreview.length === 0 ? (
            <div
              style={{
                padding: '14px',
                borderRadius: 12,
                background: 'var(--raised)',
                border: '1px solid var(--line)',
                fontSize: 12.5,
                color: 'var(--muted)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <span>
                Ngữ liệu nhập tự do chưa có sẵn danh sách từ khóa cố định. Chuyển sang Bước 2 để bấm trực tiếp vào bất kỳ từ nào và tự đào câu sang FSRS v5.
              </span>
              <button type="button" className="gb sm" onClick={() => setLessonStep(2)}>
                Mở Bước 2 →
              </button>
            </div>
          ) : (
            <div className="cards">
              {article.vocabPreview.map((v) => (
                <div key={v.word} className="card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <b style={{ fontSize: 15 }}>{v.word}</b>{' '}
                      <span className="mono" style={{ color: 'var(--cyan)', fontSize: 12 }}>{v.ipa}</span>
                    </div>
                    <button
                      type="button"
                      className="ib sm"
                      aria-label={`Nghe phát âm từ ${v.word}`}
                      onClick={() => speakEnglish(v.word)}
                    >
                      <IconVolume size={14} />
                    </button>
                  </div>
                  <div style={{ fontSize: 12.5 }}>{v.meaningVi}</div>
                  <span className="tag" style={{ alignSelf: 'flex-start' }}>{v.pos}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {lessonStep === 2 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* LingQ Comprehensible Input % Bar + Page-Turn Known */}
          <div
            className="panel"
            style={{
              padding: '10px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
                <b>Độ dễ hiểu bài đọc (LingQ i+1):</b>
                <span className="pill-stat green mono">Known {comprehension.knownPct}% ({comprehension.knownCount})</span>
                <span className="pill-stat amber mono">Learning {comprehension.learningPct}% ({comprehension.learningCount})</span>
                <span className="pill-stat cyan mono">New {comprehension.newPct}% ({comprehension.newCount})</span>
                <span className="tag">{comprehension.comprehensibleBadgeVi}</span>
              </div>
              <button
                type="button"
                className="gb sm hl"
                onClick={handleMarkUnmarkedKnown}
              >
                <IconCheck size={12} />
                <span>Hoàn thành bài → Đánh dấu từ chưa bấm là Known (+{unmarkedNewWords.length})</span>
              </button>
            </div>
            <div className="ratio-bar" aria-label="Tỷ lệ Comprehensible Input bài đọc">
              <div className="ratio-seg" style={{ width: `${Math.max(2, comprehension.knownPct)}%`, background: 'var(--green)' }} />
              <div className="ratio-seg" style={{ width: `${comprehension.learningPct}%`, background: 'var(--amber)' }} />
              <div className="ratio-seg" style={{ width: `${comprehension.newPct}%`, background: 'var(--cyan)' }} />
            </div>
          </div>

          <div className="split-2">
          {/* Left: Bilingual Interactive Sentences */}
          <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
            <div className="ph" style={{ marginBottom: 0, flexWrap: 'wrap', gap: 8 }}>
              <div>
                <b>{article.title}</b>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                  {article.source} · <kbd>Space</kbd> Karaoke · <kbd>R</kbd> Lặp câu · <kbd>A/D</kbd> Trước/Tiếp · <kbd>Shift+Click</kbd> Chọn cụm từ
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={karaokePlaying ? 'gb sm hl' : 'pb sm'}
                  onClick={() => (karaokePlaying ? stopKaraoke() : playKaraokeFrom(activeSentenceIdx))}
                >
                  {karaokePlaying ? <IconStop size={12} /> : <IconPlay size={12} />}
                  <span>{karaokePlaying ? 'Dừng Karaoke' : 'Karaoke Mode'}</span>
                </button>
                <button
                  type="button"
                  className="gb sm"
                  title="Lặp lại câu đang chọn (R)"
                  onClick={() => playKaraokeFrom(activeSentenceIdx)}
                >
                  <IconRepeat size={12} />
                  <span>Lặp (R)</span>
                </button>
                <button
                  type="button"
                  className={`gb sm ${autoPauseSentences ? 'hl' : ''}`}
                  title="Tự dừng sau mỗi câu kiểu Language Reactor"
                  onClick={() => setAutoPauseSentences((v) => !v)}
                >
                  Auto-Pause {autoPauseSentences ? 'Bật' : ''}
                </button>
                <div className="seg">
                  {READER_SPEEDS.map((sp) => (
                    <button
                      key={sp}
                      type="button"
                      className={karaokeRate === sp ? 'on' : ''}
                      onClick={() => setKaraokeRate(sp)}
                    >
                      {sp}x
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {article.sentences.map((sent, idx) => {
                const isActive = idx === activeSentenceIdx;
                const tokens = sent.en.split(/(\s+)/);
                let charCursor = 0;
                return (
                  <div
                    key={sent.id}
                    ref={(el) => {
                      sentenceRefs.current[idx] = el;
                    }}
                    onClick={() => setActiveSentenceIdx(idx)}
                    style={{
                      padding: '12px 14px',
                      borderRadius: 12,
                      border: `1px solid ${isActive ? 'var(--cyan)' : 'var(--line)'}`,
                      background: isActive ? 'var(--sel)' : 'var(--raised)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span className="tag mono">{sent.timestamp}</span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="gb sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setXraySentence(sent.en);
                            setXrayClauses(analyzeSentenceSyntax(sent.en));
                          }}
                        >
                          Grammar X-Ray
                        </button>
                        <button
                          type="button"
                          className="ib sm"
                          aria-label={`Nghe song ngữ câu số ${idx + 1}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            speakBilingual(sent.en, sent.vi, { rate: karaokeRate });
                          }}
                          title="Đọc song ngữ (EN bản xứ → VI VieNeu)"
                        >
                          <IconHeadphones size={13} />
                        </button>
                        <button
                          type="button"
                          className="ib sm"
                          aria-label={`Nghe câu số ${idx + 1}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            playKaraokeFrom(idx);
                          }}
                          title="Nghe câu tiếng Anh (Karaoke highlight)"
                        >
                          <IconVolume size={13} />
                        </button>
                      </div>
                    </div>

                    <div style={{ fontSize: 14, lineHeight: 1.7 }}>
                      {tokens.map((tok, i) => {
                        const tokStart = charCursor;
                        charCursor += tok.length;
                        if (/^\s+$/.test(tok)) return tok;
                        const clean = tok.toLowerCase().replace(/[^a-z]/g, '');
                        const lv = getWordFamiliarity(clean, wordFamiliarity, masteredSet);
                        const isKaraokeWord =
                          karaokeCharRange !== null &&
                          karaokeCharRange.sentenceIdx === idx &&
                          tokStart < karaokeCharRange.end &&
                          tokStart + tok.length > karaokeCharRange.start;
                        return (
                          <span
                            key={i}
                            className={`w-tok lv${lv}`}
                            style={
                              isKaraokeWord
                                ? {
                                    background: 'var(--cyan-s)',
                                    color: 'var(--cyan)',
                                    borderRadius: 5,
                                    padding: '1px 3px',
                                    fontWeight: 700,
                                  }
                                : undefined
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              setAiNuanceResult(null);
                              if (e.shiftKey && phraseAnchor && phraseAnchor.sentenceIdx === idx) {
                                const lo = Math.min(phraseAnchor.tokenIdx, i);
                                const hi = Math.max(phraseAnchor.tokenIdx, i);
                                const sliceText = tokens
                                  .slice(lo, hi + 1)
                                  .join('')
                                  .trim();
                                const cleanedPhrase = sliceText.replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '');
                                const wordCountInSlice = cleanedPhrase.split(/\s+/).filter((w) => /[a-zA-Z]/.test(w)).length;
                                if (wordCountInSlice >= 2 && wordCountInSlice <= 6) {
                                  setInspectedWord({
                                    word: cleanedPhrase,
                                    sentenceEn: sent.en,
                                    sentenceVi: sent.vi,
                                    isPhrase: true,
                                  });
                                  speakEnglish(cleanedPhrase);
                                  setPhraseAnchor(null);
                                  return;
                                }
                              }
                              setPhraseAnchor({ sentenceIdx: idx, tokenIdx: i });
                              setInspectedWord({ word: tok, sentenceEn: sent.en, sentenceVi: sent.vi, isPhrase: false });
                              speakEnglish(clean || tok);
                            }}
                          >
                            {tok}
                          </span>
                        );
                      })}
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        fontSize: 12,
                        color: 'var(--muted)',
                        filter: blurVi ? 'blur(5px)' : 'none',
                        transition: 'filter var(--dur-fast) var(--ease)',
                      }}
                    >
                      <span>{sent.vi}</span>
                      <button
                        type="button"
                        className="ib sm"
                        aria-label={`Nghe bản dịch tiếng Việt câu số ${idx + 1}`}
                        title="Nghe bản dịch tiếng Việt"
                        onClick={(e) => {
                          e.stopPropagation();
                          speakVietnamese(sent.vi);
                        }}
                      >
                        <IconVolume size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right: Sticky 364px Liquid Glass Word Popover + AI Syntax X-Ray */}
          <div className="reader-sticky-col">
            {inspectedWord && inspectedGloss ? (
              <div className="pop-float reader-popover" style={{ width: '100%', maxWidth: 364 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, gap: 8 }}>
                  <div>
                    <div style={{ fontSize: 18, fontWeight: 700 }}>{inspectedGloss.key}</div>
                    <div className="mono" style={{ fontSize: 12, color: 'var(--cyan)' }}>
                      {inspectedGloss.ipa} · {inspectedGloss.pos}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      className="ib"
                      aria-label={`Nghe phát âm ${inspectedGloss.key}`}
                      onClick={() => speakEnglish(inspectedGloss.key)}
                    >
                      <IconVolume size={16} />
                    </button>
                    <button
                      type="button"
                      className="gb sm"
                      aria-label="Đóng thẻ tra từ"
                      onClick={() => setInspectedWord(null)}
                    >
                      Đóng
                    </button>
                  </div>
                </div>

                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>{inspectedGloss.meaningVi}</div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }}>{inspectedGloss.meaningEn}</div>
                <div style={{ fontSize: 11.5, color: 'var(--indigo)', marginBottom: 10 }}>
                  Collocation: {inspectedGloss.collocation}
                </div>

                <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 6 }}>
                  Mức độ thuộc từ (LingQ 1 → 5):
                </div>
                <div style={{ display: 'flex', gap: 5, marginBottom: 12 }}>
                  {([1, 2, 3, 4, 5] as const).map((lv) => (
                    <button
                      key={lv}
                      type="button"
                      className={`gb sm ${inspectedGloss.level === lv ? 'hl' : ''}`}
                      style={{ flex: 1, justifyContent: 'center' }}
                      onClick={() => onSetWordFamiliarity(inspectedGloss.key, lv)}
                    >
                      {lv === 5 ? 'Known' : `Lv${lv}`}
                    </button>
                  ))}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <button
                    type="button"
                    className="pb"
                    style={{ width: '100%' }}
                    onClick={() => {
                      const escaped = inspectedGloss.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                      const cloze = inspectedWord.sentenceEn.replace(
                        new RegExp(`\\b${escaped}\\b`, 'i'),
                        `{{${inspectedGloss.key}}}`
                      );
                      onMineSentence({
                        word: inspectedGloss.key,
                        ipa: inspectedGloss.ipa,
                        meaningVi: inspectedGloss.meaningVi,
                        clozeSentence: cloze,
                        translationVi: inspectedWord.sentenceVi,
                        sourceTitle: article.title,
                      });
                    }}
                  >
                    <IconPlus size={14} />
                    <span>{inspectedWord.isPhrase ? 'Mine Phrase sang FSRS v5' : 'Mine Sentence sang FSRS v5'}</span>
                  </button>

                  <button
                    type="button"
                    className="gb sm"
                    style={{ width: '100%', justifyContent: 'center' }}
                    disabled={aiNuanceLoading}
                    onClick={async () => {
                      const seq = ++nuanceSeqRef.current;
                      const targetKey = inspectedGloss.key;
                      setAiNuanceLoading(true);
                      try {
                        const res = await explainWordNuanceWithAI(
                          targetKey,
                          inspectedWord.sentenceEn,
                          aiConfig
                        );
                        if (mountedRef.current && seq === nuanceSeqRef.current) {
                          setAiNuanceResult({ phrase: targetKey, ...res });
                        }
                      } finally {
                        if (mountedRef.current && seq === nuanceSeqRef.current) {
                          setAiNuanceLoading(false);
                        }
                      }
                    }}
                  >
                    <IconSparkles size={12} />
                    <span>{aiNuanceLoading ? 'Đang giải thích sắc thái...' : 'Hỏi AI sắc thái câu/từ'}</span>
                  </button>

                  {aiNuanceResult && aiNuanceResult.phrase === inspectedGloss.key && (
                    <div
                      style={{
                        padding: '8px 10px',
                        borderRadius: 10,
                        background: 'var(--raised)',
                        border: '1px solid var(--cyan)',
                        fontSize: 11.5,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <b style={{ color: 'var(--cyan)' }}>Sắc thái ngữ cảnh</b>
                        <span className="tag">{aiNuanceResult.registerVi}</span>
                      </div>
                      <div>{aiNuanceResult.nuanceVi}</div>
                      <div style={{ color: 'var(--muted)' }}>VD: {aiNuanceResult.nativeExample}</div>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="panel" style={{ width: '100%' }}>
                <div style={{ fontWeight: 650, marginBottom: 4 }}>Từ điển Popover 364px</div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  Bấm vào 1 từ hoặc giữ <kbd>Shift</kbd> + bấm từ thứ 2 để chọn cụm từ nhiều chữ, hỏi AI sắc thái và đào nguyên câu sang FSRS.
                </div>
              </div>
            )}

            <div className="panel" style={{ width: '100%' }}>
              <div className="ph"><b>AI Syntax &amp; Grammar X-Ray</b></div>
              {xraySentence ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>{xraySentence}</div>
                  {xrayClauses.map((cl, i) => (
                    <div
                      key={i}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 10,
                        border: '1px solid var(--line)',
                        background: 'var(--raised)',
                      }}
                    >
                      <span className="tag" style={{ color: 'var(--cyan)', background: 'var(--cyan-s)', marginBottom: 4 }}>
                        {cl.role}
                      </span>
                      <div style={{ fontSize: 12.5, fontWeight: 600, marginTop: 4 }}>{cl.text}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 2 }}>{cl.explanationVi}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  Bấm <b>Grammar X-Ray</b> ở từng câu để bóc tách Mệnh đề chính, Mệnh đề quan hệ và Cụm trạng ngữ.
                </div>
              )}
            </div>
          </div>
        </div>
        </div>
      )}

      {lessonStep === 3 && (
        <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="ph" style={{ marginBottom: 0, flexWrap: 'wrap', gap: 8 }}>
            <b>Bước 3: Kiểm tra Đọc hiểu (Reading Comprehension Quiz)</b>
            <button type="button" className="pb sm" onClick={() => setLessonStep(4)}>
              Sang Bước 4: Thảo luận AI →
            </button>
          </div>
          {article.comprehensionQuiz.length === 0 ? (
            <div
              style={{
                padding: '14px',
                borderRadius: 12,
                border: '1px solid var(--line)',
                background: 'var(--raised)',
                fontSize: 12.5,
                color: 'var(--muted)',
              }}
            >
              Ngữ liệu nhập tùy chỉnh chưa có bộ câu hỏi trắc nghiệm. Bạn có thể chuyển sang Bước 4 để thảo luận nội dung bài viết với AI Tutor.
            </div>
          ) : (
            article.comprehensionQuiz.map((q, qIdx) => {
              const picked = quizAnswers[qIdx];
              return (
                <div
                  key={qIdx}
                  style={{
                    padding: 12,
                    borderRadius: 12,
                    border: '1px solid var(--line)',
                    background: 'var(--raised)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ fontWeight: 650, fontSize: 13 }}>{qIdx + 1}. {q.q}</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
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
                            padding: '7px 10px',
                            textAlign: 'left',
                            borderColor: isPicked ? (isRight ? 'var(--green)' : 'var(--rose)') : undefined,
                            color: isPicked ? (isRight ? 'var(--green)' : 'var(--rose)') : undefined,
                          }}
                          onClick={() => {
                            setQuizAnswers((prev) => ({ ...prev, [qIdx]: oIdx }));
                            if (isRight) playSuccessSound();
                          }}
                        >
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                  {picked !== undefined && (
                    <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>{q.explainVi}</div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {lessonStep === 4 && (
        <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="ph" style={{ marginBottom: 0 }}>
            <div>
              <b>Bước 4: Câu hỏi Thảo luận Mở (Engoo Discussion Flow)</b>
              <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                Chọn một câu hỏi để luyện nói trả lời trực tiếp cùng Gia sư AI Tutor
              </div>
            </div>
          </div>
          {article.discussionQuestions.map((dq, idx) => (
            <div
              key={idx}
              style={{
                padding: '12px 14px',
                borderRadius: 12,
                border: '1px solid var(--line)',
                background: 'var(--raised)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ fontSize: 13, fontWeight: 560, flex: 1, minWidth: 220 }}>
                {idx + 1}. {dq}
              </div>
              <button type="button" className="pb sm" onClick={() => onDiscussWithTutor(dq)}>
                <IconSparkChat size={13} />
                <span>Thảo luận với AI Tutor</span>
              </button>
            </div>
          ))}
        </div>
      )}

      {lessonStep === 5 && (
        <div className="bento-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div>
              <b style={{ fontSize: 15 }}>Bước 5 (Active Recall Retell): Tóm tắt bài bằng lời của bạn</b>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                Viết lại ý chính bài &ldquo;{article.title}&rdquo; trong 2–3 câu tiếng Anh, cố gắng dùng các từ khóa vừa học
              </div>
            </div>
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
              {article.vocabPreview.map((v) => (
                <span key={v.word} className="pill-stat cyan">{v.word}</span>
              ))}
            </div>
          </div>

          <textarea
            className="textarea-field"
            rows={4}
            aria-label="Tóm tắt bài đọc bằng tiếng Anh"
            value={retellDraft}
            onChange={(e) => setRetellDraft(e.target.value)}
            placeholder="In summary, this article explains how..."
          />

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              className="pb"
              onClick={() => {
                const lower = retellDraft.toLowerCase();
                const used = article.vocabPreview.filter((v) => lower.includes(v.word.toLowerCase()));
                const words = retellDraft.trim().split(/\s+/).filter(Boolean).length;
                if (words < 8) {
                  setRetellFeedback('Hãy viết ít nhất 1–2 câu hoàn chỉnh (từ 10 từ trở lên) để kích hoạt trí nhớ chủ động nhé!');
                  return;
                }
                playSuccessSound();
                setRetellFeedback(
                  `Xuất sắc! Bạn đã tóm tắt ${words} từ và chủ động tái sử dụng ${used.length}/${article.vocabPreview.length} từ khóa trọng tâm (${used.map((u) => u.word).join(', ') || 'thử chèn thêm từ khóa trên để tăng nhớ!'}).`
                );
                onShowToast('Đã hoàn thành trọn vẹn 5 Bước Engoo Reader!');
              }}
            >
              Kiểm tra Tóm tắt &amp; Từ khóa đã dùng
            </button>
            <button type="button" className="gb sm" onClick={() => onDiscussWithTutor(`Here is my summary of "${article.title}": ${retellDraft}`)}>
              Gửi AI Tutor nhận xét chi tiết →
            </button>
          </div>

          {retellFeedback && (
            <div style={{ padding: '12px 14px', borderRadius: 12, background: 'var(--green-s)', border: '1px solid var(--line)', fontSize: 13, color: 'var(--green)', fontWeight: 560 }}>
              {retellFeedback}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
