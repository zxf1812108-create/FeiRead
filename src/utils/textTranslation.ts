import { Capacitor } from '@capacitor/core';
import { ASR_PRESETS, loadAsrConfig } from './audioTranscription';
import { getStoredAsrToken, getStoredTranslateToken } from './secureSecret';

export type TranslatePresetId =
  | 'reuse-asr'
  | 'siliconflow'
  | 'groq'
  | 'gemini'
  | 'zhipu'
  | 'deepseek'
  | 'custom';

export interface TranslateServiceConfig {
  preset: TranslatePresetId;
  endpoint: string;
  model: string;
  prompt: string;
}

export interface TranslatePresetDefinition {
  id: TranslatePresetId;
  label: string;
  shortLabel: string;
  endpoint: string;
  model: string;
  hint: string;
}

export const DEFAULT_TRANSLATE_PROMPT = [
  '请将以下英文准确、自然地翻译成简体中文。',
  '输出格式：',
  '1. 第一段直接给出中文译文，不要加“译文：”等前缀或多余寒暄。',
  '2. 译文后空一行，仅在确实存在以下内容时，用无序列表简要解释：',
  '- 无法直译或容易误解的习语、俗语、固定短语（如动词短语、俚语、文化典故）。',
  '- b2和c1级别难词、熟词僻义。',
  '- 忽略常见基础词和简单组合词。',
  '- 格式为：`- **词/短语**：简短中文释义（习语/俗语可顺带点出本义或语境，1句话内）`。',
  '- 对于c2及以上级别难词，从词根和词源角度解释其含义',
].join('\n');

export const TRANSLATE_PRESETS: Record<TranslatePresetId, TranslatePresetDefinition> = {
  'reuse-asr': {
    id: 'reuse-asr',
    label: '复用导入 Key',
    shortLabel: '复用导入',
    endpoint: '',
    model: '',
    hint: '自动复用「导入」里已保存的硅基流动 / Groq API Key',
  },
  siliconflow: {
    id: 'siliconflow',
    label: '硅基流动',
    shortLabel: '硅基流动',
    endpoint: 'https://api.siliconflow.cn/v1/chat/completions',
    model: 'Qwen/Qwen2.5-7B-Instruct',
    hint: '国内直连免代理，可选平台 Free 模型',
  },
  groq: {
    id: 'groq',
    label: 'Groq',
    shortLabel: 'Groq',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    model: 'llama-3.1-8b-instant',
    hint: '响应极快，免费额度充裕（国内网络需代理）',
  },
  gemini: {
    id: 'gemini',
    label: 'Gemini',
    shortLabel: 'Gemini',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    model: 'gemini-2.5-flash',
    hint: '可用 AI Pro 每月 $10 API 赠金，可选 Flash / Flash-Lite（国内网络需代理）',
  },
  zhipu: {
    id: 'zhipu',
    label: '智谱 GLM',
    shortLabel: '智谱',
    endpoint: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    model: 'glm-4-flash',
    hint: '国内直连，glm-4-flash 支持免费调用',
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    shortLabel: 'DeepSeek',
    endpoint: 'https://api.deepseek.com/v1/chat/completions',
    model: 'deepseek-chat',
    hint: '译文自然精准（需 DeepSeek API Key）',
  },
  custom: {
    id: 'custom',
    label: '自定义',
    shortLabel: '自定义',
    endpoint: '',
    model: '',
    hint: '兼容任何 OpenAI /chat/completions 接口',
  },
};

export const TRANSLATE_PRESET_ORDER: TranslatePresetId[] = [
  'siliconflow',
  'groq',
  'zhipu',
  'deepseek',
  'gemini',
  'custom',
];

const TRANSLATE_CONFIG_KEY = 'feiread_translate_config_v1';
const TRANSLATE_DEFAULT_PROMPT_KEY = 'feiread_translate_default_prompt_v1';

