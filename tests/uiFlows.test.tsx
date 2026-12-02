// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import * as speechIO from '../src/core/phonetics/speechIO';
import * as idbStore from '../src/core/storage/indexedDbStore';
import { createDefaultState, DEFAULT_TTS_CONFIG, STORAGE_KEY, type TEnglishState } from '../src/core/storage/db';
import { FloatingMiniDock } from '../src/components/common/FloatingMiniDock';
import { AITutorView } from '../src/components/modules/AITutorView';
import { ShadowingStudio } from '../src/components/modules/ShadowingStudio';
import { SettingsView } from '../src/components/layout/SettingsView';
import { FSRSDeckView } from '../src/components/modules/FSRSDeckView';
import { App } from '../src/App';
import { CurriculumView } from '../src/components/modules/CurriculumView';
import { WritingStudioView } from '../src/components/modules/WritingStudioView';

describe('T-English UI Component & State Persistence Flows', () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('keeps Placement Test submit button disabled until all 12 questions are answered', () => {
    const onSavePlacementLevel = vi.fn();
    render(
      <CurriculumView
        completedUnitIds={[]}
        cefrLevel="B2"
        onCompleteUnit={vi.fn()}
        onSavePlacementLevel={onSavePlacementLevel}
        onShowToast={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra Xếp lớp/i }));
    const submitBtn = screen.getByRole('button', { name: /Nộp bài & Xếp hạng CEFR/i }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    expect(onSavePlacementLevel).not.toHaveBeenCalled();
  });

  it('applies In-Line Diff case-insensitively and removes resolved diffs immediately', async () => {
    const onSavePhraseToFsrs = vi.fn();
    render(
      <WritingStudioView
        onRecordWritingMinutes={vi.fn()}
        onSavePhraseToFsrs={onSavePhraseToFsrs}
        onShowToast={vi.fn()}
      />
    );

    const editor = screen.getByLabelText(/Soạn thảo bài viết IELTS/i) as HTMLTextAreaElement;
    fireEvent.change(editor, {
      target: {
        value: 'First of all, i am agree with the policy. Furthermore, we should study more carefully.',
      },
    });

    fireEvent.click(screen.getByRole('button', { name: /Chấm điểm IELTS & Diff/i }));
    await screen.findByText(/Kết quả Cambridge Write & Improve/i);
    expect(screen.getByText('i am agree')).toBeTruthy();

    const applyButtons = screen.getAllByRole('button', { name: /Áp dụng & Lưu/i });
    fireEvent.click(applyButtons[0]);

    expect(editor.value.toLowerCase()).not.toContain('i am agree');
    expect(screen.queryByText('i am agree')).toBeNull();
    expect(onSavePhraseToFsrs).toHaveBeenCalledTimes(1);
  });

  it('opens FSRS Add Card form when clicking TopHeader quick add button and persists Writing drafts across tab switches', async () => {
    render(<App />);

    // Navigate to Writing Studio and edit essay draft
    const navButtons = screen.getAllByRole('button', { name: /Writing Studio/i });
    fireEvent.click(navButtons[0]);

    const editor = (await screen.findByLabelText(/Soạn thảo bài viết IELTS/i)) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: 'Persistent draft test content for IELTS essay.' } });

    // Switch back to Dashboard and return to Writing Studio
    fireEvent.click(screen.getAllByRole('button', { name: /^Dashboard$/i })[0]);
    fireEvent.click(screen.getAllByRole('button', { name: /Writing Studio/i })[0]);

    const restoredEditor = (await screen.findByLabelText(/Soạn thảo bài viết IELTS/i)) as HTMLTextAreaElement;
    expect(restoredEditor.value).toBe('Persistent draft test content for IELTS essay.');

    // Click TopHeader "+ Thêm thẻ" and confirm FSRS deck form opens automatically
    const quickAddBtn = screen.getByRole('button', { name: /Thêm thẻ/i });
    fireEvent.click(quickAddBtn);

    const newWordInput = await screen.findByPlaceholderText(/Từ vựng \(VD: ephemeral\)/i);
    expect(newWordInput).toBeTruthy();
  });

  it('triggers interactive Vocabulary Notification Popup from TopHeader bell and records FSRS review', async () => {
    render(<App />);

    const bellBtn = screen.getByRole('button', { name: /Thông báo học từ vựng ngay/i });
    fireEvent.click(bellBtn);

    const dialog = await screen.findByRole('dialog', { name: /Thông báo học từ vựng:/i });
    expect(dialog).toBeTruthy();

    // Switch to Flashcard mode, reveal meaning, and mark Remembered
    fireEvent.click(screen.getByRole('button', { name: /Đổi Flash/i }));
    fireEvent.click(screen.getByRole('button', { name: /Lật xem nghĩa/i }));
    fireEvent.click(screen.getByRole('button', { name: /Đã nhớ/i }));

    expect(screen.queryByRole('dialog', { name: /Thông báo học từ vựng:/i })).toBeNull();
  });
});

