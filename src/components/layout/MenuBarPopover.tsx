import React, { useMemo, useState } from 'react';
import type { FsrsCard, FsrsRating } from '../../core/fsrs/fsrsEngine';
import { getSchedulingOptions, isCardQueueEligible } from '../../core/fsrs/fsrsEngine';
import { CORE_LEXICON, lookupCoreLexicon } from '../../data/coreLexicon';
import { wordToIpa } from '../../core/phonetics/ipaScorer';
import { readClipboardText, speakEnglish } from '../../core/phonetics/speechIO';
import { IconCards, IconLogo, IconPlus, IconSearch, IconVolume } from '../icons/Icons';

interface MenuBarPopoverProps {
  cards: FsrsCard[];
  dailyMinutesDone: number;
  dailyGoalMinutes: number;
  streakDays: number;
  nativeEmbed?: boolean;
  onRateCard: (cardId: string, rating: FsrsRating) => void;
  onQuickAddCard?: (input: {
    word: string;
    ipa: string;
    meaningVi: string;
    clozeSentence: string;
    deck: string;
  }) => void;
  onClipboardQuickMine?: () => Promise<{ ok: boolean; message: string } | void> | void;
  onOpenFullApp?: () => void;
}

export const MenuBarPopover: React.FC<MenuBarPopoverProps> = ({
  cards,
  dailyMinutesDone,
  dailyGoalMinutes,
  streakDays,
  nativeEmbed = false,
  onRateCard,
  onQuickAddCard,
  onClipboardQuickMine,
  onOpenFullApp,
}) => {
  const [tab, setTab] = useState<'flash' | 'lookup'>('flash');
  const [query, setQuery] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [clipNotice, setClipNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const dueCards = useMemo(() => {
    const now = Date.now();
    return cards.filter((c) => isCardQueueEligible(c, now) && (c.state === 'new' || c.due <= now));
  }, [cards]);
  const eligibleFallback = useMemo(() => cards.find((c) => isCardQueueEligible(c)), [cards]);
  const currentCard = dueCards[0] ?? eligibleFallback ?? null;
  const options = useMemo(
    () => (currentCard ? getSchedulingOptions(currentCard) : []),
    [currentCard]
  );

  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return cards.slice(0, 4);
    return cards.filter(
      (c) => c.word.toLowerCase().includes(q) || c.meaningVi.toLowerCase().includes(q)
    );
  }, [query, cards]);

  const lexiconMatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || q.length < 2) return [];
    const deckWords = new Set(cards.map((c) => c.word.toLowerCase()));
    const out: Array<{ word: string; ipa: string; meaningVi: string; collocation: string }> = [];
    const exact = lookupCoreLexicon(q);
    if (exact && !deckWords.has(q)) {
      out.push({ word: q, ipa: exact.ipa, meaningVi: exact.meaningVi, collocation: exact.collocation });
    }
    for (const [w, entry] of Object.entries(CORE_LEXICON)) {
      if (out.length >= 4) break;
      if (w === q || deckWords.has(w)) continue;
      if (w.includes(q) || entry.meaningVi.toLowerCase().includes(q)) {
        out.push({ word: w, ipa: entry.ipa, meaningVi: entry.meaningVi, collocation: entry.collocation });
      }
    }
    if (out.length === 0 && /^[a-z][a-z\s'-]{1,32}$/i.test(q) && !deckWords.has(q)) {
      out.push({
        word: q,
        ipa: `/${wordToIpa(q)}/`,
        meaningVi: `Thêm từ nhanh từ Menu Bar (${q})`,
        collocation: `${q} in context`,
      });
    }
    return out;
  }, [query, cards]);

  const handleMineClipboard = async () => {
    if (onClipboardQuickMine) {
      const res = await onClipboardQuickMine();
      if (res && typeof res === 'object' && 'message' in res) {
        setClipNotice({ ok: res.ok, text: res.message });
      } else {
        setClipNotice({ ok: true, text: 'Đã xử lý đào từ từ Clipboard!' });
      }
      return;
    }
    const text = (await readClipboardText()).trim();
    if (!text) {
      setClipNotice({ ok: false, text: 'Clipboard đang trống.' });
      return;
    }
    const word = text.split(/[\r\n.!?]+/)[0].trim().replace(/^[^a-zA-Z]+|[^a-zA-Z'-]+$/g, '').slice(0, 42);
    if (!word) {
      setClipNotice({ ok: false, text: 'Clipboard không có từ tiếng Anh hợp lệ.' });
      return;
    }
    const lex = lookupCoreLexicon(word.toLowerCase());
    onQuickAddCard?.({
      word,
      ipa: lex?.ipa ?? `/${wordToIpa(word)}/`,
      meaningVi: lex?.meaningVi ?? `Đào từ Clipboard (${word})`,
      clozeSentence: `We use {{${word}}} naturally in context.`,
      deck: 'Clipboard Mined Deck',
    });
    setQuery(word);
    setTab('lookup');
    setClipNotice({ ok: true, text: `Đã thêm "${word}" vào FSRS v5!` });
  };

  const pct = Math.min(100, Math.round((dailyMinutesDone / Math.max(1, dailyGoalMinutes)) * 100));

  return (
    <div
      className={nativeEmbed ? undefined : 'menubar-shell'}
      style={nativeEmbed ? { display: 'flex', flexDirection: 'column', gap: 10, width: '100%' } : undefined}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div className="logo" style={{ width: 24, height: 24, borderRadius: 7 }}>
            <IconLogo size={13} />
          </div>
          <div>
            <div style={{ fontWeight: 700, fontSize: 13 }}>T-English Quick Bar</div>
            <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>
              {streakDays}d streak · {dailyMinutesDone}/{dailyGoalMinutes}m hôm nay
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
          <button
            type="button"
            className="gb sm hl"
            title="Đào nhanh từ vựng đang copy trong Clipboard (⌘⇧V)"
            onClick={() => void handleMineClipboard()}
          >
            <IconPlus size={11} />
            <span>Clipboard</span>
          </button>
          {onOpenFullApp && (
            <button type="button" className="gb sm" onClick={onOpenFullApp}>
              Mở App
            </button>
          )}
        </div>
      </div>

      {clipNotice && (
        <div style={{ fontSize: 11, color: clipNotice.ok ? 'var(--green)' : 'var(--amber)' }}>
          {clipNotice.text}
        </div>
      )}

      <div className="bar" style={{ marginTop: 0 }}>
        <div className="b-cyan" style={{ width: `${pct}%` }} />
      </div>

      <div className="seg" style={{ width: '100%', justifyContent: 'space-between' }}>
        <button
          type="button"
          className={tab === 'flash' ? 'on' : ''}
          style={{ flex: 1, justifyContent: 'center' }}
          onClick={() => setTab('flash')}
        >
          <IconCards size={13} />
          <span>Ôn nhanh ({dueCards.length})</span>
        </button>
        <button
          type="button"
          className={tab === 'lookup' ? 'on' : ''}
          style={{ flex: 1, justifyContent: 'center' }}
          onClick={() => setTab('lookup')}
        >
          <IconSearch size={13} />
          <span>Tra từ nhanh</span>
        </button>
      </div>

      {tab === 'flash' ? (
        currentCard ? (
        <div
          style={{
            borderRadius: 12,
            border: '1px solid var(--line)',
            background: 'var(--raised)',
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span className="tag">{currentCard.cefr} · {currentCard.deck}</span>
            <button
              type="button"
              className="ib sm"
              title="Phát âm"
              onClick={() => speakEnglish(currentCard.word)}
            >
              <IconVolume size={14} />
            </button>
          </div>
          <div>
            <div style={{ fontSize: 18, fontWeight: 700 }}>{currentCard.word}</div>
            <div className="mono" style={{ fontSize: 11.5, color: 'var(--cyan)' }}>
              {currentCard.ipa} · {currentCard.pos}
            </div>
          </div>

          {revealed ? (
            <>
              <div style={{ fontSize: 12.5, fontWeight: 560 }}>{currentCard.meaningVi}</div>
              <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                {currentCard.clozeSentence.replace(/\{\{|\}\}/g, '')}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 5, marginTop: 4 }}>
                {options.map((opt) => (
                  <button
                    key={opt.rating}
                    type="button"
                    className="gb sm"
                    style={{ justifyContent: 'center', flexDirection: 'column', height: 38, gap: 1 }}
                    onClick={() => {
                      onRateCard(currentCard.id, opt.rating);
                      setRevealed(false);
                    }}
                  >
                    <span style={{ fontWeight: 650 }}>{opt.label}</span>
                    <span style={{ fontSize: 9.5, color: 'var(--muted)' }}>{opt.intervalLabel}</span>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <button
              type="button"
              className="pb"
              style={{ width: '100%', marginTop: 4 }}
              onClick={() => {
                setRevealed(true);
                speakEnglish(currentCard.word);
              }}
            >
              Hiện đáp án &amp; Chấm FSRS
            </button>
          )}
        </div>
        ) : (
          <div
            style={{
              borderRadius: 12,
              border: '1px solid var(--line)',
              background: 'var(--raised)',
              padding: 14,
              fontSize: 12,
              color: 'var(--muted)',
              textAlign: 'center',
            }}
          >
            Không có thẻ khả dụng trong hàng đợi (tất cả đang tạm ẩn / hoãn 24h).
          </div>
        )
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <input
            id="menubar-lookup-input"
            name="menubarLookup"
            aria-label="Tra từ tiếng Anh hoặc nghĩa tiếng Việt"
            className="input-field"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Gõ từ tiếng Anh hoặc nghĩa tiếng Việt..."
            autoFocus
          />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 220, overflowY: 'auto' }}>
            {lexiconMatches.map((lex) => (
              <div
                key={`lex-${lex.word}`}
                style={{
                  padding: '8px 10px',
                  borderRadius: 10,
                  border: '1px solid var(--cyan)',
                  background: 'var(--sel)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 640, fontSize: 12.5 }}>
                    {lex.word} <span className="mono" style={{ color: 'var(--cyan)', fontSize: 11 }}>{lex.ipa}</span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {lex.meaningVi}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="ib sm"
                    aria-label={`Nghe phát âm ${lex.word}`}
                    onClick={() => speakEnglish(lex.word)}
                  >
                    <IconVolume size={13} />
                  </button>
                  {onQuickAddCard && (
                    <button
                      type="button"
                      className="pb sm"
                      aria-label={`Thêm ${lex.word} vào FSRS`}
                      onClick={() => {
                        onQuickAddCard({
                          word: lex.word,
                          ipa: lex.ipa,
                          meaningVi: lex.meaningVi,
                          clozeSentence: `We naturally use {{${lex.word}}} in "${lex.collocation}".`,
                          deck: 'MenuBar Quick Lookup',
                        });
                        setClipNotice({ ok: true, text: `Đã thêm "${lex.word}" vào FSRS v5!` });
                      }}
                    >
                      + FSRS
                    </button>
                  )}
                </div>
              </div>
            ))}
            {searchResults.map((c) => (
              <div
                key={c.id}
                style={{
                  padding: '8px 10px',
                  borderRadius: 10,
                  border: '1px solid var(--line)',
                  background: 'var(--raised)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 620, fontSize: 12.5 }}>
                    {c.word} <span className="mono" style={{ color: 'var(--cyan)', fontSize: 11 }}>{c.ipa}</span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {c.meaningVi}
                  </div>
                </div>
                <button
                  type="button"
                  className="ib sm"
                  aria-label={`Nghe phát âm ${c.word}`}
                  onClick={() => speakEnglish(c.word)}
                >
                  <IconVolume size={14} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
