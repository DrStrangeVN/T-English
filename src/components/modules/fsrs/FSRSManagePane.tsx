import React, { useMemo, useRef, useState } from 'react';
import {
  computeRetrievability,
  computeTrueRetention,
  exportCardsToAnkiCsv,
  isLeechCard,
  type FsrsCard,
  type FsrsRating,
  type ReviewLogEntry,
} from '../../../core/fsrs/fsrsEngine';
import { parseAnkiCsvOrTsv } from '../../../core/fsrs/ankiImport';
import { exportTextFile, speakEnglish } from '../../../core/phonetics/speechIO';
import { IconCheck, IconDownload, IconEdit, IconUpload, IconVolume } from '../../icons/Icons';

interface FSRSManagePaneProps {
  cards: FsrsCard[];
  reviewHistory: ReviewLogEntry[];
  desiredRetention: number;
  decks: string[];
  filterDeck: string;
  search: string;
  selectedIds: string[];
  onChangeFilterDeck: (deck: string) => void;
  onChangeSearch: (q: string) => void;
  onToggleSelect: (id: string) => void;
  onSetSelectedIds: (ids: string[]) => void;
  onStartEditCard: (card: FsrsCard) => void;
  onRateCard: (cardId: string, rating: FsrsRating) => void;
  onSuspendCard?: (cardId: string, suspended: boolean) => void;
  onBuryCard?: (cardId: string, bury: boolean) => void;
  onAddCardsBatch?: (
    inputs: Array<{
      word: string;
      ipa: string;
      meaningVi: string;
      clozeSentence: string;
      deck: string;
      translationVi?: string;
      sourceTitle?: string;
      pos?: string;
      meaningEn?: string;
      collocations?: string[];
      mnemonic?: string;
      nuance?: string;
      cefr?: FsrsCard['cefr'];
    }>
  ) => void;
  onAddCard: (input: {
    word: string;
    ipa: string;
    meaningVi: string;
    clozeSentence: string;
    deck: string;
    translationVi?: string;
    sourceTitle?: string;
    pos?: string;
    meaningEn?: string;
    collocations?: string[];
    mnemonic?: string;
    nuance?: string;
    cefr?: FsrsCard['cefr'];
  }) => void;
  onBatchDelete: (ids: string[]) => void;
  onBatchMoveDeck: (ids: string[], deck: string) => void;
  onLaunchTutorWithWords: (words: string[]) => void;
  onShowToast: (msg: string) => void;
}