describe('Storage hydration and notification scheduling regressions', () => {
  afterEach(() => { cleanup(); window.localStorage.clear(); vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it.each([true, false])('blocks autosave and unload until IDB hydration; newer IDB=%s', async (idbNewer) => {
    vi.useFakeTimers();
    const local = { ...createDefaultState(), updatedAt: idbNewer ? 100 : 300 };
    const durable = { ...createDefaultState(), updatedAt: 200, cards: local.cards.slice(0, 1), writingDrafts: { proof: 'newer durable draft' } };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(local));
    let finish!: (state: TEnglishState) => void;
    vi.spyOn(idbStore, 'loadStateFromIdb').mockImplementation(() => new Promise((resolve) => { finish = resolve as typeof finish; }));
    const persist = vi.spyOn(idbStore, 'saveStateToIdb').mockResolvedValue(true);
    render(<App />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    window.dispatchEvent(new Event('beforeunload'));
    expect(persist).not.toHaveBeenCalled();
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!).updatedAt).toBe(local.updatedAt);
    await act(async () => { finish(durable); });
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!) as TEnglishState;
    expect(saved.updatedAt).toBe(idbNewer ? 200 : 300);
    expect(saved.cards).toHaveLength(idbNewer ? 1 : local.cards.length);
    expect(saved.writingDrafts).toEqual(idbNewer ? durable.writingDrafts : {});
    expect(persist).toHaveBeenCalledWith(saved);
  });

  it('assigns legacy snapshots one timestamp after hydration and keeps it stable during idle flush', async () => {
    vi.useFakeTimers();
    vi.spyOn(idbStore, 'loadStateFromIdb').mockResolvedValue(null);
    const persist = vi.spyOn(idbStore, 'saveStateToIdb').mockResolvedValue(true);
    await act(async () => { render(<App />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    const first = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!).updatedAt;
    expect(first).toBeGreaterThan(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    window.dispatchEvent(new Event('beforeunload'));
    expect(persist.mock.calls[1][0]).toMatchObject({ updatedAt: first });
  });

  it('preserves edits made while IndexedDB is still loading', async () => {
    vi.useFakeTimers();
    let finish!: (state: TEnglishState) => void;
    vi.spyOn(idbStore, 'loadStateFromIdb').mockImplementation(() => new Promise((resolve) => { finish = resolve as typeof finish; }));
    vi.spyOn(idbStore, 'saveStateToIdb').mockResolvedValue(true);
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Thông báo học từ vựng ngay/i }));
    await act(async () => { finish({ ...createDefaultState(), updatedAt: 100 }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!) as TEnglishState;
    expect(saved.updatedAt).toBeGreaterThan(100);
    expect(saved.notificationHistory).toHaveLength(1);
  });

  it('restores the last notification time and snoozes exactly the same card for 10 minutes at a 5-minute interval', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 2, 12));
    const state = createDefaultState();
    state.updatedAt = Date.now() - 60_000;
    state.settings.vocabNotifications = { ...state.settings.vocabNotifications, intervalMinutes: 5, quietStartHour: 0, quietEndHour: 0, useNativeHud: false };
    const card = state.cards[0];
    state.notificationHistory = [{ id: 'prior', cardId: card.id, word: card.word, ipa: card.ipa, meaningVi: card.meaningVi, notifiedAt: Date.now() - 5 * 60_000, outcome: 'pending' }];
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    vi.spyOn(idbStore, 'loadStateFromIdb').mockResolvedValue(null);
    vi.spyOn(idbStore, 'saveStateToIdb').mockResolvedValue(true);
    await act(async () => { render(<App />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    const first = screen.getByRole('dialog').getAttribute('aria-label');
    fireEvent.click(screen.getByRole('button', { name: 'Nhắc lại sau 10 phút' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(599_999); });
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe(first);
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!).notificationHistory).toHaveLength(2);
  });

  it('dispatches native HUD snooze and passes quiz concealment through the bridge', async () => {
    const native = vi.spyOn(speechIO, 'showNativeVocabNotification').mockReturnValue(true);
    await act(async () => { render(<App />); });
    fireEvent.click(screen.getByRole('button', { name: /Thông báo học từ vựng ngay/i }));
    const payload = native.mock.calls[0][0];
    expect(payload.hideMeaning).toBe(true);
    act(() => window.dispatchEvent(new CustomEvent('tenglish-vocab-hud-action', { detail: { type: 'snooze', cardId: payload.cardId } })));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Sẽ nhắc lại từ vựng sau 10 phút')).toBeTruthy();
  });

  it('exposes quiet hours and daily cap controls in the vocabulary notification tab', () => {
    const state = createDefaultState();
    const update = vi.fn();
    render(<FSRSDeckView cards={state.cards} desiredRetention={0.9} vocabNotifications={state.settings.vocabNotifications}
      onUpdateVocabNotifications={update} onRateCard={vi.fn()} onAddCard={vi.fn()} onBatchDelete={vi.fn()}
      onBatchMoveDeck={vi.fn()} onLaunchTutorWithWords={vi.fn()} onShowToast={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Thông báo từ vựng$/ }));
    fireEvent.change(screen.getByLabelText('Giờ bắt đầu im lặng'), { target: { value: '21' } });
    fireEvent.change(screen.getByLabelText('Giờ kết thúc im lặng'), { target: { value: '8' } });
    fireEvent.change(screen.getByLabelText('Giới hạn thông báo mỗi ngày'), { target: { value: '12' } });
    expect(update.mock.calls).toEqual([[{ quietStartHour: 21 }], [{ quietEndHour: 8 }], [{ dailyCap: 12 }]]);
    fireEvent.change(screen.getByLabelText('Giờ bắt đầu im lặng'), { target: { value: '99' } });
    expect(update).toHaveBeenLastCalledWith({ quietStartHour: 23 });
  });
});

