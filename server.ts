import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '64mb' }));

// Validate target WebDAV URL to prevent SSRF to internal networks
function isAllowedWebDavUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    // Block localhost and private IP ranges
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function joinWebDavPath(baseUrl: string, relativePath: string): string {
  const cleanBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const cleanRel = relativePath.replace(/^\/+/, '');
  return `${cleanBase}${cleanRel}`;
}

function decodeTextBufferSmart(buf: Buffer): string {
  if (buf.length === 0) return '';
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buf.subarray(3));
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.subarray(2));
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buf.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, '');
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf);
    } catch {
      return new TextDecoder('utf-8').decode(buf);
    }
  }
}

interface WebDavProxyPayload {
  baseUrl: string;
  username: string;
  password: string;
  method: 'GET' | 'PUT' | 'MKCOL' | 'DELETE' | 'PROPFIND' | 'HEAD';
  relativePath?: string;
  body?: string;
  ifNoneMatch?: string;
  ifMatch?: string;
  depth?: '0' | '1';
}

// Stateless WebDAV proxy for Jianguoyun (坚果云) and standard HTTPS WebDAV servers
app.post('/api/webdav/proxy', async (req, res) => {
  try {
    const payload = req.body as WebDavProxyPayload;
    if (!payload || !payload.baseUrl || !payload.username || !payload.password || !payload.method) {
      res.status(400).json({
        ok: false,
        status: 400,
        error: '缺少 WebDAV 必填连接参数（地址、账号、应用密码或方法）。',
      });
      return;
    }

    const allowedMethods = new Set(['GET', 'PUT', 'MKCOL', 'DELETE', 'PROPFIND', 'HEAD']);
    if (!allowedMethods.has(payload.method)) {
      res.status(400).json({ ok: false, status: 400, error: '不支持的 WebDAV 请求方法。' });
      return;
    }

    const targetUrl = joinWebDavPath(payload.baseUrl.trim(), payload.relativePath || '');
    if (!isAllowedWebDavUrl(targetUrl)) {
      res.status(400).json({
        ok: false,
        status: 400,
        error: '仅支持公网 HTTPS WebDAV 服务地址（如 https://dav.jianguoyun.com/dav/）。',
      });
      return;
    }

    const authToken = Buffer.from(`${payload.username}:${payload.password}`, 'utf-8').toString('base64');
    const headers: Record<string, string> = {
      Authorization: `Basic ${authToken}`,
      'User-Agent': 'FeiRead-WebDAV-Client/1.0',
    };

    if (payload.ifNoneMatch) {
      headers['If-None-Match'] = payload.ifNoneMatch;
    }
    if (payload.ifMatch) {
      headers['If-Match'] = payload.ifMatch;
    }
    if (payload.method === 'PROPFIND') {
      headers['Depth'] = payload.depth || '0';
      if (payload.body !== '') {
        headers['Content-Type'] = 'application/xml; charset=utf-8';
      }
    }
    if (payload.method === 'PUT') {
      headers['Content-Type'] = targetUrl.endsWith('.json')
        ? 'application/json; charset=utf-8'
        : 'text/plain; charset=utf-8';
    }

    const propfindBody =
      payload.body !== undefined
        ? payload.body
        : '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getcontenttype/><d:getetag/><d:getlastmodified/></d:prop></d:propfind>';
    const propfindAllPropBody =
      '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:allprop/></d:propfind>';

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    let upstream = await fetch(targetUrl, {
      method: payload.method,
      headers,
      body:
        payload.method === 'PUT'
          ? payload.body ?? ''
          : payload.method === 'PROPFIND' && propfindBody !== ''
            ? propfindBody
            : undefined,
      signal: controller.signal,
    });

    const needsPropfindFallback = (status: number) =>
      status === 400 || status === 403 || status === 500 || status === 501;

    if (payload.method === 'PROPFIND' && propfindBody !== '' && needsPropfindFallback(upstream.status)) {
      upstream = await fetch(targetUrl, {
        method: 'PROPFIND',
        headers: { ...headers, 'Content-Type': 'application/xml; charset=utf-8' },
        body: propfindAllPropBody,
        signal: controller.signal,
      });
    }

    if (payload.method === 'PROPFIND' && propfindBody !== '' && needsPropfindFallback(upstream.status)) {
      const retryHeaders = { ...headers };
      delete retryHeaders['Content-Type'];
      upstream = await fetch(targetUrl, {
        method: 'PROPFIND',
        headers: retryHeaders,
        signal: controller.signal,
      });
    }

    clearTimeout(timeoutId);

    const etag = upstream.headers.get('etag') || undefined;
    const lastModified = upstream.headers.get('last-modified') || undefined;
    let textBody = '';
    let bytesTransferred = 0;
    if (upstream.status !== 304 && payload.method !== 'HEAD') {
      const rawBuf = Buffer.from(await upstream.arrayBuffer());
      bytesTransferred = rawBuf.length;
      textBody = decodeTextBufferSmart(rawBuf);
    }

    res.status(200).json({
      ok: upstream.ok || upstream.status === 304 || upstream.status === 207 || upstream.status === 201 || upstream.status === 204,
      status: upstream.status,
      statusText: upstream.statusText,
      etag,
      lastModified,
      body: textBody,
      bytesTransferred,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '网络请求失败';
    res.status(502).json({
      ok: false,
      status: 502,
      error: message.includes('abort') ? '连接坚果云超时，请检查网络或地址。' : `连接失败：${message}`,
    });
  }
});

app.post('/api/translate/proxy', async (req, res) => {
  try {
    const payload = (req.body || {}) as {
      endpoint?: string;
      token?: string;
      model?: string;
      prompt?: string;
      text?: string;
    };

    const endpoint = typeof payload.endpoint === 'string' ? payload.endpoint.trim() : '';
    const model = typeof payload.model === 'string' ? payload.model.trim() : '';
    const text = typeof payload.text === 'string' ? payload.text.trim() : '';
    const prompt =
      typeof payload.prompt === 'string' && payload.prompt.trim()
        ? payload.prompt.trim()
        : '请将以下内容准确、自然地翻译成简体中文，直接输出译文。';

    if (!endpoint || !model || !text) {
      res.status(400).json({ ok: false, error: '缺少翻译接口地址、模型或文本内容。' });
      return;
    }
    if (text.length > 8000) {
      res.status(400).json({ ok: false, error: '单次翻译文本过长（最多 8000 字符）。' });
      return;
    }
    if (!isAllowedWebDavUrl(endpoint)) {
      res.status(400).json({
        ok: false,
        error: '网页端代理仅支持公网 HTTPS 翻译地址；局域网地址请直连或在 Android 端使用。',
      });
      return;
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'FeiRead-Web-Translate/1.0',
    };
    if (typeof payload.token === 'string' && payload.token.trim()) {
      headers.Authorization = `Bearer ${payload.token.trim()}`;
    }

    const isGeminiEndpoint = /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/openai/i.test(
      endpoint
    );
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30_000);
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: isGeminiEndpoint ? 4096 : 1500,
        messages: [
          { role: 'system', content: prompt },
          { role: 'user', content: text },
        ],
      }),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    const rawText = await upstream.text();
    if (!upstream.ok) {
      let errMsg = `翻译服务返回 HTTP ${upstream.status}`;
      try {
        const parsedErr = JSON.parse(rawText) as {
          error?: string | { message?: string };
          message?: string;
        };
        if (typeof parsedErr?.error === 'string' && parsedErr.error) {
          errMsg = parsedErr.error;
        } else if (parsedErr?.error && typeof parsedErr.error === 'object' && parsedErr.error.message) {
          errMsg = parsedErr.error.message;
        } else if (parsedErr?.message) {
          errMsg = parsedErr.message;
        }
      } catch {
        // ignore JSON parse error
      }
      res.status(200).json({ ok: false, status: upstream.status, error: errMsg });
      return;
    }

    let translation = '';
    try {
      const parsed = JSON.parse(rawText) as {
        choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
      };
      const content = parsed?.choices?.[0]?.message?.content;
      if (typeof content === 'string') {
        translation = content;
      } else if (Array.isArray(content)) {
        translation = content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('');
      }
      translation = translation.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    } catch {
      translation = '';
    }

    if (!translation) {
      res.status(200).json({ ok: false, error: '模型返回内容为空。' });
      return;
    }
    res.status(200).json({ ok: true, translation, model });
  } catch (err) {
    const message = err instanceof Error ? err.message : '翻译请求失败';
    res.status(200).json({
      ok: false,
      error: message.includes('abort') ? '翻译请求超时，请稍后重试。' : `翻译失败：${message}`,
    });
  }
});

