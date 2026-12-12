// @vitest-environment jsdom
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { SettingsView } from '../src/components/layout/SettingsView';
import { STORAGE_KEY, exportStateBackup } from '../src/core/storage/db';
import { App } from '../src/App';
import { ShadowingStudio } from '../src/components/modules/ShadowingStudio';
import { AITutorView } from '../src/components/modules/AITutorView';
import { ImmersiveReader } from '../src/components/modules/ImmersiveReader';
import { WritingStudioView } from '../src/components/modules/WritingStudioView';
import { FSRSDeckView } from '../src/components/modules/FSRSDeckView';
import { CurriculumView } from '../src/components/modules/CurriculumView';
import { MenuBarPopover } from '../src/components/layout/MenuBarPopover';
import {
  createDefaultState,
  loadState,
  type SavedTutorSession,
  type TEnglishState,
} from '../src/core/storage/db';
import { ROLEPLAY_SCENARIOS } from '../src/data/roleplayScenarios';
import { CURRICULUM_UNITS } from '../src/data/curriculumData';

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    media: '',
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      lang = '';
      rate = 1;
      onend?: () => void;
      onerror?: () => void;
      onboundary?: (ev: { charIndex: number; charLength?: number }) => void;
      constructor(public text: string) {}
    }
  );
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: {
      cancel: vi.fn(),
      speak: vi.fn(),
      getVoices: () => [],
    },
  });
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { webkit?: unknown }).webkit;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('T-English v5.0 UI Flows: P0 Fixes, Prosody Lab, Drills, Rescue, LingQ Karaoke, Style X-Ray & Smart Review', () => {
  it('rolls back XP, minutes, card, and reviewHistory on FSRS Undo and preserves HUD ratings 1..4 without macOS double-popup', async () => {
    const postMessage = vi.fn();
    (window as unknown as { webkit?: unknown }).webkit = {
      messageHandlers: { tenglish: { postMessage } },
    };

    await act(async () => {
      render(<App />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 420));
    });

    const initialState = loadState();
    const startXp = initialState.stats.xpTotal;
    const startMin = initialState.stats.dailyMinutesDone;

    // Navigate to FSRS, flip & rate card Good (+15 XP, +1 min)
    fireEvent.click(screen.getByRole('button', { name: /FSRS & Từ vựng/i }));
    const flipBtn = await screen.findByRole('button', { name: /Lật thẻ/i });
    fireEvent.click(flipBtn);
    fireEvent.click(screen.getByRole('button', { name: /^Good 3/i }));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 420));
    });
    const afterRate = loadState();
    expect(afterRate.stats.xpTotal).toBe(startXp + 15);
    expect(afterRate.stats.dailyMinutesDone).toBe(startMin + 1);
    expect(afterRate.reviewHistory.length).toBe(1);

    // Click Undo -> rolls back XP, minutes, and reviewHistory entry
    fireEvent.click(screen.getByRole('button', { name: /Hoàn tác/i }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 420));
    });
    const afterUndo = loadState();
    expect(afterUndo.stats.xpTotal).toBe(startXp);
    expect(afterUndo.stats.dailyMinutesDone).toBe(startMin);
    expect(afterUndo.reviewHistory.length).toBe(0);

    // HUD event with rating=2 (Hard) preserves rating=2 (not clamped to 3)
    const targetCard = afterUndo.cards[0];
    act(() => {
      window.dispatchEvent(
        new CustomEvent('tenglish-vocab-hud-action', {
          detail: { type: 'rate', cardId: targetCard.id, rating: 2, outcome: 'remembered' },
        })
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 420));
    });
    const afterHudHard = loadState();
    expect(afterHudHard.reviewHistory[0]?.rating).toBe(2);

    // HUD event with type='next' posts native showVocabNotification WITHOUT rendering duplicate in-app popup
    postMessage.mockClear();
    act(() => {
      window.dispatchEvent(
        new CustomEvent('tenglish-vocab-hud-action', {
          detail: { type: 'next', cardId: targetCard.id },
        })
      );
    });
    expect(
      postMessage.mock.calls.some((call) => call[0]?.action === 'showVocabNotification')
    ).toBe(true);
    expect(screen.queryByRole('dialog', { name: /Thông báo từ vựng/i })).toBeNull();
  });

  it('prevents duplicate XP farming on repeated unit completion and ingests v5 MCP inbox commands', async () => {
    await act(async () => {
      render(<App />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 420));
    });
    const beforeXp = loadState().stats.xpTotal;

    // Navigate to Curriculum, pick an uncompleted unit (Unit 4), and complete it twice
    const navButtons = screen.getAllByRole('button', { name: /Lộ trình CEFR/i });
    fireEvent.click(navButtons[0]);
    const unit4 = CURRICULUM_UNITS[3];
    const unit4Tab = await screen.findByRole('button', { name: new RegExp(`Unit ${unit4.unitNumber}:`, 'i') });
    fireEvent.click(unit4Tab);
    for (const q of unit4.quiz) {
      fireEvent.click(screen.getByRole('button', { name: q.options[q.answerIdx] }));
    }
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`Hoàn thành Unit ${unit4.unitNumber}`, 'i') }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 420));
    });
    const xpOnce = loadState().stats.xpTotal;
    expect(xpOnce).toBe(beforeXp + 50);

    // Clicking completed Unit 4 button again must NOT award duplicate +50 XP
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`Đã hoàn thành Unit ${unit4.unitNumber}`, 'i') }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 420));
    });
    expect(loadState().stats.xpTotal).toBe(xpOnce);

    // Ingest v5 MCP commands: batch_add_flashcards + suspend_or_bury_card + manage_memory_ledger
    act(() => {
      window.dispatchEvent(
        new CustomEvent('tenglish-mcp-command', {
          detail: {
            type: 'batch_add_flashcards',
            payload: {
              cards: [
                { id: 'mcp-b1', word: 'veracity', meaningVi: 'tính chân thực', deck: 'MCP Batch' },
              ],
            },
          },
        })
      );
      window.dispatchEvent(
        new CustomEvent('tenglish-mcp-command', {
          detail: {
            type: 'suspend_or_bury_card',
            payload: { cardId: 'mcp-b1', action: 'suspend' },
          },
        })
      );
      window.dispatchEvent(
        new CustomEvent('tenglish-mcp-command', {
          detail: {
            type: 'manage_memory_ledger',
            payload: {
              action: 'add',
              item: {
                id: 'mcp-mem-1',
                mistakePattern: 'discuss about -> discuss',
                targetVocab: 'discuss',
                userGoal: 'Bỏ about sau discuss',
                lastPracticedAt: Date.now(),
                resolved: false,
              },
            },
          },
        })
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 420));
    });
    const synced = loadState();
    const added = synced.cards.find((c) => c.word === 'veracity');
    expect(added?.suspended).toBe(true);
    expect(synced.memoryLedger.some((m) => m.id === 'mcp-mem-1')).toBe(true);
  });

  it('runs Free-Speech 5-Pillar Prosody Analyzer inside ShadowingStudio and saves weak words to FSRS', () => {
    const onSaveWord = vi.fn();
    const onRecordSpeaking = vi.fn();
    render(
      <ShadowingStudio
        onRecordScore={vi.fn()}
        onSaveWordToFsrs={onSaveWord}
        onRecordSpeakingMetrics={onRecordSpeaking}
        onShowToast={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Speech Analyzer \(Nói Tự Do\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /Thử mẫu nói demo/i }));

    expect(screen.getByText(/4-Band IELTS Speaking Breakdown/i)).toBeTruthy();
    expect(screen.getByText(/5 Trụ cột Prosody/i)).toBeTruthy();
    expect(onRecordSpeaking).toHaveBeenCalledTimes(1);

    const saveBtns = screen.getAllByRole('button').filter((b) =>
      (b.textContent ?? '').trim().startsWith('+')
    );
    if (saveBtns.length > 0) {
      fireEvent.click(saveBtns[0]);
      expect(onSaveWord).toHaveBeenCalledTimes(1);
    }
  });

  it('supports Speak Pattern Drills, Bilingual Rescue, and End-of-Session Roleplay Scorecard in AITutorView', async () => {
    const onSaveWord = vi.fn();
    const state = createDefaultState();

    const StatefulTutor: React.FC = () => {
      const [sessions, setSessions] = useState<Record<string, SavedTutorSession>>({});
      return (
        <AITutorView
          aiConfig={state.settings.aiConfig}
          memoryLedger={state.memoryLedger}
          savedSessions={sessions}
          onSaveSession={(scId, sess) => setSessions((prev) => ({ ...prev, [scId]: sess }))}
          onTutorOutcome={vi.fn()}
          onSaveWordToFsrs={onSaveWord}
          onRecordPracticeMinutes={vi.fn()}
          onShowToast={vi.fn()}
        />
      );
    };

    render(<StatefulTutor />);

    // 1. Speak Pattern Drills progression (Step 1 Model -> Step 2 Guided Swap)
    fireEvent.click(screen.getByRole('button', { name: /Speak Pattern Drills/i }));
    fireEvent.click(screen.getByRole('button', { name: /Điền mẫu thử/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Kiểm tra$/i }));
    expect(screen.getByText(/Combo 1x/i)).toBeTruthy();

    // 2. Roleplay mode: Bilingual Rescue + 2 turns -> Scorecard
    fireEvent.click(screen.getByRole('button', { name: /Hội thoại Roleplay/i }));
    fireEvent.click(screen.getByRole('button', { name: /Bí từ\? Gõ tiếng Việt/i }));
    const rescueInput = screen.getByLabelText(/Nhập ý muốn nói bằng tiếng Việt/i);
    fireEvent.change(rescueInput, { target: { value: 'theo quan điểm của tôi' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Gợi ý Casual \+ C1/i }));
    });
    expect(screen.getByText(/C1 \/ IELTS 8\.0 Upgrade/i)).toBeTruthy();

    // Send 2 turns to unlock End-of-Session Roleplay Scorecard
    const chatInput = screen.getByLabelText(/Nhập câu trả lời tiếng Anh cho AI Tutor/i);
    const sendBtn = screen.getByRole('button', { name: /^Gửi$/i });
    const targetVocab = ROLEPLAY_SCENARIOS[0].targetVocab.join(' and ');
    await act(async () => {
      fireEvent.change(chatInput, { target: { value: `We should discuss ${targetVocab} to improve latency.` } });
      fireEvent.click(sendBtn);
    });
    await act(async () => {
      fireEvent.change(chatInput, { target: { value: 'Moreover, we can mitigate risk with pragmatic tradeoffs.' } });
      fireEvent.click(sendBtn);
    });

    const scorecardBtn = screen.getByRole('button', { name: /Tổng kết Phiên/i });
    fireEvent.click(scorecardBtn);
    expect(screen.getByText(/End-of-Session Roleplay Scorecard/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Mine Top 3 Vocab/i }));
    expect(onSaveWord).toHaveBeenCalled();
  });

  it('renders LingQ Comprehension Bar, Page-Turn Known, SRT import, Karaoke, Shift+Click & AI Nuance in ImmersiveReader', async () => {
    const onBatchFam = vi.fn();
    const onImportArticle = vi.fn();
    const state = createDefaultState();

    const { container } = render(
      <ImmersiveReader
        cards={state.cards}
        aiConfig={state.settings.aiConfig}
        customArticles={[]}
        wordFamiliarity={state.stats.wordFamiliarity}
        onSetWordFamiliarity={vi.fn()}
        onBatchSetWordFamiliarity={onBatchFam}
        onMineSentence={vi.fn()}
        onDiscussWithTutor={vi.fn()}
        onAddCustomArticle={onImportArticle}
        onShowToast={vi.fn()}
      />
    );

    // Default Step 2 shows LingQ Comprehensible Input % bar
    expect(screen.getByText(/Độ dễ hiểu bài đọc \(LingQ i\+1\)/i)).toBeTruthy();

    // Page-Turn Known marks unmarked new words
    fireEvent.click(screen.getByRole('button', { name: /Hoàn thành bài → Đánh dấu từ chưa bấm là Known/i }));
    expect(onBatchFam).toHaveBeenCalledTimes(1);

    // Toggle Karaoke Mode
    fireEvent.click(screen.getByRole('button', { name: /Karaoke Mode/i }));
    expect(screen.getByRole('button', { name: /Dừng Karaoke/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Dừng Karaoke/i }));

    // Click word token & Shift+Click multi-word phrase, then click "Hỏi AI sắc thái câu/từ"
    const wordSpans = container.querySelectorAll('.w-tok');
    expect(wordSpans.length).toBeGreaterThan(2);
    fireEvent.click(wordSpans[0]);
    fireEvent.click(wordSpans[1], { shiftKey: true });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Hỏi AI sắc thái câu\/từ/i }));
    });
    expect(screen.getByText(/Sắc thái ngữ cảnh/i)).toBeTruthy();

    // Import SRT subtitle content
    fireEvent.click(screen.getByRole('button', { name: /Nhập bài/i }));
    fireEvent.change(screen.getByLabelText(/Tiêu đề bài đọc hoặc video/i), {
      target: { value: 'TED Talk Demo' },
    });
    fireEvent.change(screen.getByLabelText(/Nội dung đoạn văn tiếng Anh để nạp vào Reader/i), {
      target: {
        value: '1\n00:00:01,000 --> 00:00:04,000\nResilient architectures mitigate risk.\n\n2\n00:00:05,000 --> 00:00:08,000\nTeams evaluate tradeoffs carefully.',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /Phân tích ngữ liệu/i }));
    expect(onImportArticle).toHaveBeenCalledTimes(1);
    expect(onImportArticle.mock.calls[0][0].sentences).toHaveLength(2);
    expect(onImportArticle.mock.calls[0][0].sentences[0].timestamp).toBe('00:01');
  });

  it('displays 4 Tone pills, Style X-Ray diagnostics, and Iterative Revision Delta Strip in WritingStudioView', async () => {
    const state = createDefaultState();
    const onRecordResult = vi.fn();

    const StatefulWriting: React.FC = () => {
      const [drafts, setDrafts] = useState<Record<string, string>>({});
      const [history, setHistory] = useState<TEnglishState['writingHistory']>({});
      return (
        <WritingStudioView
          aiConfig={state.settings.aiConfig}
          writingDrafts={drafts}
          writingHistory={history}
          onUpdateDraft={(pid: string, text: string) => setDrafts((prev) => ({ ...prev, [pid]: text }))}
          onRecordWritingResult={(pid, rev) => {
            onRecordResult(pid, rev);
            setHistory((prev) => ({ ...prev, [pid]: [...(prev[pid] ?? []), rev] }));
          }}
          onRecordWritingMinutes={vi.fn()}
          onSavePhraseToFsrs={vi.fn()}
          onShowToast={vi.fn()}
        />
      );
    };

    render(<StatefulWriting />);

    // Switch tone to Business Email & grade draft v1
    fireEvent.click(screen.getByRole('button', { name: /Business Email/i }));
    const editor = screen.getByLabelText(/Soạn thảo bài viết/i) as HTMLTextAreaElement;
    const v1Draft =
      'In order to fix latency, the cache was rebuilt by our team. Due to the fact that traffic grew, it is very important to act.';
    fireEvent.change(editor, { target: { value: v1Draft } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Chấm điểm IELTS/i }));
    });
    expect(screen.getByText(/Style X-Ray · Business Email/i)).toBeTruthy();
    expect(onRecordResult).toHaveBeenCalledTimes(1);

    // Load Band 8.5 model & grade v2 -> verify Iterative Revision Delta Strip & 1-click restore to v1
    fireEvent.click(screen.getByRole('button', { name: /Nạp thử bài Band 8\.5/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Chấm điểm IELTS/i }));
    });
    expect(onRecordResult).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Lịch sử bản sửa/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^v1:/i }));
    expect(editor.value).toBe(v1Draft);
  });

  it('manages Leeches, Suspend/Bury, True Retention, Anki CSV upload, and 5-Min Match Sprint in FSRSDeckView', async () => {
    const state = createDefaultState();
    const leechCard = { ...state.cards[0], lapses: 7 };
    const cards = [leechCard, ...state.cards.slice(1)];
    const now = Date.now();
    const reviewHistory = [
      { id: 'r1', cardId: cards[0].id, reviewedAt: now - 1000, rating: 2 as const, stateBefore: 'review' as const, stabilityBefore: 10 },
      { id: 'r2', cardId: cards[0].id, reviewedAt: now - 2000, rating: 2 as const, stateBefore: 'review' as const, stabilityBefore: 10 },
      { id: 'r3', cardId: cards[1].id, reviewedAt: now - 3000, rating: 3 as const, stateBefore: 'review' as const, stabilityBefore: 30 },
      { id: 'r4', cardId: cards[1].id, reviewedAt: now - 4000, rating: 1 as const, stateBefore: 'review' as const, stabilityBefore: 30 },
    ];
    const onSuspend = vi.fn();
    const onBury = vi.fn();
    const onAddCardsBatch = vi.fn();

    render(
      <FSRSDeckView
        cards={cards}
        reviewHistory={reviewHistory}
        desiredRetention={0.9}
        aiConfig={state.settings.aiConfig}
        onRateCard={vi.fn()}
        onSuspendCard={onSuspend}
        onBuryCard={onBury}
        onAddCard={vi.fn()}
        onAddCardsBatch={onAddCardsBatch}
        onBatchDelete={vi.fn()}
        onBatchMoveDeck={vi.fn()}
        onLaunchTutorWithWords={vi.fn()}
        onShowToast={vi.fn()}
      />
    );

    // Switch to Kho từ (Manage Pane)
    fireEvent.click(screen.getByRole('button', { name: /Kho từ/i }));
    expect(screen.getByText(/FSRS True Retention/i)).toBeTruthy();
    expect(screen.getByText(/Hard ≠ Again/i)).toBeTruthy();

    // Filter Leeches & click Suspend / Bury
    fireEvent.click(screen.getByRole('button', { name: /Từ hay quên \(Leeches/i }));
    expect(screen.getByText(leechCard.word)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Tạm ẩn$/i }));
    expect(onSuspend).toHaveBeenCalledWith(leechCard.id, true);
    fireEvent.click(screen.getByRole('button', { name: /^Bury$/i }));
    expect(onBury).toHaveBeenCalledWith(leechCard.id, true);

    // Import 10-column T-English Anki CSV and verify full metadata (CEFR, POS, mnemonic, collocations) is preserved
    const csvInput = screen.getByLabelText(/Chọn file Anki CSV hoặc TSV để nhập/i) as HTMLInputElement;
    const csvFile = {
      name: 'anki-export.csv',
      text: async () =>
        'Word,IPA,POS,Meaning_VI,Meaning_EN,Cloze,Collocations,Mnemonic,Deck,CEFR\nephemTest,/ɪˈfem.ər.əl/,adj,tạm thời,short-lived,Trends are {{ephemTest}}.,ephemeral beauty;ephemeral fame,Nhớ E-fem,C1 Academic,C1\ncandidTest,/ˈkæn.dɪd/,adj,thẳng thắn,frank,Give {{candidTest}} feedback.,candid talk,Nhớ can-did,Business,C2',
    } as unknown as File;
    await act(async () => {
      fireEvent.change(csvInput, { target: { files: [csvFile] } });
    });
    expect(onAddCardsBatch).toHaveBeenCalledTimes(1);
    expect(onAddCardsBatch.mock.calls[0][0]).toHaveLength(2);
    expect(onAddCardsBatch.mock.calls[0][0][0]).toMatchObject({
      word: 'ephemTest',
      pos: 'adj',
      cefr: 'C1',
      meaningEn: 'short-lived',
      mnemonic: 'Nhớ E-fem',
    });

    // Switch to Match Board & enable 5-Min Sprint
    fireEvent.click(screen.getByRole('button', { name: /Ghép cặp tốc độ/i }));
    fireEvent.click(screen.getByRole('button', { name: /Sprint 5p/i }));
    expect(screen.getByText(/5-Minute Countdown Sprint/i)).toBeTruthy();
  });

  it('resolves Memory Ledger mistakes in Curriculum Smart Review and enforces MenuBarPopover eligibility & real clipboard feedback', async () => {
    const onResolve = vi.fn();
    render(
      <CurriculumView
        completedUnitIds={[]}
        cefrLevel="B2"
        memoryLedger={[
          {
            id: 'err-1',
            mistakePattern: 'I am agree -> I agree',
            targetVocab: 'I agree',
            userGoal: 'Bỏ to-be trước agree',
            lastPracticedAt: Date.now(),
            resolved: false,
          },
        ]}
        onResolveLedgerItem={onResolve}
        onCompleteUnit={vi.fn()}
        onSavePlacementLevel={vi.fn()}
        onShowToast={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Ôn Lỗi Yếu/i }));
    const fixInput = screen.getByLabelText(/Sửa lỗi I am agree -> I agree/i);
    fireEvent.change(fixInput, { target: { value: 'I agree with your pragmatic approach.' } });
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra & Đánh dấu Đã sửa/i }));
    expect(onResolve).toHaveBeenCalledWith('err-1');

    // MenuBarPopover must NOT show suspended cards when all cards are suspended, and must surface real clipboard error feedback
    const state = createDefaultState();
    const allSuspended = state.cards.slice(0, 2).map((c) => ({ ...c, suspended: true }));
    const onQuickAdd = vi.fn();
    const onClipboardMine = vi.fn(async () => ({ ok: false, message: 'Clipboard đang trống.' }));
    render(
      <MenuBarPopover
        cards={allSuspended}
        streakDays={5}
        dailyMinutesDone={12}
        dailyGoalMinutes={25}
        onRateCard={vi.fn()}
        onQuickAddCard={onQuickAdd}
        onClipboardQuickMine={onClipboardMine}
      />
    );

    expect(screen.getByText(/Không có thẻ khả dụng trong hàng đợi/i)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Clipboard/i }));
    });
    expect(onClipboardMine).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Clipboard đang trống.')).toBeTruthy();
    expect(screen.queryByText(/Đã đào từ từ Clipboard vào FSRS!/i)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Tra từ nhanh/i }));
    fireEvent.change(screen.getByLabelText(/Tra từ tiếng Anh hoặc nghĩa tiếng Việt/i), {
      target: { value: 'island' },
    });
    const addLexBtn = screen.getByRole('button', { name: /Thêm island vào FSRS/i });
    fireEvent.click(addLexBtn);
    expect(onQuickAdd).toHaveBeenCalledTimes(1);
    expect(onQuickAdd.mock.calls[0][0].word).toBe('island');
  });

  it('does not hijack Cmd+Shift+V inside inputs/textareas while keeping clipboard quick-mine outside inputs', async () => {
    const readText = vi.fn(async () => 'perspicacious');
    const origClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText },
    });

    try {
      await act(async () => {
        render(<App />);
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 420));
      });

      // 1. Inside Writing Studio <textarea>: Cmd+Shift+V & Ctrl+Shift+V must NOT invoke clipboard quick-mine
      fireEvent.click(screen.getAllByRole('button', { name: /Writing Studio/i })[0]);
      const textarea = await screen.findByLabelText(/Soạn thảo bài viết/i);
      const textareaEv = new KeyboardEvent('keydown', {
        key: 'v',
        metaKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      textarea.dispatchEvent(textareaEv);
      expect(textareaEv.defaultPrevented).toBe(false);

      const textareaCtrlEv = new KeyboardEvent('keydown', {
        key: 'V',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      textarea.dispatchEvent(textareaCtrlEv);
      expect(textareaCtrlEv.defaultPrevented).toBe(false);
      expect(readText).not.toHaveBeenCalled();

      // 2. Inside AI Roleplay <input>: Cmd+Shift+V must NOT invoke clipboard quick-mine
      fireEvent.click(screen.getAllByRole('button', { name: /AI Roleplay/i })[0]);
      const chatInput = await screen.findByLabelText(/Nhập câu trả lời tiếng Anh cho AI Tutor/i);
      const inputEv = new KeyboardEvent('keydown', {
        key: 'v',
        metaKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      chatInput.dispatchEvent(inputEv);
      expect(inputEv.defaultPrevented).toBe(false);
      expect(readText).not.toHaveBeenCalled();

      // 2b. Inside <select>, <div contenteditable="true"> (and nested span), and Cmd+Opt+Shift+V: must NOT invoke clipboard quick-mine
      const tempSelect = document.createElement('select');
      const tempEditable = document.createElement('div');
      tempEditable.setAttribute('contenteditable', 'true');
      const editableChild = document.createElement('span');
      tempEditable.appendChild(editableChild);
      document.body.appendChild(tempSelect);
      document.body.appendChild(tempEditable);
      try {
        for (const el of [tempSelect, tempEditable, editableChild]) {
          const ev = new KeyboardEvent('keydown', {
            key: 'v',
            metaKey: true,
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          });
          el.dispatchEvent(ev);
          expect(ev.defaultPrevented).toBe(false);
        }
        const optChordEv = new KeyboardEvent('keydown', {
          key: 'v',
          metaKey: true,
          altKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        });
        document.body.dispatchEvent(optChordEv);
        expect(optChordEv.defaultPrevented).toBe(false);
        expect(readText).not.toHaveBeenCalled();
      } finally {
        tempSelect.remove();
        tempEditable.remove();
      }

      // 3. Outside inputs (document.body): Cmd+Shift+V DOES invoke clipboard quick-mine
      const bodyEv = new KeyboardEvent('keydown', {
        key: 'v',
        metaKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      await act(async () => {
        document.body.dispatchEvent(bodyEv);
        await Promise.resolve();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 420));
      });
      expect(bodyEv.defaultPrevented).toBe(true);
      expect(readText).toHaveBeenCalledTimes(1);
      expect(loadState().cards.some((c) => c.word === 'perspicacious')).toBe(true);
    } finally {
      if (origClipboard) {
        Object.defineProperty(navigator, 'clipboard', origClipboard);
      } else {
        delete (navigator as unknown as { clipboard?: unknown }).clipboard;
      }
    }
  });
});

describe('5.1 · focused practice and profile safety', () => {
  afterEach(() => vi.useRealTimers());
  const state = createDefaultState();
  const props = { desiredRetention: 0.9, onRateCard: vi.fn(), onAddCard: vi.fn(), onBatchDelete: vi.fn(),
    onBatchMoveDeck: vi.fn(), onLaunchTutorWithWords: vi.fn(), onShowToast: vi.fn() };
  const cards = state.cards.slice(0, 8).map((c, i) => ({ ...c, due: i, state: 'new' as const }));

  it('keeps feedback on the graded card even when FSRS changes its due date', () => {
    const view = render(<FSRSDeckView {...props} cards={cards} />);
    expect(screen.getByRole('button', { name: /Lật thẻ/ }).getAttribute('aria-keyshortcuts')).toBe('Space');
    fireEvent.click(screen.getByText('Quiz Sprint'));
    fireEvent.click(screen.getByText(cards[0].meaningVi));
    view.rerender(<FSRSDeckView {...props} cards={[{ ...cards[0], state: 'review', due: Date.now() + 60000 }, ...cards.slice(1)]} />);
    expect(screen.queryByText(cards[0].word)).toBeTruthy();
    fireEvent.click(screen.getByText(/Câu tiếp theo/));
    expect(screen.queryByText(cards[1].word)).toBeTruthy();
  });

  it('practises only eligible mistakes and retries without changing the FSRS schedule', () => {
    const onRateCard = vi.fn();
    const history = cards.slice(0, 3).map((c, i) => ({ cardId: c.id, id: String(i), rating: 1 as const,
      reviewedAt: Date.now() - (i === 2 ? 9 * 86400000 : 0), stabilityBefore: 1, stateBefore: c.state }));
    const view = render(<FSRSDeckView {...props} cards={cards.map((c,i) => ({ ...c, suspended: i === 1 }))}
      reviewHistory={history} onRateCard={onRateCard} />);
    fireEvent.click(screen.getByText('Quiz Sprint'));
    fireEvent.click(screen.getByRole('button', { name: /Sai 7 ngày/ }));
    expect(screen.getByText(/Câu 1\/1/)).toBeTruthy();
    const wrong = Array.from(view.container.querySelectorAll('button.vocab-choice-btn')).find(b => b.textContent !== cards[0].meaningVi)!;
    fireEvent.click(wrong);
    fireEvent.click(screen.getByText('Xem kết quả'));
    fireEvent.click(screen.getByRole('button', { name: /Luyện lại 1 câu sai/ }));
    fireEvent.click(screen.getByText(cards[0].meaningVi));
    fireEvent.click(screen.getByText('Xem kết quả'));
    expect(screen.getByText(/Đúng 1\/1/)).toBeTruthy();
    expect(onRateCard).not.toHaveBeenCalled();
  });

  it('does not bring suspended cards back to Speed Match when the pool is empty', () => {
    render(<FSRSDeckView {...props} cards={cards.map(c => ({ ...c, suspended: true }))} />);
    fireEvent.click(screen.getAllByText('Ghép cặp tốc độ')[0]);
    expect(screen.queryByText(cards[0].word)).toBeNull();
  });

  it('previews imports, preserves local AI settings and lets learners cancel a reset', async () => {
    const onImportBackup = vi.fn(), onResetAll = vi.fn();
    const backup = { ...state, updatedAt: 1, cards: cards.slice(0, 2) };
    const settings = { ...state.settings, aiConfig: { ...state.settings.aiConfig, apiKey: 'device-only' } };
    render(<SettingsView settings={settings} cards={cards} fullState={{ ...state, settings }}
      onResetAll={onResetAll} onImportBackup={onImportBackup} onShowToast={vi.fn()} onUpdateSettings={vi.fn()} />);
    fireEvent.click(screen.getByText('Khôi phục dữ liệu mẫu mặc định'));
    expect(onResetAll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Hủy thay đổi'));
    await act(async () => { fireEvent.change(screen.getByLabelText('Chọn file sao lưu JSON để khôi phục'),
      { target: { files: [{ text: async () => exportStateBackup(backup) }] } }); });
    expect(onImportBackup).not.toHaveBeenCalled();
    expect(screen.getByText(/2 thẻ · 0 lượt ôn/)).toBeTruthy();
    fireEvent.click(screen.getByText('Xác nhận thay hồ sơ'));
    expect(onImportBackup.mock.calls[0][0].settings.aiConfig.apiKey).toBe('device-only');
  });

  it('stops a microphone granted after the learner already stopped recording', async () => {
    let grant!: (value: MediaStream) => void;
    const stop = vi.fn();
    const original = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: () => new Promise<MediaStream>((resolve) => { grant = resolve; }),
    } });
    try {
      render(<ShadowingStudio onRecordScore={vi.fn()} onShowToast={vi.fn()} />);
      fireEvent.click(screen.getByText('Thu âm Shadowing'));
      fireEvent.click(screen.getByText('Dừng & Chấm IPA'));
      await act(async () => { grant({ getTracks: () => [{ stop }] } as unknown as MediaStream); });
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      if (original) Object.defineProperty(navigator, 'mediaDevices', original);
      else Reflect.deleteProperty(navigator, 'mediaDevices');
    }
  });

  it('keeps scheduled quizzes within due cards and weak practice within its selected deck', () => {
    const future = cards.map((c,i) => ({ ...c, state: 'review' as const, deck: i ? 'B' : 'A',
      due: Date.now() + 60_000, lapses: i < 2 ? 2 : 0 }));
    render(<FSRSDeckView {...props} cards={future} />);
    fireEvent.click(screen.getAllByText('Quiz Sprint')[0]);
    expect(screen.queryByText(/Quiz Sprint · Câu/)).toBeNull();
    fireEvent.click(screen.getByText('Hay quên'));
    fireEvent.change(screen.getByLabelText('Bộ thẻ Quiz Sprint'), { target: { value: 'B' } });
    expect(screen.getByText(/Câu 1\/1/)).toBeTruthy();
    expect(screen.getByText(cards[1].word)).toBeTruthy();
  });

  it('warns if both stores fail and clears the warning after a successful retry', async () => {
    vi.useFakeTimers();
    const setter = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    await act(async () => { render(<App />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    setter.mockRestore();
    fireEvent.click(screen.getByText('Thử lưu lại'));
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(screen.queryByText('Thử lưu lại')).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeTruthy();
  });

  it('refreshes due cards and resets daily progress at local midnight while open', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 7, 23, 59, 58));
    const initial = createDefaultState();
    initial.stats.dailyMinutesDone = 22;
    initial.cards = [{ ...cards[0], state: 'review', due: Date.now() + 1000 }];
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...initial, updatedAt: 1 }));
    await act(async () => { render(<App />); });
    expect(document.body.textContent).toContain('0 đến hạn');
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(document.body.textContent).toContain('1 đến hạn');
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).stats.dailyMinutesDone).toBe(0);
  });

  it('restores a pending snooze on restart and respects the daily cap', async () => {
    vi.useFakeTimers();
    const initial = createDefaultState();
    initial.settings.vocabNotifications = { ...initial.settings.vocabNotifications, quietStartHour: 0, quietEndHour: 0, dailyCap: 1 };
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...initial, updatedAt: 100, snooze: { cardId: cards[2].id, until: Date.now()+1000 } }));
    const view = render(<App />);
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(screen.queryByRole('dialog')?.getAttribute('aria-label')).toContain(cards[2].word);
    fireEvent.click(screen.getByText('Nhắc lại sau 10 phút'));
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).snooze.cardId).toBe(cards[2].id);
    view.unmount();
    await act(async () => { render(<App />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(601000); });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
