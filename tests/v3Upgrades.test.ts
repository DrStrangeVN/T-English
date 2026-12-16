import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildVocabQuizChoices,
  countNotificationsToday,
  isWithinQuietHours,
  pickNextNotificationCard,
} from '../src/core/fsrs/vocabNotifier';
import {
  checkVieneuHealth,
  clearSpeechCache,
  configureSpeechEngine,
  repairStreamingWavHeader,
  shouldRouteToVieneu,
  synthesizeVieneuAudio,
} from '../src/core/phonetics/speechIO';
import { wordToIpa } from '../src/core/phonetics/ipaScorer';
import { lookupCoreLexicon } from '../src/data/coreLexicon';
import {
  computeRealStreakDays,
  createCleanStartState,
  createDefaultState,
  DEFAULT_TTS_CONFIG,
  DEFAULT_VOCAB_NOTIFICATION_CONFIG,
  getTodayIsoDate,
  hydrateState,
  type VocabNotificationLogItem,
} from '../src/core/storage/db';
import { INITIAL_FSRS_CARDS } from '../src/data/dictionaries';
import { LUDWIG_CORPUS } from '../src/data/ludwigCorpus';
import { WRITING_PROMPTS } from '../src/data/writingPrompts';

describe('T-English v3.0 Upgrades: Vocab Notifier, Dual-Voice VieNeu 48kHz, Core Lexicon & Persistence', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearSpeechCache();
    configureSpeechEngine(DEFAULT_TTS_CONFIG);
  });

  it('evaluates overnight and daytime quiet hours accurately', () => {
    const overnight = { ...DEFAULT_VOCAB_NOTIFICATION_CONFIG, quietStartHour: 22, quietEndHour: 7 };
    expect(isWithinQuietHours(overnight, new Date(2026, 4, 10, 23, 30).getTime())).toBe(true);
    expect(isWithinQuietHours(overnight, new Date(2026, 4, 10, 6, 15).getTime())).toBe(true);
    expect(isWithinQuietHours(overnight, new Date(2026, 4, 10, 14, 0).getTime())).toBe(false);

    const daytime = { ...DEFAULT_VOCAB_NOTIFICATION_CONFIG, quietStartHour: 12, quietEndHour: 14 };
    expect(isWithinQuietHours(daytime, new Date(2026, 4, 10, 13, 0).getTime())).toBe(true);
    expect(isWithinQuietHours(daytime, new Date(2026, 4, 10, 15, 0).getTime())).toBe(false);

    const disabled = { ...DEFAULT_VOCAB_NOTIFICATION_CONFIG, quietStartHour: 0, quietEndHour: 0 };
    expect(isWithinQuietHours(disabled, new Date(2026, 4, 10, 0, 30).getTime())).toBe(false);
  });

  it('picks highest-priority vocabulary cards and avoids immediate repeats', () => {
    const now = Date.now();
    const first = pickNextNotificationCard(INITIAL_FSRS_CARDS, DEFAULT_VOCAB_NOTIFICATION_CONFIG, [], now);
    expect(first).not.toBeNull();

    const history: VocabNotificationLogItem[] = [
      {
        id: 'log-1',
        cardId: first!.id,
        word: first!.word,
        ipa: first!.ipa,
        meaningVi: first!.meaningVi,
        notifiedAt: now - 60_000,
        outcome: 'remembered',
      },
    ];
    expect(countNotificationsToday(history, now)).toBe(1);

    const second = pickNextNotificationCard(INITIAL_FSRS_CARDS, DEFAULT_VOCAB_NOTIFICATION_CONFIG, history, now);
    expect(second).not.toBeNull();
    expect(second!.id).not.toBe(first!.id);

    const deckSpecific = pickNextNotificationCard(
      INITIAL_FSRS_CARDS,
      { ...DEFAULT_VOCAB_NOTIFICATION_CONFIG, source: 'all', deckFilter: 'Daily Conversation (A1–A2)' },
      [],
      now
    );
    expect(deckSpecific?.deck).toBe('Daily Conversation (A1–A2)');
  });

  it('builds deterministic 4-choice micro-quiz options with exactly one correct answer', () => {
    const target = INITIAL_FSRS_CARDS[0];
    const choicesA = buildVocabQuizChoices(target, INITIAL_FSRS_CARDS);
    const choicesB = buildVocabQuizChoices(target, INITIAL_FSRS_CARDS);

    expect(choicesA).toHaveLength(4);
    expect(choicesA.filter((c) => c.isCorrect)).toHaveLength(1);
    expect(choicesA.find((c) => c.isCorrect)?.meaningVi).toBe(target.meaningVi);
    expect(new Set(choicesA.map((c) => c.meaningVi.toLowerCase())).size).toBe(4);
    expect(choicesA.map((c) => c.cardId)).toEqual(choicesB.map((c) => c.cardId));
  });

  it('repairs streaming RIFF WAV headers with 0xFFFFFFFF size fields for Safari/WKWebView', () => {
    const raw = new ArrayBuffer(44 + 16);
    const bytes = new Uint8Array(raw);
    bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    bytes.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
    const view = new DataView(raw);
    view.setUint32(4, 0xffffffff, true);
    view.setUint32(40, 0xffffffff, true);

    const repaired = repairStreamingWavHeader(raw);
    const repairedView = new DataView(repaired);
    expect(repairedView.getUint32(4, true)).toBe(44 + 16 - 8);
    expect(repairedView.getUint32(40, true)).toBe(16);
  });

  it('handles VieNeu Async HA Coordinator 202 -> /jobs/{id} -> /jobs/{id}/audio protocol with X-Task-Id', async () => {
    const validWav = new Uint8Array(48);
    validWav.set([0x52, 0x49, 0x46, 0x46], 0);
    validWav.set([0x57, 0x41, 0x56, 0x45], 8);
    const wavView = new DataView(validWav.buffer);
    wavView.setUint32(4, 40, true);
    wavView.setUint32(40, 4, true);

    const fetchMock = vi
      .fn()
      // 1. POST /v1/audio/speech -> 202 Accepted job descriptor
      .mockResolvedValueOnce({
        ok: true,
        status: 202,
        headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
        arrayBuffer: async () => new TextEncoder().encode(JSON.stringify({ id: 'job-xyz', state: 'queued' })).buffer,
      })
      // 2. GET /jobs/job-xyz -> completed
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
        arrayBuffer: async () => new TextEncoder().encode(JSON.stringify({ id: 'job-xyz', state: 'completed' })).buffer,
      })
      // 3. GET /jobs/job-xyz/audio -> 48kHz WAV binary
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (k: string) => {
            if (k.toLowerCase() === 'content-type') return 'audio/wav';
            if (k.toLowerCase() === 'x-sample-rate') return '48000';
            return null;
          },
        },
        arrayBuffer: async () => validWav.buffer,
      });

    vi.stubGlobal('fetch', fetchMock);

    const blob = await synthesizeVieneuAudio(
      'Xin chào từ vựng mới',
      {
        ...DEFAULT_TTS_CONFIG,
        engine: 'hybrid',
        vieneuUrl: 'http://127.0.0.1:8765',
        voiceId: 'binh-nam-bac',
        useVieneuForVietnamese: true,
      },
      1.0
    );

    expect(blob).not.toBeNull();
    expect(blob?.type).toBe('audio/wav');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const firstHeaders = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(firstHeaders['X-Task-Id']).toMatch(/^teng-/);
    expect(firstHeaders['X-VieNeu-Worker']).toBe('auto');
    expect(String(fetchMock.mock.calls[1][0])).toBe('http://127.0.0.1:8765/jobs/job-xyz');
    expect(String(fetchMock.mock.calls[2][0])).toBe('http://127.0.0.1:8765/jobs/job-xyz/audio');
  });

  it('never wraps a JSON error body into fake WAV audio and detects 0-worker Coordinator health', async () => {
    const healthMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      arrayBuffer: async () =>
        new TextEncoder().encode(
          JSON.stringify({
            coordinator: 'vieneu-ha',
            workers: { w1: { ready: false }, w2: { ready: false } },
          })
        ).buffer,
    });
    vi.stubGlobal('fetch', healthMock);

    const health = await checkVieneuHealth('http://127.0.0.1:8765');
    expect(health.ok).toBe(false);
    expect(health.mode).toBe('coordinator');
    expect(health.message).toContain('8766');

    const badJobMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 202,
      headers: { get: () => 'application/json' },
      arrayBuffer: async () => new TextEncoder().encode(JSON.stringify({ id: 'j-fail', state: 'failed' })).buffer,
    });
    vi.stubGlobal('fetch', badJobMock);

    const failedBlob = await synthesizeVieneuAudio('Lỗi worker', {
      ...DEFAULT_TTS_CONFIG,
      engine: 'hybrid',
      vieneuUrl: 'http://127.0.0.1:8765',
    });
    expect(failedBlob).toBeNull();
  });

  it('routes English to System voices and Vietnamese to VieNeu in Hybrid dual-voice mode', () => {
    configureSpeechEngine({
      ...DEFAULT_TTS_CONFIG,
      engine: 'hybrid',
      vieneuUrl: 'http://127.0.0.1:8766',
      useVieneuForVietnamese: true,
      useVieneuForEnglish: false,
    });

    expect(shouldRouteToVieneu('en-US')).toBe(false);
    expect(shouldRouteToVieneu('en-GB')).toBe(false);
    expect(shouldRouteToVieneu('vi-VN')).toBe(true);

    configureSpeechEngine({
      ...DEFAULT_TTS_CONFIG,
      engine: 'vieneu',
      vieneuUrl: 'http://127.0.0.1:8766',
      useVieneuForVietnamese: true,
      useVieneuForEnglish: true,
    });
    expect(shouldRouteToVieneu('en-US')).toBe(true);
    expect(shouldRouteToVieneu('vi-VN')).toBe(true);
  });

  it('computes dynamic streaks and creates a true zeroed Clean Start state', () => {
    const now = new Date(2026, 4, 20, 12, 0).getTime();
    const d0 = getTodayIsoDate(now);
    const d1 = getTodayIsoDate(now - 86_400_000);
    const d2 = getTodayIsoDate(now - 2 * 86_400_000);
    const d4 = getTodayIsoDate(now - 4 * 86_400_000);

    expect(computeRealStreakDays({ [d0]: 2, [d1]: 1, [d2]: 3, [d4]: 5 }, now)).toBe(3);
    expect(computeRealStreakDays({ [d1]: 1, [d2]: 2 }, now)).toBe(2);
    expect(computeRealStreakDays({ [d4]: 3 }, now)).toBe(0);

    const clean = createCleanStartState();
    expect(clean.stats.immersionMinutes).toBe(0);
    expect(clean.stats.streakDays).toBe(0);
    expect(clean.stats.dailyMinutesDone).toBe(0);
    expect(clean.stats.xpTotal).toBe(0);

    // Hydrating legacy v2 state with <35 cards automatically merges new v3 cards without losing user progress
    const legacy = createDefaultState();
    legacy.cards = legacy.cards.slice(0, 10);
    const hydrated = hydrateState(legacy);
    expect(hydrated.cards.length).toBeGreaterThanOrEqual(54);
    expect(hydrated.settings.vocabNotifications.enabled).toBe(true);
  });

  it('resolves irregular English IPA words via Core Lexicon and provides Task 1 charts & expanded collocations', () => {
    expect(wordToIpa('island')).toBe('ˈaɪ.lənd');
    expect(wordToIpa('queue')).toBe('kjuː');
    expect(wordToIpa('chaos')).toBe('ˈkeɪ.ɑːs');
    expect(wordToIpa('subtle')).toBe('ˈsʌt.əl');
    expect(wordToIpa('receipt')).toBe('rɪˈsiːt');
    expect(lookupCoreLexicon('islands')?.ipa).toBe('/ˈaɪ.lənd/');

    expect(LUDWIG_CORPUS.length).toBeGreaterThanOrEqual(20);
    const task1WithCharts = WRITING_PROMPTS.filter((p) => p.category === 'IELTS Task 1' && p.chart);
    expect(task1WithCharts.length).toBeGreaterThanOrEqual(2);
  });
});