function escapeXmlForSsml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getSsmlLangFromVoice(voice: string): string {
  const m = voice.match(/^([a-z]{2,3}-[A-Z]{2})-/);
  return m ? m[1] : 'zh-CN';
}

app.post('/api/tts/proxy', async (req, res) => {
  try {
    const payload = (req.body || {}) as {
      provider?: string;
      text?: string;
      voice?: string;
      rate?: number;
      region?: string;
      token?: string;
    };

    const provider = payload.provider === 'azure' || payload.provider === 'siliconflow'
      ? payload.provider
      : '';
    const text = typeof payload.text === 'string' ? payload.text.trim() : '';
    const voice = typeof payload.voice === 'string' ? payload.voice.trim() : '';
    const token = typeof payload.token === 'string' ? payload.token.trim() : '';
    const rawRate = typeof payload.rate === 'number' && Number.isFinite(payload.rate) ? payload.rate : 1.0;
    const rate = Math.min(2.0, Math.max(0.5, rawRate));

    if (!provider || !text || !voice) {
      res.status(400).json({ ok: false, error: '缺少语音服务、朗读文本或音色参数。' });
      return;
    }
    if (text.length > 1500) {
      res.status(400).json({ ok: false, error: '单段朗读文本过长（最多 1500 字符）。' });
      return;
    }
    if (!token) {
      res.status(400).json({ ok: false, error: '请先在设置中填写对应的 API Key。' });
      return;
    }
    if (!/^[a-zA-Z0-9._:/-]+$/.test(voice) || voice.length > 120) {
      res.status(400).json({ ok: false, error: '音色名称格式不正确。' });
      return;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 25_000);
    let upstream: globalThis.Response;

    if (provider === 'azure') {
      const region = typeof payload.region === 'string' ? payload.region.trim().toLowerCase() : '';
      if (!/^[a-z0-9-]{2,32}$/.test(region)) {
        clearTimeout(timeoutId);
        res.status(400).json({ ok: false, error: 'Azure Region 格式不正确（例如 eastasia、southeastasia、eastus）。' });
        return;
      }
      const ratePct = Math.round((rate - 1) * 100);
      const rateAttr = ratePct >= 0 ? `+${ratePct}%` : `${ratePct}%`;
      const lang = getSsmlLangFromVoice(voice);
      const ssml =
        `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${lang}">` +
        `<voice name="${escapeXmlForSsml(voice)}">` +
        `<prosody rate="${rateAttr}">${escapeXmlForSsml(text)}</prosody>` +
        `</voice></speak>`;

      const azureUrl = `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`;
      upstream = await fetch(azureUrl, {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': token,
          'Content-Type': 'application/ssml+xml',
          'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
          'User-Agent': 'FeiRead-Web-TTS/1.0',
        },
        body: ssml,
        signal: controller.signal,
      });
    } else {
      const sfUrl = 'https://api.siliconflow.cn/v1/audio/speech';
      upstream = await fetch(sfUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'User-Agent': 'FeiRead-Web-TTS/1.0',
        },
        body: JSON.stringify({
          model: 'FunAudioLLM/CosyVoice2-0.5B',
          input: text,
          voice,
          response_format: 'mp3',
          speed: rate,
        }),
        signal: controller.signal,
      });
    }
    clearTimeout(timeoutId);

    if (!upstream.ok) {
      let errMsg = `语音服务返回 HTTP ${upstream.status}`;
      try {
        const rawErr = await upstream.text();
        if (rawErr) {
          try {
            const parsed = JSON.parse(rawErr) as {
              error?: string | { message?: string };
              message?: string;
            };
            if (typeof parsed?.error === 'string' && parsed.error) {
              errMsg = parsed.error;
            } else if (parsed?.error && typeof parsed.error === 'object' && parsed.error.message) {
              errMsg = parsed.error.message;
            } else if (parsed?.message) {
              errMsg = parsed.message;
            }
          } catch {
            if (rawErr.length < 240) errMsg = `${errMsg}: ${rawErr.trim()}`;
          }
        }
      } catch {
        // ignore read error
      }
      if (upstream.status === 401 || upstream.status === 403) {
        errMsg =
          provider === 'azure'
            ? 'Azure API Key 或 Region 无效，请检查设置。'
            : '硅基流动 API Key 无效或无权限，请检查设置。';
      } else if (upstream.status === 429) {
        errMsg = '请求过于频繁或免费额度已用完，请稍后重试。';
      }
      res.status(200).json({ ok: false, status: upstream.status, error: errMsg });
      return;
    }

    const arrayBuf = await upstream.arrayBuffer();
    if (arrayBuf.byteLength === 0) {
      res.status(200).json({ ok: false, error: '语音服务返回了空音频。' });
      return;
    }
    if (arrayBuf.byteLength > 8 * 1024 * 1024) {
      res.status(200).json({ ok: false, error: '返回的音频文件过大。' });
      return;
    }

    const audioBase64 = Buffer.from(arrayBuf).toString('base64');
    res.status(200).json({
      ok: true,
      mimeType: 'audio/mpeg',
      audioBase64,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '语音合成失败';
    res.status(200).json({
      ok: false,
      error: message.includes('abort') ? '语音合成超时，请检查网络后重试。' : `语音合成失败：${message}`,
    });
  }
});