export function loadDefaultTranslatePrompt(): string {
  try {
    const raw = localStorage.getItem(TRANSLATE_DEFAULT_PROMPT_KEY);
    if (typeof raw === 'string' && raw.trim()) {
      return raw.trim();
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_TRANSLATE_PROMPT;
}

export function saveDefaultTranslatePrompt(prompt: string): string {
  const cleaned = prompt.trim();
  if (!cleaned) return loadDefaultTranslatePrompt();
  try {
    localStorage.setItem(TRANSLATE_DEFAULT_PROMPT_KEY, cleaned);
  } catch {
    // ignore storage errors
  }
  return cleaned;
}

function resolveFallbackConcretePreset(): TranslatePresetId {
  const asrPreset = loadAsrConfig().preset;
  if (asrPreset === 'groq') return 'groq';
  if (asrPreset === 'custom') return 'custom';
  return 'siliconflow';
}

export function loadTranslateConfig(): TranslateServiceConfig {
  const defaultPrompt = loadDefaultTranslatePrompt();
  try {
    const raw = localStorage.getItem(TRANSLATE_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<TranslateServiceConfig>;
      const preset: TranslatePresetId =
        parsed.preset && parsed.preset !== 'reuse-asr' && parsed.preset in TRANSLATE_PRESETS
          ? (parsed.preset as TranslatePresetId)
          : resolveFallbackConcretePreset();
      const def = TRANSLATE_PRESETS[preset];
      return {
        preset,
        endpoint:
          typeof parsed.endpoint === 'string' && parsed.endpoint.trim()
            ? parsed.endpoint.trim()
            : def.endpoint,
        model:
          typeof parsed.model === 'string' && parsed.model.trim()
            ? parsed.model.trim()
            : def.model,
        prompt:
          typeof parsed.prompt === 'string' && parsed.prompt.trim()
            ? parsed.prompt.trim()
            : defaultPrompt,
      };
    }
  } catch {
    // ignore storage errors
  }
  const fallbackPreset = resolveFallbackConcretePreset();
  const fallbackDef = TRANSLATE_PRESETS[fallbackPreset];
  return {
    preset: fallbackPreset,
    endpoint: fallbackDef.endpoint,
    model: fallbackDef.model,
    prompt: defaultPrompt,
  };
}

export function saveTranslateConfig(cfg: TranslateServiceConfig): void {
  try {
    localStorage.setItem(TRANSLATE_CONFIG_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage errors
  }
}

function isLocalOrLanHttpUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
    if (/^10\./.test(h) || /^192\.168\./.test(h)) return true;
    const m = h.match(/^172\.(\d+)\./);
    if (m) {
      const oct = Number(m[1]);
      if (oct >= 16 && oct <= 31) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function deriveChatEndpointFromAsr(asrEndpoint: string): string {
  const clean = (asrEndpoint || '').trim();
  if (!clean) return '';
  if (/\/audio\/transcriptions\/?$/i.test(clean)) {
    return clean.replace(/\/audio\/transcriptions\/?$/i, '/chat/completions');
  }
  return clean;
}

export interface ResolvedTranslateTarget {
  endpoint: string;
  model: string;
  token: string;
  prompt: string;
  sourceLabel: string;
  reusingAsrToken: boolean;
}

export async function resolveTranslateTarget(
  cfg: TranslateServiceConfig
): Promise<ResolvedTranslateTarget> {
  const prompt = (cfg.prompt || '').trim() || loadDefaultTranslatePrompt();
  const ownToken = await getStoredTranslateToken();
  const asrCfg = loadAsrConfig();
  const asrToken = await getStoredAsrToken();

  if (cfg.preset === 'reuse-asr') {
    if (asrCfg.preset === 'siliconflow') {
      return {
        endpoint: TRANSLATE_PRESETS.siliconflow.endpoint,
        model: cfg.model.trim() || TRANSLATE_PRESETS.siliconflow.model,
        token: ownToken || asrToken,
        prompt,
        sourceLabel: '硅基流动',
        reusingAsrToken: !ownToken && Boolean(asrToken),
      };
    }
    if (asrCfg.preset === 'groq') {
      return {
        endpoint: TRANSLATE_PRESETS.groq.endpoint,
        model: cfg.model.trim() || TRANSLATE_PRESETS.groq.model,
        token: ownToken || asrToken,
        prompt,
        sourceLabel: 'Groq',
        reusingAsrToken: !ownToken && Boolean(asrToken),
      };
    }
    return {
      endpoint: cfg.endpoint.trim() || deriveChatEndpointFromAsr(asrCfg.endpoint),
      model: cfg.model.trim() || ASR_PRESETS.custom.model,
      token: ownToken || asrToken,
      prompt,
      sourceLabel: '自定义',
      reusingAsrToken: !ownToken && Boolean(asrToken),
    };
  }

  const presetDef = TRANSLATE_PRESETS[cfg.preset];
  const canReuseAsrForThisPreset =
    (cfg.preset === 'siliconflow' && asrCfg.preset === 'siliconflow') ||
    (cfg.preset === 'groq' && asrCfg.preset === 'groq');

  const token = ownToken || (canReuseAsrForThisPreset ? asrToken : '');

  return {
    endpoint: cfg.endpoint.trim() || presetDef.endpoint,
    model: cfg.model.trim() || presetDef.model,
    token,
    prompt,
    sourceLabel: presetDef.shortLabel,
    reusingAsrToken: !ownToken && Boolean(canReuseAsrForThisPreset && asrToken),
  };
}

export function extractChatTranslationText(raw: unknown): string {
  const obj = raw as {
    choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
  };
  const content = obj?.choices?.[0]?.message?.content;
  let text = '';
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    text = content
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('');
  }
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function deriveModelsEndpoint(chatEndpoint: string): string {
  const clean = (chatEndpoint || '').trim();
  if (!clean) return '';
  if (/\/chat\/completions\/?$/i.test(clean)) {
    return clean.replace(/\/chat\/completions\/?$/i, '/models');
  }
  return '';
}

function isModelUnavailableError(msg: string): boolean {
  const lower = (msg || '').toLowerCase();
  return (
    lower.includes('does not exist') ||
    lower.includes('not have access') ||
    lower.includes('model_not_found') ||
    lower.includes('decommissioned') ||
    lower.includes('not supported') ||
    lower.includes('invalid model') ||
    lower.includes('unknown model') ||
    lower.includes('不存在') ||
    lower.includes('无权') ||
    lower.includes('http 404')
  );
}

function isGeminiOpenAiEndpoint(endpoint: string): boolean {
  return /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/openai/i.test(
    (endpoint || '').trim()
  );
}

function normalizeListedModelId(id: string, endpoint: string): string {
  const clean = id.trim();
  if (isGeminiOpenAiEndpoint(endpoint)) {
    return clean.replace(/^models\//i, '');
  }
  return clean;
}

function isLikelyTextChatModel(id: string): boolean {
  const lower = id.toLowerCase();
  if (!lower) return false;
  if (
    /whisper|transcri|tts|audio|speech|orpheus|guard|safety|safeguard|embed|rerank|vision|image|imagen|veo|lyria|aqa|robotics|flux|stable|sdxl|moderation|compound/.test(
      lower
    )
  ) {
    return false;
  }
  return true;
}

function pickBestChatModel(models: string[], failedModel: string): string | null {
  const failedLower = (failedModel || '').toLowerCase();
  const candidates = models.filter(
    (m) => m.toLowerCase() !== failedLower && isLikelyTextChatModel(m)
  );
  if (candidates.length === 0) return null;

  const preferredPatterns: RegExp[] = [
    /^gemini-2\.5-flash$/i,
    /^gemini-2\.5-flash-lite$/i,
    /gemini-.*flash/i,
    /^llama-3\.1-8b-instant$/i,
    /^llama-3\.3-70b-versatile$/i,
    /^openai\/gpt-oss-20b$/i,
    /^openai\/gpt-oss-120b$/i,
    /^qwen\/qwen3-8b$/i,
    /^qwen\/qwen2\.5-7b-instruct$/i,
    /^qwen\/qwen3-32b$/i,
    /qwen.*instruct/i,
    /llama.*instant/i,
    /llama.*versatile/i,
    /glm-4-flash/i,
    /deepseek-chat/i,
    /flash/i,
    /instruct/i,
  ];
  for (const pat of preferredPatterns) {
    const hit = candidates.find((m) => pat.test(m));
    if (hit) return hit;
  }
  return candidates[0];
}

function isNativePlatformSafe(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export async function listAvailableTranslateModels(
  config?: TranslateServiceConfig
): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const cfg = config ?? loadTranslateConfig();
  const target = await resolveTranslateTarget(cfg);
  const modelsUrl = deriveModelsEndpoint(target.endpoint);
  if (!modelsUrl) {
    return { ok: false, models: [], error: '当前接口不支持自动查询模型列表' };
  }
  const isLocal = isLocalOrLanHttpUrl(target.endpoint);
  if (!target.token && !isLocal) {
    return { ok: false, models: [], error: '请先填写 API Key' };
  }

  try {
    let rawModels: string[] = [];
    if (!isNativePlatformSafe() && !isLocal) {
      const resp = await fetch('/api/translate/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: target.endpoint, token: target.token }),
      });
      const data = (await resp.json()) as { ok?: boolean; models?: string[]; error?: string };
      if (!data.ok) {
        return { ok: false, models: [], error: data.error || '查询模型列表失败' };
      }
      rawModels = Array.isArray(data.models)
        ? data.models.map((m) => normalizeListedModelId(String(m), target.endpoint)).filter(Boolean)
        : [];
    } else {
      const headers: Record<string, string> = {};
      if (target.token) {
        headers.Authorization = `Bearer ${target.token}`;
      }
      const resp = await fetch(modelsUrl, { method: 'GET', headers });
      if (!resp.ok) {
        return { ok: false, models: [], error: `查询模型失败（HTTP ${resp.status}）` };
      }
      const data = (await resp.json()) as { data?: Array<{ id?: string; active?: boolean }> };
      if (Array.isArray(data.data)) {
        rawModels = data.data
          .filter((m) => m && typeof m.id === 'string' && m.active !== false)
          .map((m) => normalizeListedModelId(String(m.id), target.endpoint))
          .filter(Boolean);
      }
    }
    const filtered = rawModels.filter(isLikelyTextChatModel).sort();
    return { ok: true, models: filtered.length > 0 ? filtered : rawModels.sort() };
  } catch (err) {
    return {
      ok: false,
      models: [],
      error: err instanceof Error ? err.message : '查询可用模型失败',
    };
  }
}

export interface TranslateTextResult {
  ok: boolean;
  translation: string;
  sourceLabel?: string;
  model?: string;
  switchedModel?: boolean;
  needsConfig?: boolean;
  error?: string;
}

export async function translateSelectedText(options: {
  text: string;
  config?: TranslateServiceConfig;
  signal?: AbortSignal;
}): Promise<TranslateTextResult> {
  const cleanText = (options.text || '').replace(/\u00AD/g, '').trim();
  if (!cleanText) {
    return { ok: false, translation: '', error: '没有可翻译的文字' };
  }

  const cfg = options.config ?? loadTranslateConfig();
  const target = await resolveTranslateTarget(cfg);

  if (!target.endpoint || (!target.endpoint.startsWith('https://') && !target.endpoint.startsWith('http://'))) {
    return {
      ok: false,
      translation: '',
      needsConfig: true,
      sourceLabel: target.sourceLabel,
      error: '请先设置有效的翻译接口地址',
    };
  }
  if (!target.model) {
    return {
      ok: false,
      translation: '',
      needsConfig: true,
      sourceLabel: target.sourceLabel,
      error: '请先设置翻译模型名称',
    };
  }
  const isLocal = isLocalOrLanHttpUrl(target.endpoint);
  if (!target.token && !isLocal) {
    return {
      ok: false,
      translation: '',
      needsConfig: true,
      sourceLabel: target.sourceLabel,
      error:
        cfg.preset === 'reuse-asr'
          ? '尚未检测到 API Key，请先在此填入 Key 或在「导入」中配置硅基流动 / Groq'
          : `尚未配置 ${target.sourceLabel} API Key，请点击设置填写`,
    };
  }

  const isNative = isNativePlatformSafe();
  const cappedText = cleanText.length > 8000 ? cleanText.slice(0, 8000) : cleanText;

  const invokeOnce = async (modelId: string): Promise<TranslateTextResult> => {
    // Web/Preview uses server-side proxy for public HTTPS endpoints to avoid CORS errors.
    // Android native and LAN/local URLs call the endpoint directly.
    if (!isNative && !isLocal) {
      try {
        const resp = await fetch('/api/translate/proxy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            endpoint: target.endpoint,
            token: target.token,
            model: modelId,
            prompt: target.prompt,
            text: cappedText,
          }),
          signal: options.signal,
        });
        const data = (await resp.json()) as {
          ok?: boolean;
          translation?: string;
          model?: string;
          error?: string;
        };
        if (!data.ok || !data.translation) {
          return {
            ok: false,
            translation: '',
            sourceLabel: target.sourceLabel,
            error: data.error || '翻译服务未返回结果',
          };
        }
        return {
          ok: true,
          translation: data.translation,
          sourceLabel: target.sourceLabel,
          model: data.model || modelId,
        };
      } catch (err) {
        if (options.signal?.aborted) {
          return { ok: false, translation: '', error: '已取消' };
        }
        return {
          ok: false,
          translation: '',
          sourceLabel: target.sourceLabel,
          error: err instanceof Error ? err.message : '翻译请求失败',
        };
      }
    }

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (target.token) {
        headers.Authorization = `Bearer ${target.token}`;
      }
      const resp = await fetch(target.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: modelId,
          temperature: 0.2,
          // Leave headroom for Gemini 2.5 Flash thinking tokens so output is not truncated
          max_tokens: isGeminiOpenAiEndpoint(target.endpoint) ? 4096 : 1500,
          messages: [
            { role: 'system', content: target.prompt },
            { role: 'user', content: cappedText },
          ],
        }),
        signal: options.signal,
      });
      const rawText = await resp.text();
      if (!resp.ok) {
        let msg = `翻译服务返回 HTTP ${resp.status}`;
        try {
          const parsedErr = JSON.parse(rawText) as {
            error?: string | { message?: string };
            message?: string;
          };
          if (typeof parsedErr.error === 'string' && parsedErr.error) {
            msg = parsedErr.error;
          } else if (parsedErr.error && typeof parsedErr.error === 'object' && parsedErr.error.message) {
            msg = parsedErr.error.message;
          } else if (parsedErr.message) {
            msg = parsedErr.message;
          }
        } catch {
          // ignore JSON parse error
        }
        return {
          ok: false,
          translation: '',
          sourceLabel: target.sourceLabel,
          error: msg,
        };
      }
      const parsed = JSON.parse(rawText) as unknown;
      const translation = extractChatTranslationText(parsed);
      if (!translation) {
        return {
          ok: false,
          translation: '',
          sourceLabel: target.sourceLabel,
          error: '模型返回内容为空',
        };
      }
      return {
        ok: true,
        translation,
        sourceLabel: target.sourceLabel,
        model: modelId,
      };
    } catch (err) {
      if (options.signal?.aborted) {
        return { ok: false, translation: '', error: '已取消' };
      }
      return {
        ok: false,
        translation: '',
        sourceLabel: target.sourceLabel,
        error:
          err instanceof Error
            ? err.message
            : '直连翻译服务失败，请检查网络或跨域设置',
      };
    }
  };

  const firstRes = await invokeOnce(target.model);
  if (firstRes.ok || options.signal?.aborted) {
    return firstRes;
  }

  // If the selected model is unavailable/deprecated on this user's account, auto-discover
  // an active text model from `/models` and retry once seamlessly.
  if (firstRes.error && isModelUnavailableError(firstRes.error)) {
    const modelList = await listAvailableTranslateModels(cfg);
    if (!options.signal?.aborted && modelList.ok && modelList.models.length > 0) {
      const fallbackModel = pickBestChatModel(modelList.models, target.model);
      if (fallbackModel) {
        const retryRes = await invokeOnce(fallbackModel);
        if (retryRes.ok) {
          return {
            ...retryRes,
            model: fallbackModel,
            switchedModel: true,
          };
        }
      }
    }
  }

  return firstRes;
}
