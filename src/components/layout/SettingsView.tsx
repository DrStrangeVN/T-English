import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  exportStateBackup,
  importStateBackup,
  type AppSettings,
  type EnglishAccent,
  type GlassIntensity,
  type SpeechEngine,
  type TEnglishState,
  type ThemeMode,
} from '../../core/storage/db';
import { fetchAvailableAiModels, testAIConnection, type AIProvider } from '../../core/ai/tutorService';
import type { FsrsCard } from '../../core/fsrs/fsrsEngine';
import { exportCardsToAnkiCsv } from '../../core/fsrs/fsrsEngine';
import {
  checkVieneuHealth,
  waitForVieneuHealth,
  clearSpeechCache,
  exportTextFile,
  fetchVieneuVoices,
  getAvailableEnglishVoices,
  hasNativeMacBridge,
  requestMcpStatusFromMacHost,
  speakBilingual,
  speakEnglish,
  speakVietnamese,
  startLocalVieneuDaemon,
  stopLocalVieneuDaemon,
  subscribeSystemVoicesChanged,
  syncMcpStateToMacHost,
  type MacMcpBridgeStatus,
  type VieneuVoice,
} from '../../core/phonetics/speechIO';
import { IconBellRing, IconDownload, IconHeadphones, IconPlay, IconSparkles, IconStop, IconUpload, IconVolume } from '../icons/Icons';

interface SettingsViewProps {
  settings: AppSettings;
  cards: FsrsCard[];
  fullState?: TEnglishState;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onImportBackup?: (nextState: TEnglishState) => void;
  onShowToast: (msg: string) => void;
  onTriggerVocabNotifyNow?: () => void;
  onCleanStart?: (clearConfigs?: boolean) => void;
  onResetAll: (clearConfigs?: boolean) => void;
}

