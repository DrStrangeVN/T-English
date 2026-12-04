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

  it('closes Command Palette on window-level Escape and keeps Command Palette and ? Shortcuts mutually exclusive', async () => {
    await act(async () => {
      render(<App />);
    });

    // Open Command Palette via Cmd+K
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(await screen.findByRole('dialog', { name: 'Command Palette' })).toBeTruthy();

    // Blur input and fire global window Escape -> must close Command Palette
    const searchInput = screen.getByLabelText(/Tìm kiếm nhanh từ điển/i);
    searchInput.blur();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Command Palette' })).toBeNull();

    // Re-open Command Palette, blur input, press "?" -> closes Palette and opens Shortcuts
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(await screen.findByRole('dialog', { name: 'Command Palette' })).toBeTruthy();
    screen.getByLabelText(/Tìm kiếm nhanh từ điển/i).blur();
    fireEvent.keyDown(window, { key: '?' });
    expect(screen.queryByRole('dialog', { name: 'Command Palette' })).toBeNull();
    expect(await screen.findByRole('dialog', { name: 'Phím tắt T-English' })).toBeTruthy();

    // While Shortcuts is open, Cmd+K closes Shortcuts and opens Command Palette
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(screen.queryByRole('dialog', { name: 'Phím tắt T-English' })).toBeNull();
    expect(await screen.findByRole('dialog', { name: 'Command Palette' })).toBeTruthy();

    // Shift+Slash key event (Chromium / non-US layout) also closes Palette (when blurred) and opens Shortcuts
    screen.getByLabelText(/Tìm kiếm nhanh từ điển/i).blur();
    fireEvent.keyDown(window, { key: '/', code: 'Slash', shiftKey: true });
    expect(screen.queryByRole('dialog', { name: 'Command Palette' })).toBeNull();
    expect(await screen.findByRole('dialog', { name: 'Phím tắt T-English' })).toBeTruthy();
  });

  it('surfaces Speed Match Board directly in FSRSDeckView top mode tabs without nested clicks', () => {
    const state = createDefaultState();
    const onRateCard = vi.fn();
    render(
      <FSRSDeckView
        cards={state.cards}
        desiredRetention={0.9}
        aiConfig={state.settings.aiConfig}
        onRateCard={onRateCard}
        onAddCard={vi.fn()}
        onBatchDelete={vi.fn()}
        onBatchMoveDeck={vi.fn()}
        onLaunchTutorWithWords={vi.fn()}
        onShowToast={vi.fn()}
      />
    );

    // Top-level mode tab is immediately visible on mount
    const matchTab = screen.getByRole('button', { name: /Ghép cặp tốc độ/i });
    fireEvent.click(matchTab);
    expect(screen.getByText(/Speed Match Board/i)).toBeTruthy();

    // Complete all 6 pairs in round 0, leave tab, re-enter -> advances to round 1 with fresh cards
    for (let i = 0; i < 6; i += 1) {
      const card = state.cards[i];
      fireEvent.click(screen.getByRole('button', { name: new RegExp(card.word, 'i') }));
      fireEvent.click(screen.getByRole('button', { name: card.meaningVi }));
    }
    expect(onRateCard).toHaveBeenCalledTimes(6);
    expect(screen.getByText(/Xuất sắc! Hoàn thành bảng ghép cặp/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Ôn thẻ FSRS/i }));
    fireEvent.click(screen.getByRole('button', { name: /Ghép cặp tốc độ/i }));
    expect(screen.getByText(/Speed Match Board · 0\/6 cặp/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: new RegExp(state.cards[6].word, 'i') })).toBeTruthy();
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

    // Switching to Gateway / Local defaults model to match agy-forge preset (codex-gpt-6.1-terra)
    fireEvent.click(screen.getByRole('button', { name: 'Gateway / Local' }));
    expect(onUpdateSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({
        aiConfig: expect.objectContaining({ provider: 'openai-compatible', model: 'codex-gpt-6.1-terra' }),
      })
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Kiểm tra kết nối AI/i }));
    });
    expect(screen.getByText(/Built-in Offline Linguistic Engine/i)).toBeTruthy();
  });

  it('prevents background FSRS Space card flip while a modal dialog is open and clears stale AI test status on provider switch', async () => {
    await act(async () => {
      render(<App />);
    });

    fireEvent.click(screen.getByRole('button', { name: /FSRS & Từ vựng/i }));
    expect(await screen.findByRole('button', { name: /Lật thẻ/i })).toBeTruthy();

    // Open Keyboard Shortcuts modal via "?" -> Space must NOT flip card underneath
    fireEvent.keyDown(window, { key: '?' });
    expect(await screen.findByRole('dialog', { name: 'Phím tắt T-English' })).toBeTruthy();
    fireEvent.keyDown(window, { code: 'Space', key: ' ' });
    expect(screen.getByRole('button', { name: /Lật thẻ/i })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });

    // Switch to Settings, test Built-in AI, then switch provider -> stale test badge clears cleanly
    fireEvent.click(screen.getByRole('button', { name: /Cài đặt/i }));
    const testBtn = await screen.findByRole('button', { name: /Kiểm tra kết nối AI/i });
    await act(async () => {
      fireEvent.click(testBtn);
    });
    const hasAiBadge = () =>
      Array.from(document.querySelectorAll('span.tag')).some((el) =>
        /luôn sẵn sàng 0ms/i.test(el.textContent || '')
      );
    expect(hasAiBadge()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Gateway / Local' }));
    expect(hasAiBadge()).toBe(false);
  });

  it('discovers live AI models via 1-click button + dropdown and embeds T_ENGLISH_DATA_DIR in MCP JSON when host reports dataDir', async () => {
    const state = createDefaultState();
    state.settings.aiConfig = {
      provider: 'openai-compatible',
      apiKey: '',
      model: 'gpt-4o-mini',
      ollamaUrl: 'http://127.0.0.1:11434',
      baseUrl: 'http://127.0.0.1:24180/v1',
    };

    // Mock macOS host bridge returning dataDir + HTTP models list
    const postMessage = vi.fn((msg: { action?: string; requestId?: string; url?: string }) => {
      if (msg.action === 'getMcpBridgeStatus') {
        queueMicrotask(() => {
          window.dispatchEvent(
            new CustomEvent('tenglish-mcp-status', {
              detail: {
                requestId: msg.requestId,
                dataDir: '/Users/steven/Library/Application Support/T-English',
                statePath: '/Users/steven/Library/Application Support/T-English/mcp-state.json',
                inboxPath: '/Users/steven/Library/Application Support/T-English/mcp-inbox.json',
                mcpServerPath: '/Applications/T-English.app/Contents/Resources/mcp-server/t-english-mcp.mjs',
                pendingInboxCount: 0,
                stateExists: true,
                stateBytes: 4096,
              },
            })
          );
        });
      } else if (msg.action === 'nativeHttpRequest' && msg.url === 'http://127.0.0.1:24180/v1/models') {
        const bodyJson = JSON.stringify({
          data: [{ id: 'codex-gpt-6.1-terra' }, { id: 'codex-gpt-6.2-sol' }],
        });
        const bodyBase64 = btoa(bodyJson);
        queueMicrotask(() => {
          window.dispatchEvent(
            new CustomEvent('tenglish-http-response', {
              detail: {
                requestId: msg.requestId,
                ok: true,
                status: 200,
                contentType: 'application/json',
                bodyBase64,
              },
            })
          );
        });
      }
    });
    const prevWebkit = (window as unknown as { webkit?: unknown }).webkit;
    (window as unknown as { webkit?: unknown }).webkit = { messageHandlers: { tenglish: { postMessage } } };

    try {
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

      // Verify MCP JSON snippet includes env.T_ENGLISH_DATA_DIR from macOS host
      expect(
        await screen.findByText(/"T_ENGLISH_DATA_DIR": "\/Users\/steven\/Library\/Application Support\/T-English"/i)
      ).toBeTruthy();

      // Click 1-click "Nạp danh sách Model" and select a real model from dropdown
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /Nạp danh sách Model/i }));
      });
      const select = (await screen.findByLabelText('Chọn Model AI từ danh sách đã nạp')) as HTMLSelectElement;
      expect(select.options.length).toBeGreaterThanOrEqual(2);
      // Auto-selected first real model since 'gpt-4o-mini' was not in gateway's list
      expect(onUpdateSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          aiConfig: expect.objectContaining({ model: 'codex-gpt-6.1-terra' }),
        })
      );

      fireEvent.change(select, { target: { value: 'codex-gpt-6.2-sol' } });
      expect(onUpdateSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          aiConfig: expect.objectContaining({ model: 'codex-gpt-6.2-sol' }),
        })
      );
    } finally {
      (window as unknown as { webkit?: unknown }).webkit = prevWebkit;
    }
  });
});
