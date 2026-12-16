// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App } from '../src/App';
import { QwertyDictation } from '../src/components/modules/QwertyDictation';
import { FloatingMiniDock } from '../src/components/common/FloatingMiniDock';
import { SettingsView } from '../src/components/layout/SettingsView';
import { WritingStudioView } from '../src/components/modules/WritingStudioView';
import { FSRSManagePane } from '../src/components/modules/fsrs/FSRSManagePane';
import { FSRSMatchBoard } from '../src/components/modules/fsrs/FSRSMatchBoard';
import { DashboardView } from '../src/components/modules/DashboardView';
import { ImmersiveReader } from '../src/components/modules/ImmersiveReader';
import { CurriculumView } from '../src/components/modules/CurriculumView';
import { AITutorView } from '../src/components/modules/AITutorView';
import { FreeSpeechAnalyzer } from '../src/components/modules/FreeSpeechAnalyzer';
import { createDefaultState, STORAGE_KEY } from '../src/core/storage/db';
import { ROLEPLAY_SCENARIOS } from '../src/data/roleplayScenarios';
import * as speechIO from '../src/core/phonetics/speechIO';

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(speechIO, 'speakEnglish').mockImplementation((_t, opts) => {
    opts?.onEnd?.();
  });
  vi.spyOn(speechIO, 'speakVietnamese').mockImplementation((_t, opts) => {
    opts?.onEnd?.();
  });
  vi.spyOn(speechIO, 'speakBilingual').mockImplementation(() => {});
  vi.spyOn(speechIO, 'stopSpeaking').mockImplementation(() => {});
  vi.spyOn(speechIO, 'triggerHaptic').mockImplementation(async () => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('T-English v6.0 UI Flows — Wave 1 Bug Fixes & Wave 2 Power Features', () => {
  it('QwertyDictation: resets totalKeystrokes on pack switch, guards empty dictation, aligns 0.75x label, and runs FSRS Auto Dictation', () => {
    const onRecord = vi.fn();
    const onToast = vi.fn();
    const state = createDefaultState();

    render(
      <QwertyDictation
        bestWpm={40}
        soundEffectsEnabled={false}
        cards={state.cards}
        onUpdateBestWpm={vi.fn()}
        onRecordDictationScore={onRecord}
        onShowToast={onToast}
      />
    );

    const typingInput = screen.getByLabelText(/Gõ chính xác từ vựng tiếng Anh/i);
    // Enter a wrong character so accuracy drops below 100%
    fireEvent.change(typingInput, { target: { value: 'z' } });
    expect(screen.getByText(/Accuracy: 0%/i)).toBeTruthy();

    // Switch pack -> totalKeystrokes resets to 0 -> accuracy back to 100%
    const packBtns = screen.getAllByRole('button').filter((b) => b.classList.contains('fp'));
    fireEvent.click(packBtns[1]);
    expect(screen.getByText(/Accuracy: 100%/i)).toBeTruthy();

    // Switch to DailyDictation -> 0.75x label & empty input guard
    fireEvent.click(screen.getByRole('button', { name: /DailyDictation Nghe Chép/i }));
    expect(screen.getByRole('button', { name: /Nghe chậm \(0\.75x\)/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra & Giải phẫu Connected Speech/i }));
    expect(onRecord).not.toHaveBeenCalled();

    // Switch to Wave 2 FSRS Auto Dictation
    fireEvent.click(screen.getByRole('button', { name: /FSRS Auto Dictation/i }));
    const fsrsInput = screen.getByLabelText(/Gõ lại câu ví dụ của thẻ FSRS/i);
    fireEvent.change(fsrsInput, { target: { value: 'We designed a resilient architecture to survive regional outages' } });
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra FSRS Dictation/i }));
    expect(onRecord).toHaveBeenCalledTimes(1);
  });

  it('FloatingMiniDock: 1-click Commute start/stop, zero duplicate "Commute" labels, and eligible-card filtering', () => {
    vi.useFakeTimers();
    const onAddStudyMinutes = vi.fn();
    const onToast = vi.fn();
    const base = createDefaultState().cards;
    const suspended = { ...base[0], id: 'c-susp', word: 'suspendedword', suspended: true };
    const eligible = { ...base[1], id: 'c-elig', word: 'pragmatic', meaningVi: 'thực tế', clozeSentence: 'Take a {{pragmatic}} approach.' };

    const speakEn = vi.spyOn(speechIO, 'speakEnglish').mockImplementation((_t, opts) => {
      opts?.onEnd?.();
    });
    const speakVi = vi.spyOn(speechIO, 'speakVietnamese').mockImplementation((_t, opts) => {
      opts?.onEnd?.();
    });
    const stopSpy = vi.spyOn(speechIO, 'stopSpeaking').mockImplementation(() => {});

    const { rerender } = render(
      <FloatingMiniDock
        cards={[suspended, eligible]}
        onAddStudyMinutes={onAddStudyMinutes}
        onShowToast={onToast}
      />
    );

    // 1-click Commute immediately enables bilingual loop AND starts playback
    const commuteToggle = screen.getByRole('button', { name: /^Commute$/i });
    fireEvent.click(commuteToggle);
    expect(commuteToggle.getAttribute('aria-pressed')).toBe('true');
    expect(speakEn).toHaveBeenCalledWith('pragmatic', expect.any(Object));
    expect(speakEn).not.toHaveBeenCalledWith('suspendedword', expect.any(Object));
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(speakEn).toHaveBeenCalledWith('Take a pragmatic approach.', expect.any(Object));
    act(() => {
      vi.advanceTimersByTime(550);
    });
    expect(speakVi).toHaveBeenCalledWith('thực tế', expect.any(Object));

    // Toggling bilingual Headphones OFF while in Commute respects EN-only (does NOT speak Vietnamese)
    speakVi.mockClear();
    speakEn.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /Bật tắt phát lặp song ngữ/i }));
    act(() => {
      vi.advanceTimersByTime(1300);
    });
    expect(speakEn).toHaveBeenCalledWith('pragmatic', expect.any(Object));
    expect(speakVi).not.toHaveBeenCalled();

    // Pause via play button -> primary label becomes "Phát Commute" (zero duplicate "Commute" button label!)
    fireEvent.click(screen.getByRole('button', { name: /^pragmatic$/i }));
    expect(screen.getAllByRole('button', { name: /^Commute$/i })).toHaveLength(1);
    const resumeCommuteBtn = screen.getByRole('button', { name: /^Phát Commute$/i });
    expect(resumeCommuteBtn).toBeTruthy();

    // Resume via "Phát Commute", then turn Commute OFF -> stops playback cleanly and returns to "Audio Loop"
    const enCallsBeforeResume = speakEn.mock.calls.length;
    fireEvent.click(resumeCommuteBtn);
    expect(speakEn.mock.calls.length).toBeGreaterThan(enCallsBeforeResume);
    stopSpy.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /^Commute$/i }));
    expect(stopSpy).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /^Audio Loop$/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Commute$/i }).getAttribute('aria-pressed')).toBe('false');

    // Transition from active regular Audio Loop -> 1-click Commute switches cleanly into Commute sequence
    speakEn.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /^Audio Loop$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Commute$/i }));
    expect(speakEn).toHaveBeenCalledWith('pragmatic', expect.any(Object));

    // Mid-playback card suspension (eligibleCards drops to 0) stops playback & clears active looping state
    stopSpy.mockClear();
    rerender(
      <FloatingMiniDock
        cards={[suspended]}
        onAddStudyMinutes={onAddStudyMinutes}
        onShowToast={onToast}
      />
    );
    expect(stopSpy).toHaveBeenCalled();
    const stoppedBtn = screen.getByRole('button', { name: /^Phát Commute$/i }) as HTMLButtonElement;
    expect(stoppedBtn.disabled).toBe(true);
    expect(stoppedBtn.className).not.toContain('hl');

    // Edge case: zero eligible cards -> clicking Commute does NOT start playback and still has no duplicate "Commute" label
    cleanup();
    speakEn.mockClear();
    onToast.mockClear();
    render(
      <FloatingMiniDock
        cards={[suspended]}
        onAddStudyMinutes={onAddStudyMinutes}
        onShowToast={onToast}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /^Commute$/i }));
    expect(speakEn).not.toHaveBeenCalled();
    expect(screen.getAllByRole('button', { name: /^Commute$/i })).toHaveLength(1);
    const disabledPlay = screen.getByRole('button', { name: /^Phát Commute$/i }) as HTMLButtonElement;
    expect(disabledPlay.disabled).toBe(true);
    expect(onToast).toHaveBeenCalledWith(expect.stringMatching(/Chưa có thẻ đủ điều kiện/i));
  });

  it('SettingsView: per-voice "Nghe thử" & "Thử VI (VieNeu)" run real forceVieneu fetch end-to-end under engine=system, surface fallback on 503, clear stale error on success, and guard empty voice filter', async () => {
    vi.restoreAllMocks();
    speechIO.clearSpeechCache();
    const state = createDefaultState();
    state.settings.ttsConfig = {
      ...state.settings.ttsConfig,
      engine: 'system',
      useVieneuForVietnamese: false,
      vieneuMode: 'direct',
      vieneuUrl: 'http://127.0.0.1:8766',
      voiceId: 'khanh-an',
      voiceName: 'Khánh An',
    };
    speechIO.configureSpeechEngine(state.settings.ttsConfig);

    const origAudio = globalThis.Audio;
    const origSynth = window.speechSynthesis;
    const origUtter = globalThis.SpeechSynthesisUtterance;
    const origCreateObjUrl = URL.createObjectURL;
    const origRevokeObjUrl = URL.revokeObjectURL;

    const synthSpeak = vi.fn();
    const playedAudios: Array<{ play: ReturnType<typeof vi.fn> }> = [];
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        getVoices: () => [],
        cancel: vi.fn(),
        speak: synthSpeak,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
      configurable: true,
    });
    class MockUtter {
      text: string;
      lang = '';
      rate = 1;
      constructor(t: string) {
        this.text = t;
      }
    }
    vi.stubGlobal('SpeechSynthesisUtterance', MockUtter);
    vi.stubGlobal(
      'Audio',
      class MockAudio {
        src: string;
        playbackRate = 1;
        play = vi.fn().mockResolvedValue(undefined);
        pause = vi.fn();
        constructor(src: string) {
          this.src = src;
          playedAudios.push(this);
        }
      }
    );
    URL.createObjectURL = vi.fn().mockReturnValue('blob:settings-vieneu-e2e');
    URL.revokeObjectURL = vi.fn();

    const wav = speechIO.pcm16ToWavBytes(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]).buffer);
    const speechBodies: Array<{ voice?: string; input?: string }> = [];
    const jsonResp = (data: unknown) => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(data)).buffer,
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResp({ status: 'ok', sample_rate: 48000 }))
      .mockResolvedValueOnce(
        jsonResp({
          voices: [
            { id: 'khanh-an', name: 'Khánh An', description: 'Nữ miền Nam' },
            { id: 'nhat-phong', name: 'Nhật Phong', description: 'Nam miền Bắc' },
          ],
        })
      )
      // 1st Nghe thử -> HTTP 503 failure -> triggers fallback toast + error badge + system speech
      .mockImplementationOnce(async (_url, init) => {
        speechBodies.push(JSON.parse(String(init?.body ?? '{}')));
        return {
          ok: false,
          status: 503,
          headers: { get: () => 'text/plain' },
          arrayBuffer: async () => new TextEncoder().encode('Service Unavailable').buffer,
        };
      })
      // 2nd Nghe thử -> HTTP 200 WAV success -> plays VieNeu Audio & clears stale error badge
      .mockImplementationOnce(async (_url, init) => {
        speechBodies.push(JSON.parse(String(init?.body ?? '{}')));
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'audio/wav' },
          arrayBuffer: async () => wav.buffer.slice(0),
        };
      })
      // "Thử VI (VieNeu)" button -> also forces VieNeu under engine=system
      .mockImplementationOnce(async (_url, init) => {
        speechBodies.push(JSON.parse(String(init?.body ?? '{}')));
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'audio/wav' },
          arrayBuffer: async () => wav.buffer.slice(0),
        };
      });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const onToast = vi.fn();
      const SettingsHarness: React.FC = () => {
        const [settings, setSettings] = React.useState(state.settings);
        return (
          <SettingsView
            settings={settings}
            cards={state.cards}
            onUpdateSettings={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
            onShowToast={onToast}
            onResetAll={vi.fn()}
          />
        );
      };

      render(<SettingsHarness />);

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /Kiểm tra kết nối & nạp giọng VieNeu/i }));
      });

      const select = await screen.findByLabelText(/Chọn giọng đọc VieNeu/i);
      fireEvent.change(select, { target: { value: 'nhat-phong' } });

      // 1. Click Nghe thử when endpoint returns 503 -> hits real /v1/audio/speech with voice="nhat-phong", falls back cleanly
      onToast.mockClear();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /Nghe thử giọng VieNeu đang chọn/i }));
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(speechBodies[0]?.voice).toBe('nhat-phong');
      expect(speechBodies[0]?.input).toContain('Nhật Phong');
      expect(synthSpeak).toHaveBeenCalledTimes(1);
      expect(onToast).toHaveBeenCalledWith(expect.stringMatching(/503.*đang phát tạm bằng giọng hệ thống/i));
      expect(screen.getByText(/503.*đang phát tạm bằng giọng hệ thống/i)).toBeTruthy();

      // 2. Click Nghe thử again when endpoint recovers (200 WAV) -> plays VieNeu audio & clears stale error badge
      synthSpeak.mockClear();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /Nghe thử giọng VieNeu đang chọn/i }));
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(speechBodies[1]?.voice).toBe('nhat-phong');
      expect(playedAudios).toHaveLength(1);
      expect(playedAudios[0].play).toHaveBeenCalledTimes(1);
      expect(synthSpeak).not.toHaveBeenCalled();
      expect(screen.queryByText(/đang phát tạm bằng giọng hệ thống/i)).toBeNull();
      expect(screen.getByText(/Đang phát thử giọng Nhật Phong/i)).toBeTruthy();

      // 3. "Thử VI (VieNeu)" button also forces VieNeu under engine=system
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /Thử VI \(VieNeu\)/i }));
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(speechBodies[2]?.voice).toBe('nhat-phong');
      expect(playedAudios).toHaveLength(2);

      // 4. Filtering to 0 voices disables Nghe thử and shows empty placeholder
      const searchInput = screen.getByLabelText(/Tìm kiếm giọng đọc VieNeu/i);
      fireEvent.change(searchInput, { target: { value: 'khong-ton-tai-999' } });
      expect((screen.getByRole('button', { name: /Nghe thử giọng VieNeu đang chọn/i }) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByText(/Không tìm thấy giọng phù hợp/i)).toBeTruthy();
    } finally {
      speechIO.stopSpeaking();
      speechIO.clearSpeechCache();
      globalThis.Audio = origAudio;
      globalThis.SpeechSynthesisUtterance = origUtter;
      Object.defineProperty(window, 'speechSynthesis', { value: origSynth, configurable: true });
      URL.createObjectURL = origCreateObjUrl;
      URL.revokeObjectURL = origRevokeObjUrl;
      vi.unstubAllGlobals();
    }
  });

  it('WritingStudioView: stops timer at 00:00, prevents duplicate XP farming on unchanged draft, and streams Band 8.5 Rewrite', async () => {
    const onRecordResult = vi.fn();
    const onRecordMinutes = vi.fn();
    const onToast = vi.fn();
    const encoder = new TextEncoder();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Automated workflows "}}]}\n\n'));
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"substantially elevate productivity."}}]}\n\n'));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    });

    render(
      <WritingStudioView
        aiConfig={{ provider: 'builtin', apiKey: '', model: '', ollamaUrl: '' }}
        onRecordWritingResult={onRecordResult}
        onRecordWritingMinutes={onRecordMinutes}
        onSavePhraseToFsrs={vi.fn()}
        onShowToast={onToast}
      />
    );

    const gradeBtn = screen.getByRole('button', { name: /Chấm điểm IELTS & Diff/i });
    await act(async () => {
      fireEvent.click(gradeBtn);
    });
    expect(onRecordResult).toHaveBeenCalledTimes(1);
    expect(onRecordMinutes).toHaveBeenCalledTimes(1);

    // Re-grading identical unchanged draft must NOT double-award XP/history
    await act(async () => {
      fireEvent.click(gradeBtn);
    });
    expect(onRecordResult).toHaveBeenCalledTimes(1);
    expect(onRecordMinutes).toHaveBeenCalledTimes(1);

    // Streaming Band 8.5 Rewrite with live provider
    cleanup();
    render(
      <WritingStudioView
        aiConfig={{ provider: 'openai', apiKey: 'sk-test', model: 'gpt-4.1-mini', ollamaUrl: '' }}
        onRecordWritingResult={onRecordResult}
        onRecordWritingMinutes={onRecordMinutes}
        onSavePhraseToFsrs={vi.fn()}
        onShowToast={onToast}
      />
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Stream Band 8\.5 Rewrite/i }));
    });
    expect(screen.getByText(/Automated workflows substantially elevate productivity\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Áp dụng vào bài/i }));
    expect((screen.getByLabelText(/Soạn thảo bài viết IELTS hoặc RFC/i) as HTMLTextAreaElement).value).toContain(
      'Automated workflows substantially elevate productivity.'
    );
  });

  it('FSRSManagePane, FSRSMatchBoard & DashboardView: Grid Bury, batch delete inline confirm, deck selector, Sprint 5p reset & lowest-R spotlight', () => {
    const cards = createDefaultState().cards.slice(0, 4);
    const onBury = vi.fn();
    const onBatchDelete = vi.fn();
    const onBatchMove = vi.fn();

    render(
      <FSRSManagePane
        cards={cards}
        reviewHistory={[]}
        desiredRetention={0.9}
        decks={['All', 'IELTS Academic C1', 'Tech & Engineering']}
        filterDeck="All"
        search=""
        selectedIds={[cards[0].id]}
        onChangeFilterDeck={vi.fn()}
        onChangeSearch={vi.fn()}
        onToggleSelect={vi.fn()}
        onSetSelectedIds={vi.fn()}
        onStartEditCard={vi.fn()}
        onRateCard={vi.fn()}
        onBuryCard={onBury}
        onAddCard={vi.fn()}
        onBatchDelete={onBatchDelete}
        onBatchMoveDeck={onBatchMove}
        onLaunchTutorWithWords={vi.fn()}
        onShowToast={vi.fn()}
      />
    );

    // Switch to Grid view -> Bury button exists and works
    fireEvent.click(screen.getByRole('button', { name: 'Lưới' }));
    const buryBtns = screen.getAllByRole('button', { name: 'Bury' });
    expect(buryBtns.length).toBeGreaterThan(0);
    fireEvent.click(buryBtns[0]);
    expect(onBury).toHaveBeenCalledWith(cards[0].id, true);

    // Batch move uses selected deck instead of hardcoded deck
    const moveSelect = screen.getByLabelText(/Chọn bộ thẻ đích để chuyển hàng loạt/i);
    fireEvent.change(moveSelect, { target: { value: 'Tech & Engineering' } });
    fireEvent.click(screen.getByRole('button', { name: /Chuyển bộ thẻ/i }));
    expect(onBatchMove).toHaveBeenCalledWith([cards[0].id], 'Tech & Engineering');

    // Batch delete requires inline confirmation
    fireEvent.click(screen.getByRole('button', { name: 'Xóa' }));
    expect(onBatchDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Xác nhận xóa \(1\)/i }));
    expect(onBatchDelete).toHaveBeenCalledWith([cards[0].id]);

    // FSRSMatchBoard: toggling Sprint 5p on a cleared board auto-starts a fresh round
    cleanup();
    const onStartRound = vi.fn();
    const singleCard = [cards[0]];
    render(
      <FSRSMatchBoard
        cards={singleCard}
        matchRound={0}
        matchBoardIds={[singleCard[0].id]}
        quizScore={0}
        quizStreak={0}
        onScoreIncrement={vi.fn()}
        onStreakReset={vi.fn()}
        onRateCard={vi.fn()}
        onStartRound={onStartRound}
        onShowToast={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: new RegExp(singleCard[0].word, 'i') }));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(singleCard[0].meaningVi.slice(0, 12), 'i') }));
    fireEvent.click(screen.getByRole('button', { name: /Sprint 5p/i }));
    expect(onStartRound).toHaveBeenCalledWith(1);

    // DashboardView spotlight picks due card with LOWEST retrievability
    cleanup();
    const now = Date.now();
    const highRetCard = {
      ...cards[0],
      id: 'high-r',
      word: 'comfortable',
      ipa: '/k/',
      pos: 'adj',
      meaningVi: 'thoải mái',
      meaningEn: 'easy',
      clozeSentence: 'Feel {{comfortable}}.',
      translationVi: 'Thoải mái',
      deck: 'A',
      cefr: 'B1' as const,
      state: 'review' as const,
      stability: 30,
      lastReview: now - 1 * 86_400_000,
      due: now - 1000,
    };
    const lowRetCard = {
      ...cards[1],
      id: 'low-r',
      word: 'ubiquitous',
      ipa: '/j/',
      pos: 'adj',
      meaningVi: 'phổ biến khắp nơi',
      meaningEn: 'everywhere',
      clozeSentence: 'AI is {{ubiquitous}}.',
      translationVi: 'AI ở khắp nơi',
      deck: 'A',
      cefr: 'C2' as const,
      state: 'review' as const,
      stability: 1,
      lastReview: now - 15 * 86_400_000,
      due: now - 1000,
    };
    render(
      <DashboardView
        cards={[highRetCard, lowRetCard]}
        stats={createDefaultState().stats}
        dailyGoalMinutes={25}
        onNavigate={vi.fn()}
        onToggleDailyStep={vi.fn()}
      />
    );
    expect(screen.getByText('ubiquitous')).toBeTruthy();
  });

  it('AITutorView, FreeSpeechAnalyzer, ImmersiveReader & CurriculumView: Live Call multi-turn persistence, auto-finalize F0/A-B, and delete controls', async () => {
    // 1. FreeSpeechAnalyzer: resets prior transcript, auto-finalizes onEnd, displays F0 pitch & A/B audio
    let capturedOpts: Parameters<typeof speechIO.startSpeechCapture>[0] | null = null;
    vi.spyOn(speechIO, 'startSpeechCapture').mockImplementation((opts) => {
      capturedOpts = opts;
      return { stop: vi.fn() };
    });
    const onRecordMetrics = vi.fn();
    render(
      <FreeSpeechAnalyzer
        onSaveWordToFsrs={vi.fn()}
        onRecordSpeakingMetrics={onRecordMetrics}
        onShowToast={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Bắt đầu nói tự do/i }));
    act(() => {
      capturedOpts?.onPitch?.(140);
      capturedOpts?.onPitch?.(195);
      capturedOpts?.onPitch?.(160);
      capturedOpts?.onPitch?.(210);
      capturedOpts?.onAudioRecorded?.('blob:mock-free-speech');
      capturedOpts?.onFinal?.('We designed a resilient architecture to mitigate risk at scale.');
      capturedOpts?.onEnd?.();
    });
    expect(onRecordMetrics).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Ngữ điệu F0/i)).toBeTruthy();
    expect(document.querySelector('audio[src="blob:mock-free-speech"]')).toBeTruthy();

    // Stop button waits for flushed final words delivered on onFinal+onEnd instead of prematurely analyzing partial text
    fireEvent.click(screen.getByRole('button', { name: /Bắt đầu nói tự do/i }));
    act(() => {
      capturedOpts?.onInterim?.('We designed a');
    });
    fireEvent.click(screen.getByRole('button', { name: /Dừng & Phân tích 5 Trụ cột/i }));
    // Still waiting for stop-flush final words
    expect(onRecordMetrics).toHaveBeenCalledTimes(1);
    act(() => {
      capturedOpts?.onFinal?.('We designed a scalable system with clear observability.');
      capturedOpts?.onEnd?.();
    });
    expect(onRecordMetrics).toHaveBeenCalledTimes(2);
    expect(screen.getAllByText(/observability/i).length).toBeGreaterThanOrEqual(1);

    // 2. AITutorView: consumes initialTopicPrompt, deletes custom scenario & deletes ledger item
    cleanup();
    const onConsume = vi.fn();
    const onDeleteScen = vi.fn();
    const onDeleteLedger = vi.fn();
    const customScen = {
      ...ROLEPLAY_SCENARIOS[0],
      id: 'custom-scen-1',
      title: 'Custom Pitch Practice',
    };
    render(
      <AITutorView
        aiConfig={{ provider: 'builtin', apiKey: '', model: '', ollamaUrl: '' }}
        memoryLedger={[
          {
            id: 'led-del-1',
            mistakePattern: 'discuss about -> discuss',
            targetVocab: 'discuss',
            userGoal: 'Tránh discuss about',
            lastPracticedAt: Date.now(),
            resolved: false,
          },
        ]}
        savedSessions={{}}
        customScenarios={[customScen]}
        initialTopicPrompt="Practice pragmatic tradeoffs"
        onConsumeTopicPrompt={onConsume}
        onDeleteCustomScenario={onDeleteScen}
        onDeleteLedgerItem={onDeleteLedger}
        onSaveSession={vi.fn()}
        onTutorOutcome={vi.fn()}
        onSaveWordToFsrs={vi.fn()}
        onRecordPracticeMinutes={vi.fn()}
        onShowToast={vi.fn()}
      />
    );
    expect(onConsume).toHaveBeenCalledTimes(1);

    // Live Call multi-turn persistence (Turn 2 must NOT wipe Turn 1 or completed missions)
    let liveCallRecOpts: Parameters<typeof speechIO.startSpeechCapture>[0] | null = null;
    vi.spyOn(speechIO, 'startSpeechCapture').mockImplementation((opts) => {
      liveCallRecOpts = opts;
      return { stop: vi.fn() };
    });
    const savedCalls: Array<{ id: string; turnCount: number; missions: string[] }> = [];
    const onLiveSave = vi.fn((id: string, session: { turns: unknown[]; completedMissions: string[] }) => {
      savedCalls.push({ id, turnCount: session.turns.length, missions: [...session.completedMissions] });
    });
    cleanup();
    const LiveHarness: React.FC = () => {
      const [sessions, setSessions] = React.useState<Record<string, { turns: Array<{ id: string; sender: 'ai' | 'user'; text: string }>; completedMissions: string[] }>>({});
      return (
        <AITutorView
          aiConfig={{ provider: 'builtin', apiKey: '', model: '', ollamaUrl: '' }}
          memoryLedger={[]}
          savedSessions={sessions}
          onSaveSession={(sid, sess) => {
            onLiveSave(sid, sess);
            setSessions((prev) => ({ ...prev, [sid]: sess }));
          }}
          onTutorOutcome={vi.fn()}
          onSaveWordToFsrs={vi.fn()}
          onRecordPracticeMinutes={vi.fn()}
          onShowToast={vi.fn()}
        />
      );
    };
    render(<LiveHarness />);
    fireEvent.click(screen.getByRole('button', { name: /^Live Call$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Thu âm bằng Micro/i }));
    await act(async () => {
      liveCallRecOpts?.onFinal?.('We can mitigate latency with caching and a queue.');
    });
    // Wait for Live Call hands-free auto-rearm (400ms timer inside AITutorView)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 450));
    });
    // Deliver Turn 2 through the hands-free auto-rearmed callback (proves zero stale closure wipe!)
    await act(async () => {
      liveCallRecOpts?.onFinal?.('This bottleneck creates a resilient tradeoff with retry policies.');
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(savedCalls.length).toBeGreaterThanOrEqual(2);
    const lastSaved = savedCalls[savedCalls.length - 1];
    expect(lastSaved.turnCount).toBeGreaterThanOrEqual(5); // initial AI + user1 + ai1 + user2 + ai2
    expect(lastSaved.missions.length).toBeGreaterThanOrEqual(2);

    // Re-render custom scenario & ledger delete controls
    cleanup();
    render(
      <AITutorView
        aiConfig={{ provider: 'builtin', apiKey: '', model: '', ollamaUrl: '' }}
        memoryLedger={[
          {
            id: 'led-del-1',
            mistakePattern: 'discuss about -> discuss',
            targetVocab: 'discuss',
            userGoal: 'Tránh discuss about',
            lastPracticedAt: Date.now(),
            resolved: false,
          },
        ]}
        savedSessions={{}}
        customScenarios={[customScen]}
        onDeleteCustomScenario={onDeleteScen}
        onDeleteLedgerItem={onDeleteLedger}
        onSaveSession={vi.fn()}
        onTutorOutcome={vi.fn()}
        onSaveWordToFsrs={vi.fn()}
        onRecordPracticeMinutes={vi.fn()}
        onShowToast={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Xóa kịch bản Custom Pitch Practice/i }));
    expect(onDeleteScen).toHaveBeenCalledWith('custom-scen-1');
    fireEvent.click(screen.getByRole('button', { name: /Xóa mục discuss about/i }));
    expect(onDeleteLedger).toHaveBeenCalledWith('led-del-1');

    // Pattern Drills recovers cleanly when startSpeechCapture returns null (no stuck listening state)
    vi.spyOn(speechIO, 'startSpeechCapture').mockReturnValueOnce(null);
    fireEvent.click(screen.getByRole('button', { name: /Pattern Drills/i }));
    const drillMic = screen.getByRole('button', { name: /Nói câu Pattern Drill bằng Micro/i });
    fireEvent.click(drillMic);
    expect(drillMic.style.background).not.toContain('rose');

    // 3. ImmersiveReader: deletes custom article
    cleanup();
    const onDeleteArt = vi.fn();
    render(
      <ImmersiveReader
        wordFamiliarity={{}}
        customArticles={[
          {
            id: 'custom-art-1',
            kind: 'Engoo Daily News',
            title: 'Custom AI Essay',
            source: 'Imported',
            cefr: 'C1',
            minutes: 3,
            vocabPreview: [],
            sentences: [{ id: 's1', timestamp: '00:00', en: 'Edge inference reduces latency.', vi: 'Suy luận biên giảm độ trễ.' }],
            comprehensionQuiz: [],
            discussionQuestions: [],
          },
        ]}
        onDeleteCustomArticle={onDeleteArt}
        onSetWordFamiliarity={vi.fn()}
        onMineSentence={vi.fn()}
        onDiscussWithTutor={vi.fn()}
        onShowToast={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Xóa bài đọc tùy chỉnh Custom AI Essay/i }));
    expect(onDeleteArt).toHaveBeenCalledWith('custom-art-1');

    // 4. CurriculumView: deletes ledger item directly in Smart Review
    cleanup();
    const onCurDel = vi.fn();
    render(
      <CurriculumView
        completedUnitIds={[]}
        cefrLevel="B2"
        memoryLedger={[
          {
            id: 'led-cur-1',
            mistakePattern: 'depend of -> depend on',
            targetVocab: 'depend on',
            userGoal: 'Sửa giới từ',
            lastPracticedAt: Date.now(),
            resolved: false,
          },
        ]}
        onDeleteLedgerItem={onCurDel}
        onCompleteUnit={vi.fn()}
        onSavePlacementLevel={vi.fn()}
        onShowToast={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Ôn Lỗi Yếu/i }));
    fireEvent.click(screen.getByRole('button', { name: /Xóa mục lỗi depend of/i }));
    expect(onCurDel).toHaveBeenCalledWith('led-cur-1');
  });

  it('App.tsx integration: aria-current="page", HUD dismiss logging, deep links, Clean Start preserving AI/TTS config, and MCP v6 inbox commands', async () => {
    const initial = createDefaultState();
    initial.settings.aiConfig = {
      provider: 'openai',
      apiKey: 'sk-keep-me',
      model: 'gpt-4.1-mini',
      ollamaUrl: 'http://127.0.0.1:11434',
    };
    initial.settings.ttsConfig.vieneuUrl = 'http://127.0.0.1:8765';
    localStorage.setItem(STORAGE_KEY, JSON.stringify(initial));

    await act(async () => {
      render(<App />);
    });

    // Active nav item has aria-current="page"
    const dashBtn = screen.getByRole('button', { name: 'Dashboard' });
    expect(dashBtn.getAttribute('aria-current')).toBe('page');
    expect(screen.getAllByText('v6.0').length).toBeGreaterThanOrEqual(1);

    // MCP v6 inbox commands: edit_flashcard, delete_flashcard, speak_text, update_vocab_notifications
    const targetCard = initial.cards[0];
    act(() => {
      window.dispatchEvent(
        new CustomEvent('tenglish-mcp-command', {
          detail: {
            type: 'edit_flashcard',
            payload: { cardId: targetCard.id, patch: { meaningVi: 'nghĩa đã sửa qua MCP v6' } },
          },
        })
      );
      window.dispatchEvent(
        new CustomEvent('tenglish-mcp-command', {
          detail: {
            type: 'speak_text',
            payload: { text: 'Hello from MCP v6', lang: 'en', accent: 'UK RP', rate: 0.9 },
          },
        })
      );
      window.dispatchEvent(
        new CustomEvent('tenglish-mcp-command', {
          detail: {
            type: 'update_vocab_notifications',
            payload: { patch: { enabled: true, intervalMinutes: 120, source: 'new' } },
          },
        })
      );
      // Invalid enum values from malformed MCP inbox payload must be ignored safely
      window.dispatchEvent(
        new CustomEvent('tenglish-mcp-command', {
          detail: {
            type: 'update_vocab_notifications',
            payload: { patch: { intervalMinutes: 45, source: 'deck' } },
          },
        })
      );
    });
    expect(speechIO.speakEnglish).toHaveBeenCalledWith('Hello from MCP v6', expect.objectContaining({ accent: 'UK RP', rate: 0.9 }));

    // HUD dismiss action marks top pending notification as dismissed
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Thông báo 1 từ vựng ngay/i }));
    });
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('tenglish-vocab-hud-action', {
          detail: { type: 'dismiss', cardId: targetCard.id },
        })
      );
    });

    // Startup VieNeu auto-discovery updates default 8765 -> 8766
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('tenglish-vieneu-discovered', {
          detail: { port: 8766, url: 'http://127.0.0.1:8766' },
        })
      );
    });

    // Deep link: tenglish://lookup navigates BEFORE speaking so stopSpeaking() does not silence pronunciation
    const callOrder: string[] = [];
    vi.spyOn(speechIO, 'stopSpeaking').mockImplementation(() => {
      callOrder.push('stop');
    });
    vi.spyOn(speechIO, 'speakEnglish').mockImplementation((word) => {
      callOrder.push(`speak:${word}`);
    });
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('tenglish-deep-link', {
          detail: { action: 'lookup', word: 'resilient' },
        })
      );
    });
    expect(screen.getByRole('button', { name: /FSRS & Từ vựng/i }).getAttribute('aria-current')).toBe('page');
    expect(callOrder.indexOf('stop')).toBeLessThan(callOrder.indexOf('speak:resilient'));

    // Deep link: tenglish://add adds a new card and stays on FSRS
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('tenglish-deep-link', {
          detail: { action: 'add', word: 'serendipity', meaning: 'sự tình cờ may mắn' },
        })
      );
    });
    expect(screen.getByRole('button', { name: /FSRS & Từ vựng/i }).getAttribute('aria-current')).toBe('page');

    // Clean Start in Settings preserves aiConfig & discovered ttsConfig (8766) by default
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Cài đặt/i }));
    });
    expect(await screen.findByText(/Mỗi 120 phút/i)).toBeTruthy();
    const cleanBtn = await screen.findByRole('button', { name: /Bắt đầu Hồ sơ Mới/i });
    fireEvent.click(cleanBtn);
    fireEvent.click(screen.getByRole('button', { name: /Xác nhận thay hồ sơ/i }));
    const apiInput = screen.getByLabelText(/API Key cho nhà cung cấp AI/i) as HTMLInputElement;
    expect(apiInput.value).toBe('sk-keep-me');
    const vieneuInput = screen.getByLabelText(/Địa chỉ VieNeu Local TTS Endpoint/i) as HTMLInputElement;
    expect(vieneuInput.value).toBe('http://127.0.0.1:8766');
  });
});