const GATEWAY_PRESETS = [
  { label: 'agy-forge Local (:24180)', url: 'http://127.0.0.1:24180/v1', model: 'codex-gpt-6.1-terra' },
  { label: 'LM Studio (:1234)', url: 'http://127.0.0.1:1234/v1', model: 'local-model' },
  { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  { label: 'DeepSeek', url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: 'Groq', url: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  { label: 'Mistral', url: 'https://api.mistral.ai/v1', model: 'mistral-small-latest' },
  { label: 'xAI Grok', url: 'https://api.x.ai/v1', model: 'grok-2-latest' },
  { label: 'Together', url: 'https://api.together.xyz/v1', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
  { label: 'Fireworks', url: 'https://api.fireworks.ai/inference/v1', model: 'accounts/fireworks/models/llama-v3p3-70b-instruct' },
  { label: 'Cerebras', url: 'https://api.cerebras.ai/v1', model: 'llama-3.3-70b' },
  { label: 'Perplexity', url: 'https://api.perplexity.ai', model: 'sonar' },
] as const;

function defaultModelForProvider(provider: AIProvider, baseUrl?: string): string {
  if (provider === 'claude') return 'claude-sonnet-4-6';
  if (provider === 'gemini') return 'gemini-2.5-flash';
  if (provider === 'ollama') return 'llama3.2';
  if (provider === 'openai-compatible') {
    const cleanUrl = (baseUrl ?? 'http://127.0.0.1:24180/v1').trim().replace(/\/+$/, '');
    const preset = GATEWAY_PRESETS.find((p) => p.url === cleanUrl);
    return preset ? preset.model : 'codex-gpt-6.1-terra';
  }
  return 'gpt-4.1-mini';
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  cards,
  fullState,
  onUpdateSettings,
  onImportBackup,
  onShowToast,
  onTriggerVocabNotifyNow,
  onCleanStart,
  onResetAll,
}) => {
  const launchAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      launchAbortRef.current?.abort();
    };
  }, []);
  const [pendingProfile, setPendingProfile] = useState<'clean' | 'reset' | TEnglishState | null>(null);
  const [clearConfigsOnReset, setClearConfigsOnReset] = useState(false);
  const [voicesTick, setVoicesTick] = useState(0);
  const [notifPermission, setNotifPermission] = useState<string>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
  );
  const importSeq = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [vieneuStatus, setVieneuStatus] = useState<{
    state: 'idle' | 'checking' | 'ok' | 'error';
    message: string;
  }>({ state: 'idle', message: '' });
  const [vieneuVoices, setVieneuVoices] = useState<VieneuVoice[]>([]);
  const [voiceFilter, setVoiceFilter] = useState('');
  const [launchingDirect, setLaunchingDirect] = useState(false);
  const [aiTestStatus, setAiTestStatus] = useState<{
    state: 'idle' | 'checking' | 'ok' | 'error';
    message: string;
  }>({ state: 'idle', message: '' });
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelDiscoverStatus, setModelDiscoverStatus] = useState<{
    state: 'idle' | 'loading' | 'ok' | 'error';
    message: string;
  }>({ state: 'idle', message: '' });
  const modelFetchSeqRef = useRef(0);
  const aiTestSeqRef = useRef(0);
  const [mcpStatus, setMcpStatus] = useState<MacMcpBridgeStatus | null>(null);
  const [museStatus, setMuseStatus] = useState<{
    app: string;
    enabled: boolean;
    permission: 'read_only' | 'safe_control' | 'full';
    port: number;
    endpoint: string;
    localMcpEndpoint: string;
    tailscaleServeCommand: string;
    tokenSource: 'env' | 'file';
    tokenMasked: string;
    tokenFile: string;
    token?: string;
    toolsAllowedCount: number;
    toolsTotalCount: number;
  } | null>(null);
  const [museLoading, setMuseLoading] = useState(false);
  const [museRevealedToken, setMuseRevealedToken] = useState<string | null>(null);
  const [museError, setMuseError] = useState<string | null>(null);

  const MUSE_HTTP_ORIGIN = 'http://127.0.0.1:54848';

  const loadMuseStatus = async (reveal = false) => {
    setMuseLoading(true);
    try {
      const res = await fetch(`${MUSE_HTTP_ORIGIN}/v1/muse-mcp/status${reveal ? '?reveal=1' : ''}`, {
        method: 'GET',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!mountedRef.current) return;
      setMuseStatus(data);
      if (reveal && typeof data?.token === 'string') {
        setMuseRevealedToken(data.token);
      }
      setMuseError(null);
    } catch {
      if (!mountedRef.current) return;
      setMuseStatus(null);
      setMuseError('HTTP MCP Bridge chưa chạy — khởi động bằng `npm run mcp:http` (127.0.0.1:54848).');
    } finally {
      if (mountedRef.current) setMuseLoading(false);
    }
  };

  useEffect(() => {
    let active = true;
    void requestMcpStatusFromMacHost().then((status) => {
      if (active) setMcpStatus(status);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(
    () => () => {
      modelFetchSeqRef.current += 1;
      aiTestSeqRef.current += 1;
    },
    []
  );

  useEffect(() => {
    modelFetchSeqRef.current += 1;
    aiTestSeqRef.current += 1;
    setLoadingModels(false);
    setDiscoveredModels([]);
    setModelDiscoverStatus({ state: 'idle', message: '' });
    setAiTestStatus({ state: 'idle', message: '' });
  }, [settings.aiConfig.provider, settings.aiConfig.baseUrl, settings.aiConfig.ollamaUrl]);

  useEffect(() => {
    aiTestSeqRef.current += 1;
    setAiTestStatus((prev) => (prev.state === 'idle' ? prev : { state: 'idle', message: '' }));
  }, [settings.aiConfig.model]);

  const mcpSnippetJson = useMemo(() => {
    const serverPath =
      mcpStatus?.mcpServerPath ||
      '/Applications/T-English.app/Contents/Resources/mcp-server/t-english-mcp.mjs';
    const serverEntry: {
      command: string;
      args: string[];
      env?: Record<string, string>;
    } = {
      command: 'node',
      args: [serverPath],
    };
    if (mcpStatus?.dataDir) {
      serverEntry.env = { T_ENGLISH_DATA_DIR: mcpStatus.dataDir };
    }
    return JSON.stringify(
      {
        mcpServers: {
          't-english': serverEntry,
        },
      },
      null,
      2
    );
  }, [mcpStatus?.mcpServerPath, mcpStatus?.dataDir]);

  const handleTestAI = async () => {
    const seq = ++aiTestSeqRef.current;
    const cfg = settingsRef.current.aiConfig;
    setAiTestStatus({ state: 'checking', message: 'Đang kiểm tra kết nối AI Provider...' });
    const res = await testAIConnection(cfg);
    if (seq !== aiTestSeqRef.current) return;
    setAiTestStatus({ state: res.ok ? 'ok' : 'error', message: res.message });
    onShowToast(res.message);
  };

  const handleFetchModels = async (overrideConfig?: AppSettings['aiConfig']) => {
    const cfg = overrideConfig ?? settingsRef.current.aiConfig;
    if (cfg.provider === 'builtin' || loadingModels) return;
    const seq = ++modelFetchSeqRef.current;
    setLoadingModels(true);
    setModelDiscoverStatus({ state: 'loading', message: 'Đang nạp danh sách model khả dụng...' });
    try {
      const res = await fetchAvailableAiModels(cfg);
      if (seq !== modelFetchSeqRef.current) return;
      if (res.ok && res.models.length > 0) {
        setDiscoveredModels(res.models);
        const latestCfg = settingsRef.current.aiConfig;
        if (latestCfg.provider === cfg.provider && (!latestCfg.model.trim() || !res.models.includes(latestCfg.model.trim()))) {
          onUpdateSettings({
            aiConfig: { ...latestCfg, model: res.models[0] },
          });
        }
        setModelDiscoverStatus({ state: 'ok', message: res.message });
        onShowToast(res.message);
      } else {
        setDiscoveredModels([]);
        setModelDiscoverStatus({ state: res.ok ? 'idle' : 'error', message: res.message });
        onShowToast(res.message);
      }
    } finally {
      if (seq === modelFetchSeqRef.current) {
        setLoadingModels(false);
      }
    }
  };

  const handleSyncMcpNow = async () => {
    if (!fullState) return;
    const sanitized = exportStateBackup(fullState, false);
    const sent = syncMcpStateToMacHost(sanitized);
    if (sent) {
      const nextStatus = await requestMcpStatusFromMacHost();
      setMcpStatus(nextStatus);
      onShowToast('Đã đồng bộ tức thì dữ liệu FSRS & tiến độ học sang T-English MCP Bridge.');
    } else {
      onShowToast('Đang chạy trên trình duyệt Web — mở T-English.app trên macOS để đồng bộ tự động tới ~/Library/Application Support/T-English.');
    }
  };

  const handleCopyMcpConfig = async () => {
    try {
      await navigator.clipboard.writeText(mcpSnippetJson);
      onShowToast('Đã sao chép cấu hình JSON MCP Server (dán vào Antigravity / Claude / Cursor).');
    } catch {
      onShowToast('Không thể sao chép tự động — hãy chọn đoạn JSON cấu hình MCP bên dưới.');
    }
  };

  const handleUpdateMuseConfig = async (patch: { enabled?: boolean; permission?: 'read_only' | 'safe_control' | 'full' }) => {
    setMuseLoading(true);
    try {
      const res = await fetch(`${MUSE_HTTP_ORIGIN}/v1/muse-mcp/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const next = await res.json();
      if (!mountedRef.current) return;
      setMuseStatus(next);
      setMuseError(null);
      onShowToast(
        patch.enabled !== undefined
          ? patch.enabled
            ? 'Đã bật Muse Remote MCP.'
            : 'Đã tắt Muse Remote MCP (mọi kết nối từ xa bị chặn).'
          : `Đã đổi quyền Muse Remote MCP sang ${next.permission}.`
      );
    } catch {
      if (mountedRef.current) {
        onShowToast('Không kết nối được HTTP MCP Bridge (127.0.0.1:54848). Chạy `npm run mcp:http` trước.');
      }
    } finally {
      if (mountedRef.current) setMuseLoading(false);
    }
  };

  const handleToggleRevealMuseToken = async () => {
    if (museRevealedToken) {
      setMuseRevealedToken(null);
      return;
    }
    await loadMuseStatus(true);
  };

  const handleCopyMuseText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onShowToast(`Đã sao chép ${label}.`);
    } catch {
      onShowToast(`Không thể sao chép tự động ${label}.`);
    }
  };

  const handleCopyMuseToken = async () => {
    let tok = museRevealedToken;
    if (!tok) {
      try {
        const res = await fetch(`${MUSE_HTTP_ORIGIN}/v1/muse-mcp/status?reveal=1`);
        if (res.ok) {
          const data = await res.json();
          tok = typeof data?.token === 'string' ? data.token : null;
        }
      } catch {
        tok = null;
      }
    }
    if (!tok) {
      onShowToast('Không lấy được Muse Bearer token (hãy chạy `npm run mcp:http`).');
      return;
    }
    await handleCopyMuseText(tok, 'Muse Bearer Token');
  };

  const handleRotateMuseToken = async () => {
    setMuseLoading(true);
    try {
      const res = await fetch(`${MUSE_HTTP_ORIGIN}/v1/muse-mcp/rotate-token`, { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const next = await res.json();
      if (!mountedRef.current) return;
      setMuseStatus(next);
      setMuseRevealedToken(typeof next?.token === 'string' ? next.token : null);
      setMuseError(null);
      onShowToast('Đã xoay vòng Muse Bearer Token (token cũ lập tức bị thu hồi).');
    } catch {
      if (mountedRef.current) {
        onShowToast('Không thể xoay vòng token khi HTTP MCP Bridge chưa chạy.');
      }
    } finally {
      if (mountedRef.current) setMuseLoading(false);
    }
  };

  useEffect(() => subscribeSystemVoicesChanged(() => setVoicesTick((t) => t + 1)), []);

  const systemEnglishVoices = useMemo(() => getAvailableEnglishVoices(), [voicesTick]);

  const updateTts = (patch: Partial<AppSettings['ttsConfig']>) => {
    clearSpeechCache();
    onUpdateSettings({
      ttsConfig: { ...settingsRef.current.ttsConfig, ...patch },
    });
  };

  const filteredVoices = useMemo(() => {
    const q = voiceFilter.trim().toLowerCase();
    if (!q) return vieneuVoices;
    return vieneuVoices.filter(
      (v) =>
        v.name.toLowerCase().includes(q) ||
        v.id.toLowerCase().includes(q) ||
        (v.description?.toLowerCase().includes(q) ?? false)
    );
  }, [vieneuVoices, voiceFilter]);

  const previewVieneuVoiceSample = (sampleText: string, voiceId: string, labelName: string) => {
    const cfg = settingsRef.current.ttsConfig;
    speakVietnamese(sampleText, {
      forceVieneu: true,
      voiceId,
      ttsConfig: cfg,
      onVieneuPlay: () => {
        if (!mountedRef.current) return;
        setVieneuStatus((prev) =>
          prev.state === 'error'
            ? { state: 'ok', message: `Đang phát thử giọng ${labelName} (VieNeu 48kHz).` }
            : prev
        );
      },
      onVieneuFallback: (reason) => {
        if (!mountedRef.current) return;
        setVieneuStatus({ state: 'error', message: reason });
        onShowToast(reason);
      },
    });
  };

  const handleCheckVieneu = async (overrideUrl?: string, readyHealth?: Awaited<ReturnType<typeof checkVieneuHealth>>) => {
    const targetUrl = overrideUrl ?? settings.ttsConfig.vieneuUrl;
    setVieneuStatus({ state: 'checking', message: 'Đang kết nối VieNeu Local Engine...' });
    const health = readyHealth ?? await checkVieneuHealth(targetUrl, settings.ttsConfig.vieneuToken);
    if (!health.ok) {
      setVieneuStatus({ state: 'error', message: health.message });
      onShowToast(health.message);
      return;
    }

    const voicesRes = await fetchVieneuVoices(targetUrl, settings.ttsConfig.vieneuToken);
    if (voicesRes.ok && voicesRes.voices.length > 0) {
      setVieneuVoices(voicesRes.voices);
      const currentValid = voicesRes.voices.some((v) => v.id === settings.ttsConfig.voiceId);
      if (!currentValid) {
        const first = voicesRes.voices[0];
        updateTts({ voiceId: first.id, voiceName: first.name, vieneuUrl: targetUrl });
      }
      const msg = `${health.message} · Đã nạp ${voicesRes.voices.length} giọng VieNeu`;
      setVieneuStatus({ state: 'ok', message: msg });
      onShowToast(msg);
    } else {
      setVieneuStatus({ state: 'ok', message: health.message });
      onShowToast(health.message);
    }
  };

  const handleLaunchDirectVieneu = async () => {
    if (launchingDirect) return;
    launchAbortRef.current?.abort();
    const controller = new AbortController();
    launchAbortRef.current = controller;
    setLaunchingDirect(true);
    const directUrl = 'http://127.0.0.1:8766';
    updateTts({ vieneuUrl: directUrl, engine: 'hybrid', vieneuMode: 'direct' });
    const res = await startLocalVieneuDaemon(8766);
    if (controller.signal.aborted) return;
    onShowToast(res.message);
    setVieneuStatus({ state: res.ok ? 'checking' : 'error', message: res.message });
    if (res.ok) {
      const health = await waitForVieneuHealth(directUrl, settings.ttsConfig.vieneuToken, controller.signal);
      if (controller.signal.aborted) return;
      if (health.ok) await handleCheckVieneu(directUrl, health);
      else {
        setVieneuStatus({ state: 'error', message: health.message });
        onShowToast(health.message);
      }
    }
    setLaunchingDirect(false);
  };

  const handleStopDirectVieneu = async () => {
    launchAbortRef.current?.abort();
    setLaunchingDirect(false);
    const res = await stopLocalVieneuDaemon();
    setVieneuStatus({ state: 'idle', message: res.message });
    onShowToast(res.message);
  };

  const handleDownloadAnki = () => {
    const csv = exportCardsToAnkiCsv(cards);
    exportTextFile('T-English-FSRS-Deck.csv', csv, 'text/csv;charset=utf-8;');
    onShowToast(`Đã xuất ${cards.length} thẻ FSRS sang file CSV chuẩn Anki`);
  };

  const handleExportBackup = () => {
    if (!fullState) return;
    const json = exportStateBackup(fullState, false);
    exportTextFile('T-English-Backup.json', json, 'application/json;charset=utf-8;');
    onShowToast('Đã xuất bản sao lưu JSON (đã ẩn API key & token để bảo mật).');
  };

  const handleImportFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const seq = ++importSeq.current;
    setPendingProfile(null);
    try {
      if (file.size > 50 * 1024 * 1024) throw new Error('Bản sao vượt quá 50 MB.');
      const text = await file.text();
      if (seq !== importSeq.current) return;
      const imported = importStateBackup(text);
      setPendingProfile(imported);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'File backup không hợp lệ';
      onShowToast(`Không thể nhập Backup: ${msg}`);
    }
  };

  return (
    <div style={{ maxWidth: 880, display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Appearance */}
      <section className="bento-card" style={{ gap: 0, padding: 0, overflow: 'hidden' }}>
        <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--line)', fontWeight: 680, fontSize: 14 }}>
          Giao diện Minimal Specular Liquid Glass (Mac &amp; iPhone)
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: '1px solid var(--line)', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 600 }}>Chế độ Màu sắc (Theme)</div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              Dark (#0C0E14) hoặc Light (#F4F5F8) đồng bộ tức thì với macOS NSAppearance
            </div>
          </div>
          <div className="seg">
            {(['dark', 'light'] as ThemeMode[]).map((t) => (
              <button key={t} type="button" className={settings.theme === t ? 'on' : ''} onClick={() => onUpdateSettings({ theme: t })}>
                {t === 'dark' ? 'Dark Mode' : 'Light Mode'}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: '1px solid var(--line)', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 600 }}>Cường độ Kính mờ (Liquid Glass)</div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              Clear / Balanced (chuẩn Tahoe 26) / Solid độ tương phản cao
            </div>
          </div>
          <div className="seg">
            {(['clear', 'balanced', 'solid'] as GlassIntensity[]).map((g) => (
              <button key={g} type="button" className={settings.glass === g ? 'on' : ''} onClick={() => onUpdateSettings({ glass: g })}>
                {g.charAt(0).toUpperCase() + g.slice(1)}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: '1px solid var(--line)', gap: 12 }}>
          <div>
            <div style={{ fontWeight: 600 }}>Reduce Transparency (Trợ năng &amp; Tiết kiệm Pin)</div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>Chuyển bề mặt kính sang nền đặc sắc nét, tắt backdrop-filter</div>
          </div>
          <label className="sw">
            <input
              id="settings-reduce-transparency"
              name="reduceTransparency"
              aria-label="Reduce Transparency"
              type="checkbox"
              checked={settings.reduceTransparency}
              onChange={(e) => onUpdateSettings({ reduceTransparency: e.target.checked })}
            />
            <i />
          </label>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: hasNativeMacBridge() ? '1px solid var(--line)' : undefined, gap: 12 }}>
          <div>
            <div style={{ fontWeight: 600 }}>Âm thanh Tương tác (Web Audio Click &amp; Chime)</div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>Phát tiếng phím cơ nhẹ khi gõ Qwerty và chuông hoàn thành FSRS / Quiz</div>
          </div>
          <label className="sw">
            <input
              id="settings-sound-effects"
              name="soundEffectsEnabled"
              aria-label="Bật tắt âm thanh tương tác"
              type="checkbox"
              checked={settings.soundEffectsEnabled}
              onChange={(e) => onUpdateSettings({ soundEffectsEnabled: e.target.checked })}
            />
            <i />
          </label>
        </div>

        {hasNativeMacBridge() && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', gap: 12 }}>
            <div>
              <div style={{ fontWeight: 600 }}>Phím tắt Toàn hệ thống macOS (⌥⌘T)</div>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                Bấm Option+Command+T từ bất kỳ ứng dụng nào để bật/tắt Menu Bar Quick Lookup của T-English
              </div>
            </div>
            <label className="sw">
              <input
                id="settings-global-hotkey"
                name="globalHotkeyEnabled"
                aria-label="Bật tắt phím tắt toàn hệ thống Option Command T"
                type="checkbox"
                checked={settings.globalHotkeyEnabled !== false}
                onChange={(e) => onUpdateSettings({ globalHotkeyEnabled: e.target.checked })}
              />
              <i />
            </label>
          </div>
        )}
      </section>

      {/* Dual-Voice Hybrid & VieNeu Local TTS Engine */}
      <section className="bento-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <b style={{ fontSize: 15 }}>Giọng đọc Song ngữ Hybrid &amp; VieNeu 48kHz trên máy</b>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              Khuyên dùng <b>Hybrid</b>: Giọng Anh/Mỹ bản xứ chuẩn IPA cho tiếng Anh + <b>VieNeu v3 Turbo (48 kHz)</b> cho tiếng Việt
            </div>
          </div>
          <div className="seg">
            {(
              [
                { id: 'hybrid', label: 'Hybrid (Khuyên dùng)' },
                { id: 'system', label: 'System Speech' },
                { id: 'vieneu', label: 'VieNeu Local' },
              ] as Array<{ id: SpeechEngine; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={settings.ttsConfig.engine === opt.id ? 'on' : ''}
                onClick={() => updateTts({ engine: opt.id })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid2">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>Giọng Tiếng Anh chuẩn IPA (US / UK / AUS)</span>
            <div className="seg" style={{ width: 'fit-content' }}>
              {(['US General', 'UK RP', 'AUS'] as EnglishAccent[]).map((acc) => (
                <button
                  key={acc}
                  type="button"
                  className={settings.ttsConfig.englishAccent === acc ? 'on' : ''}
                  onClick={() => updateTts({ englishAccent: acc })}
                >
                  {acc}
                </button>
              ))}
            </div>
          </div>

          {systemEnglishVoices.length > 0 && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>Giọng macOS tiếng Anh ưu tiên</span>
              <select
                id="settings-system-en-voice"
                name="englishVoiceName"
                className="input-field"
                aria-label="Chọn giọng tiếng Anh trên máy"
                value={settings.ttsConfig.englishVoiceName}
                onChange={(e) => updateTts({ englishVoiceName: e.target.value })}
              >
                <option value="">Tự chọn giọng Enhanced/Premium tốt nhất</option>
                {systemEnglishVoices.slice(0, 40).map((v) => (
                  <option key={`${v.name}-${v.lang}`} value={v.name}>
                    {v.name} ({v.lang})
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        <div className="grid2">
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>VieNeu Endpoint URL (Hỗ trợ cả Direct 200 &amp; HA Async 202)</span>
            <input
              id="settings-vieneu-url"
              name="vieneuUrl"
              aria-label="Địa chỉ VieNeu Local TTS Endpoint"
              className="input-field"
              value={settings.ttsConfig.vieneuUrl}
              placeholder="http://127.0.0.1:8766"
              onChange={(e) => updateTts({ vieneuUrl: e.target.value })}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>
              Mã truy cập VieNeu Studio (chỉ cần khi dùng cổng 8765 HA Coordinator)
            </span>
            <input
              id="settings-vieneu-token"
              name="vieneuToken"
              aria-label="Mã truy cập VieNeu Studio Token"
              type="password"
              className="input-field"
              value={settings.ttsConfig.vieneuToken}
              placeholder="X-VieNeu-Studio-Token (bỏ trống nếu dùng Direct 8766)"
              onChange={(e) => updateTts({ vieneuToken: e.target.value })}
            />
          </label>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>Cổng trên máy Mac:</span>
          {[
            { label: 'VieNeu Direct (8766 · Khuyên dùng)', url: 'http://127.0.0.1:8766' },
            { label: 'VieNeu HA Coordinator (8765)', url: 'http://127.0.0.1:8765' },
            { label: 'OpenAI Speech (8000)', url: 'http://127.0.0.1:8000' },
          ].map((preset) => (
            <button
              key={preset.url}
              type="button"
              className={`gb sm ${settings.ttsConfig.vieneuUrl === preset.url ? 'hl' : ''}`}
              onClick={() => updateTts({ vieneuUrl: preset.url })}
            >
              {preset.label}
            </button>
          ))}
        </div>

        {hasNativeMacBridge() && (
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 14,
              background: 'var(--raised)',
              border: '1px solid var(--line)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ minWidth: 0, flex: '1 1 240px' }}>
              <div style={{ fontWeight: 640, fontSize: 13 }}>
                Khởi chạy VieNeu Direct 48kHz ngay trong macOS App (Không cần Tailscale)
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                Chạy ONNX int8 từ ~/Developer/chua-vieneu-runtime và tự nạp danh sách giọng khi máy chủ sẵn sàng
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="pb sm"
                disabled={launchingDirect}
                onClick={handleLaunchDirectVieneu}
              >
                <IconPlay size={12} />
                <span>{launchingDirect ? 'Đang khởi động...' : 'Bật VieNeu Direct 8766'}</span>
              </button>
              <button type="button" className="gb sm" onClick={handleStopDirectVieneu}>
                <IconStop size={11} />
                <span>Tắt</span>
              </button>
            </div>
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: 13 }}>Tốc độ đọc VieNeu ({settings.ttsConfig.speed.toFixed(2)}x)</div>
            <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>0.75x (chậm rõ) → 1.00x (chuẩn) → 1.40x (ôn nhanh)</div>
          </div>
          <input
            id="settings-vieneu-speed"
            name="vieneuSpeed"
            aria-label="Tốc độ giọng đọc VieNeu"
            type="range"
            min={75}
            max={140}
            step={5}
            value={Math.round(settings.ttsConfig.speed * 100)}
            onChange={(e) => updateTts({ speed: Number(e.target.value) / 100 })}
            style={{ width: 170 }}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: 13 }}>Đọc bản dịch &amp; giải thích tiếng Việt bằng VieNeu 48kHz</div>
            <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>Phát giọng Việt tự nhiên trong Engoo Reader, Flashcard Song ngữ &amp; AI Roleplay</div>
          </div>
          <label className="sw">
            <input
              id="settings-vieneu-vi"
              name="useVieneuForVietnamese"
              aria-label="Dùng VieNeu đọc giải thích tiếng Việt"
              type="checkbox"
              checked={settings.ttsConfig.useVieneuForVietnamese}
              onChange={(e) => updateTts({ useVieneuForVietnamese: e.target.checked })}
            />
            <i />
          </label>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: 13 }}>Dùng VieNeu đọc cả câu tiếng Anh (Chỉ khi chọn mode VieNeu Local)</div>
            <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>Khuyên TẮT để giữ giọng Anh/Mỹ bản xứ chuẩn IPA cho luyện Shadowing &amp; Minimal Pairs</div>
          </div>
          <label className="sw">
            <input
              id="settings-vieneu-en"
              type="checkbox"
              aria-label="Dùng VieNeu đọc tiếng Anh"
              checked={settings.ttsConfig.useVieneuForEnglish}
              onChange={(e) => updateTts({ useVieneuForEnglish: e.target.checked })}
            />
            <i />
          </label>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="pb sm"
            disabled={vieneuStatus.state === 'checking'}
            onClick={() => void handleCheckVieneu()}
          >
            {vieneuStatus.state === 'checking' ? 'Đang kiểm tra...' : 'Kiểm tra kết nối & nạp giọng VieNeu'}
          </button>
          <button
            type="button"
            className="gb sm"
            onClick={() => speakEnglish('Resilient architectures balance latency and consistency.')}
          >
            <IconVolume size={13} />
            <span>Thử EN ({settings.ttsConfig.englishAccent})</span>
          </button>
          <button
            type="button"
            className="gb sm"
            onClick={() => {
              const cfg = settingsRef.current.ttsConfig;
              const chosen = vieneuVoices.find((v) => v.id === cfg.voiceId);
              const labelName = chosen?.name || cfg.voiceName || cfg.voiceId || 'VieNeu';
              previewVieneuVoiceSample(
                'Xin chào, đây là giọng đọc VieNeu 48kHz hỗ trợ học song ngữ trong T-English.',
                cfg.voiceId,
                labelName
              );
            }}
          >
            <IconVolume size={13} />
            <span>Thử VI (VieNeu)</span>
          </button>
          <button
            type="button"
            className="gb sm"
            onClick={() =>
              speakBilingual(
                'Consistency builds unstoppable momentum.',
                'Sự kiên trì tạo nên đà tiến triển không thể ngăn cản.'
              )
            }
          >
            <IconHeadphones size={13} />
            <span>Thử Song ngữ EN → VI</span>
          </button>
          {vieneuStatus.message && (
            <span
              className="tag"
              style={{
                color: vieneuStatus.state === 'ok' ? 'var(--green)' : vieneuStatus.state === 'error' ? 'var(--rose)' : 'var(--cyan)',
                background: vieneuStatus.state === 'ok' ? 'var(--green-s)' : vieneuStatus.state === 'error' ? 'var(--rose-s)' : 'var(--cyan-s)',
              }}
            >
              {vieneuStatus.message}
            </span>
          )}
        </div>

        {vieneuVoices.length > 0 && (
          <div className="grid2">
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                Tìm giọng VieNeu ({filteredVoices.length}/{vieneuVoices.length})
              </span>
              <input
                id="settings-vieneu-voice-search"
                name="vieneuVoiceSearch"
                aria-label="Tìm kiếm giọng đọc VieNeu"
                className="input-field"
                value={voiceFilter}
                placeholder="Lọc theo tên (VD: Khánh An, Nhật Phong, Hải Đăng...)"
                onChange={(e) => setVoiceFilter(e.target.value)}
              />
            </label>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>Giọng VieNeu đang chọn</span>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <select
                  id="settings-vieneu-voice"
                  name="vieneuVoiceId"
                  aria-label="Chọn giọng đọc VieNeu"
                  className="input-field"
                  style={{ flex: 1 }}
                  disabled={filteredVoices.length === 0}
                  value={
                    filteredVoices.length === 0
                      ? ''
                      : filteredVoices.some((v) => v.id === settings.ttsConfig.voiceId)
                        ? settings.ttsConfig.voiceId
                        : filteredVoices[0].id
                  }
                  onChange={(e) => {
                    const chosen = vieneuVoices.find((v) => v.id === e.target.value);
                    updateTts({
                      voiceId: e.target.value,
                      voiceName: chosen?.name ?? e.target.value,
                    });
                  }}
                >
                  {filteredVoices.length === 0 ? (
                    <option value="" disabled>
                      Không tìm thấy giọng phù hợp
                    </option>
                  ) : (
                    filteredVoices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}{v.description ? ` — ${v.description}` : ''}
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  className="gb sm hl"
                  aria-label="Nghe thử giọng VieNeu đang chọn"
                  disabled={filteredVoices.length === 0}
                  onClick={() => {
                    if (filteredVoices.length === 0) return;
                    const cfg = settingsRef.current.ttsConfig;
                    const selectedId = filteredVoices.some((v) => v.id === cfg.voiceId)
                      ? cfg.voiceId
                      : filteredVoices[0].id;
                    const chosen = vieneuVoices.find((v) => v.id === selectedId);
                    const sampleName = chosen?.name || cfg.voiceName || selectedId || 'VieNeu';
                    previewVieneuVoiceSample(
                      `Xin chào, tôi là ${sampleName}. Đây là bản nghe thử giọng VieNeu 48 kilohertz trên T-English.`,
                      selectedId,
                      sampleName
                    );
                  }}
                >
                  <IconVolume size={13} />
                  <span>Nghe thử</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* FSRS & Vocab Notifications Quick Row */}
      <section className="bento-card" style={{ gap: 0, padding: 0, overflow: 'hidden' }}>
        <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--line)', fontWeight: 680, fontSize: 14 }}>
          Thuật toán FSRS v5, Mục tiêu Ngày &amp; Nhắc Từ vựng
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: '1px solid var(--line)', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 600 }}>Desired Retention ({Math.round(settings.desiredRetention * 100)}%)</div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>Tỷ lệ ghi nhớ mục tiêu của FSRS v5 (90% là tối ưu)</div>
          </div>
          <input
            id="settings-desired-retention"
            name="desiredRetention"
            aria-label="Tỷ lệ ghi nhớ mục tiêu FSRS"
            type="range"
            min={80}
            max={97}
            value={Math.round(settings.desiredRetention * 100)}
            onChange={(e) => onUpdateSettings({ desiredRetention: Number(e.target.value) / 100 })}
            style={{ width: 170 }}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: '1px solid var(--line)', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 600 }}>Mục tiêu Thời lượng Hằng ngày</div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>Tích lũy cho lộ trình 1,000 Giờ Nghe–Đọc–Nói</div>
          </div>
          <div className="seg">
            {[15, 25, 45, 60].map((m) => (
              <button key={m} type="button" className={settings.dailyGoalMinutes === m ? 'on' : ''} onClick={() => onUpdateSettings({ dailyGoalMinutes: m })}>
                {m}m
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 600 }}>
              Thông báo Học Từ vựng ({settings.vocabNotifications.enabled ? `Mỗi ${settings.vocabNotifications.intervalMinutes} phút` : 'Đang tắt'})
            </div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              Đẩy thẻ Flashcard/Quiz nổi tự động trên Desktop macOS &amp; trong ứng dụng
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {!hasNativeMacBridge() && notifPermission !== 'unsupported' && notifPermission !== 'granted' && (
              <button
                type="button"
                className="gb sm hl"
                onClick={() => {
                  if (typeof window !== 'undefined' && 'Notification' in window) {
                    void Notification.requestPermission().then((perm) => {
                      setNotifPermission(perm);
                      onShowToast(
                        perm === 'granted'
                          ? 'Đã cấp quyền thông báo trình duyệt cho T-English!'
                          : 'Quyền thông báo trình duyệt chưa được bật — thẻ học nổi trong app vẫn hoạt động bình thường.'
                      );
                    });
                  }
                }}
              >
                Cấp quyền Web Notification
              </button>
            )}
            {onTriggerVocabNotifyNow && (
              <button type="button" className="gb sm" onClick={onTriggerVocabNotifyNow}>
                <IconBellRing size={13} />
                <span>Thử thông báo ngay</span>
              </button>
            )}
            <label className="sw">
              <input
                id="settings-vocab-notify-enabled"
                name="vocabNotificationsEnabled"
                type="checkbox"
                aria-label="Bật tắt thông báo từ vựng"
                checked={settings.vocabNotifications.enabled}
                onChange={(e) =>
                  onUpdateSettings({
                    vocabNotifications: { ...settings.vocabNotifications, enabled: e.target.checked },
                  })
                }
              />
              <i />
            </label>
          </div>
        </div>
      </section>

      {/* AI Tutor & Writing Provider (6 Providers + Live Connection Test) */}
      <section className="bento-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <b style={{ fontSize: 15 }}>Cấu hình AI Tutor, Flashcard Auto-Fill &amp; Writing Provider</b>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              Hỗ trợ 6 engine (Built-in, OpenAI, Gemini, Claude, Local Gateway/agy-forge &amp; Ollama) qua cầu nối native không lỗi CORS
            </div>
          </div>
          <div className="seg seg-wrap">
            {(
              [
                { id: 'builtin', label: 'Built-in Offline' },
                { id: 'openai', label: 'OpenAI' },
                { id: 'gemini', label: 'Gemini' },
                { id: 'claude', label: 'Claude' },
                { id: 'openai-compatible', label: 'Gateway / Local' },
                { id: 'ollama', label: 'Ollama' },
              ] as Array<{ id: AIProvider; label: string }>
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                className={settings.aiConfig.provider === p.id ? 'on' : ''}
                onClick={() => {
                  const defaultModel = defaultModelForProvider(p.id, settings.aiConfig.baseUrl);
                  onUpdateSettings({
                    aiConfig: {
                      ...settings.aiConfig,
                      provider: p.id,
                      model: settings.aiConfig.provider === p.id ? settings.aiConfig.model : defaultModel,
                    },
                  });
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {(settings.aiConfig.provider === 'openai' ||
          settings.aiConfig.provider === 'gemini' ||
          settings.aiConfig.provider === 'claude') && (
          <>
            <div className="grid2">
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>API Key (lưu cục bộ)</span>
                <input
                  id="settings-ai-api-key"
                  name="aiApiKey"
                  aria-label="API Key cho nhà cung cấp AI"
                  type="password"
                  className="input-field"
                  value={settings.aiConfig.apiKey}
                  placeholder={
                    settings.aiConfig.provider === 'claude'
                      ? 'sk-ant-...'
                      : settings.aiConfig.provider === 'gemini'
                        ? 'AIza...'
                        : 'sk-...'
                  }
                  onChange={(e) => onUpdateSettings({ aiConfig: { ...settings.aiConfig, apiKey: e.target.value } })}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>Model</span>
                <input
                  id="settings-ai-model"
                  name="aiModel"
                  aria-label="Tên Model AI"
                  className="input-field"
                  value={settings.aiConfig.model}
                  placeholder="gpt-4.1-mini / gemini-2.5-flash / claude-sonnet-4-6"
                  onChange={(e) => onUpdateSettings({ aiConfig: { ...settings.aiConfig, model: e.target.value } })}
                />
              </label>
            </div>
            <div style={{ padding: '9px 12px', borderRadius: 10, background: 'var(--raised)', border: '1px solid var(--line)', fontSize: 11.5, color: 'var(--amber)' }}>
              API Key chỉ lưu cục bộ trên máy và được tự động loại bỏ khi xuất Backup JSON hoặc đồng bộ MCP.
            </div>
          </>
        )}

        {settings.aiConfig.provider === 'openai-compatible' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>Preset nhanh:</span>
              {GATEWAY_PRESETS.map((pr) => (
                <button
                  key={pr.url}
                  type="button"
                  className={`gb sm ${settings.aiConfig.baseUrl === pr.url ? 'hl' : ''}`}
                  onClick={() => {
                    setDiscoveredModels([]);
                    setModelDiscoverStatus({ state: 'idle', message: '' });
                    onUpdateSettings({
                      aiConfig: { ...settings.aiConfig, baseUrl: pr.url, model: pr.model },
                    });
                  }}
                >
                  {pr.label}
                </button>
              ))}
            </div>
            <div className="grid2">
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>OpenAI-Compatible Base URL</span>
                <input
                  id="settings-gateway-base-url"
                  name="gatewayBaseUrl"
                  aria-label="Địa chỉ OpenAI Compatible Base URL"
                  className="input-field"
                  value={settings.aiConfig.baseUrl ?? 'http://127.0.0.1:24180/v1'}
                  placeholder="http://127.0.0.1:24180/v1"
                  onChange={(e) => onUpdateSettings({ aiConfig: { ...settings.aiConfig, baseUrl: e.target.value } })}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>Model Name</span>
                <input
                  id="settings-gateway-model"
                  name="gatewayModel"
                  aria-label="Tên Model trên Gateway"
                  className="input-field"
                  value={settings.aiConfig.model}
                  placeholder="codex-gpt-6.1-terra / deepseek-chat / gpt-4o-mini"
                  onChange={(e) => onUpdateSettings({ aiConfig: { ...settings.aiConfig, model: e.target.value } })}
                />
              </label>
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>Bearer Token / API Key (bỏ trống nếu gateway cục bộ không yêu cầu)</span>
              <input
                id="settings-gateway-token"
                name="gatewayToken"
                aria-label="Bearer Token cho Local Gateway"
                type="password"
                className="input-field"
                value={settings.aiConfig.apiKey}
                placeholder="sk-... hoặc để trống"
                onChange={(e) => onUpdateSettings({ aiConfig: { ...settings.aiConfig, apiKey: e.target.value } })}
              />
            </label>
          </div>
        )}

        {settings.aiConfig.provider === 'ollama' && (
          <div className="grid2">
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>Ollama Endpoint</span>
              <input
                id="settings-ollama-url"
                name="ollamaUrl"
                aria-label="Địa chỉ Ollama Endpoint"
                className="input-field"
                value={settings.aiConfig.ollamaUrl}
                onChange={(e) => onUpdateSettings({ aiConfig: { ...settings.aiConfig, ollamaUrl: e.target.value } })}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>Local Model Name</span>
              <input
                id="settings-ollama-model"
                name="ollamaModel"
                aria-label="Tên Model Ollama Local"
                className="input-field"
                value={settings.aiConfig.model}
                placeholder="llama3.2 / qwen2.5"
                onChange={(e) => onUpdateSettings({ aiConfig: { ...settings.aiConfig, model: e.target.value } })}
              />
            </label>
          </div>
        )}

        {settings.aiConfig.provider !== 'builtin' && discoveredModels.length > 0 && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>
              Chọn nhanh Model khả dụng ({discoveredModels.length} models đã nạp)
            </span>
            <select
              id="settings-ai-discovered-model"
              name="aiDiscoveredModel"
              aria-label="Chọn Model AI từ danh sách đã nạp"
              className="input-field mono"
              value={discoveredModels.includes(settings.aiConfig.model.trim()) ? settings.aiConfig.model.trim() : ''}
              onChange={(e) => {
                if (e.target.value) {
                  onUpdateSettings({ aiConfig: { ...settings.aiConfig, model: e.target.value } });
                }
              }}
            >
              {!discoveredModels.includes(settings.aiConfig.model.trim()) && (
                <option value="">-- Đang dùng tùy chỉnh: {settings.aiConfig.model || '(chưa nhập)'} --</option>
              )}
              {discoveredModels.map((modelId) => (
                <option key={modelId} value={modelId}>
                  {modelId}
                </option>
              ))}
            </select>
          </label>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="gb sm hl"
            disabled={aiTestStatus.state === 'checking'}
            onClick={() => void handleTestAI()}
          >
            <IconSparkles size={13} />
            <span>{aiTestStatus.state === 'checking' ? 'Đang kiểm tra...' : 'Kiểm tra kết nối AI'}</span>
          </button>
          {settings.aiConfig.provider !== 'builtin' && (
            <button
              type="button"
              className="gb sm"
              disabled={loadingModels}
              onClick={() => void handleFetchModels()}
            >
              <span>{loadingModels ? 'Đang nạp model...' : 'Nạp danh sách Model'}</span>
            </button>
          )}
          {modelDiscoverStatus.message && (
            <span
              className="tag"
              style={{
                color: modelDiscoverStatus.state === 'ok' ? 'var(--green)' : modelDiscoverStatus.state === 'error' ? 'var(--rose)' : 'var(--cyan)',
                background: modelDiscoverStatus.state === 'ok' ? 'var(--green-s)' : modelDiscoverStatus.state === 'error' ? 'var(--rose-s)' : 'var(--cyan-s)',
              }}
            >
              {modelDiscoverStatus.message}
            </span>
          )}
          {aiTestStatus.message && (
            <span
              className="tag"
              style={{
                color: aiTestStatus.state === 'ok' ? 'var(--green)' : aiTestStatus.state === 'error' ? 'var(--rose)' : 'var(--cyan)',
                background: aiTestStatus.state === 'ok' ? 'var(--green-s)' : aiTestStatus.state === 'error' ? 'var(--rose-s)' : 'var(--cyan-s)',
              }}
            >
              {aiTestStatus.message}
            </span>
          )}
        </div>
      </section>

      {/* MCP Integration Hub (Model Context Protocol v6.0 — 23 Tools, 6 Resources, 4 Prompts) */}
      <section className="bento-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <b style={{ fontSize: 15 }}>MCP Server &amp; Two-Way Live Sync (v6.0 · 23 Tools · 6 Resources · 4 Prompts)</b>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              Cho phép Antigravity / Claude / Cursor / Codex đọc True Retention, sửa/xóa/xuất Anki CSV, tra từ điển, phát âm TTS và cấu hình Vocab HUD
            </div>
          </div>
          <span
            className={`pill-stat ${mcpStatus?.stateExists ? 'green' : 'cyan'}`}
          >
            {mcpStatus?.available
              ? mcpStatus.stateExists
                ? `MCP Synced (${Math.max(1, Math.round(mcpStatus.stateBytes / 1024))} KB${mcpStatus.pendingInboxCount > 0 ? ` · ${mcpStatus.pendingInboxCount} queued` : ''})`
                : 'Native Bridge sẵn sàng'
              : 'Stdio MCP Ready'}
          </span>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
          {[
            'get_learning_dashboard',
            'list_due_cards',
            'add_flashcard',
            'batch_add_flashcards',
            'edit_flashcard',
            'delete_flashcard',
            'review_flashcard',
            'export_anki_csv',
            'list_decks',
            'search_dictionary',
            'speak_text',
            'update_vocab_notifications',
            'get_retention_analytics',
            'suspend_or_bury_card',
            'trigger_vocab_hud',
            'analyze_english_text',
            'analyze_speaking_transcript',
            'grade_ielts_writing',
            'lookup_collocations_and_roots',
            'get_known_words_stats',
            'manage_memory_ledger',
            'generate_study_plan',
            'import_reading_article',
          ].map((tool) => (
            <span key={tool} className="tag mono">{tool}</span>
          ))}
        </div>

        <pre
          className="mono"
          style={{
            padding: '10px 12px',
            borderRadius: 12,
            background: 'var(--raised)',
            border: '1px solid var(--line)',
            fontSize: 11.5,
            overflowX: 'auto',
            color: 'var(--text)',
          }}
        >
          {mcpSnippetJson}
        </pre>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="pb sm" onClick={() => void handleCopyMcpConfig()}>
            Sao chép cấu hình MCP JSON
          </button>
          <button type="button" className="gb sm" onClick={() => void handleSyncMcpNow()}>
            Đồng bộ dữ liệu sang MCP ngay
          </button>
          <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
            Lệnh chạy nhanh: <kbd>npm run mcp</kbd> · HTTP: <kbd>npm run mcp:http</kbd>
          </span>
        </div>

        {/* Muse Remote MCP Control Card (Loopback 127.0.0.1:54848 + Tailscale Guard) */}
        <div
          style={{
            marginTop: 12,
            padding: 12,
            borderRadius: 12,
            background: 'var(--raised)',
            border: '1px solid var(--line)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div>
              <b style={{ fontSize: 13.5 }}>Muse Remote MCP (Tailscale · Port 54848)</b>
              <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                Streamable HTTP an toàn qua Tailscale với Bearer token riêng (0600) và phân quyền 3 tầng
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className={`pill-stat ${museStatus ? (museStatus.enabled ? 'green' : 'rose') : 'cyan'}`}>
                {museStatus
                  ? museStatus.enabled
                    ? `Bật · ${museStatus.toolsAllowedCount}/${museStatus.toolsTotalCount} tools`
                    : 'Đang tắt'
                  : 'HTTP Bridge chưa bật'}
              </span>
              {museStatus ? (
                <button
                  type="button"
                  className={museStatus.enabled ? 'gb sm' : 'pb sm'}
                  disabled={museLoading}
                  onClick={() => void handleUpdateMuseConfig({ enabled: !museStatus.enabled })}
                >
                  {museStatus.enabled ? 'Tắt Remote' : 'Bật Remote'}
                </button>
              ) : (
                <button
                  type="button"
                  className="gb sm"
                  disabled={museLoading}
                  onClick={() => void loadMuseStatus(false)}
                >
                  {museLoading ? 'Đang kết nối...' : 'Kết nối Bridge'}
                </button>
              )}
            </div>
          </div>

          {museError && !museStatus && (
            <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
              {museError} Endpoint: <span className="mono">http://127.0.0.1:54848/muse/mcp</span>
            </div>
          )}

          {museStatus && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 11.5, color: 'var(--muted)', marginRight: 4 }}>Quyền truy cập:</span>
                {(
                  [
                    { id: 'read_only', label: 'Read-Only (Mặc định)' },
                    { id: 'safe_control', label: 'Safe Control' },
                    { id: 'full', label: 'Full Access' },
                  ] as const
                ).map((tier) => (
                  <button
                    key={tier.id}
                    type="button"
                    className={museStatus.permission === tier.id ? 'pb sm' : 'gb sm'}
                    disabled={museLoading}
                    onClick={() => void handleUpdateMuseConfig({ permission: tier.id })}
                  >
                    {tier.label}
                  </button>
                ))}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11.5 }}>
                <span style={{ color: 'var(--muted)' }}>Token ({museStatus.tokenSource}):</span>
                <code className="tag mono">{museRevealedToken ?? museStatus.tokenMasked}</code>
                <button type="button" className="gb sm" disabled={museLoading} onClick={() => void handleToggleRevealMuseToken()}>
                  {museRevealedToken ? 'Ẩn' : 'Hiện'}
                </button>
                <button type="button" className="gb sm" disabled={museLoading} onClick={() => void handleCopyMuseToken()}>
                  Sao chép Token
                </button>
                <button type="button" className="gb sm" disabled={museLoading} onClick={() => void handleRotateMuseToken()}>
                  Xoay vòng Token
                </button>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11.5 }}>
                <code className="tag mono">{museStatus.endpoint}</code>
                <button
                  type="button"
                  className="gb sm"
                  onClick={() => void handleCopyMuseText(museStatus.endpoint, 'Muse Endpoint URL')}
                >
                  Copy Endpoint
                </button>
                <button
                  type="button"
                  className="gb sm"
                  onClick={() => void handleCopyMuseText(museStatus.tailscaleServeCommand, 'lệnh tailscale serve')}
                >
                  Copy lệnh Tailscale Serve
                </button>
              </div>
            </>
          )}
        </div>
      </section>

      {/* Export / Import / Profile Reset */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button type="button" className="pb" onClick={handleDownloadAnki}>
          <IconDownload size={14} />
          <span>Xuất {cards.length} thẻ Anki (.csv)</span>
        </button>
        {fullState && (
          <button type="button" className="gb" onClick={handleExportBackup}>
            <IconDownload size={14} />
            <span>Xuất Backup JSON</span>
          </button>
        )}
        {onImportBackup && (
          <>
            <input
              ref={fileInputRef}
              id="settings-import-backup-file"
              name="importBackupFile"
              aria-label="Chọn file sao lưu JSON để khôi phục"
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              onChange={handleImportFileChange}
            />
            <button type="button" className="gb" onClick={() => fileInputRef.current?.click()}>
              <IconUpload size={14} />
              <span>Nhập Backup JSON</span>
            </button>
          </>
        )}
        {onCleanStart && (
          <button type="button" className="gb" style={{ color: 'var(--cyan)' }} onClick={() => { importSeq.current++; setPendingProfile('clean'); }}>
            Bắt đầu Hồ sơ Mới (0 giờ · 0 Streak)
          </button>
        )}
        <button type="button" className="gb" style={{ color: 'var(--rose)' }} onClick={() => { importSeq.current++; setPendingProfile('reset'); }}>
          Khôi phục dữ liệu mẫu mặc định
        </button>
      </div>
      {pendingProfile && (
        <section className="bento-card" aria-label="Xác nhận thay hồ sơ">
          <b>{pendingProfile === 'clean' ? 'Bắt đầu hồ sơ mới' : pendingProfile === 'reset' ? 'Dùng dữ liệu mẫu' : 'Khôi phục bản sao'}</b>
          {typeof pendingProfile === 'object' && (
            <span>{pendingProfile.cards.length} thẻ · {pendingProfile.reviewHistory.length} lượt ôn · {Object.keys(pendingProfile.writingDrafts).length} bản nháp</span>
          )}
          <span>Thao tác này thay thế tiến độ hiện tại. Hãy xuất bản sao nếu muốn giữ lại dữ liệu cũ.</span>
          <span>Giữ nguyên cấu hình AI và giọng đọc VieNeu trên máy này.</span>
          {(pendingProfile === 'clean' || pendingProfile === 'reset') && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--muted)' }}>
              <input
                type="checkbox"
                checked={clearConfigsOnReset}
                onChange={(e) => setClearConfigsOnReset(e.target.checked)}
              />
              <span>Đồng thời xóa sạch API Key AI &amp; cấu hình VieNeu</span>
            </label>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button type="button" className="gb" onClick={() => { setPendingProfile(null); setClearConfigsOnReset(false); }}>Hủy thay đổi</button>
            <button type="button" className="pb" onClick={() => {
              if (pendingProfile === 'clean') onCleanStart?.(clearConfigsOnReset);
              else if (pendingProfile === 'reset') onResetAll(clearConfigsOnReset);
              else {
                onImportBackup?.({ ...pendingProfile, settings: { ...pendingProfile.settings,
                  aiConfig: settings.aiConfig, ttsConfig: settings.ttsConfig } });
                onShowToast('Đã khôi phục tiến độ từ bản sao.');
              }
              setPendingProfile(null);
              setClearConfigsOnReset(false);
            }}>Xác nhận thay hồ sơ</button>
          </div>
        </section>
      )}
    </div>
  );
};