app.post('/api/translate/models', async (req, res) => {
  try {
    const payload = (req.body || {}) as { endpoint?: string; token?: string };
    const endpoint = typeof payload.endpoint === 'string' ? payload.endpoint.trim() : '';
    if (!endpoint) {
      res.status(400).json({ ok: false, models: [], error: '缺少接口地址。' });
      return;
    }
    if (!isAllowedWebDavUrl(endpoint)) {
      res.status(400).json({ ok: false, models: [], error: '仅支持公网 HTTPS 接口地址。' });
      return;
    }
    const modelsUrl = endpoint.replace(/\/chat\/completions\/?$/i, '/models');
    const headers: Record<string, string> = {
      'User-Agent': 'FeiRead-Web-Translate/1.0',
    };
    if (typeof payload.token === 'string' && payload.token.trim()) {
      headers.Authorization = `Bearer ${payload.token.trim()}`;
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15_000);
    const upstream = await fetch(modelsUrl, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    const rawText = await upstream.text();
    if (!upstream.ok) {
      res.status(200).json({ ok: false, models: [], error: `查询模型失败（HTTP ${upstream.status}）` });
      return;
    }
    const isGeminiEndpoint = /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/openai/i.test(
      endpoint
    );
    let models: string[] = [];
    try {
      const parsed = JSON.parse(rawText) as { data?: Array<{ id?: string; active?: boolean }> };
      if (Array.isArray(parsed.data)) {
        models = parsed.data
          .filter((m) => m && typeof m.id === 'string' && m.active !== false)
          .map((m) => {
            const id = String(m.id).trim();
            return isGeminiEndpoint ? id.replace(/^models\//i, '') : id;
          })
          .filter(Boolean);
      }
    } catch {
      models = [];
    }
    res.status(200).json({ ok: true, models });
  } catch (err) {
    res.status(200).json({
      ok: false,
      models: [],
      error: err instanceof Error ? err.message : '查询可用模型失败',
    });
  }
});

app.post('/api/transcribe/proxy', async (req, res) => {
  try {
    const payload = (req.body || {}) as {
      endpoint?: string;
      token?: string;
      model?: string;
      language?: string;
      responseFormat?: string;
      fileName?: string;
      mimeType?: string;
      audioBase64?: string;
    };

    const endpoint = typeof payload.endpoint === 'string' ? payload.endpoint.trim() : '';
    const audioBase64 = typeof payload.audioBase64 === 'string' ? payload.audioBase64 : '';
    if (!endpoint || !audioBase64) {
      res.status(400).json({ ok: false, status: 400, error: '缺少转写服务地址或音频数据。' });
      return;
    }
    if (!isAllowedWebDavUrl(endpoint)) {
      res.status(400).json({
        ok: false,
        status: 400,
        error: '网页端代理仅支持公网 HTTPS 转写地址；局域网地址请直连或在 Android 端使用。',
      });
      return;
    }

    const audioBuf = Buffer.from(audioBase64, 'base64');
    if (audioBuf.length === 0) {
      res.status(400).json({ ok: false, status: 400, error: '音频数据为空。' });
      return;
    }

    const fileName =
      (typeof payload.fileName === 'string' && payload.fileName.trim()) || 'audio.wav';
    const mimeType =
      (typeof payload.mimeType === 'string' && payload.mimeType.trim()) || 'audio/wav';
    const form = new FormData();
    form.append('file', new Blob([audioBuf], { type: mimeType }), fileName);
    if (typeof payload.model === 'string' && payload.model.trim()) {
      form.append('model', payload.model.trim());
    }
    if (typeof payload.responseFormat === 'string' && payload.responseFormat.trim()) {
      form.append('response_format', payload.responseFormat.trim());
    }
    if (
      typeof payload.language === 'string' &&
      payload.language.trim() &&
      payload.language.trim().toLowerCase() !== 'auto'
    ) {
      form.append('language', payload.language.trim());
    }

    const headers: Record<string, string> = {
      'User-Agent': 'FeiRead-Web-ASR/1.0',
    };
    if (typeof payload.token === 'string' && payload.token.trim()) {
      headers.Authorization = `Bearer ${payload.token.trim()}`;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 120_000);
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: form,
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    const rawText = await upstream.text();
    if (!upstream.ok) {
      let errMsg = `转写服务返回 HTTP ${upstream.status}`;
      try {
        const parsedErr = JSON.parse(rawText) as {
          error?: string | { message?: string };
          message?: string;
          detail?: string;
        };
        if (typeof parsedErr?.error === 'string' && parsedErr.error) {
          errMsg = parsedErr.error;
        } else if (
          parsedErr?.error &&
          typeof parsedErr.error === 'object' &&
          parsedErr.error.message
        ) {
          errMsg = parsedErr.error.message;
        } else if (parsedErr?.message) {
          errMsg = parsedErr.message;
        } else if (parsedErr?.detail) {
          errMsg = parsedErr.detail;
        }
      } catch {
        // ignore JSON parse error
      }
      res.status(200).json({ ok: false, status: upstream.status, error: errMsg });
      return;
    }

    let text = '';
    let segments: Array<{ start: number; end: number; text: string }> = [];
    let words: Array<{ start: number; end: number; word: string }> = [];
    try {
      const parsed = JSON.parse(rawText) as {
        text?: string;
        segments?: Array<{ start?: number; end?: number; text?: string }>;
        words?: Array<{ start?: number; end?: number; word?: string }>;
      };
      text = typeof parsed?.text === 'string' ? parsed.text : '';
      if (Array.isArray(parsed?.segments)) {
        segments = parsed.segments
          .filter((s) => s && typeof s.text === 'string' && s.text.trim().length > 0)
          .map((s) => ({
            start: typeof s.start === 'number' && Number.isFinite(s.start) ? s.start : 0,
            end: typeof s.end === 'number' && Number.isFinite(s.end) ? s.end : 0,
            text: (s.text || '').trim(),
          }));
      }
      if (Array.isArray(parsed?.words)) {
        words = parsed.words
          .filter((w) => w && typeof w.word === 'string' && w.word.trim().length > 0)
          .map((w) => ({
            start: typeof w.start === 'number' && Number.isFinite(w.start) ? w.start : 0,
            end: typeof w.end === 'number' && Number.isFinite(w.end) ? w.end : 0,
            word: (w.word || '').trim(),
          }));
      }
    } catch {
      text = rawText.trim();
    }

    res.status(200).json({ ok: true, status: upstream.status, text, segments, words });
  } catch (err) {
    const message = err instanceof Error ? err.message : '音频转写请求失败';
    res.status(502).json({
      ok: false,
      status: 502,
      error: message.includes('abort') ? '转写服务请求超时，请检查网络或服务地址。' : `转写失败：${message}`,
    });
  }
});

app.post('/api/podcast/fetch', async (req, res) => {
  try {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const acceptLanguage =
      typeof req.body?.acceptLanguage === 'string' && req.body.acceptLanguage.trim()
        ? req.body.acceptLanguage.trim().slice(0, 80)
        : 'en-US,en;q=0.9';
    if (!rawUrl || !isAllowedWebDavUrl(rawUrl)) {
      res.status(400).json({ ok: false, status: 400, error: '仅支持公网 HTTPS 地址。' });
      return;
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 25_000);
    const upstream = await fetch(rawUrl, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Linux; Android 13; FeiRead) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html, text/vtt, text/plain, application/json, */*',
        'Accept-Language': acceptLanguage,
      },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    const finalUrl = upstream.url || rawUrl;
    if (!isAllowedWebDavUrl(finalUrl)) {
      res.status(400).json({ ok: false, status: 400, error: '重定向目标地址不被允许。' });
      return;
    }
    if (!upstream.ok) {
      res.status(200).json({
        ok: false,
        status: upstream.status,
        finalUrl,
        error: `上游返回 HTTP ${upstream.status}`,
      });
      return;
    }

    const contentType = upstream.headers.get('content-type') || '';
    const isLikelyRss =
      /xml|rss|atom/i.test(contentType) || /\.(?:xml|rss|atom)(?:$|\?)/i.test(finalUrl);
    const maxBytes = isLikelyRss ? 12 * 1024 * 1024 : 6 * 1024 * 1024;
    const MAX_RSS_ITEMS = 40;

    let text = '';
    if (isLikelyRss && upstream.body && typeof upstream.body.getReader === 'function') {
      const reader = upstream.body.getReader();
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let combinedPreview = '';
      let itemCloseCount = 0;
      let trimmedRss = false;
      try {
        while (totalBytes < maxBytes) {
          const { done, value } = await reader.read();
          if (done || !value) break;
          const take = Math.min(value.byteLength, maxBytes - totalBytes);
          const slice = take === value.byteLength ? Buffer.from(value) : Buffer.from(value.subarray(0, take));
          chunks.push(slice);
          totalBytes += slice.byteLength;
          const chunkLatin = slice.toString('utf8');
          combinedPreview += chunkLatin;
          const matches = chunkLatin.match(/<\/item>/gi);
          if (matches) itemCloseCount += matches.length;
          if (
            itemCloseCount >= MAX_RSS_ITEMS &&
            /<rss\b/i.test(combinedPreview.slice(0, 800)) &&
            /<channel\b/i.test(combinedPreview.slice(0, 1500))
          ) {
            trimmedRss = true;
            break;
          }
        }
      } finally {
        reader.cancel().catch(() => {});
      }
      const rawBuf = Buffer.concat(chunks);
      text = decodeTextBufferSmart(rawBuf);
      if (trimmedRss) {
        const lastItemEnd = text.toLowerCase().lastIndexOf('</item>');
        if (lastItemEnd > 0) {
          text = `${text.slice(0, lastItemEnd + '</item>'.length)}\n</channel>\n</rss>`;
        }
      }
    } else {
      const buf = Buffer.from(await upstream.arrayBuffer());
      const clipped = buf.length > maxBytes ? buf.subarray(0, maxBytes) : buf;
      text = decodeTextBufferSmart(clipped);
    }

    res.status(200).json({
      ok: true,
      status: upstream.status,
      finalUrl,
      contentType,
      text,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '拉取播客内容失败';
    res.status(502).json({
      ok: false,
      status: 502,
      error: message.includes('abort') ? '播客请求超时，请稍后重试。' : message,
    });
  }
});

app.post('/api/podcast/audio', async (req, res) => {
  try {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!rawUrl || !isAllowedWebDavUrl(rawUrl)) {
      res.status(400).json({ ok: false, status: 400, error: '仅支持公网 HTTPS 播客音频地址。' });
      return;
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 90_000);
    const upstream = await fetch(rawUrl, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': 'FeiRead-Podcast/1.0',
        Accept: 'audio/*, application/octet-stream, */*',
      },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    const finalUrl = upstream.url || rawUrl;
    if (!isAllowedWebDavUrl(finalUrl)) {
      res.status(400).json({ ok: false, status: 400, error: '重定向目标地址不被允许。' });
      return;
    }
    if (!upstream.ok) {
      res.status(200).json({
        ok: false,
        status: upstream.status,
        error: `音频下载失败（HTTP ${upstream.status}）`,
      });
      return;
    }

    const maxBytes = 48 * 1024 * 1024;
    const contentLen = Number(upstream.headers.get('content-length') || '0');
    if (contentLen > maxBytes) {
      res.status(200).json({
        ok: false,
        status: 413,
        error: '网页预览端单期音频上限为 48 MB，超大音频请在 Android 端下载。',
      });
      return;
    }

    const chunks: Buffer[] = [];
    let total = 0;
    const reader = upstream.body?.getReader();
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            try {
              await reader.cancel();
            } catch {
              // ignore
            }
            res.status(200).json({
              ok: false,
              status: 413,
              error: '网页预览端单期音频上限为 48 MB，超大音频请在 Android 端下载。',
            });
            return;
          }
          chunks.push(Buffer.from(value));
        }
      }
    } else {
      const arr = Buffer.from(await upstream.arrayBuffer());
      if (arr.length > maxBytes) {
        res.status(200).json({
          ok: false,
          status: 413,
          error: '网页预览端单期音频上限为 48 MB，超大音频请在 Android 端下载。',
        });
        return;
      }
      chunks.push(arr);
      total = arr.length;
    }

    const audioBuf = Buffer.concat(chunks, total);
    const mimeType = (upstream.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim();
    res.status(200).json({
      ok: true,
      status: upstream.status,
      mimeType: mimeType || 'audio/mpeg',
      fileSize: audioBuf.length,
      audioBase64: audioBuf.toString('base64'),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '音频下载失败';
    res.status(502).json({
      ok: false,
      status: 502,
      error: message.includes('abort') ? '音频下载超时，请稍后重试。' : message,
    });
  }
});

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