describe('Audio lifecycle regressions', () => {
  afterEach(() => { cleanup(); speechIO.stopSpeaking(); speechIO.clearSpeechCache(); speechIO.configureSpeechEngine(DEFAULT_TTS_CONFIG); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('continues the current loop sentence across card updates and clears the pending next timeout', () => {
    vi.useFakeTimers();
    const speak = vi.spyOn(speechIO, 'speakBilingual').mockImplementation(() => {});
    const stop = vi.spyOn(speechIO, 'stopSpeaking').mockImplementation(() => {});
    const cards = createDefaultState().cards;
    const props = { onAddStudyMinutes: vi.fn(), onShowToast: vi.fn() };
    const view = render(<FloatingMiniDock cards={cards} {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /Audio Loop/ }));
    view.rerender(<FloatingMiniDock cards={cards.map((c) => ({ ...c, reps: c.reps + 1 }))} {...props} />);
    expect(speak).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
    act(() => speak.mock.calls[0][2]?.onEnd?.());
    expect(vi.getTimerCount()).toBe(1);
    fireEvent.click(screen.getByTitle('Nghe lặp thụ động từ vựng FSRS'));
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(1000));
    expect(speak).toHaveBeenCalledTimes(1);
  });

  it('uses updated cards for the next sentence without restarting the current one', () => {
    vi.useFakeTimers();
    const speak = vi.spyOn(speechIO, 'speakBilingual').mockImplementation(() => {});
    vi.spyOn(speechIO, 'stopSpeaking').mockImplementation(() => {});
    const cards = createDefaultState().cards;
    const props = { onAddStudyMinutes: vi.fn(), onShowToast: vi.fn() };
    const view = render(<FloatingMiniDock cards={cards} {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /Audio Loop/ }));
    view.rerender(<FloatingMiniDock cards={[cards[0], { ...cards[1], word: 'updated-word' }]} {...props} />);
    act(() => speak.mock.calls[0][2]?.onEnd?.());
    act(() => vi.advanceTimersByTime(900));
    expect(speak.mock.calls[1][0]).toContain('updated-word');
  });

  it('stops Roleplay recognition on a second mic click and on unmount', () => {
    const stop = vi.fn();
    const capture = vi.spyOn(speechIO, 'startSpeechCapture').mockReturnValue({ stop });
    const state = createDefaultState();
    const view = render(<AITutorView aiConfig={state.settings.aiConfig} memoryLedger={[]} savedSessions={{}}
      onSaveSession={vi.fn()} onTutorOutcome={vi.fn()} onSaveWordToFsrs={vi.fn()} onRecordPracticeMinutes={vi.fn()} onShowToast={vi.fn()} />);
    const mic = screen.getByRole('button', { name: 'Thu âm bằng Micro' });
    fireEvent.click(mic);
    expect(mic.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(mic);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(mic.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(mic);
    expect(capture).toHaveBeenCalledTimes(2);
    view.unmount();
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it.each(['audio/mp4', 'audio/webm;codecs=opus', ''])('negotiates recorder MIME %s, saves A/B without recognition and cleans up', async (supported) => {
    const stopTrack = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: stopTrack }] }) } });
    const revoke = vi.fn();
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: vi.fn().mockReturnValue('blob:recording'), revokeObjectURL: revoke }));
    const instances: Recorder[] = [];
    class Recorder {
      static isTypeSupported = vi.fn((type: string) => type === supported);
      state = 'inactive'; mimeType: string; onstop: (() => void) | null = null;
      ondataavailable: ((ev: { data: Blob }) => void) | null = null;
      constructor(_stream: unknown, options?: MediaRecorderOptions) { this.mimeType = options?.mimeType ?? 'audio/default'; instances.push(this); }
      start() { this.state = 'recording'; }
      stop = vi.fn(() => { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['voice'], { type: this.mimeType }) }); this.onstop?.(); });
    }
    vi.stubGlobal('MediaRecorder', Recorder);
    const view = render(<ShadowingStudio onRecordScore={vi.fn()} onShowToast={vi.fn()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Thu âm Shadowing' })); });
    expect(instances[0].mimeType).toBe(supported || 'audio/default');
    fireEvent.click(screen.getByRole('button', { name: 'Dừng & Chấm IPA' }));
    expect(screen.getByRole('status').textContent).toContain('Đã lưu bản ghi Voice Mirror A/B');
    expect(screen.getByText(/WebView chưa hỗ trợ Web Speech Recognition/)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Thu âm Shadowing' })); });
    view.unmount();
    expect(instances[1].stop).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith('blob:recording');
    expect(stopTrack).toHaveBeenCalledTimes(2);
    delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
  });

  it.each([
    { ignored: 'speed', rate: 0.2, expected: 0.55, bridge: false, asyncJob: false },
    { ignored: 'speed, seed', rate: 2, expected: 1.75, bridge: true, asyncJob: false },
    { ignored: '', rate: 1.4, expected: 1, bridge: false, asyncJob: false },
    { ignored: '', rate: 0.6, expected: 0.8, bridge: false, asyncJob: true },
  ])('applies server speed once and Direct ignored-speed fallback ($rate, bridge=$bridge, HA=$asyncJob)', async ({ ignored, rate, expected, bridge, asyncJob }) => {
    const audio: { playbackRate: number; pause: () => void }[] = [];
    vi.stubGlobal('Audio', class {
      playbackRate = 1; pause = vi.fn(); play = vi.fn().mockResolvedValue(undefined);
      constructor() { audio.push(this); }
    });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:tts');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const wav = speechIO.pcm16ToWavBytes(new Uint8Array([0, 1, 2, 3]).buffer);
    const response = { ok: true, status: 200, headers: { get: (key: string) => key.toLowerCase() === 'x-vieneu-ignored' ? ignored : 'audio/wav' }, arrayBuffer: async () => wav.buffer };
    const fetchMock = vi.fn();
    if (asyncJob) {
      fetchMock.mockResolvedValueOnce({ ...response, status: 202, headers: { get: () => 'application/json' }, arrayBuffer: async () => new TextEncoder().encode('{"id":"job"}').buffer })
        .mockResolvedValueOnce({ ...response, headers: { get: () => 'application/json' }, arrayBuffer: async () => new TextEncoder().encode('{"state":"completed"}').buffer });
    }
    fetchMock.mockResolvedValue(response);
    vi.stubGlobal('fetch', fetchMock);
    const postMessage = vi.fn((msg: { requestId: string }) => {
      window.dispatchEvent(new CustomEvent('tenglish-vieneu-response', { detail: {
        requestId: msg.requestId, ok: true, status: 200, contentType: 'audio/wav', vieneuIgnored: ignored,
        bodyBase64: btoa(String.fromCharCode(...wav)),
      } }));
    });
    if (bridge) vi.stubGlobal('webkit', { messageHandlers: { tenglish: { postMessage } } });
    speechIO.configureSpeechEngine({ ...DEFAULT_TTS_CONFIG, engine: 'hybrid', vieneuUrl: `http://127.0.0.1:${asyncJob ? 8765 : 8766}` });
    await act(async () => { speechIO.speakVietnamese('Một câu kiểm tra tốc độ', { rate }); });
    expect(audio[0].playbackRate).toBeCloseTo(expected);
    await act(async () => { speechIO.speakVietnamese('Một câu kiểm tra tốc độ', { rate }); });
    expect(audio[1].playbackRate).toBeCloseTo(expected);
    expect(bridge ? postMessage : fetchMock).toHaveBeenCalledTimes(asyncJob ? 3 : 1);
  });

  it('polls Direct readiness and automatically loads the server list of 108 voices', async () => {
    vi.useFakeTimers();
    vi.spyOn(speechIO, 'hasNativeMacBridge').mockReturnValue(true);
    vi.spyOn(speechIO, 'startLocalVieneuDaemon').mockResolvedValue({ ok: true, running: true, message: 'Starting' });
    const voices = Array.from({ length: 108 }, (_, i) => ({ id: `voice-${i}`, name: `Giọng ${i}` }));
    const json = (data: unknown, ok = true) => ({ ok, status: ok ? 200 : 503, headers: { get: () => 'application/json' }, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(data)).buffer });
    const fetchMock = vi.fn().mockResolvedValueOnce(json({}, false)).mockResolvedValueOnce(json({ status: 'ok' })).mockResolvedValueOnce(json({ voices }));
    vi.stubGlobal('fetch', fetchMock);
    const state = createDefaultState();
    const update = vi.fn();
    render(<SettingsView settings={state.settings} cards={state.cards} onUpdateSettings={update} onShowToast={vi.fn()} onResetAll={vi.fn()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bật VieNeu Direct 8766' })); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual(['http://127.0.0.1:8766/health', 'http://127.0.0.1:8766/health', 'http://127.0.0.1:8766/v1/voices']);
    expect(screen.getAllByText(/Đã nạp 108 giọng/).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Bật VieNeu Direct 8766' })).toBeTruthy();
  });

  it('renders compact radar labels and four balanced Hero actions', async () => {
    await act(async () => { render(<App />); });
    const radar = screen.getByLabelText('Biểu đồ Radar 6 kỹ năng');
    expect([radar.getAttribute('width'), radar.getAttribute('height')]).toEqual(['138', '134']);
    const section = radar.closest('section')!;
    for (const name of ['Từ vựng', 'Nói AI', 'Âm IPA', 'Đọc', 'Viết', 'Nghe']) {
      const label = within(section).getByText(name);
      expect(label.style.textOverflow).toBe('');
    }
    expect(document.querySelectorAll('.hero-actions > button')).toHaveLength(4);
  });
});