describe('Snapshot ordering and persistent IndexedDB connection', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('preserves explicit card deletions in timestamped snapshots and migrates legacy timestamps', () => {
    const state = createDefaultState();
    expect(hydrateState({ ...state, updatedAt: 200, cards: [] }).cards).toEqual([]);
    expect(hydrateState({ ...state, updatedAt: 200, cards: state.cards.slice(0, 1) }).cards).toHaveLength(1);
    expect(hydrateState({ ...state, updatedAt: undefined }).updatedAt).toBe(0);
    expect(hydrateState({ ...state, updatedAt: NaN }).updatedAt).toBe(0);
  });

  it('shares concurrent opens, keeps the database open, handles abort and reopens on version changes', async () => {
    const { loadStateFromIdb, saveStateToIdb } = await import('../src/core/storage/indexedDbStore');
    let record: unknown = { updatedAt: 42 };
    let abort = false;
    const close = vi.fn();
    const db = {
      close, onversionchange: () => {}, onclose: () => {},
      transaction: vi.fn(() => {
        const tx = {
          oncomplete: () => {}, onerror: () => {}, onabort: () => {},
          objectStore: () => ({
            get: () => {
              const req = { result: record, onsuccess: () => {}, onerror: () => {} };
              queueMicrotask(() => {
                req.onsuccess();
                queueMicrotask(() => tx.oncomplete());
              });
              return req;
            },
            put: (value: unknown) => {
              record = value;
              queueMicrotask(() => abort ? tx.onabort() : tx.oncomplete());
            },
          }),
        };
        return tx;
      }),
    };
    const open = vi.fn(() => {
      const req = { result: db, onsuccess: () => {}, onerror: () => {} };
      queueMicrotask(() => req.onsuccess());
      return req;
    });
    vi.stubGlobal('indexedDB', { open });
    expect(await Promise.all([loadStateFromIdb(), loadStateFromIdb()])).toEqual([{ updatedAt: 42 }, { updatedAt: 42 }]);
    expect(await saveStateToIdb({ updatedAt: 99 })).toBe(true);
    expect(await loadStateFromIdb()).toEqual({ updatedAt: 99 });
    await saveStateToIdb({ updatedAt: 55 });
    expect(await loadStateFromIdb()).toEqual({ updatedAt: 99 });
    expect(open).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    abort = true;
    expect(await saveStateToIdb({ updatedAt: 100 })).toBe(false);
    db.onversionchange();
    expect(close).toHaveBeenCalledOnce();
    await loadStateFromIdb();
    expect(open).toHaveBeenCalledTimes(2);
    db.onclose();
  });
});