// LAN Direct Connect (电脑直连) preview server bridge (Protocol v2: PBKDF2 + ChaCha20-HMAC-SHA256)
interface LanSessionRecord {
  expiresAt: number;
  encKey: Buffer;
  macKey: Buffer;
}
let lanEnabled = false;
let lanHtml = '';
let lanStateJson = JSON.stringify({ folders: [], docs: [] });
let lanPendingActions: unknown[] = [];
let lanAuthKey: Buffer | null = null;
const lanChallenges = new Map<string, number>();
const lanSessions = new Map<string, LanSessionRecord>();
const lanIpFailures = new Map<string, { count: number; lockUntil: number }>();

function chacha20XorBuf(key: Buffer, nonce: Buffer, counter: number, input: Buffer): Buffer {
  const out = Buffer.allocUnsafe(input.length);
  const base = new Uint32Array(16);
  base[0] = 0x61707865;
  base[1] = 0x3320646e;
  base[2] = 0x79622d32;
  base[3] = 0x6b206574;
  for (let i = 0; i < 8; i++) base[4 + i] = key.readUInt32LE(i * 4);
  base[13] = nonce.readUInt32LE(0);
  base[14] = nonce.readUInt32LE(4);
  base[15] = nonce.readUInt32LE(8);
  const x = new Uint32Array(16);
  const block = Buffer.allocUnsafe(64);
  const qr = (a: number, b: number, c: number, d: number) => {
    x[a] = (x[a] + x[b]) >>> 0; x[d] ^= x[a]; x[d] = ((x[d] << 16) | (x[d] >>> 16)) >>> 0;
    x[c] = (x[c] + x[d]) >>> 0; x[b] ^= x[c]; x[b] = ((x[b] << 12) | (x[b] >>> 20)) >>> 0;
    x[a] = (x[a] + x[b]) >>> 0; x[d] ^= x[a]; x[d] = ((x[d] << 8) | (x[d] >>> 24)) >>> 0;
    x[c] = (x[c] + x[d]) >>> 0; x[b] ^= x[c]; x[b] = ((x[b] << 7) | (x[b] >>> 25)) >>> 0;
  };
  let ctr = counter >>> 0;
  for (let pos = 0; pos < input.length; pos += 64) {
    base[12] = ctr;
    ctr = (ctr + 1) >>> 0;
    x.set(base);
    for (let r = 0; r < 10; r++) {
      qr(0, 4, 8, 12); qr(1, 5, 9, 13); qr(2, 6, 10, 14); qr(3, 7, 11, 15);
      qr(0, 5, 10, 15); qr(1, 6, 11, 12); qr(2, 7, 8, 13); qr(3, 4, 9, 14);
    }
    for (let i = 0; i < 16; i++) block.writeUInt32LE((x[i] + base[i]) >>> 0, i * 4);
    const take = Math.min(64, input.length - pos);
    for (let i = 0; i < take; i++) out[pos + i] = input[pos + i] ^ block[i];
  }
  return out;
}

