import { Capacitor } from '@capacitor/core';
import { ASR_PRESETS, loadAsrConfig } from './audioTranscription';
import { getStoredAsrToken, getStoredTranslateToken } from './secureSecret';

export type TranslatePresetId =
  | 'reuse-asr'
  | 'siliconflow'
  | 'groq'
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

export const DEFAULT_TRANSLATE_PROMPT =
  '请将以下内容准确、自然地翻译成简体中文。如果只是单词或短语，请给出常用释义和简要说明；直接输出结果，不要多余寒暄。';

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
    model: 'llama-3.3-70b-versatile',
    hint: '响应极快，免费额度充裕（国内网络需代理）',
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
  'reuse-asr',
  'siliconflow',
  'groq',
  'zhipu',
  'deepseek',
  'custom',
];

const TRANSLATE_CONFIG_KEY = 'feiread_translate_config_v1';

export function loadTranslateConfig(): TranslateServiceConfig {
  try {
    const raw = localStorage.getItem(TRANSLATE_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<TranslateServiceConfig>;
      const preset: TranslatePresetId =
        parsed.preset && parsed.preset in TRANSLATE_PRESETS
          ? (parsed.preset as TranslatePresetId)
          : 'reuse-asr';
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
            : DEFAULT_TRANSLATE_PROMPT,
      };
    }
  } catch {
    // ignore storage errors
  }
  return {
    preset: 'reuse-asr',
    endpoint: '',
    model: '',
    prompt: DEFAULT_TRANSLATE_PROMPT,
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
  const prompt = (cfg.prompt || '').trim() || DEFAULT_TRANSLATE_PROMPT;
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

export interface TranslateTextResult {
  ok: boolean;
  translation: string;
  sourceLabel?: string;
  model?: string;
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

  const isNative = (() => {
    try {
      return Capacitor.isNativePlatform();
    } catch {
      return false;
    }
  })();

  const cappedText = cleanText.length > 8000 ? cleanText.slice(0, 8000) : cleanText;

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
          model: target.model,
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
        model: data.model || target.model,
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
        model: target.model,
        temperature: 0.2,
        max_tokens: 1500,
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
      model: target.model,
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
}
