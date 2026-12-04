// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App } from '../src/App';
import { CurriculumView } from '../src/components/modules/CurriculumView';
import { FSRSDeckView } from '../src/components/modules/FSRSDeckView';
import { ShadowingStudio } from '../src/components/modules/ShadowingStudio';
import { WritingStudioView } from '../src/components/modules/WritingStudioView';
import { SettingsView } from '../src/components/layout/SettingsView';
import { WRITING_PROMPTS } from '../src/data/writingPrompts';
import { createDefaultState, STORAGE_KEY } from '../src/core/storage/db';

describe('T-English v4.0 UI Flows: MCP Live Commands, Shortcuts, Match Board, Phrasal Verbs & AI Hub', () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('ingests live tenglish-mcp-command events (add_flashcard & trigger_vocab_hud) and toggles Keyboard Shortcuts via ?', async () => {
    await act(async () => {
      render(<App />);
    });

    // Open Keyboard Shortcuts modal via "?" key
    fireEvent.keyDown(window, { key: '?' });
    expect(await screen.findByRole('dialog', { name: 'Phím tắt T-English' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Phím tắt T-English' })).toBeNull();

    // Dispatch same-batch minimal MCP add_flashcard + trigger_vocab_hud(style:'flash')
    act(() => {
      window.dispatchEvent(
        new CustomEvent('tenglish-mcp-command', {
          detail: {
            type: 'add_flashcard',
            payload: { word: 'serendipity', meaningVi: 'sự tình cờ may mắn' },
          },
        })
      );
      window.dispatchEvent(
        new CustomEvent('tenglish-mcp-command', {
          detail: { type: 'trigger_vocab_hud', payload: { word: 'serendipity', style: 'flash' } },
        })
      );
    });
    expect(await screen.findByRole('dialog', { name: /Thông báo học từ vựng: serendipity/i })).toBeTruthy();
    // Respects requested style:'flash' (shows Flip button instead of 4 quiz choices)
    fireEvent.click(screen.getByRole('button', { name: /Lật xem nghĩa/i }));
    expect(screen.getByText('sự tình cờ may mắn')).toBeTruthy();

    // Replacing an open popup with a second card in 'quiz' mode resets revealed/mode cleanly
    act(() => {
      window.dispatchEvent(
        new CustomEvent('tenglish-mcp-command', {
          detail: { type: 'add_flashcard', payload: { word: 'ubiquity', meaningVi: 'sự phổ biến khắp nơi' } },
        })
      );
      window.dispatchEvent(
        new CustomEvent('tenglish-mcp-command', {
          detail: { type: 'trigger_vocab_hud', payload: { word: 'ubiquity', style: 'quiz' } },
        })
      );
    });
    expect(await screen.findByRole('dialog', { name: /Thông báo học từ vựng: ubiquity/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Lật xem nghĩa/i })).toBeNull();
  });

  it('bulk-imports hyphenated words with unique IDs through App and skips duplicates cleanly', async () => {
    await act(async () => {
      render(<App />);
    });

    fireEvent.click(screen.getByRole('button', { name: /FSRS & Từ vựng/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Tạo thẻ mới/i }));
    fireEvent.click(screen.getByRole('button', { name: /Nhập hàng loạt/i }));
    fireEvent.change(screen.getByLabelText('Danh sách từ vựng nhập hàng loạt'), {
      target: {
        value: 'trade-off - sự đánh đổi\nstate-of-the-art - hiện đại bậc nhất\ntrade-off - trùng lặp',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /Nhập toàn bộ vào FSRS/i }));

    expect(screen.getByText(/Đã nhập 2 từ mới vào FSRS v5/i)).toBeTruthy();
    // Wait for debounced save and inspect persisted card IDs and words
    await act(async () => {
      await new Promise((r) => setTimeout(r, 420));
    });
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}') as {
      cards: Array<{ id: string; word: string; meaningVi: string }>;
    };
    const tradeOff = saved.cards.find((c) => c.word === 'trade-off');
    const sota = saved.cards.find((c) => c.word === 'state-of-the-art');
    expect(tradeOff?.meaningVi).toBe('sự đánh đổi');
    expect(sota?.meaningVi).toBe('hiện đại bậc nhất');
    expect(tradeOff?.id).toBeTruthy();
    expect(sota?.id).toBeTruthy();
    expect(tradeOff?.id).not.toBe(sota?.id);
  });

  it('supports Command Palette instant dictionary lookup and 1-click add to FSRS', async () => {
    await act(async () => {
      render(<App />);
    });

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const search = await screen.findByLabelText(/Tìm kiếm nhanh từ điển/i);
    fireEvent.change(search, { target: { value: 'island' } });

    const addBtn = await screen.findByRole('button', { name: /Thêm nhanh "island" vào FSRS v5 Deck/i });
    fireEvent.click(addBtn);

    expect(screen.getByText(/Đã thêm "island" vào FSRS Deck/i)).toBeTruthy();
  });

  it('supports FSRS AI/Lexicon Auto-Fill, Bulk Smart Import, and Speed Match Board', async () => {
    const state = createDefaultState();
    const onAddCard = vi.fn();
    const onRateCard = vi.fn();
    render(
      <FSRSDeckView
        cards={state.cards}
        desiredRetention={0.9}
        aiConfig={state.settings.aiConfig}
        onRateCard={onRateCard}
        onAddCard={onAddCard}
        onBatchDelete={vi.fn()}
        onBatchMoveDeck={vi.fn()}
        onLaunchTutorWithWords={vi.fn()}
        onShowToast={vi.fn()}
      />
    );

    // Test AI / Lexicon Auto-Fill
    fireEvent.click(screen.getByRole('button', { name: /Tạo thẻ mới/i }));
    fireEvent.change(screen.getByLabelText('Từ vựng mới'), { target: { value: 'island' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Tự điền AI \/ IPA/i }));
    });
    expect((screen.getByLabelText('Phiên âm IPA') as HTMLInputElement).value).toBe('/ˈaɪ.lənd/');

    // Test Bulk Smart Import
    fireEvent.click(screen.getByRole('button', { name: /Nhập hàng loạt/i }));
    fireEvent.change(screen.getByLabelText('Danh sách từ vựng nhập hàng loạt'), {
      target: { value: 'ephemeral - ngắn ngủi\ncandid - thẳng thắn' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Nhập toàn bộ vào FSRS/i }));
    expect(onAddCard).toHaveBeenCalledTimes(2);
    expect(onAddCard.mock.calls[0][0].word).toBe('ephemeral');

    // Test Speed Match Board inside Quiz Sprint
    fireEvent.click(screen.getByRole('button', { name: /Quiz Sprint/i }));
    fireEvent.click(screen.getByRole('button', { name: /Ghép cặp tốc độ/i }));
    const firstCard = state.cards[0];
    fireEvent.click(screen.getByRole('button', { name: new RegExp(firstCard.word, 'i') }));
    fireEvent.click(screen.getByRole('button', { name: firstCard.meaningVi }));
    expect(onRateCard).toHaveBeenCalledWith(firstCard.id, 3);
  });

  it('browses Phrasal Verbs Vault in CurriculumView and builds Weak-Phoneme Smart Drill in ShadowingStudio', () => {
    const onSavePhraseToFsrs = vi.fn();
    render(
      <CurriculumView
        completedUnitIds={[]}
        cefrLevel="B2"
        onCompleteUnit={vi.fn()}
        onSavePlacementLevel={vi.fn()}
        onSavePhraseToFsrs={onSavePhraseToFsrs}
        onShowToast={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Phrasal Verbs & Idioms/i }));
    expect(screen.getByText('iron out')).toBeTruthy();
    const saveButtons = screen.getAllByRole('button', { name: /Lưu FSRS/i });
    // Second item is "boil down to" whose example uses inflected "boils down to"
    fireEvent.click(saveButtons[1]);
    expect(onSavePhraseToFsrs).toHaveBeenCalledTimes(1);
    expect(onSavePhraseToFsrs.mock.calls[0][0].clozeSentence).toContain('{{boils down to}}');
    expect(onSavePhraseToFsrs.mock.calls[0][0].clozeSentence).not.toContain('({{boil down to}})');

    const onToast = vi.fn();
    render(
      <ShadowingStudio
        phonemeMastery={{ 'θ': 40, 'ð': 45, 'ʒ': 50, 'p': 95 }}
        onRecordScore={vi.fn()}
        onShowToast={onToast}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Luyện 3 âm yếu nhất/i }));
    expect(onToast).toHaveBeenCalledWith(expect.stringContaining('/θ/'));
  });

  it('steps Shadowing Speed Ladder sequentially (0.75x -> 0.9x -> 1.0x -> 1.15x) without skipping 0.9x', async () => {
    vi.useFakeTimers();
    try {
      const playedRates: number[] = [];
      const utters: Array<{ onend?: () => void }> = [];
      vi.stubGlobal(
        'SpeechSynthesisUtterance',
        class {
          lang = '';
          rate = 1;
          onend?: () => void;
          onerror?: () => void;
          constructor(public text: string) {}
        }
      );
      Object.defineProperty(window, 'speechSynthesis', {
        configurable: true,
        value: {
          cancel: vi.fn(),
          getVoices: () => [],
          speak: (u: { rate: number; onend?: () => void }) => {
            playedRates.push(u.rate);
            utters.push(u);
          },
        },
      });

      render(<ShadowingStudio onRecordScore={vi.fn()} onShowToast={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: /Speed Ladder/i }));
      fireEvent.click(screen.getByRole('button', { name: /Nghe mẫu bản xứ/i }));

      for (let i = 0; i < 3; i += 1) {
        act(() => {
          utters[i]?.onend?.();
          vi.advanceTimersByTime(650);
        });
      }
      expect(playedRates).toEqual([0.75, 0.9, 1.0, 1.15]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves Live AI evaluation on inline diff apply and allows undoing Band 8.5 Rewrite in WritingStudioView', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    overallBand: 7.5,
                    taskResponse: 7.5,
                    coherenceCohesion: 7.5,
                    lexicalResource: 7.5,
                    grammaticalRange: 7.5,
                    coachSummaryVi: 'Đánh giá trực tiếp từ AI.',
                    rewrittenBand85: 'A polished Band 8.5 essay rewriting the full argument.',
                    inlineDiffs: [
                      {
                        originalSpan: 'good idea',
                        replacement: 'pragmatic strategy',
                        category: 'Lexical Upgrade',
                        reasonVi: 'Nâng cấp C1.',
                      },
                      {
                        originalSpan: 'very fast',
                        replacement: 'exceptionally rapid',
                        category: 'Lexical Upgrade',
                        reasonVi: 'Tránh very + adj.',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
      })
    );

    const onSavePhrase = vi.fn();
    render(
      <WritingStudioView
        aiConfig={{ provider: 'openai', apiKey: 'sk-test', model: 'gpt-4o-mini', ollamaUrl: '' }}
        writingDrafts={{ [WRITING_PROMPTS[0].id]: 'This is a good idea and runs very fast for everyone.' }}
        onRecordWritingMinutes={vi.fn()}
        onSavePhraseToFsrs={onSavePhrase}
        onShowToast={vi.fn()}
      />
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Chấm điểm IELTS & Diff/i }));
    });
    expect(screen.getByText('Live AI')).toBeTruthy();

    // Apply first AI diff -> Live AI badge, second diff & Band 8.5 Rewrite must remain intact
    const applyBtns = screen.getAllByRole('button', { name: /Áp dụng & Lưu/i });
    fireEvent.click(applyBtns[0]);
    expect(screen.getByText('Live AI')).toBeTruthy();
    expect(screen.getByText(/exceptionally rapid/i)).toBeTruthy();
    expect(onSavePhrase.mock.calls[0][2]).toContain('{{pragmatic strategy}}');

    // Apply Band 8.5 Rewrite then undo back to user draft
    const editor = screen.getByLabelText(/Soạn thảo bài viết/i) as HTMLTextAreaElement;
    const beforeRewrite = editor.value;
    fireEvent.click(screen.getByRole('button', { name: /Áp dụng vào bài/i }));
    expect(editor.value).toContain('polished Band 8.5 essay');
    fireEvent.click(screen.getByRole('button', { name: /Hoàn tác bản gốc/i }));
    expect(editor.value).toBe(beforeRewrite);
  });

  it('exposes 6 AI providers (incl. Claude & Gateway presets), Connection Tester, and MCP Hub in SettingsView', async () => {
    const state = createDefaultState();
    const onUpdateSettings = vi.fn();
    render(
      <SettingsView
        settings={state.settings}
        cards={state.cards}
        fullState={state}
        onUpdateSettings={onUpdateSettings}
        onShowToast={vi.fn()}
        onResetAll={vi.fn()}
      />
    );

    expect(screen.getByText(/MCP Server & Two-Way Live Sync/i)).toBeTruthy();
    expect(screen.getByText('add_flashcard')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Claude' }));
    expect(onUpdateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        aiConfig: expect.objectContaining({ provider: 'claude' }),
      })
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Kiểm tra kết nối AI/i }));
    });
    expect(screen.getByText(/Built-in Offline Linguistic Engine/i)).toBeTruthy();
  });
});