function encryptLanResponseEnvelope(session: LanSessionRecord, label: string, plainText: string) {
  const nonce = crypto.randomBytes(12);
  const nHex = nonce.toString('hex');
  const ct = chacha20XorBuf(session.encKey, nonce, 1, Buffer.from(plainText, 'utf-8'));
  const cB64 = ct.toString('base64');
  const mac = crypto
    .createHmac('sha256', session.macKey)
    .update(`${label}:v2:${nHex}:${cB64}`, 'utf-8')
    .digest('hex');
  return { enc: true, n: nHex, c: cB64, m: mac };
}

function decryptLanRequestEnvelope(
  session: LanSessionRecord,
  label: string,
  env: { enc?: boolean; n?: string; c?: string; m?: string }
): unknown | null {
  if (!env || env.enc !== true || typeof env.n !== 'string' || typeof env.c !== 'string' || typeof env.m !== 'string') {
    return null;
  }
  if (!/^[0-9a-f]{24}$/i.test(env.n)) return null;
  const expectedMac = crypto
    .createHmac('sha256', session.macKey)
    .update(`${label}:v2:${env.n}:${env.c}`, 'utf-8')
    .digest('hex');
  const expectedBuf = Buffer.from(expectedMac, 'utf-8');
  const actualBuf = Buffer.from(env.m.toLowerCase(), 'utf-8');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    return null;
  }
  const nonce = Buffer.from(env.n, 'hex');
  const ct = Buffer.from(env.c, 'base64');
  const plainBuf = chacha20XorBuf(session.encKey, nonce, 1, ct);
  return JSON.parse(plainBuf.toString('utf-8'));
}

