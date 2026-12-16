import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { FsrsCard } from '../../core/fsrs/fsrsEngine';
import type { NavTab } from '../../App';
import { searchLudwigCorpus } from '../../data/ludwigCorpus';
import { lookupCoreLexicon } from '../../data/coreLexicon';
import { wordToIpa } from '../../core/phonetics/ipaScorer';
import {
  IconBellRing,
  IconCards,
  IconCurriculum,
  IconPen,
  IconPlus,
  IconSearch,
  IconSettings,
  IconSparkChat,
  IconVolume,
} from '../icons/Icons';
import { speakEnglish } from '../../core/phonetics/speechIO';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  cards: FsrsCard[];
  onNavigate: (tab: NavTab) => void;
  onToggleTheme: () => void;
  onCycleGlass: () => void;
  onTriggerVocabNotify?: () => void;
  onClipboardQuickMine?: () => void;
  onOpenShortcuts?: () => void;
  onQuickAddWord?: (payload: {
    word: string;
    ipa: string;
    meaningVi: string;
    clozeSentence: string;
    deck: string;
  }) => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  cards,
  onNavigate,
  onToggleTheme,
  onCycleGlass,
  onTriggerVocabNotify,
  onClipboardQuickMine,
  onOpenShortcuts,
  onQuickAddWord,
}) => {
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (open) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setQuery('');
      setSelectedIdx(0);
      return () => {
        prevFocusRef.current?.focus();
      };
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'input, button:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const items = useMemo(() => {
    if (!open) return [];
    const q = deferredQuery.trim().toLowerCase();
    const actions: Array<{
      id: string;
      kind: 'Action' | 'Vocabulary' | 'Ludwig' | 'Dictionary';
      title: string;
      subtitle: string;
      badge: string;
      run: () => void;
    }> = [
      {
        id: 'go-dash',
        kind: 'Action',
        title: 'Mở Command Center Dashboard',
        subtitle: 'Bản đồ 6 kỹ năng, Heatmap 365 ngày & 44 âm vị IPA',
        badge: '⌘1',
        run: () => {
          onNavigate('dashboard');
          onClose();
        },
      },
      {
        id: 'go-curr',
        kind: 'Action',
        title: 'Mở Lộ trình CEFR A1–C2, Placement Test & Phrasal Verbs',
        subtitle: 'Xếp lớp 12 câu, Grammar Blueprint & 24 Phrasal Verbs/Idioms bản xứ',
        badge: '⌘2',
        run: () => {
          onNavigate('curriculum');
          onClose();
        },
      },
      {
        id: 'go-shad',
        kind: 'Action',
        title: 'Mở Shadowing IPA, Minimal Pairs & Speed Ladder',
        subtitle: 'Sơ đồ khoang miệng SVG, Pitch F0 & Luyện 3 âm yếu nhất',
        badge: '⌘3',
        run: () => {
          onNavigate('shadowing');
          onClose();
        },
      },
      {
        id: 'go-tutor',
        kind: 'Action',
        title: 'Mở AI Roleplay (3-Mission & Live Call)',
        subtitle: 'Hội thoại thực chiến, IELTS Full Mock & 6 AI Providers',
        badge: '⌘4',
        run: () => {
          onNavigate('tutor');
          onClose();
        },
      },
      {
        id: 'go-writing',
        kind: 'Action',
        title: 'Mở IELTS Writing & Ludwig Context Studio',
        subtitle: 'Chấm điểm 4 tiêu chí IELTS, In-Line Diff & AI Band 8.5 Rewrite',
        badge: '⌘5',
        run: () => {
          onNavigate('writing');
          onClose();
        },
      },
      {
        id: 'go-fsrs',
        kind: 'Action',
        title: 'Ôn tập FSRS v5 Flashcards, Match Board & Gốc từ Membean',
        subtitle: 'Lật thẻ Cloze kèm YouGlish US/UK/AUS, AI Auto-Fill & Bulk Import',
        badge: '⌘6',
        run: () => {
          onNavigate('fsrs');
          onClose();
        },
      },
      {
        id: 'go-reader',
        kind: 'Action',
        title: 'Mở Engoo 5-Step Dual-Sub Reader',
        subtitle: 'Đọc báo 5 bước, Popover 364px & Grammar X-Ray',
        badge: '⌘7',
        run: () => {
          onNavigate('reader');
          onClose();
        },
      },
      {
        id: 'go-qwerty',
        kind: 'Action',
        title: 'Mở Monkeytype Qwerty & DailyDictation Lab',
        subtitle: 'Gõ từ vựng Zen Mode, âm thanh phím cơ & nghe chép câu',
        badge: '⌘8',
        run: () => {
          onNavigate('qwerty');
          onClose();
        },
      },
      {
        id: 'go-mcp',
        kind: 'Action',
        title: 'Mở MCP Integration Hub & Cấu hình 6 AI Providers',
        subtitle: 'Kết nối Antigravity/Claude/Cursor qua MCP & VieNeu 48kHz',
        badge: '⌘9',
        run: () => {
          onNavigate('settings');
          onClose();
        },
      },
      ...(onClipboardQuickMine
        ? [
            {
              id: 'act-clipboard-mine',
              kind: 'Action' as const,
              title: 'Đào từ từ Clipboard vào FSRS v5',
              subtitle: 'Đọc từ đang copy trong Clipboard, tra Core Lexicon & thêm ngay vào bộ thẻ',
              badge: '⌘⇧V',
              run: () => {
                onClipboardQuickMine();
                onClose();
              },
            },
          ]
        : []),
      ...(onTriggerVocabNotify
        ? [
            {
              id: 'act-vocab-notify',
              kind: 'Action' as const,
              title: 'Gửi Thông báo Học 1 Từ vựng ngay (Desktop HUD)',
              subtitle: 'Bật thẻ Flashcard/Quiz nổi trên màn hình macOS',
              badge: 'HUD',
              run: () => {
                onTriggerVocabNotify();
                onClose();
              },
            },
          ]
        : []),
      ...(onOpenShortcuts
        ? [
            {
              id: 'act-shortcuts',
              kind: 'Action' as const,
              title: 'Xem Bảng Phím tắt Năng suất',
              subtitle: 'Tổng hợp phím tắt toàn ứng dụng T-English',
              badge: '?',
              run: () => {
                onClose();
                onOpenShortcuts();
              },
            },
          ]
        : []),
      {
        id: 'act-theme',
        kind: 'Action',
        title: 'Chuyển Dark / Light Mode',
        subtitle: 'Thay đổi giao diện Minimal Specular Liquid Glass',
        badge: 'Theme',
        run: () => {
          onToggleTheme();
          onClose();
        },
      },
      {
        id: 'act-glass',
        kind: 'Action',
        title: 'Đổi cường độ kính (Clear / Balanced / Solid)',
        subtitle: 'Điều chỉnh độ trong suốt chrome Tahoe 26',
        badge: 'Glass',
        run: () => {
          onCycleGlass();
          onClose();
        },
      },
    ];

    // Live instant dictionary lookup for any English word typed (even if not yet in FSRS Deck)
    const dictItems: typeof actions = [];
    if (q && /^[a-z][a-z\s'-]{1,32}$/i.test(q)) {
      const lex = lookupCoreLexicon(q);
      const existsInDeck = cards.some((c) => c.word.toLowerCase() === q);
      const ipa = lex?.ipa ?? `/${wordToIpa(q)}/`;
      const meaning = lex?.meaningVi ?? `Tra nhanh IPA & thêm "${q}" vào FSRS`;
      if (lex || (!existsInDeck && q.length >= 3)) {
        dictItems.push({
          id: `dict-speak-${q}`,
          kind: 'Dictionary',
          title: `${q}  ${ipa}${lex ? ` (${lex.pos})` : ''}`,
          subtitle: lex ? `${lex.meaningVi} · Collocation: ${lex.collocation}` : `Nhấn Enter để nghe phát âm chuẩn IPA`,
          badge: lex ? 'Lexicon' : 'IPA',
          run: () => {
            speakEnglish(q);
          },
        });
        if (!existsInDeck && onQuickAddWord) {
          dictItems.push({
            id: `dict-add-${q}`,
            kind: 'Dictionary',
            title: `Thêm nhanh "${q}" vào FSRS v5 Deck`,
            subtitle: `${ipa} · ${meaning}`,
            badge: '+ FSRS',
            run: () => {
              onQuickAddWord({
                word: q,
                ipa,
                meaningVi: lex?.meaningVi ?? `Từ tra nhanh từ Command Palette (${q})`,
                clozeSentence: lex
                  ? `We naturally use {{${q}}} in "${lex.collocation}".`
                  : `Let us practice using {{${q}}} accurately in context.`,
                deck: 'Quick Lookup Deck',
              });
              onClose();
            },
          });
        }
      }
    }

    const ludwigMatches = q
      ? searchLudwigCorpus(q)
          .slice(0, 4)
          .map((l) => ({
            id: `lud-${l.id}`,
            kind: 'Ludwig' as const,
            title: `${l.preferredPhrase} (${l.preferredFreqPct}% chuẩn)`,
            subtitle: `${l.queryPattern} — ${l.explanationVi}`,
            badge: 'Ludwig',
            run: () => {
              onNavigate('writing');
              onClose();
            },
          }))
      : [];

    const matchedCards = cards
      .filter(
        (c) =>
          !q ||
          c.word.toLowerCase().includes(q) ||
          c.meaningVi.toLowerCase().includes(q) ||
          c.deck.toLowerCase().includes(q)
      )
      .slice(0, 5)
      .map((c) => ({
        id: `card-${c.id}`,
        kind: 'Vocabulary' as const,
        title: `${c.word}  ${c.ipa}`,
        subtitle: `${c.meaningVi} · ${c.deck}`,
        badge: c.cefr,
        run: () => {
          speakEnglish(c.word);
          onNavigate('fsrs');
          onClose();
        },
      }));

    const filteredActions = q
      ? actions.filter(
          (a) => a.title.toLowerCase().includes(q) || a.subtitle.toLowerCase().includes(q)
        )
      : actions;

    return [...dictItems, ...ludwigMatches, ...matchedCards, ...filteredActions];
  }, [
    open,
    deferredQuery,
    cards,
    onNavigate,
    onClose,
    onToggleTheme,
    onCycleGlass,
    onTriggerVocabNotify,
    onClipboardQuickMine,
    onOpenShortcuts,
    onQuickAddWord,
  ]);

  if (!open) return null;

  return (
    <div
      className="pbg"
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pal" ref={dialogRef}>
        <div style={{ display: 'flex', alignItems: 'center', paddingLeft: 14, borderBottom: '1px solid var(--line)' }}>
          <IconSearch size={15} />
          <input
            id="command-palette-search"
            name="commandPaletteSearch"
            aria-label="Tìm kiếm nhanh từ điển, mẫu câu Ludwig hoặc lệnh điều hướng"
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                onClose();
                return;
              }
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIdx((i) => Math.min(items.length - 1, i + 1));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx((i) => Math.max(0, i - 1));
              }
              if (e.key === 'Enter' && items.length > 0) {
                const targetItem = items[Math.min(selectedIdx, items.length - 1)];
                targetItem?.run();
              }
            }}
            placeholder="Tra bất kỳ từ tiếng Anh nào, tìm Ludwig (mitigate * risk) hoặc gõ lệnh..."
            style={{ borderBottom: 'none' }}
          />
          <kbd style={{ marginRight: 14 }}>ESC</kbd>
        </div>
        <div className="plist">
          {items.length === 0 ? (
            <div style={{ padding: '20px 12px', textAlign: 'center', color: 'var(--muted)' }}>
              Không tìm thấy kết quả phù hợp cho &ldquo;{query}&rdquo;
            </div>
          ) : (
            items.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                className={`pit ${idx === selectedIdx ? 'sel' : ''}`}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={item.run}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  {item.kind === 'Dictionary' ? (
                    item.id.startsWith('dict-add-') ? <IconPlus size={14} /> : <IconVolume size={14} />
                  ) : item.kind === 'Vocabulary' ? (
                    <IconVolume size={14} />
                  ) : item.kind === 'Ludwig' ? (
                    <IconPen size={14} />
                  ) : item.id === 'act-vocab-notify' ? (
                    <IconBellRing size={14} />
                  ) : item.id === 'go-mcp' ? (
                    <IconSettings size={14} />
                  ) : item.id.includes('curr') ? (
                    <IconCurriculum size={14} />
                  ) : item.id.includes('tutor') ? (
                    <IconSparkChat size={14} />
                  ) : (
                    <IconCards size={14} />
                  )}
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.title}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.subtitle}
                    </div>
                  </div>
                </div>
                <span className="tag">{item.badge}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
