import React, { useEffect, useRef } from 'react';
import { IconX } from '../icons/Icons';

interface KeyboardShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUT_GROUPS: Array<{
  title: string;
  items: Array<{ keys: string[]; label: string }>;
}> = [
  {
    title: 'Điều hướng toàn cục',
    items: [
      { keys: ['⌥', '⌘', 'T'], label: 'Phím tắt toàn hệ thống macOS: Mở/ẩn Menu Bar tra nhanh' },
      { keys: ['⌘', 'K'], label: 'Mở Command Palette & Tra từ nhanh' },
      { keys: ['⌘', '⇧', 'V'], label: 'Đào từ nhanh từ Clipboard vào FSRS v5' },
      { keys: ['⌘', '\\'], label: 'Thu gọn / Mở rộng Sidebar' },
      { keys: ['⌘', '1–9'], label: 'Chuyển nhanh giữa 9 không gian học tập' },
      { keys: ['?'], label: 'Mở bảng phím tắt nhanh này' },
      { keys: ['ESC'], label: 'Đóng hộp thoại hoặc Command Palette' },
    ],
  },
  {
    title: 'FSRS Flashcards & Active Recall',
    items: [
      { keys: ['Space'], label: 'Lật thẻ xem nghĩa, IPA & YouGlish' },
      { keys: ['1'], label: 'Chấm Again (Ôn lại ngay)' },
      { keys: ['2'], label: 'Chấm Hard (Khó)' },
      { keys: ['3'], label: 'Chấm Good (Nhớ tốt)' },
      { keys: ['4'], label: 'Chấm Easy (Rất dễ)' },
    ],
  },
  {
    title: 'Shadowing IPA & Engoo Reader v6',
    items: [
      { keys: ['Space'], label: 'Shadowing / Reader: Phát & Dừng Karaoke Mode' },
      { keys: ['R'], label: 'Shadowing: Thu âm · Reader: Lặp lại câu đang chọn' },
      { keys: ['L'], label: 'Shadowing: Bật / Tắt AB-Loop lặp câu' },
      { keys: ['A', 'S', 'D'], label: 'Reader: Câu trước / Đọc câu / Câu tiếp' },
      { keys: ['⇧', 'Click'], label: 'Reader: Chọn cụm nhiều từ (Multi-Word Phrase Mining)' },
    ],
  },
];

export const KeyboardShortcutsModal: React.FC<KeyboardShortcutsModalProps> = ({ open, onClose }) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeBtnRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input, [tabindex]:not([tabindex="-1"])'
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
    return () => {
      window.removeEventListener('keydown', onKey);
      prevFocusRef.current?.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="pbg"
      role="dialog"
      aria-modal="true"
      aria-label="Phím tắt T-English"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={dialogRef} className="pal" style={{ width: 620, padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div>
            <b style={{ fontSize: 15.5 }}>Phím tắt Năng suất T-English</b>
            <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
              Tối ưu tốc độ ôn luyện bằng bàn phím chuẩn macOS
            </div>
          </div>
          <button ref={closeBtnRef} type="button" className="ib" aria-label="Đóng bảng phím tắt" onClick={onClose}>
            <IconX size={15} />
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxHeight: '65dvh', overflowY: 'auto' }}>
          {SHORTCUT_GROUPS.map((group) => (
            <div
              key={group.title}
              style={{
                padding: '12px 14px',
                borderRadius: 14,
                background: 'var(--raised)',
                border: '1px solid var(--line)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 660, color: 'var(--cyan)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                {group.title}
              </div>
              {group.items.map((item) => (
                <div
                  key={item.label}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    fontSize: 12.5,
                  }}
                >
                  <span style={{ color: 'var(--text)' }}>{item.label}</span>
                  <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                    {item.keys.map((k) => (
                      <kbd key={k}>{k}</kbd>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