function getLanSession(req: express.Request): { ok: boolean; session: LanSessionRecord | null } {
  if (!lanAuthKey) return { ok: true, session: null };
  const token = String(req.get('X-Lan-Token') || '').trim();
  if (!token) return { ok: false, session: null };
  const session = lanSessions.get(token);
  if (!session || session.expiresAt < Date.now()) {
    lanSessions.delete(token);
    return { ok: false, session: null };
  }
  return { ok: true, session };
}

app.post('/api/lan/start', (req, res) => {
  const { html, stateJson, password } = req.body as {
    html?: string;
    stateJson?: string;
    password?: string;
  };
  lanEnabled = true;
  if (typeof html === 'string') lanHtml = html;
  if (typeof stateJson === 'string') lanStateJson = stateJson;
  lanPendingActions = [];
  lanChallenges.clear();
  lanSessions.clear();
  lanIpFailures.clear();
  const trimmedPwd = typeof password === 'string' ? password.trim() : '';
  lanAuthKey =
    trimmedPwd.length > 0
      ? crypto.pbkdf2Sync(trimmedPwd, 'fei-lan-auth-v2-salt', 50_000, 32, 'sha256')
      : null;
  const host = req.get('host') || `localhost:${PORT}`;
  const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
  res.json({ running: true, url: `${proto}://${host}/pc` });
});