export const FSRSManagePane: React.FC<FSRSManagePaneProps> = ({
  cards,
  reviewHistory,
  desiredRetention,
  decks,
  filterDeck,
  search,
  selectedIds,
  onChangeFilterDeck,
  onChangeSearch,
  onToggleSelect,
  onSetSelectedIds,
  onStartEditCard,
  onRateCard,
  onSuspendCard,
  onBuryCard,
  onAddCardsBatch,
  onAddCard,
  onBatchDelete,
  onBatchMoveDeck,
  onLaunchTutorWithWords,
  onShowToast,
}) => {
  const [viewType, setViewType] = useState<'list' | 'grid'>('list');
  const [statusFilter, setStatusFilter] = useState<'all' | 'leeches' | 'suspended'>('all');
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [targetMoveDeck, setTargetMoveDeck] = useState('Priority Focus Deck');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const destinationDeckOptions = useMemo(() => {
    const base = decks.filter((d) => d !== 'All');
    return Array.from(new Set(['Priority Focus Deck', ...base]));
  }, [decks]);

  const retention = useMemo(
    () => computeTrueRetention(reviewHistory, cards, desiredRetention, 30),
    [reviewHistory, cards, desiredRetention]
  );

  const filteredCards = useMemo(() => {
    const q = search.trim().toLowerCase();
    return cards.filter((c) => {
      const matchDeck = filterDeck === 'All' || c.deck === filterDeck;
      const matchStatus =
        statusFilter === 'all'
          ? true
          : statusFilter === 'leeches'
            ? isLeechCard(c)
            : Boolean(c.suspended);
      const matchQ =
        !q ||
        c.word.toLowerCase().includes(q) ||
        c.meaningVi.toLowerCase().includes(q) ||
        c.deck.toLowerCase().includes(q);
      return matchDeck && matchStatus && matchQ;
    });
  }, [cards, filterDeck, statusFilter, search]);

  const handleAnkiFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseAnkiCsvOrTsv(text, file.name.replace(/\.(csv|tsv|txt)$/i, '') || 'Anki Imported Deck');
      if (parsed.cards.length === 0) {
        onShowToast('Không tìm thấy thẻ hợp lệ trong tệp Anki (.csv/.tsv).');
        return;
      }
      const batch = parsed.cards.map((c) => ({
        word: c.word,
        ipa: c.ipa,
        pos: c.pos,
        meaningVi: c.meaningVi,
        meaningEn: c.meaningEn,
        clozeSentence: c.clozeSentence,
        translationVi: c.translationVi,
        collocations: c.collocations,
        mnemonic: c.mnemonic,
        nuance: c.nuance,
        deck: c.deck,
        cefr: c.cefr,
      }));
      if (onAddCardsBatch) {
        onAddCardsBatch(batch);
      } else {
        for (const item of batch) onAddCard(item);
        onShowToast(`Đã nhập ${batch.length} thẻ Anki vào FSRS v5!`);
      }
    } catch {
      onShowToast('Không thể đọc tệp Anki (.csv/.tsv).');
    }
  };

  const now = Date.now();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Anki FSRS True Retention Analytics Card */}
      <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <b style={{ fontSize: 14.5 }}>FSRS True Retention (30 ngày) &amp; Sức khỏe Kho thẻ</b>
            <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>{retention.calibrationAdviceVi}</div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {retention.showHardNotAgainTip && (
              <span
                className="pill-stat amber"
                title="Trong FSRS, bấm Hard vẫn tính là nhớ đúng (tăng interval). Nếu bạn quên hẳn từ, hãy bấm Again (1) thay vì Hard (2)!"
              >
                Mẹo FSRS: Hard ≠ Again ({retention.hardRatioPct}% Hard)
              </span>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
              aria-label="Chọn file Anki CSV hoặc TSV để nhập"
              style={{ display: 'none' }}
              onChange={(e) => void handleAnkiFileUpload(e)}
            />
            <button
              type="button"
              className="gb sm hl"
              onClick={() => fileInputRef.current?.click()}
            >
              <IconUpload size={12} />
              <span>Nhập file Anki (.csv/.tsv)</span>
            </button>
          </div>
        </div>

        <div className="u-box" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))' }}>
          <div className="u-col">
            <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>Young (&lt;21d)</div>
            <div className="kpi-val mono" style={{ fontSize: 17 }}>
              {retention.youngRetentionPct !== null ? `${retention.youngRetentionPct}%` : '—'}
            </div>
          </div>
          <div className="u-col">
            <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>Mature (&ge;21d)</div>
            <div className="kpi-val ok mono" style={{ fontSize: 17 }}>
              {retention.matureRetentionPct !== null ? `${retention.matureRetentionPct}%` : '—'}
            </div>
          </div>
          <div className="u-col">
            <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>Mục tiêu / Chênh</div>
            <div className="kpi-val mono" style={{ fontSize: 17 }}>
              {retention.desiredRetentionPct}%{' '}
              <span style={{ fontSize: 11, color: (retention.deltaPct ?? 0) >= 0 ? 'var(--green)' : 'var(--amber)' }}>
                {retention.deltaPct !== null ? `(${retention.deltaPct >= 0 ? '+' : ''}${retention.deltaPct}%)` : ''}
              </span>
            </div>
          </div>
          <div className="u-col">
            <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>Từ hay quên / Ẩn</div>
            <div className="kpi-val mono" style={{ fontSize: 17 }}>
              <span style={{ color: retention.leechCount > 0 ? 'var(--rose)' : 'var(--text)' }}>
                {retention.leechCount}
              </span>
              {' / '}
              {retention.suspendedCount}
            </div>
          </div>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="compact-picker" style={{ marginBottom: 0 }}>
        <div className="compact-picker-scroll">
          {decks.map((d) => (
            <button
              key={d}
              type="button"
              className={`fp ${filterDeck === d && statusFilter === 'all' ? 'on' : ''}`}
              onClick={() => {
                setStatusFilter('all');
                onChangeFilterDeck(d);
              }}
            >
              {d}
            </button>
          ))}
          <button
            type="button"
            className={`fp ${statusFilter === 'leeches' ? 'on' : ''}`}
            onClick={() => setStatusFilter((cur) => (cur === 'leeches' ? 'all' : 'leeches'))}
          >
            Từ hay quên (Leeches · {retention.leechCount})
          </button>
          <button
            type="button"
            className={`fp ${statusFilter === 'suspended' ? 'on' : ''}`}
            onClick={() => setStatusFilter((cur) => (cur === 'suspended' ? 'all' : 'suspended'))}
          >
            Đang tạm ẩn ({retention.suspendedCount})
          </button>
        </div>
        <input
          id="fsrs-deck-search"
          name="fsrsSearch"
          aria-label="Lọc từ vựng trong kho FSRS"
          className="f-q"
          value={search}
          onChange={(e) => onChangeSearch(e.target.value)}
          placeholder="Tìm từ, nghĩa..."
        />
        <div className="seg">
          <button type="button" className={viewType === 'list' ? 'on' : ''} onClick={() => setViewType('list')}>Danh sách</button>
          <button type="button" className={viewType === 'grid' ? 'on' : ''} onClick={() => setViewType('grid')}>Lưới</button>
        </div>
      </div>

      {viewType === 'list' ? (
        <div className="list">
          <div className="lh">
            <button
              type="button"
              className={`chk ${selectedIds.length === filteredCards.length && filteredCards.length > 0 ? 'on' : ''}`}
              onClick={() =>
                onSetSelectedIds(
                  selectedIds.length === filteredCards.length ? [] : filteredCards.map((c) => c.id)
                )
              }
              aria-label="Chọn tất cả"
            >
              {selectedIds.length === filteredCards.length && filteredCards.length > 0 && <IconCheck size={11} />}
            </button>
            <span>Từ vựng &amp; Nghĩa</span>
            <span className="col-hide-sm">Bộ thẻ</span>
            <span>Trạng thái</span>
            <span className="col-hide-sm">Nhớ R(t,S)</span>
            <span style={{ textAlign: 'right' }}>Thao tác</span>
          </div>

          {filteredCards.map((c) => {
            const checked = selectedIds.includes(c.id);
            const leech = isLeechCard(c);
            const buried = typeof c.buriedUntil === 'number' && c.buriedUntil > now;
            const retPct =
              c.state === 'new'
                ? 'New'
                : `${Math.round(
                    computeRetrievability(
                      c.lastReview ? (now - c.lastReview) / 86_400_000 : 0,
                      c.stability
                    ) * 100
                  )}%`;
            return (
              <div key={c.id} className="row" style={{ opacity: c.suspended ? 0.6 : 1 }}>
                <button type="button" className={`chk ${checked ? 'on' : ''}`} onClick={() => onToggleSelect(c.id)} aria-label={`Chọn ${c.word}`}>
                  {checked && <IconCheck size={11} />}
                </button>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 620, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span>{c.word}</span>
                    <span className="mono" style={{ fontSize: 11.5, color: 'var(--cyan)' }}>{c.ipa}</span>
                    {leech && (
                      <span className="tag" style={{ color: 'var(--rose)', background: 'var(--rose-s)' }}>
                        Leech ({c.lapses})
                      </span>
                    )}
                    {c.suspended && (
                      <span className="tag" style={{ color: 'var(--amber)', background: 'var(--amber-s)' }}>
                        Tạm ẩn
                      </span>
                    )}
                    {buried && (
                      <span className="tag" style={{ color: 'var(--indigo)', background: 'var(--indigo-s)' }}>
                        Bury 24h
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {c.meaningVi}
                  </div>
                </div>
                <span className="col-hide-sm" style={{ fontSize: 11.5, color: 'var(--muted)' }}>{c.deck}</span>
                <div><span className="tag">{c.cefr} · {c.state}</span></div>
                <div className="col-hide-sm mono" style={{ fontSize: 12 }}>{retPct}</div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 4, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="ib sm"
                    aria-label={`Nghe phát âm ${c.word}`}
                    onClick={() => speakEnglish(c.word)}
                    title="Nghe phát âm"
                  >
                    <IconVolume size={14} />
                  </button>
                  <button
                    type="button"
                    className="ib sm"
                    aria-label={`Chỉnh sửa ${c.word}`}
                    onClick={() => onStartEditCard(c)}
                    title="Chỉnh sửa thẻ"
                  >
                    <IconEdit size={13} />
                  </button>
                  {onBuryCard && (
                    <button
                      type="button"
                      className="gb sm"
                      onClick={() => onBuryCard(c.id, !buried)}
                      title="Hoãn thẻ sang ngày mai (24h)"
                    >
                      {buried ? 'Hủy Bury' : 'Bury'}
                    </button>
                  )}
                  {onSuspendCard && (
                    <button
                      type="button"
                      className="gb sm"
                      onClick={() => onSuspendCard(c.id, !c.suspended)}
                      title="Tạm ẩn hoặc bật lại thẻ khỏi hàng đợi FSRS"
                    >
                      {c.suspended ? 'Bật lại' : 'Tạm ẩn'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="gb sm"
                    onClick={() => {
                      onRateCard(c.id, 3);
                      onShowToast(`Đã ôn nhanh "${c.word}" (Good)`);
                    }}
                  >
                    Good
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="cards">
          {filteredCards.map((c) => {
            const checked = selectedIds.includes(c.id);
            const leech = isLeechCard(c);
            const buried = typeof c.buriedUntil === 'number' && c.buriedUntil > now;
            return (
              <div key={c.id} className="card" style={{ opacity: c.suspended ? 0.65 : 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className={`chk ${checked ? 'on' : ''}`}
                      aria-label={`Chọn ${c.word}`}
                      onClick={() => onToggleSelect(c.id)}
                    >
                      {checked && <IconCheck size={11} />}
                    </button>
                    <b style={{ fontSize: 14.5 }}>{c.word}</b>
                    <span className="mono" style={{ fontSize: 12, color: 'var(--cyan)' }}>{c.ipa}</span>
                    {leech && <span className="tag" style={{ color: 'var(--rose)' }}>Leech</span>}
                    {buried && <span className="tag" style={{ color: 'var(--indigo)', background: 'var(--indigo-s)' }}>Bury 24h</span>}
                  </div>
                  <span className="tag">{c.cefr}</span>
                </div>
                <div style={{ fontSize: 13 }}>{c.meaningVi}</div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>Collocations: {c.collocations.join(' · ')}</div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 2, gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 11.5, color: 'var(--dim)' }}>S = {c.stability.toFixed(1)}d · {c.deck}</span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    {onBuryCard && (
                      <button
                        type="button"
                        className="gb sm"
                        onClick={() => onBuryCard(c.id, !buried)}
                        title="Hoãn thẻ sang ngày mai (24h)"
                      >
                        {buried ? 'Hủy Bury' : 'Bury'}
                      </button>
                    )}
                    {onSuspendCard && (
                      <button type="button" className="gb sm" onClick={() => onSuspendCard(c.id, !c.suspended)}>
                        {c.suspended ? 'Bật lại' : 'Ẩn'}
                      </button>
                    )}
                    <button type="button" className="ib sm" aria-label={`Sửa ${c.word}`} onClick={() => onStartEditCard(c)}>
                      <IconEdit size={13} />
                    </button>
                    <button type="button" className="ib sm" aria-label={`Nghe phát âm ${c.word}`} onClick={() => speakEnglish(c.word)}>
                      <IconVolume size={14} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className={`batch-bar ${selectedIds.length > 0 ? 'on' : ''}`}>
        <span style={{ fontWeight: 650, fontSize: 12 }}>Đã chọn {selectedIds.length} từ</span>
        <button
          type="button"
          className="gb sm"
          onClick={() => {
            const chosen = cards.filter((c) => selectedIds.includes(c.id));
            const csv = exportCardsToAnkiCsv(chosen);
            exportTextFile('T-English-Selected.csv', csv, 'text/csv;charset=utf-8;');
            onShowToast(`Đã xuất ${chosen.length} từ sang Anki CSV`);
          }}
        >
          <IconDownload size={12} />
          <span>Xuất Anki</span>
        </button>
        <select
          aria-label="Chọn bộ thẻ đích để chuyển hàng loạt"
          className="input-field"
          style={{ height: 28, padding: '0 8px', fontSize: 11.5, width: 'auto', maxWidth: 170 }}
          value={targetMoveDeck}
          onChange={(e) => setTargetMoveDeck(e.target.value)}
        >
          {destinationDeckOptions.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="gb sm"
          onClick={() => {
            onBatchMoveDeck(selectedIds, targetMoveDeck || 'Priority Focus Deck');
            onSetSelectedIds([]);
            setConfirmBatchDelete(false);
          }}
        >
          Chuyển bộ thẻ
        </button>
        <button
          type="button"
          className="pb sm"
          onClick={() => {
            const words = cards.filter((c) => selectedIds.includes(c.id)).map((c) => c.word);
            onLaunchTutorWithWords(words);
          }}
        >
          Luyện nói AI ({selectedIds.length})
        </button>
        {confirmBatchDelete ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <button
              type="button"
              className="gb sm"
              style={{ color: 'var(--rose)', borderColor: 'var(--rose)' }}
              onClick={() => {
                onBatchDelete(selectedIds);
                onSetSelectedIds([]);
                setConfirmBatchDelete(false);
              }}
            >
              Xác nhận xóa ({selectedIds.length})
            </button>
            <button
              type="button"
              className="gb sm"
              onClick={() => setConfirmBatchDelete(false)}
            >
              Hủy
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="gb sm"
            style={{ color: 'var(--rose)' }}
            onClick={() => setConfirmBatchDelete(true)}
          >
            Xóa
          </button>
        )}
      </div>
    </div>
  );
};
