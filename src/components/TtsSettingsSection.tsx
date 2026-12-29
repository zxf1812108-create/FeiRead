import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, Trash2, Volume2 } from 'lucide-react';
import {
  AZURE_EN_VOICES,
  AZURE_ZH_VOICES,
  clearTtsCache,
  getTtsCacheStats,
  resolveSiliconFlowTtsKey,
  SF_COSYVOICE_VOICES,
  TTS_RATE_OPTIONS,
  TtsConfig,
  TtsEngineId,
} from '../utils/ttsService';
import {
  clearStoredTtsAzureKey,
  clearStoredTtsSiliconFlowKey,
  hasStoredTtsAzureKey,
  saveStoredTtsAzureKey,
  saveStoredTtsSiliconFlowKey,
} from '../utils/secureSecret';

interface TtsSettingsSectionProps {
  config: TtsConfig;
  onChange: (next: TtsConfig) => void;
  onPreview: (cfg: TtsConfig) => void;
  isPreviewPlaying: boolean;
  onStopPreview: () => void;
}

function formatCacheSize(bytes: number): string {
  if (bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const TtsSettingsSection: React.FC<TtsSettingsSectionProps> = ({
  config,
  onChange,
  onPreview,
  isPreviewPlaying,
  onStopPreview,
}) => {
  const [azureKeyInput, setAzureKeyInput] = useState('');
  const [hasAzureKey, setHasAzureKey] = useState(false);
  const [sfKeyInput, setSfKeyInput] = useState('');
  const [sfKeySource, setSfKeySource] = useState<'tts' | 'translate' | 'asr' | 'none'>('none');
  const [savingKey, setSavingKey] = useState(false);
  const [keyTip, setKeyTip] = useState<string | null>(null);
  const [cacheStats, setCacheStats] = useState<{ count: number; totalBytes: number }>({
    count: 0,
    totalBytes: 0,
  });
  const [clearingCache, setClearingCache] = useState(false);

  const refreshStatus = useCallback(async () => {
    const [azureOk, sfResolved, stats] = await Promise.all([
      hasStoredTtsAzureKey(),
      resolveSiliconFlowTtsKey(),
      getTtsCacheStats(),
    ]);
    setHasAzureKey(azureOk);
    setSfKeySource(sfResolved.source);
    setCacheStats(stats);
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus, config.engine]);

  const showKeyTip = (msg: string) => {
    setKeyTip(msg);
    window.setTimeout(() => setKeyTip(null), 2200);
  };

  const handleSaveAzureKey = async () => {
    const trimmed = azureKeyInput.trim();
    if (!trimmed) return;
    setSavingKey(true);
    const ok = await saveStoredTtsAzureKey(trimmed);
    setSavingKey(false);
    if (ok) {
      setAzureKeyInput('');
      setHasAzureKey(true);
      showKeyTip('Azure Key 已加密保存');
    } else {
      showKeyTip('保存失败，请重试');
    }
  };

  const handleClearAzureKey = async () => {
    await clearStoredTtsAzureKey();
    setHasAzureKey(false);
    setAzureKeyInput('');
    showKeyTip('已清除 Azure Key');
  };

  const handleSaveSfKey = async () => {
    const trimmed = sfKeyInput.trim();
    if (!trimmed) return;
    setSavingKey(true);
    const ok = await saveStoredTtsSiliconFlowKey(trimmed);
    setSavingKey(false);
    if (ok) {
      setSfKeyInput('');
      setSfKeySource('tts');
      showKeyTip('硅基流动 Key 已加密保存');
    } else {
      showKeyTip('保存失败，请重试');
    }
  };

  const handleClearSfKey = async () => {
    await clearStoredTtsSiliconFlowKey();
    const resolved = await resolveSiliconFlowTtsKey();
    setSfKeySource(resolved.source);
    setSfKeyInput('');
    showKeyTip(resolved.source !== 'none' ? '已清除独立 Key（继续复用已有 Key）' : '已清除硅基流动 Key');
  };

  const handleClearCache = async () => {
    setClearingCache(true);
    await clearTtsCache();
    setCacheStats({ count: 0, totalBytes: 0 });
    setClearingCache(false);
    showKeyTip('已清空语音缓存');
  };

  const engines: Array<{ id: TtsEngineId; label: string }> = [
    { id: 'azure', label: 'Azure F0' },
    { id: 'siliconflow', label: '硅基流动' },
    { id: 'system', label: '系统离线' },
  ];

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between px-0.5">
        <h3 className="text-[13.5px] font-medium text-[var(--fei-text-primary)]">
          AI 朗读
        </h3>
        {keyTip && (
          <span className="text-[12px] text-[var(--fei-text-muted)]">{keyTip}</span>
        )}
      </div>

      <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] divide-y divide-[var(--fei-border)] overflow-hidden">
        {/* 工具栏按钮开关 */}
        <div className="flex items-center justify-between gap-3 px-3.5 h-11">
          <span className="text-[13.5px] font-medium text-[var(--fei-text-primary)]">
            阅读工具栏显示朗读按钮
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={config.enabled}
            aria-label="切换阅读工具栏 AI 朗读按钮"
            onClick={() => onChange({ ...config, enabled: !config.enabled })}
            className={`relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full border transition-colors duration-150 cursor-pointer ${
              config.enabled
                ? 'bg-[var(--fei-switch-track-on)] border-[var(--fei-switch-track-on)]'
                : 'bg-[var(--fei-switch-track-off)] border-[var(--fei-border-strong)]'
            }`}
          >
            <span
              className={`inline-block h-[16px] w-[16px] rounded-full transition-transform duration-150 ${
                config.enabled
                  ? 'translate-x-[20px] bg-[var(--fei-switch-thumb-on)]'
                  : 'translate-x-[2px] bg-[var(--fei-switch-thumb-off)]'
              }`}
            />
          </button>
        </div>

        {/* 引擎选择 */}
        <div className="px-3.5 py-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] text-[var(--fei-text-secondary)]">朗读引擎</span>
            <div className="inline-flex rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] p-0.5">
              {engines.map((item) => {
                const active = config.engine === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onChange({ ...config, engine: item.id })}
                    className={`px-2.5 h-7 rounded-md text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-[var(--fei-bg-selected)] text-[var(--fei-text-primary)] border border-transparent eink:border-[var(--fei-border-strong)]'
                        : 'text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)]'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>

          {config.engine === 'azure' && (
            <div className="space-y-2.5 pt-1">
              <div className="flex items-center gap-2">
                <label className="w-[70px] shrink-0 text-[12.5px] text-[var(--fei-text-muted)]">
                  Region
                </label>
                <input
                  type="text"
                  value={config.azureRegion}
                  onChange={(e) => onChange({ ...config, azureRegion: e.target.value.trim().toLowerCase() })}
                  placeholder="eastasia / southeastasia / eastus"
                  className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12.5px] text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)]/60 focus:outline-none focus:border-[var(--fei-border-strong)]"
                />
              </div>

              <div className="flex items-center gap-2">
                <label className="w-[70px] shrink-0 text-[12.5px] text-[var(--fei-text-muted)]">
                  API Key
                </label>
                <input
                  type="password"
                  value={azureKeyInput}
                  onChange={(e) => setAzureKeyInput(e.target.value)}
                  placeholder={hasAzureKey ? '已安全保存，留空不修改' : '输入 Azure Speech Key'}
                  className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12.5px] text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)]/60 focus:outline-none focus:border-[var(--fei-border-strong)]"
                />
                {azureKeyInput.trim() ? (
                  <button
                    type="button"
                    disabled={savingKey}
                    onClick={() => void handleSaveAzureKey()}
                    className="h-8 px-2.5 rounded-lg border border-[var(--fei-border-strong)] bg-[var(--fei-bg-surface)] text-[12px] font-medium text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    保存
                  </button>
                ) : hasAzureKey ? (
                  <button
                    type="button"
                    onClick={() => void handleClearAzureKey()}
                    className="h-8 px-2.5 rounded-lg border border-[var(--fei-border)] text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] shrink-0 cursor-pointer"
                  >
                    清除
                  </button>
                ) : null}
              </div>

              <div className="flex items-center gap-2">
                <label className="w-[70px] shrink-0 text-[12.5px] text-[var(--fei-text-muted)]">
                  中文音色
                </label>
                <select
                  value={config.azureZhVoice}
                  onChange={(e) => onChange({ ...config, azureZhVoice: e.target.value })}
                  className="flex-1 min-w-0 h-8 px-2 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12.5px] text-[var(--fei-text-primary)] focus:outline-none focus:border-[var(--fei-border-strong)]"
                >
                  {AZURE_ZH_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2">
                <label className="w-[70px] shrink-0 text-[12.5px] text-[var(--fei-text-muted)]">
                  英文音色
                </label>
                <select
                  value={config.azureEnVoice}
                  onChange={(e) => onChange({ ...config, azureEnVoice: e.target.value })}
                  className="flex-1 min-w-0 h-8 px-2 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12.5px] text-[var(--fei-text-primary)] focus:outline-none focus:border-[var(--fei-border-strong)]"
                >
                  {AZURE_EN_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>

              <p className="text-[11.5px] text-[var(--fei-text-muted)] leading-relaxed">
                Azure F0 每月 50 万字符免费 Neural TTS。朗读时会将当前待读文本发送至微软 Azure 合成语音，Key 仅加密保存在本机。
              </p>
            </div>
          )}

          {config.engine === 'siliconflow' && (
            <div className="space-y-2.5 pt-1">
              <div className="flex items-center gap-2">
                <label className="w-[70px] shrink-0 text-[12.5px] text-[var(--fei-text-muted)]">
                  API Key
                </label>
                <input
                  type="password"
                  value={sfKeyInput}
                  onChange={(e) => setSfKeyInput(e.target.value)}
                  placeholder={
                    sfKeySource === 'tts'
                      ? '已安全保存，留空不修改'
                      : sfKeySource === 'translate'
                        ? '自动复用「AI 翻译」中的硅基流动 Key'
                        : sfKeySource === 'asr'
                          ? '自动复用「语音转写」中的硅基流动 Key'
                          : '输入硅基流动 API Key'
                  }
                  className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12.5px] text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)]/60 focus:outline-none focus:border-[var(--fei-border-strong)]"
                />
                {sfKeyInput.trim() ? (
                  <button
                    type="button"
                    disabled={savingKey}
                    onClick={() => void handleSaveSfKey()}
                    className="h-8 px-2.5 rounded-lg border border-[var(--fei-border-strong)] bg-[var(--fei-bg-surface)] text-[12px] font-medium text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    保存
                  </button>
                ) : sfKeySource === 'tts' ? (
                  <button
                    type="button"
                    onClick={() => void handleClearSfKey()}
                    className="h-8 px-2.5 rounded-lg border border-[var(--fei-border)] text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] shrink-0 cursor-pointer"
                  >
                    清除
                  </button>
                ) : null}
              </div>

              <div className="flex items-center gap-2">
                <label className="w-[70px] shrink-0 text-[12.5px] text-[var(--fei-text-muted)]">
                  中文音色
                </label>
                <select
                  value={config.sfZhVoice}
                  onChange={(e) => onChange({ ...config, sfZhVoice: e.target.value })}
                  className="flex-1 min-w-0 h-8 px-2 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12.5px] text-[var(--fei-text-primary)] focus:outline-none focus:border-[var(--fei-border-strong)]"
                >
                  {SF_COSYVOICE_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2">
                <label className="w-[70px] shrink-0 text-[12.5px] text-[var(--fei-text-muted)]">
                  英文音色
                </label>
                <select
                  value={config.sfEnVoice}
                  onChange={(e) => onChange({ ...config, sfEnVoice: e.target.value })}
                  className="flex-1 min-w-0 h-8 px-2 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12.5px] text-[var(--fei-text-primary)] focus:outline-none focus:border-[var(--fei-border-strong)]"
                >
                  {SF_COSYVOICE_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>

              <p className="text-[11.5px] text-[var(--fei-text-muted)] leading-relaxed">
                CosyVoice2 国内直连、中文听感自然。若已在 AI 翻译或语音转写中填写硅基流动 Key，留空即可自动复用。
              </p>
            </div>
          )}

          {config.engine === 'system' && (
            <p className="text-[11.5px] text-[var(--fei-text-muted)] leading-relaxed pt-0.5">
              使用设备自带离线语音引擎，无需 API Key 与网络，不上传任何文档内容。
            </p>
          )}
        </div>

        {/* 默认语速 */}
        <div className="flex items-center justify-between gap-3 px-3.5 h-11">
          <span className="text-[13px] text-[var(--fei-text-secondary)]">默认语速</span>
          <div className="inline-flex rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] p-0.5">
            {TTS_RATE_OPTIONS.map((r) => {
              const active = Math.abs(config.rate - r) < 0.05;
              return (
                <button
                  key={r}
                  type="button"
                  onClick={() => onChange({ ...config, rate: r })}
                  className={`px-2 h-7 rounded-md text-[12px] font-medium tabular-nums transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--fei-bg-selected)] text-[var(--fei-text-primary)] border border-transparent eink:border-[var(--fei-border-strong)]'
                      : 'text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)]'
                  }`}
                >
                  {r}x
                </button>
              );
            })}
          </div>
        </div>

        {/* 自动翻页 */}
        <div className="flex items-center justify-between gap-3 px-3.5 h-11">
          <span className="text-[13px] text-[var(--fei-text-secondary)]">
            页头连读时自动跟随翻页
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={config.autoTurnPage}
            aria-label="切换页头连读自动跟随翻页"
            onClick={() => onChange({ ...config, autoTurnPage: !config.autoTurnPage })}
            className={`relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full border transition-colors duration-150 cursor-pointer ${
              config.autoTurnPage
                ? 'bg-[var(--fei-switch-track-on)] border-[var(--fei-switch-track-on)]'
                : 'bg-[var(--fei-switch-track-off)] border-[var(--fei-border-strong)]'
            }`}
          >
            <span
              className={`inline-block h-[16px] w-[16px] rounded-full transition-transform duration-150 ${
                config.autoTurnPage
                  ? 'translate-x-[20px] bg-[var(--fei-switch-thumb-on)]'
                  : 'translate-x-[2px] bg-[var(--fei-switch-thumb-off)]'
              }`}
            />
          </button>
        </div>

        {/* 失败回退 */}
        {config.engine !== 'system' && (
          <div className="flex items-center justify-between gap-3 px-3.5 h-11">
            <span className="text-[13px] text-[var(--fei-text-secondary)]">
              云端失败时自动回退系统语音
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={config.fallbackToSystem}
              aria-label="切换云端失败时自动回退系统语音"
              onClick={() => onChange({ ...config, fallbackToSystem: !config.fallbackToSystem })}
              className={`relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full border transition-colors duration-150 cursor-pointer ${
                config.fallbackToSystem
                  ? 'bg-[var(--fei-switch-track-on)] border-[var(--fei-switch-track-on)]'
                  : 'bg-[var(--fei-switch-track-off)] border-[var(--fei-border-strong)]'
              }`}
            >
              <span
                className={`inline-block h-[16px] w-[16px] rounded-full transition-transform duration-150 ${
                  config.fallbackToSystem
                    ? 'translate-x-[20px] bg-[var(--fei-switch-thumb-on)]'
                    : 'translate-x-[2px] bg-[var(--fei-switch-thumb-off)]'
                }`}
              />
            </button>
          </div>
        )}

        {/* 试听与缓存 */}
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
          <button
            type="button"
            onClick={() => (isPreviewPlaying ? onStopPreview() : onPreview(config))}
            className="h-8 px-3 rounded-lg border border-[var(--fei-border)] bg-[var(--fei-bg-surface)] text-[12.5px] font-medium text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <Volume2 className="w-3.5 h-3.5" strokeWidth={1.9} />
            <span>{isPreviewPlaying ? '停止试听' : '试听效果'}</span>
          </button>

          <button
            type="button"
            disabled={clearingCache || cacheStats.count === 0}
            onClick={() => void handleClearCache()}
            className="h-8 px-2.5 rounded-lg text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-default transition-colors"
          >
            {clearingCache ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Trash2 className="w-3.5 h-3.5" strokeWidth={1.8} />
            )}
            <span className="tabular-nums">
              缓存 {formatCacheSize(cacheStats.totalBytes)}
            </span>
          </button>
        </div>
      </div>
    </section>
  );
};