app.post('/api/lan/stop', (_req, res) => {
  lanEnabled = false;
  lanPendingActions = [];
  lanAuthKey = null;
  lanChallenges.clear();
  lanSessions.clear();
  lanIpFailures.clear();
  res.json({ running: false });
});

app.post('/api/lan/state', (req, res) => {
  const { stateJson } = req.body as { stateJson?: string };
  if (typeof stateJson === 'string') {
    lanStateJson = stateJson;
  }
  res.json({ ok: true });
});

app.get('/api/lan/poll-actions', (_req, res) => {
  const actions = lanPendingActions;
  lanPendingActions = [];
  res.json({ actions });
});

app.get('/pc', (_req, res) => {
  if (!lanEnabled || !lanHtml) {
    res.status(503).type('text/plain; charset=utf-8').send('电脑直连未开启，请在手机端同步设置中打开「电脑直连」。');
    return;
  }
  res.type('text/html; charset=utf-8').send(lanHtml);
});

app.get('/api/auth/challenge', (_req, res) => {
  if (!lanEnabled) {
    res.status(503).json({ error: '电脑直连未开启' });
    return;
  }
  if (!lanAuthKey) {
    res.json({ required: false, nonce: '', v: 2 });
    return;
  }
  const nonce = crypto.randomBytes(16).toString('hex');
  lanChallenges.set(nonce, Date.now() + 60_000);
  res.json({ required: true, nonce, v: 2 });
});

