// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App } from '../src/App';
import { CurriculumView } from '../src/components/modules/CurriculumView';
import { FSRSDeckView } from '../src/components/modules/FSRSDeckView';
import { ShadowingStudio } from '../src/components/modules/ShadowingStudio';
import { SettingsView } from '../src/components/layout/SettingsView';
import { createDefaultState } from '../src/core/storage/db';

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

    // Dispatch live MCP add_flashcard command
    act(() => {
      window.dispatchEvent(
        new CustomEvent('tenglish-mcp-command', {
          detail: {
            type: 'add_flashcard',
            payload: {
              id: 'mcp-live-1',
              word: 'serendipity',
              ipa: '/ˌser.ənˈdɪp.ə.ti/',
              pos: 'noun',
              meaningVi: 'sự tình cờ may mắn',
              meaningEn: 'happy chance discovery',
              clozeSentence: 'Finding this tool was pure {{serendipity}}.',
              clozeAnswer: 'serendipity',
              translationVi: 'Tìm thấy công cụ này quả là sự tình cờ may mắn.',
              wordFamily: ['serendipitous'],
              collocations: ['pure serendipity'],
              nuance: 'Positive unexpected luck',
              mnemonic: 'MCP added',
              deck: 'MCP Mined Deck',
              cefr: 'C1',
              state: 'new',
              stability: 0,
              difficulty: 0,
              elapsedDays: 0,
              scheduledDays: 0,
              reps: 0,
              lapses: 0,
              lastReview: null,
              due: Date.now() - 1000,
            },
          },
        })
      );
    });
    expect(screen.getByText(/MCP đã thêm thẻ "serendipity"/i)).toBeTruthy();

    // Dispatch live MCP trigger_vocab_hud command for that exact card
    act(() => {
      window.dispatchEvent(
        new CustomEvent('tenglish-mcp-command', {
          detail: { type: 'trigger_vocab_hud', payload: { word: 'serendipity' } },
        })
      );
    });
    expect(await screen.findByRole('dialog', { name: /Thông báo học từ vựng: serendipity/i })).toBeTruthy();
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
    fireEvent.click(saveButtons[0]);
    expect(onSavePhraseToFsrs).toHaveBeenCalledTimes(1);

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