describe('Direct health readiness polling', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('polls every 800ms until ready and stops at 15 seconds', async () => {
    const { waitForVieneuHealth } = await import('../src/core/phonetics/speechIO');
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 503, headers: { get: () => 'text/plain' }, arrayBuffer: async () => new ArrayBuffer(0) });
    vi.stubGlobal('fetch', fetchMock);
    const pending = waitForVieneuHealth('http://127.0.0.1:8766');
    await vi.advanceTimersByTimeAsync(799);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValue({ ok: true, status: 200, headers: { get: () => 'application/json' }, arrayBuffer: async () => new TextEncoder().encode('{"status":"ok"}').buffer });
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockResolvedValue({ ok: false, status: 503, headers: { get: () => 'text/plain' }, arrayBuffer: async () => new ArrayBuffer(0) });
    fetchMock.mockClear();
    const timeout = waitForVieneuHealth('http://127.0.0.1:8766');
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await timeout).message).toContain('15 giây');
    expect(fetchMock).toHaveBeenCalledTimes(19);
  });

  it('cancels polling when the settings screen closes', async () => {
    const { waitForVieneuHealth } = await import('../src/core/phonetics/speechIO');
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503, headers: { get: () => '' }, arrayBuffer: async () => new ArrayBuffer(0) }));
    const controller = new AbortController();
    const pending = waitForVieneuHealth('http://127.0.0.1:8766', '', controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    expect((await pending).ok).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('macOS native host regression harness', () => {
  it.skipIf(process.platform !== 'darwin')('executes the host allowlist, redirect guard, daemon status, appearance sync and interactive HUD', () => {
    const folder = mkdtempSync(join(tmpdir(), 'tenglish-native-test-'));
    const source = join(folder, 'host-tests.mm');
    const binary = join(folder, 'host-tests');
    const hostPath = resolve('macos-host/TEnglishApp.mm');
    writeFileSync(source, `
#define main TEnglishProductionMain
#import "${hostPath}"
#undef main
@interface TestFrame : NSObject
@property (nonatomic) BOOL isMainFrame;
@property (nonatomic, strong) NSURLRequest *request;
@end
@implementation TestFrame
@end
@interface TestMessage : NSObject
@property (nonatomic, strong) TestFrame *frameInfo;
@property (nonatomic, strong) NSDictionary *payload;
@end
@implementation TestMessage
- (id)body { return self.payload; }
- (WKWebView *)webView { return nil; }
@end
@interface TestDelegate : TEnglishAppDelegate
@property (nonatomic) NSInteger appearanceCalls;
@property (nonatomic, strong) NSDictionary *lastPayload;
@end
@implementation TestDelegate
- (void)applyVibrancyAndAppearance { self.appearanceCalls += 1; }
- (void)dispatchEventName:(NSString *)name payload:(NSDictionary *)payload toWebView:(WKWebView *)view {
    if ([NSThread isMainThread]) self.lastPayload = payload;
    else dispatch_async(dispatch_get_main_queue(), ^{ self.lastPayload = payload; });
}
@end
static void check(BOOL condition, const char *message) {
    if (!condition) { fprintf(stderr, "%s\\n", message); exit(1); }
}
int main() {
  @autoreleasepool {
    for (NSString *host in @[@"127.0.0.1", @"localhost", @"[::1]", @"100.64.0.0", @"100.127.255.255"]) {
      check(IsAllowedNativeURL([NSURL URLWithString:[@"http://" stringByAppendingString:host]]), "allowlisted local/tailscale host rejected");
    }
    for (NSString *host in @[@"api.openai.com", @"generativelanguage.googleapis.com", @"api.anthropic.com"]) {
      check(IsAllowedNativeURL([NSURL URLWithString:[@"https://" stringByAppendingString:host]]), "allowlisted https cloud host rejected");
      check(!IsAllowedNativeURL([NSURL URLWithString:[@"http://" stringByAppendingString:host]]), "insecure http cloud host accepted");
    }
    for (NSString *url in @[@"https://evil.test", @"https://api.openai.com.evil.test", @"http://100.63.255.255", @"http://100.128.0.0", @"http://192.168.1.1", @"file:///etc/passwd", @"http://user:password@localhost", @"http://127.0.0.2"]) {
      check(!IsAllowedNativeURL([NSURL URLWithString:url]), "forbidden host accepted");
    }
    [NSApplication sharedApplication];
    TestDelegate *delegate = [TestDelegate new];
    [delegate handleNativeHttpRequest:@{@"requestId": @"blocked", @"url": @"https://evil.test"} eventName:@"test" fromWebView:nil];
    check(![delegate.lastPayload[@"ok"] boolValue], "native request bypassed allowlist");
    __block BOOL redirectBlocked = NO;
    [delegate URLSession:nil task:nil willPerformHTTPRedirection:nil newRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:@"https://evil.test"]] completionHandler:^(NSURLRequest *request) { redirectBlocked = request == nil; }];
    check(redirectBlocked, "redirect bypassed allowlist");


    int httpListener = socket(AF_INET, SOCK_STREAM, 0);
    struct sockaddr_in httpAddr = {}; httpAddr.sin_family = AF_INET;
    inet_pton(AF_INET, "127.0.0.1", &httpAddr.sin_addr);
    check(bind(httpListener, (struct sockaddr *)&httpAddr, sizeof(httpAddr)) == 0, "HTTP fixture bind failed");
    listen(httpListener, 1);
    socklen_t httpAddrLength = sizeof(httpAddr);
    getsockname(httpListener, (struct sockaddr *)&httpAddr, &httpAddrLength);
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
      int client = accept(httpListener, nullptr, nullptr);
      if (client >= 0) {
        char request[4096]; recv(client, request, sizeof(request), 0);
        const char *reply = "HTTP/1.1 200 OK\\r\\nContent-Type: application/octet-stream\\r\\nX-VieNeu-Ignored: speed\\r\\nContent-Length: 2\\r\\nConnection: close\\r\\n\\r\\nAB";
        send(client, reply, strlen(reply), 0); close(client);
      }
      close(httpListener);
    });
    delegate.lastPayload = nil;
    [delegate handleNativeHttpRequest:@{@"requestId": @"header", @"url": [NSString stringWithFormat:@"http://127.0.0.1:%u/speech", ntohs(httpAddr.sin_port)]} eventName:@"test" fromWebView:nil];
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:3];
    while (!delegate.lastPayload && deadline.timeIntervalSinceNow > 0) {
      [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    }
    check([delegate.lastPayload[@"ok"] boolValue] && [delegate.lastPayload[@"vieneuIgnored"] isEqualToString:@"speed"], "native proxy lost X-VieNeu-Ignored");

    delegate.glassMode = @"balanced";
    TestMessage *message = [TestMessage new];
    message.frameInfo = [TestFrame new];
    message.payload = @{@"theme": @"light"};
    message.frameInfo.isMainFrame = YES;
    message.frameInfo.request = [NSURLRequest requestWithURL:[NSURL URLWithString:@"https://example.org/"]];
    [delegate userContentController:nil didReceiveScriptMessage:(WKScriptMessage *)message];
    check(delegate.appearanceCalls == 0, "foreign page changed appearance");
    message.frameInfo.isMainFrame = NO;
    message.frameInfo.request = [NSURLRequest requestWithURL:[NSURL URLWithString:@"tenglish://app/index.html"]];
    [delegate userContentController:nil didReceiveScriptMessage:(WKScriptMessage *)message];
    check(delegate.appearanceCalls == 0, "iframe changed appearance");
    message.frameInfo.isMainFrame = YES;
    message.payload = @{@"theme": @"dark", @"glass": @"balanced", @"reduceTransparency": @NO, @"statusSummary": @"one"};
    [delegate userContentController:nil didReceiveScriptMessage:(WKScriptMessage *)message];
    message.payload = @{@"statusSummary": @"two"};
    [delegate userContentController:nil didReceiveScriptMessage:(WKScriptMessage *)message];
    check(delegate.appearanceCalls == 0, "status update reset appearance");
    message.payload = @{@"theme": @"light"};
    [delegate userContentController:nil didReceiveScriptMessage:(WKScriptMessage *)message];
    [delegate userContentController:nil didReceiveScriptMessage:(WKScriptMessage *)message];
    check(delegate.appearanceCalls == 1, "appearance changes are not deduplicated");

    int listener = socket(AF_INET, SOCK_STREAM, 0);
    struct sockaddr_in addr = {}; addr.sin_family = AF_INET; addr.sin_port = htons(8766);
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);
    BOOL ownsPort = bind(listener, (struct sockaddr *)&addr, sizeof(addr)) == 0;
    if (ownsPort) listen(listener, 8);
    check(LocalVieneuPortInUse(), "occupied port not detected");
    [delegate handleStartLocalVieneu:@{@"requestId": @"start"} fromWebView:nil];
    check([delegate.lastPayload[@"running"] boolValue] && !delegate.localVieneuTask, "duplicate daemon spawned");
    message.payload = @{@"action": @"checkLocalVieneuStatus", @"requestId": @"status"};
    [delegate userContentController:nil didReceiveScriptMessage:(WKScriptMessage *)message];
    check([delegate.lastPayload[@"running"] boolValue], "daemon status action failed");
    close(listener);

    [delegate showNativeVocabHud:@{@"cardId": @"card-test", @"word": @"test", @"meaningVi": @"nghĩa", @"hideMeaning": @YES}];
    check(delegate.hudMeaningField.hidden && delegate.hudExampleField.hidden, "quiz leaked meaning");
    NSButton *reveal = nil; NSButton *snooze = nil;
    for (NSView *view in delegate.vocabHudPanel.contentView.subviews) {
      if ([view isKindOfClass:[NSButton class]]) {
        NSButton *button = (NSButton *)view;
        if ([button.title isEqualToString:@"Xem nghĩa"]) reveal = button;
        if ([button.title isEqualToString:@"Hoãn 10p"]) snooze = button;
      }
    }
    check(reveal && snooze, "HUD actions missing");
    [reveal performClick:nil];
    check(!delegate.hudMeaningField.hidden && reveal.hidden, "reveal failed");
    delegate.vocabHudTimer.fireDate = [NSDate dateWithTimeIntervalSinceNow:5];
    VocabHudContentView *content = (VocabHudContentView *)delegate.vocabHudPanel.contentView;
    [content updateTrackingAreas];
    check(content.hoverTracking != nil, "hover tracking area missing");
    [content mouseEntered:nil];
    check(!delegate.vocabHudTimer && delegate.vocabHudRemaining > 4 && delegate.vocabHudRemaining <= 5, "hover did not pause timer");
    [content mouseExited:nil];
    check(delegate.vocabHudTimer && delegate.vocabHudTimer.fireDate.timeIntervalSinceNow <= 5, "timer did not resume remaining lifetime");
    [snooze performClick:nil];
    check([delegate.lastPayload[@"type"] isEqualToString:@"snooze"] && [delegate.lastPayload[@"cardId"] isEqualToString:@"card-test"], "snooze did not preserve card id");
    check(!delegate.vocabHudPanel.isVisible, "snooze did not hide HUD");
    [delegate showNativeVocabHud:@{@"hideMeaning": @NO}];
    check(!delegate.hudMeaningField.hidden, "flash meaning hidden");
    [delegate dismissVocabHud];
    puts("native host regression harness passed");
  }
  return 0;
}
`);
    try {
      execFileSync('clang++', ['-std=c++17', '-ObjC++', '-fobjc-arc', '-Wno-nonnull', '-framework', 'Cocoa', '-framework', 'WebKit', '-framework', 'Speech', '-framework', 'AVFoundation', source, '-o', binary], { timeout: 20_000 });
      try {
        expect(execFileSync(binary, { encoding: 'utf8', timeout: 15_000 })).toContain('native host regression harness passed');
      } catch (error) {
        const failure = error as { status?: number; signal?: string; stderr?: string };
        throw new Error(`Native harness status=${failure.status}, signal=${failure.signal}, stderr=${failure.stderr}`);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 40_000);
});