app.post('/api/auth/login', (req, res) => {
  if (!lanEnabled) {
    res.status(503).json({ ok: false, error: '电脑直连未开启' });
    return;
  }
  if (!lanAuthKey) {
    res.json({ ok: true, token: 'open' });
    return;
  }
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const fail = lanIpFailures.get(ip);
  if (fail && fail.lockUntil > now) {
    res.status(429).json({ ok: false, error: '尝试次数过多，请 60 秒后重试' });
    return;
  }
  const { nonce, clientNonce, proof } = (req.body || {}) as {
    nonce?: string;
    clientNonce?: string;
    proof?: string;
  };
  const exp = typeof nonce === 'string' ? lanChallenges.get(nonce) : undefined;
  if (typeof nonce === 'string') lanChallenges.delete(nonce);
  if (!exp || exp < now || typeof clientNonce !== 'string' || clientNonce.length < 16 || typeof proof !== 'string') {
    res.status(401).json({ ok: false, error: '校验已过期，请重试' });
    return;
  }
  const expected = crypto
    .createHmac('sha256', lanAuthKey)
    .update(`pc:v2:${nonce}:${clientNonce}`, 'utf-8')
    .digest('hex');
  const expectedBuf = Buffer.from(expected, 'utf-8');
  const actualBuf = Buffer.from(proof.toLowerCase(), 'utf-8');
  const match =
    expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);
  if (!match) {
    const nextCount = (fail?.count || 0) + 1;
    lanIpFailures.set(ip, {
      count: nextCount >= 5 ? 0 : nextCount,
      lockUntil: nextCount >= 5 ? now + 60_000 : 0,
    });
    res.status(401).json({ ok: false, error: '加密密码错误' });
    return;
  }
  lanIpFailures.delete(ip);
  const token = crypto.randomBytes(24).toString('hex');
  const serverProof = crypto
    .createHmac('sha256', lanAuthKey)
    .update(`srv:v2:${nonce}:${clientNonce}:${token}`, 'utf-8')
    .digest('hex');
  const encKey = crypto
    .createHmac('sha256', lanAuthKey)
    .update(`enc:v2:${nonce}:${clientNonce}:${token}`, 'utf-8')
    .digest();
  const macKey = crypto
    .createHmac('sha256', lanAuthKey)
    .update(`mac:v2:${nonce}:${clientNonce}:${token}`, 'utf-8')
    .digest();
  lanSessions.set(token, { expiresAt: now + 12 * 60 * 60 * 1000, encKey, macKey });
  res.json({ ok: true, token, serverProof });
});

app.get('/api/state', (req, res) => {
  if (!lanEnabled) {
    res.status(503).json({ error: '电脑直连未开启' });
    return;
  }
  const auth = getLanSession(req);
  if (!auth.ok) {
    res.status(401).json({ error: '请先输入加密密码验证' });
    return;
  }
  if (auth.session) {
    res.json(encryptLanResponseEnvelope(auth.session, 'state', lanStateJson));
    return;
  }
  res.type('application/json; charset=utf-8').send(lanStateJson);
});

app.post('/api/action', (req, res) => {
  if (!lanEnabled) {
    res.status(503).json({ error: '电脑直连未开启' });
    return;
  }
  const auth = getLanSession(req);
  if (!auth.ok) {
    res.status(401).json({ error: '请先输入加密密码验证' });
    return;
  }
  if (auth.session) {
    try {
      const decoded = decryptLanRequestEnvelope(auth.session, 'action', req.body);
      if (!decoded) {
        res.status(401).json({ error: '加密请求校验失败，请重新登录' });
        return;
      }
      lanPendingActions.push(decoded);
      res.json({ ok: true });
      return;
    } catch {
      res.status(400).json({ error: '加密请求解密失败' });
      return;
    }
  }
  lanPendingActions.push(req.body);
  res.json({ ok: true });
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FeiRead server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
